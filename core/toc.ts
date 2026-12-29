export const SECTOR_BYTES = 2352
/** Stereo samples in one CD sector */
export const SECTOR_SAMPLES = 588
/** Sectors between the end of the first session and the first track of the second (11250 lead-out and lead-in + 150 pregap). Enhanced CDs put a data track there */
export const SESSION_GAP_SECTORS = 11400

/** `start` is an LBA: 0 is the first sector after the 2 s lead-in */
export type Track = { number: number; session: number; start: number; isAudio: boolean; preEmphasis: boolean }
export type Toc = { tracks: Track[]; leadout: number }

export const audioTracks = (toc: Toc) => toc.tracks.filter((track) => track.isAudio)

/** Where a track ends (exclusive), leaving out the gap before a following session */
export const trackEnd = (toc: Toc, track: Track) => {
  const next = toc.tracks[toc.tracks.indexOf(track) + 1]
  if (!next) return toc.leadout
  return next.session === track.session ? next.start : next.start - SESSION_GAP_SECTORS
}

/** Where the audio ends (exclusive): the lead-out, or before the data session of an enhanced CD */
export const audioEnd = (toc: Toc) => trackEnd(toc, audioTracks(toc).at(-1) ?? toc.tracks[0])

/**
 * Parses an IOKit `CDTOC` (READ TOC format 2, the full TOC): big-endian u16 length, first and last session, then
 * 11-byte descriptors (session, adr/control, tno, point, MSF, zero, PMSF)
 */
export const parseToc = (data: Uint8Array): Toc => {
  if (data.length < 4) throw new Error("TOC buffer too short")
  const end = Math.min(((data[0] << 8) | data[1]) + 2, data.length), tracks = new Map<number, Track>()
  let leadout = -1
  for (let at = 4; at + 11 <= end; at += 11) {
    const [session, kind, , point, , , , , minute, second, frame] = data.subarray(at, at + 11) as unknown as number[] as [number, number, number, number, number, number, number, number, number, number, number]
    if (kind >> 4 !== 1) continue
    // MSF counts from the start of the lead-in, LBA from 2 seconds later
    const start = (minute * 60 + second) * 75 + frame - 150, isAudio = !(kind & 4)
    if (point >= 1 && point <= 99) { if (!tracks.has(point)) tracks.set(point, { number: point, session, start, isAudio, preEmphasis: isAudio && !!(kind & 1) }) }
    // Each session has its own lead-out; the disc's is the last one
    else if (point === 0xa2) leadout = Math.max(leadout, start)
  }
  if (!tracks.size) throw new Error("no tracks in TOC")
  if (leadout < 0) throw new Error("no lead-out in TOC")
  return { tracks: [...tracks.values()].sort((a, b) => a.number - b.number), leadout }
}
