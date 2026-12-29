// Tells a Jellyfin server to pick up newly filed albums.
//
// Only music libraries are rescanned, the same as "Scan library" on each of them in the web UI: rescanning every library
// would also crawl films and shows. The API key is created under Dashboard → API Keys.

import type { Host } from "./host"
import { parse } from "./text"

export type Server = { url: string; apiKey: string }

const base = (server: Server) => server.url.trim().replace(/\/+$/, "")
const auth = (host: Host, server: Server) => ({ Authorization: `MediaBrowser Client="CDR", Version="${host.version}", Token="${server.apiKey}"` })

type Folder = { Name: string; CollectionType?: string | null; ItemId: string }

/** The server's music libraries. Fails when it can't be reached, rejects the key, or has no music library */
const music = (host: Host, server: Server) => {
  const url = `${base(server)}/Library/VirtualFolders`, answer = host.http("GET", url, auth(host, server))
  if (answer.status === 401) throw new Error("Jellyfin rejected the API key (Dashboard → API Keys)")
  if (answer.status !== 200) throw new Error(`${url}: status code ${answer.status}`)
  const found = (parse(answer.body) as Folder[]).filter((folder) => folder.CollectionType === "music")
  if (!found.length) throw new Error("the Jellyfin server has no music library")
  return found
}

/** The names of the music libraries, without scanning them: a check that the address and key work */
export const musicLibraries = (host: Host, server: Server) => music(host, server).map((folder) => folder.Name)

/** Starts a scan of every music library and returns their names. It goes on in the background on the server */
export const scanMusic = (host: Host, server: Server) => music(host, server).map((folder) => {
  const url = `${base(server)}/Items/${folder.ItemId}/Refresh?Recursive=true&MetadataRefreshMode=Default&ImageRefreshMode=Default`
  const { status } = host.http("POST", url, auth(host, server))
  if (status < 200 || status > 299) throw new Error(`${url}: status code ${status}`)
  return folder.Name
})
