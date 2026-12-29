import AppKit
import JavaScriptCore

// The window, the menus and the rest come from Enso (native/App.swift). Error reports stay on this Mac

/// Ripping blocks a core for minutes, so what has nothing to do with the disc has one of its own
let disc = Core("disc"), side = Core("side")

EnsoApp(size: CGSize(width: 860, height: 640), minSize: CGSize(width: 680, height: 480), extend: { expose in
  let ask: @convention(block) (String, String, JSValue, JSValue) -> Void = { name, given, heard, done in
    if name == "rip" { Core.stop(false) }
    (["disc", "rip", "eject"].contains(name) ? disc : side).ask(name, given, heard: { heard.call(withArguments: [$0]) }) { answer, kind, message in
      done.call(withArguments: [answer as Any? ?? NSNull(), kind, message])
    }
  }
  let stopRip: @convention(block) () -> Void = { Core.stop(true) }
  let chooseFolder: @convention(block) (String, JSValue) -> Void = { use, done in
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = true
    panel.prompt = use
    panel.begin { done.call(withArguments: [$0 == .OK ? panel.url!.path as Any : NSNull()]) }
  }
  let reveal: @convention(block) (String) -> Void = { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: $0)]) }
  let openDiscSettings: @convention(block) () -> Void = { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.CD-DVD-Settings.extension")!) }
  let fileExists: @convention(block) (String) -> Bool = { FileManager.default.fileExists(atPath: $0) }
  expose("ask", ask); expose("stopRip", stopRip); expose("chooseFolder", chooseFolder); expose("reveal", reveal); expose("openDiscSettings", openDiscSettings); expose("fileExists", fileExists)
  expose("home", NSHomeDirectory())
}).run()
