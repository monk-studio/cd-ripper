// MusicBrainz disc IDs and release lookup.
// See https://musicbrainz.org/doc/Disc_ID_Calculation and https://musicbrainz.org/doc/MusicBrainz_API.
// The API asks for a descriptive User-Agent and at most one request per second; a rip needs one.

import { sha1 } from "./hash"
import { type Host, userAgent } from "./host"
import { parse, utf8 } from "./text"
import { audioEnd, audioTracks, type Toc } from "./toc"

const API = "https://musicbrainz.org/ws/2"
/** Sector addresses in disc IDs count the 2 s (150 sector) lead-in */
const LEAD_IN = 150
/** MusicBrainz answers 503 when a client exceeds its rate limit or the service is busy; it asks clients to back off and try again */
const ATTEMPTS = 4

/** The audio session of a disc as MusicBrainz sees it: audio tracks only, ending before the data session of an enhanced CD. Addresses include the lead-in */
export type DiscToc = { first: number; last: number; leadout: number; offsets: number[] }

export const discToc = (toc: Toc): DiscToc => {
  const audio = audioTracks(toc)
  if (!audio.length) throw new Error("the disc has no audio tracks")
  return { first: audio[0].number, last: audio.at(-1)!.number, leadout: audioEnd(toc) + LEAD_IN, offsets: audio.map((track) => track.start + LEAD_IN) }
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._"

/** The 28-character MusicBrainz disc ID */
export const discId = (toc: Toc): string => {
  const { first, last, leadout, offsets } = discToc(toc), hex = (n: number, digits: number) => n.toString(16).toUpperCase().padStart(digits, "0")
  const hash = sha1(utf8(hex(first, 2) + hex(last, 2) + hex(leadout, 8) + Array.from({ length: 99 }, (_, i) => hex(offsets[i] ?? 0, 8)).join("")))
  let out = ""
  for (let i = 0; i < 20; i += 3) {
    const bits = (hash[i] << 16) | ((hash[i + 1] ?? 0) << 8) | (hash[i + 2] ?? 0)
    for (let j = 0; j < 4; j++) out += i * 8 + j * 6 < 160 ? ALPHABET[(bits >> (18 - 6 * j)) & 63] : "-"
  }
  return out
}

export type TrackMeta = { number: number; title: string; artist: string; artistIds: string[]; trackId: string; recordingId: string; lengthMs: number | null }
export type Release = {
  id: string
  releaseGroupId: string | null
  title: string
  artist: string
  artistIds: string[]
  date: string | null
  country: string | null
  label: string | null
  catalogNumber: string | null
  barcode: string | null
  /** Position of this disc in the release, and the release's disc count */
  discNumber: number
  discTotal: number
  tracks: TrackMeta[]
  /** True when MusicBrainz knows this exact disc ID; false for a match on the TOC */
  exact: boolean
}

/** The part of the MusicBrainz JSON we read */
type Credit = { name: string; joinphrase?: string; artist: { id: string } }
export type DiscResponse = {
  id?: string
  releases?: {
    id: string; title: string; date?: string | null; country?: string | null; barcode?: string | null
    "artist-credit"?: Credit[]
    "label-info"?: { "catalog-number"?: string | null; label?: { name: string } | null }[]
    "release-group"?: { id: string } | null
    media?: { position: number; discs?: { id: string }[]; tracks?: { id: string; position: number; title: string; length?: number | null; "artist-credit"?: Credit[]; recording: { id: string } }[] }[]
  }[]
}

export const releasesOf = (body: DiscResponse, id: string, trackCount: number): Release[] =>
  (body.releases ?? []).flatMap((r) => {
    const media = r.media ?? []
    // The medium carrying this disc ID, or for a match on the TOC the first one with as many tracks
    const medium = media.find((m) => m.discs?.some((disc) => disc.id === id)) ?? media.find((m) => (m.tracks?.length ?? 0) === trackCount)
    if (!medium) return []
    const credit = (credits: Credit[]) => ({ artist: credits.map((c) => c.name + (c.joinphrase ?? "")).join(""), artistIds: credits.map((c) => c.artist.id) })
    const whole = credit(r["artist-credit"] ?? []), label = r["label-info"]?.[0]
    return [{
      id: r.id, releaseGroupId: r["release-group"]?.id ?? null, title: r.title, ...whole,
      date: r.date || null, country: r.country ?? null, label: label?.label?.name ?? null, catalogNumber: label?.["catalog-number"] ?? null, barcode: r.barcode || null,
      discNumber: medium.position, discTotal: media.length,
      tracks: (medium.tracks ?? []).map((t) => ({
        number: t.position, title: t.title, ...(t["artist-credit"]?.length ? credit(t["artist-credit"]) : whole),
        trackId: t.id, recordingId: t.recording.id, lengthMs: t.length ?? null,
      })),
      exact: body.id === id,
    }]
  })

/** Looks a disc up by ID, falling back to a fuzzy match on its TOC. In MusicBrainz's order; empty when nothing matched */
export const lookup = (host: Host, toc: Toc): Release[] => {
  const id = discId(toc), { first, last, leadout, offsets } = discToc(toc)
  const url = `${API}/discid/${id}?toc=${[first, last, leadout, ...offsets].join("+")}&inc=artist-credits+recordings+labels+release-groups&fmt=json`
  for (let attempt = 1; ; attempt++) {
    const { status, body } = host.http("GET", url, { "User-Agent": userAgent(host) })
    if (status === 200) return releasesOf(parse(body) as DiscResponse, id, offsets.length)
    if (status === 404) return []
    if (status !== 503 || attempt === ATTEMPTS) throw new Error(status === 503 ? "MusicBrainz is busy." : `MusicBrainz: status code ${status}`)
    host.sleep(2 ** attempt * 1000)
  }
}
