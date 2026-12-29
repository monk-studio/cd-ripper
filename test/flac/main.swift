// The app's own FLAC encoder (native/Flac.swift) as a command, for the core's tests in Node: samples in, frames out, and
// what the stream info needs as JSON on the error output
import Foundation

let samples = FileHandle.standardInput.readDataToEndOfFile()
let made = try samples.withUnsafeBytes { try Flac.encode($0) { try FileHandle.standardOutput.write(contentsOf: Data($0)) } }
FileHandle.standardError.write(Data(#"{"block":\#(made.block),"smallest":\#(made.smallest),"largest":\#(made.largest)}"#.utf8))
