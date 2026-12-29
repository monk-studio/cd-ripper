// Ripping a whole disc into the library, reported as it happens through events

import { discIds, discName, fetchPressings } from "./accuraterip"
import { type Cover, fetchCover } from "./coverart"
import type { Drive } from "./drive"
import { writeFlac } from "./flac"
import { type Host, messageOf, OffsetUnknown, Stopped } from "./host"
import { scanMusic, type Server } from "./jellyfin"
import { install, trackPath } from "./library"
import { discId, type Release } from "./musicbrainz"
import { DriveStore, offsetFromDatabase, type OffsetSource } from "./offsets"
import { FORMAT, rfc3339, type RipReport, type ServerScan, toJson, toText, type TrackReport, trackReport } from "./report"
import { Ripper } from "./rip"
import { type Tags, tagsFor } from "./tags"
import { folderOf, utf8 } from "./text"
import { audioTracks, type Toc } from "./toc"

export type RipRequest = {
  release: Release | null
  /** Where each audio track goes */
  dests: string[]
  tags: Tags[]
  /** The drive's read offset, set by hand; null to use the one remembered for the drive, AccurateRip's drive database, or this disc, in that order */
  offset: number | null
  /** Read every track twice */
  secure: boolean
  /** Told to rescan once the album is filed */
  server: Server | null
}

export type RipEvent =
  /** The offset the rip uses */
  | { kind: "offset"; offset: number; source: OffsetSource }
  /** Sectors read of audio track `track` (from 0) */
  | { kind: "progress"; track: number; done: number; total: number }
  | { kind: "track"; track: number; report: TrackReport }

/** Each audio track's tags, and its path in the library at `root` */
export const destinations = (root: string, template: string, release: Release | null, disc: string, tracks: number) => {
  const tags = Array.from({ length: tracks }, (_, n) => tagsFor(release, disc, n, tracks))
  return { tags, dests: tags.map((each) => `${root.replace(/\/+$/, "")}/${trackPath(template, each)}`) }
}

/** Asks the server to rescan. A failure is recorded, not thrown: the files are already in place */
const rescan = (host: Host, server: Server): ServerScan => {
  try { return { server: "Jellyfin", scanning: scanMusic(host, server) } } catch (error) { return { server: "Jellyfin", error: messageOf(error) } }
}

/** Finds the drive's offset, learning from this disc on the way. `data` is where offsets are remembered and databases cached */
const findOffset = (host: Host, data: string, model: string | null, byHand: number | null, thisDisc: number | undefined): { offset: number; source: OffsetSource } => {
  const path = `${data}/drives.json`, store = DriveStore.load(host, path)
  // Where this disc's pressing lines up with AccurateRip is evidence about the drive
  if (model && thisDisc !== undefined) store.observe(model, thisDisc)
  const find = (): { offset: number; source: OffsetSource } => {
    if (byHand !== null) return { offset: byHand, source: "manual" }
    const known = model && store.known(model)
    if (known) return known
    const listed = model ? offsetFromDatabase(host, `${data}/DriveOffsets.bin`, model) : null
    if (model && listed !== null) { store.remember(model, listed, "accurate-rip-drives"); return { offset: listed, source: "accurate-rip-drives" } }
    if (thisDisc !== undefined) return { offset: thisDisc, source: "this-disc" }
    throw new OffsetUnknown()
  }
  const found = find()
  store.save(host, path)
  return found
}

/** Rips every audio track of the disc and files it, with cover art and the rip log, into the library */
export const rip = (host: Host, data: string, drive: Drive, toc: Toc, request: RipRequest, stopped: () => boolean, tell: (event: RipEvent) => void): RipReport => {
  const { files } = host, { release, dests } = request, ids = discIds(toc)
  const check = () => { if (stopped()) throw new Stopped() }
  let pressings
  try { pressings = fetchPressings(host, ids, `${data}/accuraterip`) } catch (error) { throw new Error(`querying AccurateRip: ${messageOf(error)}`, { cause: error }) }

  const ripper = new Ripper(drive, toc)
  ripper.alwaysSecure = request.secure
  ripper.stopped = stopped
  const alignments = pressings ? ripper.detectOffsets(pressings) : []
  check()
  const { offset, source } = findOffset(host, data, drive.model, request.offset, alignments[0])
  ripper.offset = offset
  ripper.pressingOffsets = alignments.filter((each) => each !== offset)
  tell({ kind: "offset", offset, source })

  // What this rip adds to the library, to take back out if it's stopped: the files it installs, and the folders that don't exist yet
  const folders = new Set<string>(), installed: string[] = []
  for (const dest of dests) for (let folder = folderOf(dest); folder && !files.exists(folder); folder = folderOf(folder)) folders.add(folder)
  // Encode locally, then copy into the library: a network share only sees finished files
  const unfinished = new Set<string>(), staged = (name: string) => { const path = `${host.temp}/${name}`; unfinished.add(path); return path }
  try {
    check()
    let cover: Cover | null = null
    try { cover = release?.id ? fetchCover(host, release) : null } catch {} // A missing cover doesn't stop the rip
    if (cover) {
      const name = cover.type === "image/png" ? "cover.png" : "cover.jpg"
      files.write(staged(name), cover.data)
      for (const folder of new Set(dests.map(folderOf))) {
        const dest = `${folder}/${name}`, existed = files.exists(dest)
        install(host, staged(name), dest)
        if (!existed) installed.push(dest)
      }
    }

    // The log sits with the first track; paths in it start from there
    const home = folderOf(dests[0])!, tracks: TrackReport[] = []
    for (const [n, track] of audioTracks(toc).entries()) {
      check()
      const ripped = ripper.ripTrack(n, pressings, (done, total) => tell({ kind: "progress", track: n, done, total }))
      // Its reads came back as silence once stopped: don't keep it
      check()
      const sum = host.md5(new Uint8Array(ripped.samples.buffer, ripped.samples.byteOffset, ripped.samples.byteLength))
      const dest = dests[n], meta = release?.tracks[n], file = staged(`${String(track.number).padStart(2, "0")}.flac`)
      writeFlac(host, file, ripped.samples, sum, request.tags[n], cover)
      install(host, file, dest)
      installed.push(dest)
      files.remove(file)
      const report = { ...trackReport(track.number, track.start, ripped, sum), title: meta?.title ?? null, artist: meta?.artist ?? null, file: dest.startsWith(`${home}/`) ? dest.slice(home.length + 1) : dest }
      tracks.push(report)
      tell({ kind: "track", track: n, report })
    }

    const report: RipReport = {
      format: FORMAT, tool: `CDR ${host.version}`, date: "", drive: drive.model,
      read_offset: offset, offset_detected: source === "this-disc", offset_source: source, pressing_offset: ripper.pressingOffsets[0] ?? null,
      secure_mode: request.secure, artist: release?.artist ?? null, album: release?.title ?? null,
      musicbrainz_disc_id: discId(toc), musicbrainz_release_id: release?.id || null,
      accuraterip_disc_id: discName(ids), accuraterip_submissions: pressings?.length ?? null, tracks,
      // Every track is in place: have the server pick the album up, and say in the log how that went
      ...(request.server ? { library_servers: [rescan(host, request.server)] } : {}),
    }
    report.date = rfc3339(host.now())
    for (const [name, text] of [["rip.log", toText(report)], ["rip.json", toJson(report)]] as const) {
      files.write(staged(name), utf8(text))
      install(host, staged(name), `${home}/${name}`)
    }
    return report
  } catch (error) {
    if (error instanceof Stopped) {
      for (const file of installed) files.remove(file)
      // Deepest first; only folders left empty go
      for (const folder of [...folders].sort((a, b) => b.split("/").length - a.split("/").length)) files.removeFolder(folder)
    }
    throw error
  } finally {
    for (const file of unfinished) files.remove(file)
    files.removeFolder(host.temp)
  }
}
