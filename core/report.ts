// The record of a rip: a log for people (`rip.log`), the same facts as JSON for tools (`rip.json`), and a verdict for
// the whole disc.
//
// `rip.json` carries a `format` number. Fields are only ever added; a change in meaning gets a new number.

import { hex } from "./hash"
import { describeSource, type OffsetSource } from "./offsets"
import type { TrackRip } from "./rip"
import { SECTOR_SAMPLES } from "./toc"

export const FORMAT = 1

/** What a library server said when asked to pick the album up. `error`: why it couldn't be asked; the files are in place regardless */
export type ServerScan = { server: string; scanning?: string[]; error?: string }

/** `pressing_offset` is set when the track matched another pressing, there; the audio itself stays at the drive's offset */
export type ArMatch = { confidence: number; version: "v1" | "v2"; pressing_offset: number | null }

/** Named as in `rip.json` */
export type TrackReport = {
  number: number
  title: string | null
  artist: string | null
  start_sector: number
  length_sectors: number
  /** The file in the library, from the log's folder */
  file: string | null
  /** MD5 of the PCM, the same value FLAC stores in STREAMINFO */
  audio_md5: string
  crc_v1: string
  crc_v2: string
  accuraterip: ArMatch | null
  /** Full reads of the track (1, or 2 in secure mode) */
  passes: number
  reread_sectors: number
  /** Positions in the track (m:ss.ff) whose reads never agreed */
  suspicious: string[]
  /** Whether the drive reported C2 errors; null if it can't */
  c2_errors: boolean | null
  /** Whether some sectors were re-read with the drive slowed down */
  slowed_down: boolean
}

export type RipReport = {
  format: number
  tool: string
  /** When the rip finished, RFC 3339 in UTC */
  date: string
  drive: string | null
  /** The drive's read offset, which the audio is aligned to */
  read_offset: number
  /** The offset came from this disc alone, the drive's being unknown */
  offset_detected: boolean
  offset_source: OffsetSource
  /** The offset this disc's pressing matched AccurateRip at, when it differs from the drive's */
  pressing_offset: number | null
  /** Every track read twice, not only those AccurateRip couldn't confirm */
  secure_mode: boolean
  artist: string | null
  album: string | null
  musicbrainz_disc_id: string
  musicbrainz_release_id: string | null
  /** As in the database's file name, such as `012-00121bef-00ac3084-a009cb0c` */
  accuraterip_disc_id: string
  /** Pressings in AccurateRip; null if the disc isn't in it */
  accuraterip_submissions: number | null
  tracks: TrackReport[]
  /** The library servers told about the album once it was filed; left out when none */
  library_servers?: ServerScan[]
}

/** Perfect: every track confirmed by AccurateRip. Verified: none is, and all read the same twice. Check: something is suspicious */
export type Verdict = "perfect" | "verified" | "check"

/** A sector count as m:ss.ff (minutes, seconds, CD frames) */
export const timestamp = (sectors: number) => {
  const seconds = Math.floor(sectors / 75), two = (n: number) => String(n).padStart(2, "0")
  return `${String(Math.floor(seconds / 60)).padStart(2)}:${two(seconds % 60)}.${two(sectors % 75)}`
}

/** RFC 3339 in UTC, to the second */
export const rfc3339 = (seconds: number) => new Date(Math.floor(seconds) * 1000).toISOString().replace(".000Z", "Z")

const signed = (n: number) => (n < 0 ? String(n) : `+${n}`)

export const trackReport = (number: number, startSector: number, rip: TrackRip, md5: Uint8Array): TrackReport => {
  const crc = (n: number) => n.toString(16).padStart(8, "0")
  return {
    number, title: null, artist: null, start_sector: startSector, length_sectors: rip.samples.length / SECTOR_SAMPLES, file: null,
    audio_md5: hex(md5), crc_v1: crc(rip.checksums.v1), crc_v2: crc(rip.checksums.v2),
    accuraterip: rip.accurate && { ...rip.accurate, pressing_offset: rip.pressingOffset },
    passes: rip.passes, reread_sectors: rip.rereadSectors, suspicious: rip.suspicious.map((at) => timestamp(Math.floor(at / SECTOR_SAMPLES))),
    c2_errors: rip.c2, slowed_down: rip.slowedDown,
  }
}

/** Some track matched AccurateRip: this disc's pressing is in it */
export const discMatched = (report: RipReport) => report.tracks.some((track) => track.accuraterip)

/** Tracks whose reads didn't agree in places */
export const suspiciousTracks = (report: RipReport) => report.tracks.filter((track) => track.suspicious.length).map((track) => track.number)

/**
 * Tracks that read the same twice but match no pressing, on a disc whose other tracks do match AccurateRip. Pressings
 * differ across a whole disc, not one track, so a lone mismatch is more likely a misread the drive repeats
 */
export const unconfirmedTracks = (report: RipReport) => discMatched(report) ? report.tracks.filter((track) => !track.accuraterip && !track.suspicious.length).map((track) => track.number) : []

export const verdictOf = (report: RipReport): { verdict: Verdict; text: string } => {
  const total = report.tracks.length, suspicious = suspiciousTracks(report), unconfirmed = unconfirmedTracks(report)
  const list = (tracks: number[]) => `${tracks.length === 1 ? "track" : "tracks"} ${tracks.join(", ")}`
  const problems = [
    ...(suspicious.length ? [`${list(suspicious)}: reads didn't agree in places`] : []),
    ...(unconfirmed.length ? [`${list(unconfirmed)}: AccurateRip knows this disc but not this audio`] : []),
  ]
  if (problems.length) return { verdict: "check", text: `Check ${problems.join("; ")}` }
  if (discMatched(report)) return { verdict: "perfect", text: `Perfect: all ${total} tracks match AccurateRip` }
  return { verdict: "verified", text: `Verified: all ${total} tracks read the same twice` }
}

/** One line for people: "Jellyfin: scanning Music", or why not */
export const describeScan = ({ server, scanning, error }: ServerScan) =>
  error !== undefined ? `${server}: not rescanned (${error})` : scanning?.length ? `${server}: scanning ${scanning.join(", ")}` : `${server}: scanning`

const resultOf = (track: TrackReport, inDatabase: boolean, matched: boolean) => {
  if (track.accuraterip) return track.accuraterip.pressing_offset === null ? "accurate" : "accurate, other pressing"
  if (track.suspicious.length) return "SUSPICIOUS"
  if (matched) return "CHECK, other tracks match AccurateRip"
  return inDatabase ? "secure, not in AccurateRip's pressings" : "secure"
}

export const toJson = (report: RipReport) => JSON.stringify(report, null, 2)

export const toText = (report: RipReport) => {
  const submissions = report.accuraterip_submissions, matched = discMatched(report), suspicious = report.tracks.filter((track) => track.suspicious.length)
  const row = (track: TrackReport) => {
    const match = track.accuraterip, ar = match ? `${match.version} conf ${match.confidence}${match.pressing_offset === null ? "" : ` @${signed(match.pressing_offset)}`}` : "-"
    const reads = `${track.passes}${track.reread_sectors ? `+${track.reread_sectors}s${track.slowed_down ? " slow" : ""}` : ""}`
    return [
      String(track.number).padStart(5), timestamp(track.start_sector), timestamp(track.length_sectors), track.crc_v1, track.crc_v2, ar.padEnd(18), reads.padEnd(9),
      (track.c2_errors === null ? "-" : track.c2_errors ? "yes" : "no").padEnd(3), resultOf(track, submissions !== null, matched),
    ].join("  ")
  }
  return [
    `${report.tool} rip log`, "",
    `Date:          ${report.date}`,
    `Drive:         ${report.drive ?? "-"}`,
    `Read offset:   ${signed(report.read_offset)} samples (${describeSource[report.offset_source]})`,
    ...(report.pressing_offset === null ? [] : [`Pressing:      matches AccurateRip at ${signed(report.pressing_offset)} samples`]),
    `Mode:          ${report.secure_mode ? "secure (every track read twice)" : "fast read checked by AccurateRip, secure re-read otherwise"}`,
    `Release:       ${report.artist ?? "-"} — ${report.album ?? "-"}`,
    `MusicBrainz:   disc ${report.musicbrainz_disc_id}, release ${report.musicbrainz_release_id ?? "-"}`,
    `AccurateRip:   disc ${report.accuraterip_disc_id}, ${submissions === null ? "not in the database" : `${submissions} pressing(s) in the database`}`,
    ...(report.library_servers ?? []).map((scan) => `Library:       ${describeScan(scan)}`),
    "", "Track  Start     Length    CRC v1    CRC v2    AccurateRip         Reads      C2   Result", ...report.tracks.map(row),
    ...(suspicious.length ? ["", ...suspicious.map((track) => `Track ${track.number} suspicious at ${track.suspicious.join(", ")}`)] : []),
    "", "Files and audio MD5:", ...report.tracks.map((track) => `${String(track.number).padStart(5)}  ${track.audio_md5}  ${track.file ?? track.title ?? `track ${track.number}`}`),
    "", `Result: ${verdictOf(report).text}`, "",
  ].join("\n")
}
