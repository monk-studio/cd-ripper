// Vorbis comment tags, named the way MusicBrainz Picard writes them so that library servers group albums correctly

import type { Release } from "./musicbrainz"

/** MusicBrainz's special "Various Artists" artist */
const VARIOUS_ARTISTS_ID = "89ad4ac3-39f7-470e-963a-56509c546377"

/** In order, some with several values */
export type Tags = [key: string, values: string[]][]

export const tag = (tags: Tags, key: string) => tags.find(([name]) => name === key)?.[1][0] ?? ""

/** Tags for audio track `index` (from 0) of `total`, with or without a release. Empty values are left out */
export const tagsFor = (release: Release | null, discId: string, index: number, total: number): Tags => {
  const list = (key: string, ...values: (string | number | null | undefined)[]): Tags => {
    const kept = values.map((value) => String(value ?? "")).filter(Boolean)
    return kept.length ? [[key, kept]] : []
  }
  const numbering = [...list("TRACKNUMBER", index + 1), ...list("TRACKTOTAL", total), ...list("TOTALTRACKS", total), ...list("MUSICBRAINZ_DISCID", discId)]
  if (!release) return numbering
  const track = release.tracks[index]
  return [
    ...numbering,
    ...list("ALBUM", release.title), ...list("ALBUMARTIST", release.artist),
    ...list("DISCNUMBER", release.discNumber), ...list("DISCTOTAL", release.discTotal), ...list("TOTALDISCS", release.discTotal),
    ...list("DATE", release.date), ...list("RELEASECOUNTRY", release.country), ...list("LABEL", release.label),
    ...list("CATALOGNUMBER", release.catalogNumber), ...list("BARCODE", release.barcode),
    ...list("MUSICBRAINZ_ALBUMID", release.id), ...list("MUSICBRAINZ_RELEASEGROUPID", release.releaseGroupId), ...list("MUSICBRAINZ_ALBUMARTISTID", ...release.artistIds),
    ...list("COMPILATION", release.artistIds.includes(VARIOUS_ARTISTS_ID) ? 1 : null),
    // Picard's naming: TRACKID is the recording, RELEASETRACKID the track on this release
    ...(track ? [
      ...list("TITLE", track.title), ...list("ARTIST", track.artist),
      ...list("MUSICBRAINZ_TRACKID", track.recordingId), ...list("MUSICBRAINZ_RELEASETRACKID", track.trackId), ...list("MUSICBRAINZ_ARTISTID", ...track.artistIds),
    ] : []),
  ]
}
