// AccurateRip disc IDs, checksums, database lookup and offset detection.
//
// The database belongs to Illustrate. Agreed terms (CDR-2): free while the app is donation-funded; clients identify
// themselves in the User-Agent and cache lookups; submitting isn't possible.

import { get, type Host } from "./host"
import { audioEnd, audioTracks, SECTOR_SAMPLES, type Toc } from "./toc"

/** Samples skipped at the start of the first track and the end of the last one */
const FIRST_TRACK_SKIP = 5 * SECTOR_SAMPLES - 1
const LAST_TRACK_SKIP = 5 * SECTOR_SAMPLES
/** The offset-finding checksum covers one sector, this far into a track */
export const OFFSET_CRC_SECTOR = 450
/** Offsets searched, in samples either way */
export const OFFSET_SEARCH = 4 * SECTOR_SAMPLES

export type DiscIds = { audioTracks: number; id1: number; id2: number; cddb: number }

const digitSum = (n: number) => String(n).split("").reduce((sum, digit) => sum + Number(digit), 0)
const hex8 = (n: number) => (n >>> 0).toString(16).padStart(8, "0")

// Verified only on plain audio CDs; enhanced CDs follow the usual convention (the data track counts towards the CDDB ID only)
export const discIds = (toc: Toc): DiscIds => {
  let id1 = 0, id2 = 0, digits = 0
  const audio = audioTracks(toc), end = audioEnd(toc)
  for (const track of audio) {
    id1 += track.start
    id2 += Math.max(track.start, 1) * track.number
  }
  for (const track of toc.tracks) digits += digitSum(Math.floor(track.start / 75) + 2)
  const length = Math.floor(toc.leadout / 75) - Math.floor(toc.tracks[0].start / 75)
  return {
    audioTracks: audio.length,
    id1: (id1 + end) >>> 0,
    id2: (id2 + end * (audio.length + 1)) >>> 0,
    cddb: ((digits % 255 << 24) | (length << 8) | toc.tracks.length) >>> 0,
  }
}

/** The disc's name in the database, such as `012-00121bef-00ac3084-a009cb0c` */
export const discName = (ids: DiscIds) => `${String(ids.audioTracks).padStart(3, "0")}-${hex8(ids.id1)}-${hex8(ids.id2)}-${hex8(ids.cddb)}`

export const discUrl = (ids: DiscIds) => {
  const digit = (at: number) => ((ids.id1 >>> at) & 0xf).toString(16)
  return `http://www.accuraterip.com/accuraterip/${digit(0)}/${digit(4)}/${digit(8)}/dBAR-${discName(ids)}.bin`
}

/** `crc` is a v1 or v2 checksum, the database doesn't say which; `offsetCrc` is of sector 450, for finding the offset */
export type Entry = { confidence: number; crc: number; offsetCrc: number }
/** One pressing's results, one per audio track */
export type Pressing = Entry[]

export const parseResponse = (data: Uint8Array): Pressing[] => {
  const view = new DataView(data.buffer, data.byteOffset, data.length), out: Pressing[] = []
  for (let at = 0; at < data.length;) {
    if (at + 13 > data.length) throw new Error("truncated AccurateRip header")
    const count = data[at]
    at += 13
    if (at + count * 9 > data.length) throw new Error("truncated AccurateRip entry")
    out.push(Array.from({ length: count }, (_, i) => {
      const from = at + i * 9
      return { confidence: data[from], crc: view.getUint32(from + 1, true), offsetCrc: view.getUint32(from + 5, true) }
    }))
    at += count * 9
  }
  return out
}

const DAY = 24 * 3600
/** How long a disc's entry is reused before asking again. Submissions only accumulate, so an older copy is still valid evidence, just less of it */
const FOUND_MAX_AGE = 30 * DAY
/** A disc that wasn't in the database may be added; ask again sooner */
const MISSING_MAX_AGE = 7 * DAY

/**
 * The database's pressings of a disc; null when it has none. A recent answer in the folder `cache` is used instead of
 * asking again, as AccurateRip asks clients to; when asking fails, any earlier answer is
 */
export const fetchPressings = (host: Host, ids: DiscIds, cache: string): Pressing[] | null => {
  const { files } = host, found = `${cache}/dBAR-${discName(ids)}.bin`, missing = `${cache}/dBAR-${discName(ids)}.missing`
  const fresh = (path: string, most: number) => { const age = files.age(path); return age !== null && age < most }
  if (fresh(found, FOUND_MAX_AGE)) { const data = files.read(found); if (data) return parseResponse(data) }
  if (fresh(missing, MISSING_MAX_AGE)) return null
  let data: Uint8Array | null
  try { data = get(host, discUrl(ids))?.body ?? null } catch (error) {
    const older = files.read(found)
    if (!older) throw error
    return parseResponse(older)
  }
  // A cache that can't be written only costs a lookup next time
  try { if (data) { files.write(found, data); files.remove(missing) } else files.write(missing, new Uint8Array()) } catch {}
  return data && parseResponse(data)
}

/** Little-endian 16-bit stereo PCM as AccurateRip samples (left in the low half), without copying */
export const samplesOf = (pcm: Uint8Array) => new Uint32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4)

export type Checksums = { v1: number; v2: number }

export const checksums = (track: Uint32Array, first: boolean, last: boolean): Checksums => {
  const end = last ? track.length - LAST_TRACK_SKIP : track.length
  let v1 = 0, high = 0
  for (let i = first ? FIRST_TRACK_SKIP : 0; i < end; i++) {
    const s = track[i], low = Math.imul(s, i + 1)
    v1 = (v1 + low) | 0
    // The upper 32 bits of the product. A double rounds it by far less than half of 2^32, so this is exact
    high = (high + Math.round((s * (i + 1) - (low >>> 0)) / 0x100000000)) | 0
  }
  return { v1: v1 >>> 0, v2: (v1 + high) >>> 0 }
}

/** AccurateRip's checksum of one sector, the one offsets are found by */
export const sectorChecksum = (stream: Uint32Array, from: number) => {
  let sum = 0
  for (let j = 0; j < SECTOR_SAMPLES; j++) sum = (sum + Math.imul(stream[from + j], j + 1)) | 0
  return sum >>> 0
}

/** More alignments than real pressings ever have: the sector is too flat to tell offsets apart (it matches at shift after shift) */
const MAX_ALIGNMENTS = 8

/**
 * Every offset at which this disc lines up with a pressing in AccurateRip, the one most submissions agree on first
 * (then the smallest). `sector450` is where a track's sector 450 would start in the uncorrected `stream` if the drive
 * had no offset. Empty when none lines up, or when the sector can't tell offsets apart
 */
export const detectOffsets = (stream: Uint32Array, sector450: number, known: Entry[]): number[] => {
  const found: { offset: number; confidence: number }[] = []
  for (let offset = -OFFSET_SEARCH; offset < OFFSET_SEARCH; offset++) {
    const from = sector450 + offset
    if (from < 0 || from + SECTOR_SAMPLES > stream.length) continue
    const crc = sectorChecksum(stream, from)
    if (!crc) continue
    let confidence = 0
    for (const entry of known) if (entry.offsetCrc === crc) confidence += entry.confidence
    if (confidence) found.push({ offset, confidence })
  }
  if (found.length > MAX_ALIGNMENTS) return []
  return found.sort((a, b) => b.confidence - a.confidence || Math.abs(a.offset) - Math.abs(b.offset)).map(({ offset }) => offset)
}

export type Match = { confidence: number; version: "v1" | "v2" }

/** The highest confidence among entries for audio track `track` that match either checksum */
export const bestMatch = (pressings: Pressing[], track: number, sums: Checksums): Match | null => {
  let best: Match | null = null
  for (const pressing of pressings) {
    const entry = pressing[track], version = entry?.crc === sums.v2 ? "v2" : entry?.crc === sums.v1 ? "v1" : null
    if (entry && version && entry.confidence >= (best?.confidence ?? 0)) best = { confidence: entry.confidence, version }
  }
  return best
}

/** What the database knows of audio track `track` that can find an offset */
export const offsetEntries = (pressings: Pressing[], track: number) => pressings.flatMap((pressing) => pressing[track]?.offsetCrc ? [pressing[track]] : [])
