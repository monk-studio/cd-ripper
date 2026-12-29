// The ioctls of IOKit/storage/IOCDMediaBSDClient.h. Swift can't see their macros, so the numbers and the layout of the two
// structures (dk_cd_read_t, 32 bytes, and dk_cd_read_toc_t, 24 bytes, on 64-bit) are written out

import Foundation

enum CDDrive {
  private static let readCD: UInt = 0xc020_6460, readTOC: UInt = 0xc018_6464, setSpeed: UInt = 0x8002_6463, getSpeed: UInt = 0x4002_6463
  private static let typeCDDA: UInt8 = 1, formatTOC: UInt8 = 2

  /// Whole CD-DA sectors from `lba`; `size` is what `area` makes of each
  static func read(_ drive: Int32, _ lba: UInt32, _ area: UInt8, _ size: Int, _ into: UnsafeMutableRawBufferPointer) throws {
    var request = [UInt8](repeating: 0, count: 32), got = 0
    try request.withUnsafeMutableBytes { raw in
      raw.storeBytes(of: UInt64(lba) * UInt64(size), as: UInt64.self) // in units of the requested sector size, as IOCDMedia::readCD expects
      raw[8] = area
      raw[9] = typeCDDA
      raw.storeBytes(of: UInt32(into.count), toByteOffset: 20, as: UInt32.self)
      raw.storeBytes(of: UInt(bitPattern: into.baseAddress), toByteOffset: 24, as: UInt.self)
      try system(ioctl(drive, readCD, raw.baseAddress!), "DKIOCCDREAD at LBA \(lba)")
      got = Int(raw.load(fromByteOffset: 20, as: UInt32.self))
    }
    if got != into.count { throw Failure(message: "short read at LBA \(lba): \(got) of \(into.count) bytes") }
  }

  static func toc(_ drive: Int32) throws -> Data {
    let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: 4 + 11 * 110, alignment: 16)
    defer { buffer.deallocate() }
    var request = [UInt8](repeating: 0, count: 24)
    return try request.withUnsafeMutableBytes { raw in
      raw[0] = formatTOC
      raw[1] = 1 // as minutes, seconds and frames
      raw.storeBytes(of: UInt16(buffer.count), toByteOffset: 14, as: UInt16.self)
      raw.storeBytes(of: UInt(bitPattern: buffer.baseAddress), toByteOffset: 16, as: UInt.self)
      try system(ioctl(drive, readTOC, raw.baseAddress!), "DKIOCCDREADTOC")
      return Data(buffer.prefix(Int(raw.load(fromByteOffset: 14, as: UInt16.self))))
    }
  }

  /// In kB/s, as the drive says it is set
  static func speed(_ drive: Int32) throws -> Int {
    var speed: UInt16 = 0
    try system(ioctl(drive, getSpeed, &speed), "DKIOCCDGETSPEED")
    return Int(speed)
  }
  static func setSpeed(_ drive: Int32, _ speed: Int) throws {
    var speed = UInt16(clamping: speed)
    try system(ioctl(drive, setSpeed, &speed), "DKIOCCDSETSPEED")
  }
}
