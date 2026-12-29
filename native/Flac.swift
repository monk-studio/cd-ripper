// FLAC frames from macOS's own encoder. The rest of the file (stream info, tags, cover) is core/flac.ts's

import AudioToolbox
import CryptoKit
import Foundation

enum Flac {
  /// What the stream info has to say about the frames: samples in each, and bytes in the smallest and largest
  struct Made { var block = 0, smallest = Int.max, largest = 0 }

  /// Encodes CD audio (16-bit stereo) and hands over the frames as they are made
  static func encode(_ samples: UnsafeRawBufferPointer, _ write: (UnsafeRawBufferPointer) throws -> Void) throws -> Made {
    func check(_ status: OSStatus, _ doing: String) throws { if status != noErr { throw Failure(message: "FLAC encoder: \(doing) failed (\(status))") } }
    var from = AudioStreamBasicDescription(
      mSampleRate: 44100, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
      mBytesPerPacket: 4, mFramesPerPacket: 1, mBytesPerFrame: 4, mChannelsPerFrame: 2, mBitsPerChannel: 16, mReserved: 0)
    // For lossless formats the flags are the depth of the source
    var to = AudioStreamBasicDescription(
      mSampleRate: 44100, mFormatID: kAudioFormatFLAC, mFormatFlags: AudioFormatFlags(kAppleLosslessFormatFlag_16BitSourceData),
      mBytesPerPacket: 0, mFramesPerPacket: 0, mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
    var made: AudioConverterRef?
    try check(AudioConverterNew(&from, &to, &made), "starting")
    let converter = made!
    defer { AudioConverterDispose(converter) }
    var quality = UInt32(kAudioConverterQuality_Max), size = UInt32(MemoryLayout<UInt32>.size), room: UInt32 = 0
    try check(AudioConverterSetProperty(converter, kAudioConverterCodecQuality, size, &quality), "setting the quality")
    try check(AudioConverterGetProperty(converter, kAudioConverterPropertyMaximumOutputPacketSize, &size, &room), "asking the frame size")
    size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    try check(AudioConverterGetProperty(converter, kAudioConverterCurrentOutputStreamDescription, &size, &to), "asking the format")

    var out = Made(block: Int(to.mFramesPerPacket))
    let frame = UnsafeMutableRawPointer.allocate(byteCount: Int(room), alignment: 16)
    defer { frame.deallocate() }
    var rest = samples
    while true {
      var count: UInt32 = 1, packet = AudioStreamPacketDescription()
      var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(mNumberChannels: 2, mDataByteSize: room, mData: frame))
      try check(AudioConverterFillComplexBuffer(converter, { _, count, list, _, rest in
        let rest = rest!.assumingMemoryBound(to: UnsafeRawBufferPointer.self), bytes = min(Int(count.pointee) * 4, rest.pointee.count)
        // No more samples: a count of 0 is the end
        count.pointee = UInt32(bytes / 4)
        list.pointee.mBuffers.mData = UnsafeMutableRawPointer(mutating: rest.pointee.baseAddress)
        list.pointee.mBuffers.mDataByteSize = UInt32(bytes)
        rest.pointee = UnsafeRawBufferPointer(rebasing: rest.pointee.dropFirst(bytes))
        return noErr
      }, &rest, &count, &list, &packet), "encoding")
      if count == 0 { return out }
      let bytes = Int(packet.mDataByteSize)
      try write(UnsafeRawBufferPointer(start: frame, count: bytes))
      out.smallest = min(out.smallest, bytes)
      out.largest = max(out.largest, bytes)
    }
  }

  static func md5(_ data: UnsafeRawBufferPointer) -> Data {
    var hash = Insecure.MD5()
    hash.update(bufferPointer: data)
    return Data(hash.finalize())
  }
}
