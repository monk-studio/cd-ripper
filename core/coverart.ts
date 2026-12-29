// Front covers from the Cover Art Archive (https://musicbrainz.org/doc/Cover_Art_Archive/API)

import { get, type Host } from "./host"
import type { Release } from "./musicbrainz"

const API = "https://coverartarchive.org"
/** Largest pre-sized thumbnail; originals can be tens of megabytes */
const SIZE = 1200

export type Cover = { type: string; data: Uint8Array }

/** The release's front cover, else its release group's; null if neither has one */
export const fetchCover = (host: Host, release: Release): Cover | null => {
  for (const path of [`release/${release.id}`, ...(release.releaseGroupId ? [`release-group/${release.releaseGroupId}`] : [])]) {
    const answer = get(host, `${API}/${path}/front-${SIZE}`)
    if (answer) return { type: answer.type, data: answer.body }
  }
  return null
}
