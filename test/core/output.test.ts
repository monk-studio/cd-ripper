// What ends up in the library: tags, paths, FLAC files, the log and its verdict
import { createHash } from "node:crypto"
import { execFileSync, spawnSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { expect, test } from "vitest"
import { discIds, discName } from "../../core/accuraterip"
import { destinations, rip, type RipRequest } from "../../core/album"
import { writeFlac } from "../../core/flac"
import { hex, sha1 } from "../../core/hash"
import { Stopped } from "../../core/host"
import { DEFAULT_TEMPLATE, install, safeName, trackPath } from "../../core/library"
import { discId, type Release } from "../../core/musicbrainz"
import { rfc3339, type RipReport, toJson, toText, trackReport, unconfirmedTracks, verdictOf } from "../../core/report"
import type { TrackRip } from "../../core/rip"
import { tag, type Tags, tagsFor } from "../../core/tags"
import { fromUtf8, utf8 } from "../../core/text"
import { SECTOR_SAMPLES } from "../../core/toc"
import { FakeDrive, noise, tocOf } from "./disc"
import { answer, testHost } from "./host"

const RELEASE: Release = {
  id: "rel", releaseGroupId: "rg", title: "鋼の錬金術師 THE BEST", artist: "Various Artists", artistIds: ["89ad4ac3-39f7-470e-963a-56509c546377"],
  date: "2012-02-29", country: "JP", label: "Aniplex", catalogNumber: "SVWC-7818", barcode: null, discNumber: 1, discTotal: 2,
  tracks: [{ number: 1, title: "メリッサ", artist: "ポルノグラフィティ", artistIds: ["porno"], trackId: "trk", recordingId: "rec", lengthMs: null }], exact: true,
}

test("hashes and text match Node's, at every padding length", () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
    const data = Uint8Array.from({ length: n }, (_, i) => i * 7)
    expect(hex(sha1(data))).toBe(createHash("sha1").update(data).digest("hex"))
  }
  const text = "aé鋼🎵\n".repeat(3000)
  expect(Buffer.from(utf8(text)).toString()).toBe(text)
  expect(fromUtf8(utf8(text))).toBe(text)
})

test("tags are named as Picard names them, and empty ones are left out", () => {
  const tags = tagsFor(RELEASE, "disc", 0, 11)
  expect(Object.fromEntries(tags.map(([key, values]) => [key, values.join(";")]))).toEqual({
    TRACKNUMBER: "1", TRACKTOTAL: "11", TOTALTRACKS: "11", MUSICBRAINZ_DISCID: "disc", ALBUM: "鋼の錬金術師 THE BEST", ALBUMARTIST: "Various Artists",
    DISCNUMBER: "1", DISCTOTAL: "2", TOTALDISCS: "2", DATE: "2012-02-29", RELEASECOUNTRY: "JP", LABEL: "Aniplex", CATALOGNUMBER: "SVWC-7818",
    MUSICBRAINZ_ALBUMID: "rel", MUSICBRAINZ_RELEASEGROUPID: "rg", MUSICBRAINZ_ALBUMARTISTID: RELEASE.artistIds[0], COMPILATION: "1",
    TITLE: "メリッサ", ARTIST: "ポルノグラフィティ", MUSICBRAINZ_TRACKID: "rec", MUSICBRAINZ_RELEASETRACKID: "trk", MUSICBRAINZ_ARTISTID: "porno",
  })
  expect(tagsFor(null, "disc", 4, 11).map(([key]) => key)).toEqual(["TRACKNUMBER", "TRACKTOTAL", "TOTALTRACKS", "MUSICBRAINZ_DISCID"])
})

const path = (values: Record<string, string>, template = DEFAULT_TEMPLATE) => trackPath(template, Object.entries(values).map(([key, value]): Tags[number] => [key, [value]]))
test("paths in the library", () => {
  expect(trackPath(DEFAULT_TEMPLATE, tagsFor(RELEASE, "disc", 0, 11))).toBe("Various Artists/鋼の錬金術師 THE BEST (2012)/1-01 - メリッサ.flac")
  expect(path({ ALBUMARTIST: "A", ALBUM: "B", TRACKNUMBER: "7", DISCNUMBER: "1", DISCTOTAL: "1", TITLE: "C" })).toBe("A/B/07 - C.flac")
  expect(path({ TRACKNUMBER: "3", MUSICBRAINZ_DISCID: "4DEXQ_x-" })).toBe("Unknown Artist/Unknown Album [4DEXQ_x-]/03 - Track 03.flac")
  // Values can't make folders or illegal names
  expect(path({ ALBUMARTIST: "AC/DC", ALBUM: "...Who: Me?", TRACKNUMBER: "1", TITLE: "Con" })).toBe("AC_DC/Who_ Me_/01 - Con.flac")
  // Dots survive the extension
  expect(path({ ALBUMARTIST: "A", ALBUM: "B", TRACKNUMBER: "1", TITLE: "Mr. Blue" })).toBe("A/B/01 - Mr. Blue.flac")
  expect(path({ ARTIST: "X", TRACKNUMBER: "2", TITLE: "Y" }, "{artist}/{track}. {artist} - {title}")).toBe("X/02. X - Y.flac")
  expect([safeName("CON"), safeName("com1.flac"), safeName("Song. ")]).toEqual(["CON_", "com1.flac_", "Song"])
  expect(safeName("鋼".repeat(200))).toBe("鋼".repeat(80)) // 240 bytes, on a character's edge
})

test("filing a track is tried three times, and leaves no half file", () => {
  const host = testHost(), from = `${host.root}/src.flac`, to = `${host.root}/lib/Artist/01 - Song.flac`, { copy } = host.files
  host.files.write(from, utf8("audio"))
  let calls = 0
  host.files.copy = (a, b) => { if (++calls < 3) { writeFileSync(b, "half"); throw new Error("share went away") } copy(a, b) }
  install(host, from, to)
  expect([calls, host.slept, readFileSync(to, "utf8")]).toEqual([3, [1000, 2000], "audio"])
  calls = -10
  expect(() => install(host, from, to.replace("01", "02"))).toThrow("share went away")
  expect(readdirSync(`${host.root}/lib/Artist`)).toEqual(["01 - Song.flac"])
})

/** Decodes with the reference decoder, when this Mac has it */
const flac = spawnSync("flac", ["--version"]).status === 0
const bytesOf = (samples: Uint32Array) => new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
const sounds: Record<string, Uint32Array> = {
  "full-scale extremes and noise": Uint32Array.from({ length: 20_004 }, (_, i) => [0x80007fff, 0x7fff8000, 0xffff0001, 0][i] ?? Math.imul(i, 2654435761)),
  silence: new Uint32Array(10_000),
  "a chord": Uint32Array.from({ length: 50_000 }, (_, i) => { const l = Math.round(9000 * Math.sin(i / 20) + 5000 * Math.sin(i / 7.3)), r = Math.round(9000 * Math.sin(i / 20) - 4000 * Math.sin(i / 31)); return (l & 0xffff) | (r << 16) }),
  "a full-scale square wave, sides opposed": Uint32Array.from({ length: 9_000 }, (_, i) => (i % 100 < 50 ? 0x80007fff : 0x7fff8000)),
  "one sample after the last block": Uint32Array.from({ length: 4609 }, (_, i) => i * 3),
  "a lone click": Uint32Array.from({ length: 8192 }, (_, i) => (i === 5000 ? 0x7fff8000 : 0)),
}
test.skipIf(!flac).each(Object.entries(sounds))("the reference decoder gives back %s", (_, samples) => {
  const host = testHost(), file = `${host.root}/t.flac`
  writeFlac(host, file, samples, host.md5(bytesOf(samples)), [["TITLE", ["メリッサ"]]], null)
  execFileSync("flac", ["-t", "-s", "--warnings-as-errors", file]) // checks frames, CRCs and the MD5
  expect(Buffer.compare(execFileSync("flac", ["-d", "-c", "-s", "--force-raw-format", "--endian=little", "--sign=signed", file]), bytesOf(samples))).toBe(0)
})

test("a FLAC file's metadata: stream info, tags in order, cover, padding; the same every time", () => {
  const host = testHost(), samples = sounds["a chord"], cover = { type: "image/jpeg", data: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) }, tags: Tags = [["TITLE", ["メリッサ"]], ["MUSICBRAINZ_ARTISTID", ["a", "b"]], ["ALBUM", ["x"]]]
  for (const name of ["a", "b"]) writeFlac(host, `${host.root}/${name}`, samples, host.md5(bytesOf(samples)), tags, cover)
  const data = readFileSync(`${host.root}/a`)
  expect(data.equals(readFileSync(`${host.root}/b`))).toBe(true)
  const blocks: { type: number; body: Buffer }[] = []
  for (let at = 4, last = false; !last;) { last = data[at] > 127; const size = data.readUIntBE(at + 1, 3); blocks.push({ type: data[at] & 127, body: data.subarray(at + 4, at + 4 + size) }); at += 4 + size }
  expect(blocks.map(({ type }) => type)).toEqual([0, 4, 6, 1])
  const [info, comments, picture] = blocks.map(({ body }) => body)
  expect([info.readUInt16BE(0), info.readUInt16BE(2), info.subarray(18).toString("hex")]).toEqual([4608, 4608, hex(host.md5(bytesOf(samples)))])
  expect(comments.toString()).toMatch(/TITLE=メリッサ.*MUSICBRAINZ_ARTISTID=a.*MUSICBRAINZ_ARTISTID=b.*ALBUM=x/s)
  expect(picture.subarray(-4)).toEqual(Buffer.from(cover.data))
})

const track = (accurate: TrackRip["accurate"], suspicious: number[] = []): TrackRip => ({
  samples: new Uint32Array(75 * SECTOR_SAMPLES), checksums: { v1: 0xab, v2: 0xcd }, accurate, pressingOffset: null, passes: accurate ? 1 : 2, rereadSectors: suspicious.length, suspicious, c2: false, slowedDown: false,
})
const known = track({ confidence: 40, version: "v2" }), unknown = track(null)
const report = (...rips: TrackRip[]): RipReport => ({
  format: 1, tool: "CDR test", date: rfc3339(0), drive: "DRIVE", read_offset: 6, offset_detected: true, offset_source: "this-disc", pressing_offset: null, secure_mode: false,
  artist: "羊文学", album: "12 hugs", musicbrainz_disc_id: "disc", musicbrainz_release_id: null, accuraterip_disc_id: "001-x", accuraterip_submissions: 2,
  tracks: rips.map((each, i) => trackReport(i + 1, i * 75, each, new Uint8Array(16))),
})

test("verdicts", () => {
  expect(verdictOf(report(known, known))).toEqual({ verdict: "perfect", text: "Perfect: all 2 tracks match AccurateRip" })
  // A pressing AccurateRip doesn't have: no track matches, all read the same twice
  expect(verdictOf(report(unknown, unknown))).toEqual({ verdict: "verified", text: "Verified: all 2 tracks read the same twice" })
  // The disc's pressing is in AccurateRip, but track 2 matches none of it
  const lone = report(known, unknown)
  expect(verdictOf(lone)).toEqual({ verdict: "check", text: "Check track 2: AccurateRip knows this disc but not this audio" })
  expect(unconfirmedTracks(lone)).toEqual([2])
  expect(toText(lone)).toContain("CHECK, other tracks match AccurateRip")
  expect(verdictOf(report(known, unknown, track(null, [588 * 75]))).text).toBe("Check track 3: reads didn't agree in places; track 2: AccurateRip knows this disc but not this audio")
  const check = report(track(null, [588 * 75 * 113]), unknown)
  expect([verdictOf(check).verdict, check.tracks[0].suspicious]).toEqual(["check", [" 1:53.00"]])
  expect(toText(check)).toContain("Track 1 suspicious at  1:53.00")
})

test("the log says what the library server did, and rip.json leaves it out when there is none", () => {
  expect(toJson(report())).not.toContain("library_servers")
  const text = (scan: NonNullable<RipReport["library_servers"]>[number]) => toText({ ...report(), library_servers: [scan] })
  expect(text({ server: "Jellyfin", scanning: ["Music"] })).toContain("Library:       Jellyfin: scanning Music")
  expect(text({ server: "Jellyfin", error: "connection refused" })).toContain("Library:       Jellyfin: not rescanned (connection refused)")
  expect(rfc3339(1_794_320_474)).toBe("2026-11-10T14:21:14Z")
})

const TOC = tocOf([0, 300, 600], 900)
const setUp = (over: Partial<RipRequest> = {}) => {
  const host = testHost((url) => (url.includes("coverartarchive") ? answer(Uint8Array.of(1, 2, 3), 200, "image/jpeg") : answer("", 404))), library = `${host.root}/library`
  host.files.makeFolder(library)
  const release = over.release ?? null, { tags, dests } = destinations(library, DEFAULT_TEMPLATE, release, discId(TOC), 3)
  const request: RipRequest = { release, dests, tags, offset: 0, secure: false, server: null, ...over }
  return { host, library, request, data: `${host.root}/data`, drive: new FakeDrive(noise(900), TOC) }
}

test("a rip files tracks, cover and log, and cleans up after itself", () => {
  const { host, library, request, data, drive } = setUp({ release: RELEASE }), done = rip(host, data, drive, TOC, request, () => false, () => {})
  const album = `${library}/Various Artists/鋼の錬金術師 THE BEST (2012)`
  expect(readdirSync(album).sort()).toEqual(["1-01 - メリッサ.flac", "1-02 - Track 02.flac", "1-03 - Track 03.flac", "cover.jpg", "rip.json", "rip.log"])
  expect(JSON.parse(readFileSync(`${album}/rip.json`, "utf8"))).toEqual(done)
  expect(done.tracks[0]).toMatchObject({ title: "メリッサ", file: "1-01 - メリッサ.flac", passes: 2 })
  expect(host.files.exists(host.temp)).toBe(false)
  expect(readdirSync(`${data}/accuraterip`)).toEqual([`dBAR-${discName(discIds(TOC))}.missing`])
})

test("a stopped rip leaves nothing in the library", () => {
  const { host, library, request, data, drive } = setUp({ release: RELEASE })
  let stop = false, filed = false
  expect(() => rip(host, data, drive, TOC, request, () => stop, (event) => { if (event.kind === "track") { filed = host.files.exists(request.dests[0]); stop = true } })).toThrow(Stopped)
  expect(filed).toBe(true) // the first track was in the library before the stop
  expect(readdirSync(library)).toEqual([]) // the folders it made are gone too
  expect(host.files.exists(host.temp)).toBe(false)
})

test("without any offset, the rip asks for one", () => {
  const { host, request, data, drive } = setUp({ offset: null })
  expect(() => rip(host, data, drive, TOC, request, () => false, () => {})).toThrow("set it by hand")
})

test("a tag's first value", () => { expect([tag([["A", ["1", "2"]]], "A"), tag([], "A")]).toEqual(["1", ""]) })
