// Reading tracks accurately, one track in memory at a time.
//
// Each track is first read once at full speed. If AccurateRip confirms it, that's the rip. Otherwise the track is read
// again after flushing the drive's cache, and every sector where the two reads differ, the drive reported C2 errors, or
// the read failed is re-read until two clean reads agree. Sectors that never settle are reported as suspicious.

import { bestMatch, checksums, type Checksums, detectOffsets, type Match, OFFSET_CRC_SECTOR, OFFSET_SEARCH, offsetEntries, type Pressing, samplesOf } from "./accuraterip"
import type { Drive } from "./drive"
import { audioEnd, audioTracks, SECTOR_BYTES, SECTOR_SAMPLES, type Toc, trackEnd } from "./toc"

/** Sectors read elsewhere on the disc to push a region out of the drive's cache. Audio caches are rarely over 4 MB (~1780 sectors) */
const FLUSH_SECTORS = 2048
/** Rounds of re-reading unsettled sectors before calling them suspicious */
export const REREAD_ROUNDS = 8
/** Rounds after which the rest are read at the drive's slowest speed: damaged spots often read cleanly when the disc turns slowly (XLD does the same) */
export const SLOW_AFTER_ROUNDS = REREAD_ROUNDS / 2
const SECTORS_PER_READ = 32

export type TrackRip = {
  samples: Uint32Array
  checksums: Checksums
  /** How AccurateRip knows it, if it does */
  accurate: Match | null
  /** When it matched another pressing: the offset that pressing lines up at */
  pressingOffset: number | null
  /** Full reads of the track: 1 when AccurateRip matched the first, else 2 */
  passes: number
  /** Sectors that needed re-reading after the full passes */
  rereadSectors: number
  /** Where in the track (in samples) sectors never read the same way twice, or couldn't be read at all */
  suspicious: number[]
  /** Whether the drive reported C2 errors; null when it can't */
  c2: boolean | null
  /** Whether some sectors were re-read with the drive slowed down */
  slowedDown: boolean
}

/** One read of a run of sectors. A sector is bad when the drive flagged C2 errors in it or the read failed */
type Reading = { pcm: Uint8Array; bad: boolean[]; c2: boolean }

/** Compares as words: both start on a sector of a buffer of their own */
const same = (a: Uint8Array, b: Uint8Array) => {
  const x = samplesOf(a), y = samplesOf(b)
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false
  return true
}
const sector = (pcm: Uint8Array, k: number, count = 1) => pcm.subarray(k * SECTOR_BYTES, (k + count) * SECTOR_BYTES)

/** Sorted sector numbers as runs of neighbours, [from, to) */
export const runsOf = (sorted: number[]) => {
  const out: [number, number][] = []
  for (const k of sorted) { const last = out.at(-1); if (last?.[1] === k) last[1]++; else out.push([k, k + 1]) }
  return out
}

export class Ripper {
  /** The drive's read offset in samples: corrected sample `n` is raw sample `n + offset`. Output always uses it */
  offset = 0
  /**
   * Offsets at which this disc matched other pressings in AccurateRip. Only for checking: a track that matches at one of
   * them is accurate, but its audio stays aligned to the drive's offset
   */
  pressingOffsets: number[] = []
  flushSectors = FLUSH_SECTORS
  /** Read every track twice, even when AccurateRip confirms the first read */
  alwaysSecure = false
  /** Once true, reads return silence at once, so the track in progress ends quickly. The caller throws its result away */
  stopped = () => false

  constructor(private drive: Drive, private toc: Toc) {}

  /** Every offset at which this disc lines up with a pressing in AccurateRip, best first, reading only a few sectors around sector 450 of each track until one tells */
  detectOffsets(pressings: Pressing[]): number[] {
    const margin = Math.ceil(OFFSET_SEARCH / SECTOR_SAMPLES) + 1
    for (const [n, track] of audioTracks(this.toc).entries()) {
      if (trackEnd(this.toc, track) < track.start + OFFSET_CRC_SECTOR + margin + 1) continue
      const known = offsetEntries(pressings, n)
      if (!known.length) continue
      const from = track.start + OFFSET_CRC_SECTOR - margin
      const offsets = detectOffsets(samplesOf(this.read(from, from + 2 * margin + 1).pcm), margin * SECTOR_SAMPLES, known)
      if (offsets.length) return offsets
    }
    return []
  }

  /** Rips audio track `n` (from 0), checking it against `pressings` when the disc is in AccurateRip. `progress` gets sectors done and in all */
  ripTrack(n: number, pressings: Pressing[] | null, progress: (done: number, total: number) => void = () => {}): TrackRip {
    const audio = audioTracks(this.toc), track = audio[n], first = n === 0, last = n === audio.length - 1
    const length = (trackEnd(this.toc, track) - track.start) * SECTOR_SAMPLES, rawStart = track.start * SECTOR_SAMPLES + this.offset
    // Extra sectors either side, so other pressings' alignments can be checked too
    const margin = Math.ceil(Math.max(0, ...this.pressingOffsets.map((p) => Math.abs(p - this.offset))) / SECTOR_SAMPLES)
    const lo = Math.floor(rawStart / SECTOR_SAMPLES) - margin, hi = Math.ceil((rawStart + length) / SECTOR_SAMPLES) + margin
    const count = hi - lo, skip = rawStart - lo * SECTOR_SAMPLES
    const extract = (pcm: Uint8Array, shift = 0) => samplesOf(pcm).subarray(skip + shift, skip + shift + length)
    // Checksums are of the output, at the drive's offset; a match there, else at another pressing's alignment
    const verify = (pcm: Uint8Array) => {
      const samples = extract(pcm), sums = checksums(samples, first, last)
      let accurate = pressings && bestMatch(pressings, n, sums), pressingOffset: number | null = null
      if (pressings && !accurate) for (const p of this.pressingOffsets) {
        accurate = bestMatch(pressings, n, checksums(extract(pcm, p - this.offset), first, last))
        if (accurate) { pressingOffset = p; break }
      }
      return { samples, checksums: sums, accurate, pressingOffset }
    }

    const one = this.read(lo, hi, (done) => progress(done, count * 2)), checked = verify(one.pcm)
    if (checked.accurate && !this.alwaysSecure) {
      progress(count * 2, count * 2)
      return { ...checked, passes: 1, rereadSectors: 0, suspicious: [], c2: one.c2 ? one.bad.includes(true) : null, slowedDown: false }
    }

    // Secure mode: a second full read from the disc surface, not the cache
    this.flushCache(lo, hi)
    const two = this.read(lo, hi, (done) => progress(count + done, count * 2)), pcm = two.pcm
    // For each unsettled sector, every reading so far
    const history = new Map<number, { data: Uint8Array; clean: boolean }[]>()
    for (let k = 0; k < count; k++) {
      const a = sector(one.pcm, k), b = sector(pcm, k)
      if (one.bad[k] || two.bad[k] || !same(a, b)) history.set(k, [{ data: a.slice(), clean: !one.bad[k] }, { data: b.slice(), clean: !two.bad[k] }])
    }
    const rereadSectors = history.size
    let slowedDown = false
    for (let round = 0; round < REREAD_ROUNDS && history.size; round++) {
      const pending = [...history.keys()].sort((a, b) => a - b)
      // Flush at full speed, then slow down just for the sectors themselves
      this.flushCache(lo + pending[0], lo + pending.at(-1)! + 1)
      const slow = round >= SLOW_AFTER_ROUNDS
      if (slow && this.drive.setSpeed(1)) slowedDown = true
      for (const [from, to] of runsOf(pending)) {
        const reading = this.read(lo + from, lo + to)
        for (let k = from; k < to; k++) {
          const data = sector(reading.pcm, k - from), clean = !reading.bad[k - from], readings = history.get(k)!
          // Settled: a clean read identical to an earlier read
          if (clean && readings.some((earlier) => same(earlier.data, data))) { sector(pcm, k).set(data); history.delete(k) }
          else readings.push({ data: data.slice(), clean })
        }
      }
      if (slow) this.drive.setSpeed(null)
    }

    // Whatever is left: keep the reading seen most often, preferring clean ones
    const suspicious = new Set<number>()
    for (const [k, readings] of history) {
      const score = (r: (typeof readings)[number]) => readings.filter((other) => same(other.data, r.data)).length * 2 + (r.clean ? 1 : 0)
      sector(pcm, k).set(readings.reduce((best, r) => (score(r) >= score(best) ? r : best)).data)
      suspicious.add(Math.min(Math.max(0, k * SECTOR_SAMPLES - skip), length - 1))
    }
    return {
      ...verify(pcm), passes: 2, rereadSectors, suspicious: [...suspicious].sort((a, b) => a - b),
      c2: one.c2 || two.c2 ? one.bad.includes(true) || two.bad.includes(true) : null, slowedDown,
    }
  }

  /** Reads sectors [lo, hi). Those outside the audio area (lead-in, lead-out) can't be read and come back as silence, not flagged */
  private read(lo: number, hi: number, progress?: (done: number) => void): Reading {
    const out: Reading = { pcm: new Uint8Array((hi - lo) * SECTOR_BYTES), bad: Array.from({ length: hi - lo }, () => false), c2: false }
    const to = Math.min(hi, audioEnd(this.toc))
    /** False when the drive couldn't read them */
    const attempt = (at: number, end: number) => {
      try {
        const flags = this.drive.readC2(at, sector(out.pcm, at - lo, end - at))
        if (flags) { out.c2 = true; flags.forEach((bad, i) => { out.bad[at - lo + i] = bad }) }
        return true
      } catch { return false }
    }
    for (let at = Math.max(lo, 0); at < to && !this.stopped();) {
      const end = Math.min(at + SECTORS_PER_READ, to)
      // One bad sector fails the whole request: read them one by one so its neighbours survive
      if (!attempt(at, end)) for (let s = at; s < end; s++) if (!attempt(s, s + 1)) { sector(out.pcm, s - lo).fill(0); out.bad[s - lo] = true }
      at = end
      progress?.(at - lo)
    }
    if (hi > to) progress?.(hi - lo)
    return out
  }

  /** Reads far from [lo, hi) so that re-reads come from the disc */
  private flushCache(lo: number, hi: number) {
    const end = audioEnd(this.toc), size = Math.min(this.flushSectors, end)
    // Whichever end of the disc is further from the region
    const from = lo >= end - hi ? 0 : end - size, buffer = new Uint8Array(SECTORS_PER_READ * SECTOR_BYTES)
    for (let at = from; at < from + size && !this.stopped(); at += SECTORS_PER_READ) {
      try { this.drive.read(at, sector(buffer, 0, Math.min(SECTORS_PER_READ, from + size - at))) } catch {}
    }
  }
}
