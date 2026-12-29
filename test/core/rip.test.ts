import { expect, test } from "vitest"
import { checksums, type Pressing, samplesOf, sectorChecksum } from "../../core/accuraterip"
import { REREAD_ROUNDS, Ripper, runsOf, SLOW_AFTER_ROUNDS } from "../../core/rip"
import { SECTOR_SAMPLES } from "../../core/toc"
import { FakeDrive, noise, tocOf, truth } from "./disc"

const PCM = noise(300)
/** Four tracks; the long last one gives flushes somewhere far to read */
const disc = () => new FakeDrive(PCM, tocOf([0, 40, 80, 120], 300))
const TRACK_2 = truth(PCM, 40, 80)
const ripperOf = (drive: FakeDrive) => { const ripper = new Ripper(drive, drive.toc()); ripper.flushSectors = 64; return ripper }
const rip = (drive: FakeDrive, pressings: Pressing[] | null = null) => ripperOf(drive).ripTrack(1, pressings)
const equal = (a: Uint32Array, b: Uint32Array) => a.length === b.length && a.every((s, i) => s === b[i])
/** A database that knows only track 2, by this checksum */
const knows = (crc: number, confidence = 7): Pressing[] => [[0, crc, 0, 0].map((each) => ({ confidence, crc: each, offsetCrc: 0 }))]

test("a clean track that isn't in the database is read twice, from the disc", () => {
  const drive = disc(), r = rip(drive)
  expect(equal(r.samples, TRACK_2)).toBe(true)
  expect([r.passes, r.rereadSectors, r.suspicious]).toEqual([2, 0, []])
  expect(drive.physicalReads.get(50)).toBe(2)
  expect(drive.speedChanges).toEqual([])
})

test("an AccurateRip match needs no second read", () => {
  const drive = disc(), r = rip(drive, knows(checksums(TRACK_2, false, false).v2))
  expect([r.accurate, r.passes]).toEqual([{ confidence: 7, version: "v2" }, 1])
  expect(drive.physicalReads.get(50)).toBe(1)
})

test("always secure reads twice even when accurate", () => {
  const ripper = ripperOf(disc())
  ripper.alwaysSecure = true
  const r = ripper.ripTrack(1, knows(checksums(TRACK_2, false, false).v2))
  expect([r.accurate?.confidence, r.passes, r.suspicious]).toEqual([7, 2, []])
})

test("another pressing is accurate, but the audio keeps the drive's offset", () => {
  // AccurateRip's pressing lines up 42 samples later than this disc
  const at = 40 * SECTOR_SAMPLES + 42, theirs = knows(checksums(samplesOf(PCM).subarray(at, at + 40 * SECTOR_SAMPLES), false, false).v2, 9)
  const ripper = ripperOf(disc())
  ripper.pressingOffsets = [42]
  const r = ripper.ripTrack(1, theirs)
  expect([r.accurate?.confidence, r.pressingOffset, r.passes]).toEqual([9, 42, 1])
  expect(equal(r.samples, TRACK_2)).toBe(true)
  // Without knowing about that pressing, the track isn't confirmed
  const unknown = rip(disc(), theirs)
  expect([unknown.accurate, unknown.passes]).toEqual([null, 2])
})

test("any pressing the disc lines up with can confirm a track", () => {
  const at = 40 * SECTOR_SAMPLES - 30, ripper = ripperOf(disc())
  ripper.pressingOffsets = [42, -30]
  const r = ripper.ripTrack(1, knows(checksums(samplesOf(PCM).subarray(at, at + 40 * SECTOR_SAMPLES), false, false).v2, 5))
  expect([r.accurate?.confidence, r.pressingOffset]).toEqual([5, -30])
  expect(equal(r.samples, TRACK_2)).toBe(true)
})

test("a passing error is caught and read again from the disc", () => {
  const drive = disc()
  drive.faults.set(45, { kind: "bad", times: 1 })
  const r = rip(drive)
  expect(equal(r.samples, TRACK_2)).toBe(true)
  expect([r.rereadSectors, r.suspicious, r.slowedDown, drive.speedChanges]).toEqual([1, [], false, []])
})

test("without a cache flush the error would slip through", () => {
  // Guards the flush: the whole track fits in the cache, so a second pass without one returns the same bad data and "agrees" with it
  const drive = disc(), ripper = ripperOf(drive)
  drive.faults.set(45, { kind: "bad", times: 1 })
  ripper.flushSectors = 0
  expect(equal(ripper.ripTrack(1, null).samples, TRACK_2)).toBe(false)
})

test("identical reads with C2 errors are not trusted", () => {
  const drive = disc()
  drive.c2 = true
  drive.faults.set(45, { kind: "sticky", times: 3 })
  const r = rip(drive)
  expect(equal(r.samples, TRACK_2)).toBe(true)
  expect([r.c2, r.suspicious]).toEqual([true, []])
  expect(drive.physicalReads.get(45)).toBeGreaterThanOrEqual(5) // two clean reads after three bad ones
})

test("an unstable sector is reported where it is", () => {
  const drive = disc()
  drive.faults.set(50, { kind: "unstable" })
  const r = rip(drive), from = 10 * SECTOR_SAMPLES, to = 11 * SECTOR_SAMPLES
  expect(r.suspicious).toEqual([from])
  expect(equal(r.samples.subarray(0, from), TRACK_2.subarray(0, from)) && equal(r.samples.subarray(to), TRACK_2.subarray(to))).toBe(true)
  expect(drive.physicalReads.get(50)).toBe(2 + REREAD_ROUNDS)
  expect([r.slowedDown, drive.speed]).toEqual([true, null]) // and back at full speed
})

test("a sector that only reads slowly is fixed at 1x", () => {
  const drive = disc()
  drive.faults.set(45, { kind: "slow" })
  const r = rip(drive)
  expect(equal(r.samples, TRACK_2)).toBe(true)
  expect([r.suspicious, r.slowedDown, drive.speed]).toEqual([[], true, null])
  expect(drive.speedChanges.filter((speed) => speed === 1).length).toBe(2) // two clean reads at 1x settle it
  expect(drive.physicalReads.get(45)).toBe(2 + SLOW_AFTER_ROUNDS + 2)
})

test("an unreadable sector doesn't take its neighbours down", () => {
  const drive = disc()
  drive.faults.set(60, { kind: "unreadable" })
  const r = rip(drive), from = 20 * SECTOR_SAMPLES, to = 21 * SECTOR_SAMPLES
  expect(r.suspicious).toEqual([from])
  expect(equal(r.samples.subarray(0, from), TRACK_2.subarray(0, from)) && equal(r.samples.subarray(to), TRACK_2.subarray(to))).toBe(true)
})

test("the offset is detected from a small read and corrected", () => {
  // One 470-sector track; the drive delivers everything 30 samples late
  const right = Uint32Array.from({ length: 470 * SECTOR_SAMPLES }, (_, i) => Math.imul(i, 2654435761)), raw = new Uint32Array(right.length)
  raw.set(right.subarray(0, right.length - 30), 30)
  const pressings: Pressing[] = [[{ confidence: 3, crc: checksums(right, true, true).v2, offsetCrc: sectorChecksum(right, 450 * SECTOR_SAMPLES) }]]
  const drive = new FakeDrive(new Uint8Array(raw.buffer), tocOf([0], 470)), ripper = ripperOf(drive)
  expect(ripper.detectOffsets(pressings)).toEqual([30])
  ripper.offset = 30
  const r = ripper.ripTrack(0, pressings)
  expect(r.accurate).toEqual({ confidence: 3, version: "v2" })
  expect(equal(r.samples.subarray(0, right.length - 30), right.subarray(0, right.length - 30))).toBe(true)
  expect([...drive.physicalReads.values()].reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(490) // one pass and the detection window
})

test("neighbouring sectors are read together", () => {
  expect(runsOf([1, 2, 3, 7, 9, 10])).toEqual([[1, 4], [7, 8], [9, 11]])
})
