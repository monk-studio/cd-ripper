// Runs the core (core/worker.ts, bundled as core.js) off the main thread, and does for it what only the system can:
// the drive's ioctls, files, requests and commands. Everything here blocks, on the core's own queue

import Foundation
import JavaScriptCore
import os

/// A JavaScript context on a queue of its own
final class Core {
  private static let stop = OSAllocatedUnfairLock(initialState: false)
  /// Ends the rip under way; false before a new one
  static func stop(_ now: Bool) { stop.withLock { $0 = now } }

  private let queue: DispatchQueue
  private lazy var context = make()
  private var drive: Int32 = -1
  private var heard: (String) -> Void = { _ in }

  init(_ name: String) { queue = DispatchQueue(label: "core.\(name)", qos: .userInitiated) }

  /// `done` gets the answer as JSON, or the error's name and message; it and `heard` are called on the main thread
  func ask(_ name: String, _ given: String, heard: @escaping (String) -> Void, done: @escaping (_ answer: String?, _ error: String, _ message: String) -> Void) {
    queue.async { [self] in
      autoreleasepool {
        self.heard = { event in DispatchQueue.main.async { heard(event) } }
        let answer = context.objectForKeyedSubscript("handle").call(withArguments: [name, given])
        let error = context.exception
        context.exception = nil
        let text = error == nil ? answer?.toString() : nil
        let kind = error?.objectForKeyedSubscript("name")?.toString() ?? "", message = error?.objectForKeyedSubscript("message")?.toString() ?? ""
        DispatchQueue.main.async { done(text, kind, message) }
      }
    }
  }

  // MARK: What the core can call (`Native` in core/worker.ts)

  private func make() -> JSContext {
    let context = JSContext()!, native = JSValue(newObjectIn: context)!
    // An exception stays on the context, for `ask` to read
    func expose(_ name: String, _ value: Any) { native.setObject(value, forKeyedSubscript: name as NSString) }
    let environment = ProcessInfo.processInfo.environment
    var data = URL.applicationSupportDirectory.appending(path: "CDR").path, image: String?
    #if DRIVER
    data = environment["CDR_DATA"] ?? NSTemporaryDirectory() + "CDR-test"
    image = environment["CDR_IMAGE"]
    #else
    _ = environment; image = nil
    #endif
    expose("version", Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0")
    expose("data", data)
    expose("image", image as Any? ?? NSNull())
    expose("temp", NSTemporaryDirectory() + "cdr-\(getpid())")

    let sleep: @convention(block) (Double) -> Void = { Thread.sleep(forTimeInterval: $0 / 1000) }
    let stopped: @convention(block) () -> Bool = { Core.stop.withLock { $0 } }
    let tell: @convention(block) (String) -> Void = { [unowned self] in heard($0) }
    let run: @convention(block) (String, [String]) -> String = { command, arguments in attempt("") { try Core.run(command, arguments) } }
    expose("sleep", sleep); expose("stopped", stopped); expose("tell", tell); expose("run", run)

    let disk = FileManager.default
    let exists: @convention(block) (String) -> Bool = { disk.fileExists(atPath: $0) }
    let age: @convention(block) (String) -> Any = { path in
      ((try? disk.attributesOfItem(atPath: path))?[.modificationDate] as? Date).map { -$0.timeIntervalSinceNow } as Any? ?? NSNull()
    }
    let read: @convention(block) (String) -> JSValue = { path in
      guard let data = disk.contents(atPath: path) else { return JSValue(nullIn: .current()) }
      return buffer(data, in: .current())
    }
    let write: @convention(block) (String, JSValue) -> Void = { path, data in attempt {
      let url = URL(fileURLWithPath: path)
      try disk.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try bytes(data) { try Data($0).write(to: url) }
    } }
    let overwrite: @convention(block) (String, JSValue) -> Void = { path, data in attempt {
      let file = try FileHandle(forWritingTo: URL(fileURLWithPath: path)) // starts at 0
      defer { try? file.close() }
      try bytes(data) { try file.write(contentsOf: Data($0)) }
    } }
    let copy: @convention(block) (String, String) -> Void = { from, to in attempt {
      if disk.fileExists(atPath: to) { try disk.removeItem(atPath: to) }
      try disk.copyItem(atPath: from, toPath: to)
    } }
    let rename: @convention(block) (String, String) -> Void = { from, to in attempt { try system(Darwin.rename(from, to), "moving to \(to)") } }
    let makeFolder: @convention(block) (String) -> Void = { path in attempt { try disk.createDirectory(atPath: path, withIntermediateDirectories: true) } }
    let remove: @convention(block) (String) -> Void = { unlink($0) }
    let removeFolder: @convention(block) (String) -> Void = { rmdir($0) } // only takes away empty ones
    expose("exists", exists); expose("age", age); expose("read", read); expose("write", write); expose("overwrite", overwrite)
    expose("copy", copy); expose("rename", rename); expose("makeFolder", makeFolder); expose("remove", remove); expose("removeFolder", removeFolder)

    let http: @convention(block) (String, String, [String: String], String) -> JSValue = { method, url, headers, body in attempt(JSValue(undefinedIn: .current())) {
      let (data, answer) = try Core.fetch(method, url, headers, body), context = JSContext.current()!, out = JSValue(newObjectIn: context)!
      out.setObject(answer.statusCode, forKeyedSubscript: "status" as NSString)
      out.setObject(answer.mimeType ?? "", forKeyedSubscript: "type" as NSString)
      out.setObject(buffer(data, in: context), forKeyedSubscript: "body" as NSString)
      return out
    } }
    expose("http", http)

    let encode: @convention(block) (String, JSValue) -> [String: Int] = { path, samples in attempt([:]) {
      let file = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
      defer { try? file.close() }
      _ = try file.seekToEnd()
      let made = try bytes(samples) { try Flac.encode(UnsafeRawBufferPointer($0)) { try file.write(contentsOf: Data($0)) } }
      return ["block": made.block, "smallest": made.smallest, "largest": made.largest]
    } }
    let md5: @convention(block) (JSValue) -> JSValue = { data in buffer(bytes(data) { Flac.md5(UnsafeRawBufferPointer($0)) }, in: .current()) }
    expose("encode", encode); expose("md5", md5)

    let openDrive: @convention(block) (String) -> Void = { [unowned self] device in attempt {
      closeDrive()
      let file = open(device, O_RDONLY | O_CLOEXEC)
      try system(file, "opening \(device)")
      drive = file
    } }
    let shut: @convention(block) () -> Void = { [unowned self] in closeDrive() }
    let readToc: @convention(block) () -> JSValue = { [unowned self] in attempt(JSValue(undefinedIn: .current())) { buffer(try CDDrive.toc(drive), in: .current()) } }
    let readSectors: @convention(block) (UInt32, UInt8, Int, JSValue) -> Void = { [unowned self] lba, area, size, into in
      attempt { try bytes(into) { try CDDrive.read(drive, lba, area, size, $0) } }
    }
    let speed: @convention(block) () -> Int = { [unowned self] in attempt(0) { try CDDrive.speed(drive) } }
    let setSpeed: @convention(block) (Int) -> Void = { [unowned self] speed in attempt { try CDDrive.setSpeed(drive, speed) } }
    expose("openDrive", openDrive); expose("closeDrive", shut); expose("readToc", readToc); expose("readSectors", readSectors)
    expose("speed", speed); expose("setSpeed", setSpeed)

    context.setObject(native, forKeyedSubscript: "__core" as NSString)
    let script = Bundle.main.url(forResource: "core", withExtension: "js")!
    context.evaluateScript(try! String(contentsOf: script, encoding: .utf8), withSourceURL: script)
    if let error = context.exception { fatalError("core.js: \(error)") }
    // Without a handler that throws them away, exceptions wait on the context
    context.exceptionHandler = { $0?.exception = $1 }
    return context
  }

  private func closeDrive() { if drive >= 0 { close(drive); drive = -1 } }

  private static func run(_ command: String, _ arguments: [String]) throws -> String {
    let process = Process(), out = Pipe(), errors = Pipe()
    process.executableURL = URL(fileURLWithPath: command)
    process.arguments = arguments
    process.standardOutput = out
    process.standardError = errors
    try process.run()
    let printed = out.fileHandleForReading.readDataToEndOfFile(), complaint = errors.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    let text = { (data: Data) in String(decoding: data, as: UTF8.self) }
    guard process.terminationStatus == 0 else { throw Failure(message: text(complaint).trimmingCharacters(in: .whitespacesAndNewlines)) }
    return text(printed)
  }

  private static let web: URLSession = {
    let settings = URLSessionConfiguration.ephemeral
    settings.timeoutIntervalForRequest = 30
    return URLSession(configuration: settings)
  }()
  private static func fetch(_ method: String, _ address: String, _ headers: [String: String], _ body: String) throws -> (Data, HTTPURLResponse) {
    guard let url = URL(string: address), url.host() != nil else { throw Failure(message: "\(address) is not a web address") }
    var request = URLRequest(url: url)
    request.httpMethod = method
    if !body.isEmpty { request.httpBody = Data(body.utf8) }
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    let done = DispatchSemaphore(value: 0)
    nonisolated(unsafe) var result: Result<(Data, HTTPURLResponse), Error> = .failure(Failure(message: "no answer"))
    web.dataTask(with: request) { data, answer, error in
      if let answer = answer as? HTTPURLResponse, error == nil { result = .success((data ?? Data(), answer)) } else if let error { result = .failure(error) }
      done.signal()
    }.resume()
    done.wait()
    return try result.get()
  }
}

// MARK: Errors

/// Turns a Swift error into a JavaScript one, thrown where JavaScript made the call
private func attempt<T>(_ otherwise: @autoclosure () -> T, _ work: () throws -> T) -> T {
  do { return try work() } catch {
    let context = JSContext.current()!, thrown = JSValue(newErrorFromMessage: error.localizedDescription, in: context)!
    thrown.setObject((error as? Failure)?.code ?? 0, forKeyedSubscript: "errno" as NSString)
    context.exception = thrown
    return otherwise()
  }
}
private func attempt(_ work: () throws -> Void) { attempt((), work) }

// MARK: Bytes

/// The memory behind a typed array, without copying. Only valid during the call
private func bytes<T>(_ array: JSValue, _ use: (UnsafeMutableRawBufferPointer) throws -> T) rethrows -> T {
  let context = array.context.jsGlobalContextRef, object = JSValueToObject(context, array.jsValueRef, nil)
  // The pointer is to the start of the whole buffer, not to where this array begins in it
  let start = JSObjectGetTypedArrayBytesPtr(context, object, nil), offset = JSObjectGetTypedArrayByteOffset(context, object, nil)
  return try use(UnsafeMutableRawBufferPointer(start: start.map { $0 + offset }, count: JSObjectGetTypedArrayByteLength(context, object, nil)))
}

/// A copy of the bytes as an ArrayBuffer. JavaScript allocates it: it doesn't count memory it is handed, and would hold on to
/// hundreds of megabytes before collecting any
private func buffer(_ data: Data, in context: JSContext) -> JSValue {
  let made = context.objectForKeyedSubscript("ArrayBuffer").construct(withArguments: [data.count])!, global = context.jsGlobalContextRef
  if !data.isEmpty { data.copyBytes(to: JSObjectGetArrayBufferBytesPtr(global, JSValueToObject(global, made.jsValueRef, nil), nil).assumingMemoryBound(to: UInt8.self), count: data.count) }
  return made
}
