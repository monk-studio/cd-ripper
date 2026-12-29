import Foundation

/// `code` is the system's errno, 0 when it isn't one
struct Failure: LocalizedError {
  var code: Int32 = 0
  let message: String
  var errorDescription: String? { message }
}

/// Throws what the system says went wrong, for calls that return less than 0 then
func system(_ result: Int32, _ doing: @autoclosure () -> String) throws {
  if result < 0 { let code = errno; throw Failure(code: code, message: "\(doing()): \(String(cString: strerror(code)))") }
}
