// Tells a Jellyfin server to pick up newly filed albums.
//
// Only music libraries are rescanned, the same as "Scan library" on each of them in the web UI: rescanning every library
// would also crawl films and shows. Jellyfin lets only administrators do that.

import type { Host } from "./host"
import { parse } from "./text"

/** `token` is what signing in gave; an API key made in the server's dashboard works too */
export type Server = { url: string; token: string }
export type Account = { url: string; user: string; password: string }
/** `user` is spelled the server's way; `libraries` are the music ones */
export type SignedIn = { url: string; token: string; user: string; libraries: string[] }

/** The address without a slash at the end. Most servers at home have no https */
const base = (typed: string) => { const url = typed.trim().replace(/\/+$/, ""); return url.includes("://") ? url : `http://${url}` }
const auth = (host: Host, more: string) => ({ Authorization: `MediaBrowser Client="CDR", Version="${host.version}", ${more}` })
const as = (host: Host, server: Server) => auth(host, `Token="${server.token}"`)

type Folder = { Name: string; CollectionType?: string | null; ItemId: string }

/** The server's music libraries. Fails when it can't be reached, no longer knows the token, or has no music library */
const music = (host: Host, server: Server) => {
  const url = `${base(server.url)}/Library/VirtualFolders`, answer = host.http("GET", url, as(host, server))
  if (answer.status === 401) throw new Error("Jellyfin has signed CDR out. Sign in again in Settings.")
  if (answer.status === 403) throw new Error("Jellyfin only lets administrators scan libraries.")
  if (answer.status !== 200) throw new Error(`${url}: status code ${answer.status}`)
  const found = (parse(answer.body) as Folder[]).filter((folder) => folder.CollectionType === "music")
  if (!found.length) throw new Error("The Jellyfin server has no music library.")
  return found
}

/** Trades the password for a token, which is all CDR keeps. Fails, leaving nothing behind, for an account that can't scan */
export const signIn = (host: Host, { url: typed, user, password }: Account): SignedIn => {
  const url = base(typed), address = `${url}/Users/AuthenticateByName`
  // Jellyfin keeps one token for each device and user, so another Mac needs an ID of its own
  const device = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("")
  const answer = host.http("POST", address, { ...auth(host, `Device="Mac", DeviceId="${device}"`), "Content-Type": "application/json" }, JSON.stringify({ Username: user.trim(), Pw: password }))
  if (answer.status === 401) throw new Error("Wrong user name or password.")
  if (answer.status !== 200) throw new Error(`${address}: status code ${answer.status}`)
  const { AccessToken: token, User } = parse(answer.body) as { AccessToken: string; User: { Name: string } }
  try { return { url, token, user: User.Name, libraries: music(host, { url, token }).map((folder) => folder.Name) } } catch (error) {
    try { signOut(host, { url, token }) } catch { /* what went wrong first matters more */ }
    throw error
  }
}

/** Ends the token. Does nothing to an API key */
export const signOut = (host: Host, server: Server) => { host.http("POST", `${base(server.url)}/Sessions/Logout`, as(host, server)) }

/** Starts a scan of every music library and returns their names. It goes on in the background on the server */
export const scanMusic = (host: Host, server: Server) => music(host, server).map((folder) => {
  const url = `${base(server.url)}/Items/${folder.ItemId}/Refresh?Recursive=true&MetadataRefreshMode=Default&ImageRefreshMode=Default`
  const { status } = host.http("POST", url, as(host, server))
  if (status < 200 || status > 299) throw new Error(`${url}: status code ${status}`)
  return folder.Name
})
