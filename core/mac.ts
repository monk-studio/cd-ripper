// macOS drives through the IOCDMediaBSDClient ioctls (see IOKit/storage/IOCDMediaBSDClient.h), as XLD does; no SCSI task
// user client or exclusive access needed. The raw `/dev/rdiskN` is what gets opened: the block device is busy while
// cddafs has the disc mounted. Swift only does the ioctls; what they mean is decided here

import type { Drive } from "./drive"
import { parseToc, SECTOR_BYTES } from "./toc"

/** What Swift does (native/Core.swift). All of it throws when the system says no */
export interface Machine {
  /** Runs a command and returns what it printed */
  run(command: string, args: string[]): string
  openDrive(device: string): void
  closeDrive(): void
  readToc(): ArrayBuffer
  /** DKIOCCDREAD of whole CD-DA sectors. `area` says which parts of each, `size` how many bytes that makes */
  readSectors(lba: number, area: number, size: number, into: Uint8Array): void
  /** In kB/s */
  speed(): number
  setSpeed(speed: number): void
}

/** kCDSpeedMin (1x) and kCDSpeedMax (the drive's fastest), in kB/s */
const SPEED_MIN = 0xb0, SPEED_MAX = 0xffff
const AREA_USER = 0x10, AREA_ERROR_FLAGS = 0x02
/** C2 error pointers: one bit per audio byte, after each sector's 2352 bytes */
const C2_BYTES = 294

export const openMacDrive = (machine: Machine, device: string): Drive => {
  machine.openDrive(device.replace(/^\/dev\/disk/, "/dev/rdisk"))
  /** Whether the drive returns C2 pointers; null until first tried */
  let c2: boolean | null = null
  const read = (lba: number, into: Uint8Array) => machine.readSectors(lba, AREA_USER, SECTOR_BYTES, into)
  return {
    model: modelIn(machine.run("/usr/bin/drutil", ["status"])),
    toc: () => parseToc(new Uint8Array(machine.readToc())),
    read,
    readC2(lba, into) {
      const size = SECTOR_BYTES + C2_BYTES, raw = c2 === false ? null : new Uint8Array(into.length / SECTOR_BYTES * size)
      if (!raw) { read(lba, into); return null }
      try { machine.readSectors(lba, AREA_USER | AREA_ERROR_FLAGS, size, raw) } catch {
        // Either a bad spot or a drive without C2 support: a plain read of the same sectors tells them apart
        read(lba, into)
        c2 ??= false
        return null
      }
      c2 = true
      return Array.from({ length: raw.length / size }, (_, k) => {
        into.set(raw.subarray(k * size, k * size + SECTOR_BYTES), k * SECTOR_BYTES)
        return raw.subarray(k * size + SECTOR_BYTES, (k + 1) * size).some((bits) => bits !== 0)
      })
    },
    // Drives ignore speeds below their slowest (an LG BP71N takes 4x but not 1x, and still reports 24x), so a slow
    // request steps up through 2x, 4x and 8x until the drive reports a lower speed than it had
    setSpeed(speed) {
      try {
        if (speed === null) { machine.setSpeed(SPEED_MAX); return true }
        const before = machine.speed()
        for (let want = Math.max(1, speed); want <= Math.max(8, speed); want *= 2) {
          machine.setSpeed(SPEED_MIN * want)
          if (machine.speed() < before) return true
        }
      } catch {}
      return false
    },
  }
}

const words = (line: string) => line.trim().split(/\s+/).filter(Boolean)

/** `drutil status` has a "Vendor Product Rev" header, then the values */
export const modelIn = (status: string) => words(status.split("\n")[1] ?? "").slice(0, -1).join(" ") || null

/** The device of the disc in the first drive, from `drutil status` */
export const deviceIn = (status: string) => words(status).find((word) => word.startsWith("/dev/disk")) ?? null

/** The first drive in `drutil list`, disc or not. Its rows are `1  HL-DT-ST BD-RE BP71N  1.03  USB  Unsupported` under a header: revision, bus and support level go */
export const driveIn = (list: string) => words(list.split("\n").find((line) => /^\s*\d+\s/.test(line)) ?? "").slice(1, -3).join(" ") || null

export type AutoOpen = "cdr" | "music" | "other"
/**
 * What the system opens when a music CD goes in, from System Settings › CDs & DVDs:
 * `defaults read com.apple.digihub com.apple.digihub.cd.music.appeared` prints `{ action = 101; }`. Unset is the default,
 * which opens Music; 1 is Ignore. An app the user picked is in there with its path
 */
export const autoOpenIn = (setting: string): AutoOpen | null => {
  const action = Number(/action = (\d+);/.exec(setting)?.[1] ?? 100)
  return action === 1 ? null : /\bCDR\.app\b/.test(setting) ? "cdr" : action === 100 || action === 101 ? "music" : "other"
}
