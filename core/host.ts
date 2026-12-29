// The platform boundary. Everything here blocks: the core runs on a thread of its own, away from the interface

export type Response = { status: number; type: string; body: Uint8Array }

export interface Files {
  exists: (path: string) => boolean
  /** Seconds since the file was last written; null when there is none */
  age: (path: string) => number | null
  read: (path: string) => Uint8Array | null
  /** Writes the whole file, making its folder if needed */
  write: (path: string, data: Uint8Array) => void
  /** Writes over the start of a file */
  overwrite: (path: string, data: Uint8Array) => void
  copy: (from: string, to: string) => void
  /** Replaces what is there */
  rename: (from: string, to: string) => void
  makeFolder: (path: string) => void
  /** Removes a file; nothing happens when there is none */
  remove: (path: string) => void
  /** Removes a folder only if it is empty */
  removeFolder: (path: string) => void
}

/** Samples in every frame but the last, and bytes in the smallest and largest frame */
export type Encoded = { block: number; smallest: number; largest: number }

export interface Host {
  /** The app's version, for the logs and the User-Agent */
  version: string
  files: Files
  /** A folder of this run's own for unfinished files */
  temp: string
  /** Throws when there is no answer; any status is an answer */
  http(method: "GET" | "POST", url: string, headers: Record<string, string>, body?: string): Response
  sleep(ms: number): void
  /** Seconds since 1970 */
  now(): number
  /** Adds the samples to the end of a file as FLAC frames */
  encode(path: string, samples: Uint32Array): Encoded
  md5(data: Uint8Array): Uint8Array
}

/** Sent with every request to online databases, which ask clients to identify themselves */
export const userAgent = (host: Host) => `CDR/${host.version} (+https://monk-studio.com)`

/** GET; null for 404, an error for anything else that is not a success */
export const get = (host: Host, url: string, headers: Record<string, string> = { "User-Agent": userAgent(host) }): Response | null => {
  const answer = host.http("GET", url, headers)
  if (answer.status === 404) return null
  if (answer.status < 200 || answer.status > 299) throw new Error(`${url}: status code ${answer.status}`)
  return answer
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The rip was stopped before it finished. Nothing it wrote to the library is left there */
export class Stopped extends Error { override name = "Stopped"; constructor() { super("the rip was stopped") } }
/** macOS refuses access to the disc, until the user allows CDR to use removable volumes */
export class AccessDenied extends Error { override name = "AccessDenied" }
/** Nothing says how far off the drive reads */
export class OffsetUnknown extends Error { override name = "OffsetUnknown"; constructor() { super("the drive's read offset is unknown and the disc isn't in AccurateRip; set it by hand") } }
