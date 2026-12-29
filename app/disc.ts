// What the main window says about a disc, its releases and its rip
import type { Disc } from "../core/asks"
import type { Release } from "../core/musicbrainz"
import type { OffsetSource } from "../core/offsets"
import { type RipReport, suspiciousTracks, type TrackReport, unconfirmedTracks, type Verdict, verdictOf } from "../core/report"
import { audioTracks, trackEnd } from "../core/toc"
import type { Phrase, Speech } from "./language"

export interface Row {
  readonly number: number
  readonly title: string
  /** Shown only when it isn't the album artist */
  readonly artist: string
  readonly length: string
  readonly sectors: number
  /** 0 to 1 while reading */
  readonly progress: number
  readonly status: string
  /** The track read well: AccurateRip, or two reads that agree */
  readonly good: boolean
  readonly done: boolean
}

const minutes = (sectors: number) => { const seconds = Math.floor(sectors / 75); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` }

export const rowsFor = ({ t }: Speech, { toc }: Disc, release: Release | undefined): Row[] => audioTracks(toc).map((track, n) => {
  const meta = release?.tracks[n], sectors = trackEnd(toc, track) - track.start
  return {
    number: track.number, title: meta?.title || t("Track %@", track.number), artist: meta && meta.artist !== release!.artist ? meta.artist : "",
    length: minutes(sectors), sectors, progress: 0, status: "", good: false, done: false,
  }
})

export const details = (release: Release) => [release.date, release.country, release.label, release.catalogNumber].filter(Boolean).join(" · ")

/** Nothing known yet but the disc's tracks, for typing tags in */
export const blankRelease = ({ toc }: Disc): Release => ({
  id: "", releaseGroupId: null, title: "", artist: "", artistIds: [], date: null, country: null, label: null, catalogNumber: null, barcode: null, discNumber: 1, discTotal: 1, exact: false,
  tracks: audioTracks(toc).map(({ number }) => ({ number, title: "", artist: "", artistIds: [], trackId: "", recordingId: "", lengthMs: null })),
})

const SOURCES: Record<OffsetSource, Phrase> = {
  manual: "set by hand", "accurate-rip-drives": "AccurateRip drive list", learned: "learned from earlier discs", "this-disc": "from this disc only",
}
export const offsetLine = ({ t }: Speech, offset: number, source: OffsetSource) => t("Drive offset %@ (%@)", offset < 0 ? offset : `+${offset}`, t(SOURCES[source]))

export const statusOf = ({ t }: Speech, { accuraterip, suspicious }: TrackReport) =>
  accuraterip ? t(accuraterip.pressing_offset === null ? "Accurate (%@)" : "Accurate (%@, other pressing)", accuraterip.confidence)
    : suspicious.length ? t("Check at %@", suspicious[0].trim()) : t("Read the same twice")

/** How much of the disc is read */
export const fractionOf = (rows: ReadonlyArray<Row>) => {
  const total = rows.reduce((sum, row) => sum + row.sectors, 0)
  return total ? rows.reduce((sum, row) => sum + row.progress * row.sectors, 0) / total : 0
}
const speed = (rows: ReadonlyArray<Row>, fraction: number, seconds: number) => (fraction * rows.reduce((sum, row) => sum + row.sectors, 0) / 75 / Math.max(seconds, 0.001)).toFixed(1)

export const positionLine = ({ t }: Speech, rows: ReadonlyArray<Row>) => {
  const at = rows.findIndex((row) => !row.done)
  return t("Track %@ of %@ · %@%", at < 0 ? rows.length : at + 1, rows.length, Math.round(fractionOf(rows) * 100))
}
/** Nothing until there is enough to go by */
export const leftLine = ({ t }: Speech, rows: ReadonlyArray<Row>, seconds: number) => {
  const fraction = fractionOf(rows)
  if (fraction < 0.02 || seconds < 3) return ""
  const left = Math.round(seconds * (1 - fraction) / fraction / 60)
  return `${left < 1 ? t("Less than a minute left") : t("About %@ min left", left)} · ${speed(rows, fraction, seconds)}×`
}
/** How long the rip took and how fast it read */
export const tookLine = ({ t }: Speech, rows: ReadonlyArray<Row>, seconds: number) => t("%@ min %@ s · %@×", Math.floor(seconds / 60), Math.floor(seconds % 60), speed(rows, 1, seconds))

export const verdictLine = ({ t }: Speech, report: RipReport): { readonly verdict: Verdict; readonly text: string } => {
  const { verdict } = verdictOf(report), total = report.tracks.length, suspicious = suspiciousTracks(report), unconfirmed = unconfirmedTracks(report)
  const text = verdict === "perfect" ? t("All %@ tracks match AccurateRip", total)
    : verdict === "verified" ? t("All %@ tracks read the same twice. AccurateRip doesn't have this pressing yet.", total)
    : [
      ...(suspicious.length ? [t("Reads didn't agree in places on tracks %@", suspicious.join(", "))] : []),
      ...(unconfirmed.length ? [t("AccurateRip knows this disc but not the audio on tracks %@", unconfirmed.join(", "))] : []),
    ].join(t("; "))
  return { verdict, text }
}
