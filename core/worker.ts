// Where the core starts: a JavaScript context of its own on a background thread (native/Core.swift), so nothing here ever
// holds up the interface. The interface asks through `handle`

import { type RipEvent, rip } from "./album"
import type { Asks } from "./asks"
import { AccessDenied, type Files, type Host } from "./host"
import { openImage } from "./image"
import { signIn, signOut } from "./jellyfin"
import { autoOpenIn, deviceIn, driveIn, type Machine, openMacDrive } from "./mac"
import { lookup } from "./musicbrainz"

/** What Swift offers here, besides the drive. Bytes come in as ArrayBuffers */
type Native = Machine & Omit<Files, "read"> & Pick<Host, "version" | "temp" | "sleep" | "encode"> & {
  /** Where offsets are remembered and databases cached */
  data: string
  /** A folder of WAV files to use as the disc. Only in test builds */
  image: string | null
  read(path: string): ArrayBuffer | null
  /** An empty body is none */
  http(method: string, url: string, headers: Record<string, string>, body: string): { status: number; type: string; body: ArrayBuffer }
  md5(data: Uint8Array): ArrayBuffer
  stopped: () => boolean
  tell(event: string): void
}
declare const __core: Native

/** A disc made of files stays away once ejected */
let imageOut = false

const handle = (name: keyof Asks, given: string) => {
  const native = __core
  const files: Files = {
    exists: native.exists, age: native.age, write: native.write, overwrite: native.overwrite, copy: native.copy, rename: native.rename,
    makeFolder: native.makeFolder, remove: native.remove, removeFolder: native.removeFolder,
    read: (path) => { const data = native.read(path); return data && new Uint8Array(data) },
  }
  const host: Host = {
    version: native.version, temp: native.temp, sleep: native.sleep, files, now: () => Date.now() / 1000,
    http: (method, url, headers, sent = "") => { const { status, type, body } = native.http(method, url, headers, sent); return { status, type, body: new Uint8Array(body) } },
    encode: native.encode, md5: (data) => new Uint8Array(native.md5(data)),
  }
  const quietly = (command: string, args: string[]) => { try { return native.run(command, args) } catch { return "" } }
  const open = (device: string) => {
    if (native.image) return openImage(files, native.image)
    try { return openMacDrive(native, device) } catch (error) {
      const code = (error as { errno?: number }).errno
      throw code === 1 || code === 13 ? new AccessDenied((error as Error).message, { cause: error }) : error // EPERM, EACCES
    }
  }
  const work: { [Name in keyof Asks]: (given: Asks[Name]["with"]) => Asks[Name]["back"] } = {
    drive: () => (native.image ? "Image" : driveIn(quietly("/usr/bin/drutil", ["list"]))),
    disc() {
      if (imageOut) return null
      const device = native.image ?? deviceIn(quietly("/usr/bin/drutil", ["status"]))
      if (!device) return null
      native.tell(JSON.stringify({ kind: "reading" } satisfies Asks["disc"]["hears"]))
      try { const toc = open(device).toc(); return { device, toc, releases: lookup(host, toc) } } finally { native.closeDrive() }
    },
    rip({ disc, request }) {
      let told = 0
      const tell = (event: RipEvent) => {
        // The interface needs to hear how far a track is a few times a second, not for every read
        if (event.kind === "progress" && event.done < event.total) { const now = Date.now(); if (now - told < 100) return; told = now }
        native.tell(JSON.stringify(event))
      }
      try { return rip(host, native.data, open(disc.device), disc.toc, request, native.stopped, tell) } finally { native.closeDrive() }
    },
    // The disc's own device, so the right drive opens when there are several
    eject: (device) => { if (native.image) imageOut = true; else native.run("/usr/sbin/diskutil", ["eject", device]); return null },
    autoOpen: () => (native.image ? null : autoOpenIn(quietly("/usr/bin/defaults", ["read", "com.apple.digihub", "com.apple.digihub.cd.music.appeared"]))),
    signIn: (account) => signIn(host, account),
    signOut: (server) => { signOut(host, server); return null },
  }
  return JSON.stringify((work[name] as (given: unknown) => unknown)(JSON.parse(given)) ?? null)
}
Object.assign(globalThis, { handle })
