// AccurateRip, drive offsets, MusicBrainz and Jellyfin: what is asked, what comes back, and what is remembered
import { expect, test } from "vitest"
import { checksums, detectOffsets, discIds, discName, discUrl, type Entry, fetchPressings, parseResponse, sectorChecksum } from "../../core/accuraterip"
import type { Response } from "../../core/host"
import { scanMusic, signIn } from "../../core/jellyfin"
import { discId, discToc, lookup, releasesOf } from "../../core/musicbrainz"
import { DriveStore, lookupDrive } from "../../core/offsets"
import { parseToc, SECTOR_SAMPLES, SESSION_GAP_SECTORS, type Toc } from "../../core/toc"
import { tocOf } from "./disc"
import { answer, offline, older, testHost } from "./host"

const enhanced: Toc = { tracks: [...tocOf([0, 10000], 0).tracks, { number: 3, session: 2, start: 40000, isAudio: false, preEmphasis: false }], leadout: 60000 }
/** The disc ripped for CDR-1, which MusicBrainz knows */
const CDR1 = tocOf([0, 20640, 39837, 56938, 78633, 96783, 117095, 134180, 153349, 173212, 194737], 215393)

test("the TOC: tracks, lead-out, and where the audio of an enhanced CD ends", () => {
  const descriptor = (session: number, control: number, point: number, ...msf: [number, number, number]) => [session, 0x10 | control, 0, point, 0, 0, 0, 0, ...msf]
  const toc = (...all: number[][]) => parseToc(Uint8Array.from([0, 2 + all.length * 11, 1, 1, ...all.flat()]))
  expect(toc(descriptor(1, 0, 0xa0, 1, 0, 0), descriptor(1, 0, 0xa1, 2, 0, 0), descriptor(1, 0, 0xa2, 10, 0, 0), descriptor(1, 0, 1, 0, 2, 0), descriptor(1, 0, 2, 4, 0, 0)))
    .toEqual(tocOf([0, 4 * 60 * 75 - 150], 10 * 60 * 75 - 150))
  const mixed = toc(descriptor(1, 0, 0xa2, 30, 0, 0), descriptor(1, 0, 1, 0, 2, 0), descriptor(2, 4, 0xa2, 40, 0, 0), descriptor(2, 4, 2, 33, 0, 0))
  expect(mixed.tracks[1].isAudio).toBe(false)
  expect(discToc(mixed).leadout).toBe(33 * 60 * 75 - 150 - SESSION_GAP_SECTORS + 150)
  expect(() => parseToc(new Uint8Array(3))).toThrow("too short")
})

test("AccurateRip disc IDs follow their definition", () => {
  const ids = discIds(tocOf([0, 15000], 30000))
  // Digit sums of 2 and 202: 2 + 4; length 400 s; 2 tracks
  expect(ids).toEqual({ audioTracks: 2, id1: 45000, id2: 1 + 15000 * 2 + 30000 * 3, cddb: (6 << 24) | (400 << 8) | 2 })
  expect(discUrl(ids)).toMatch(/8\/c\/f\/dBAR-002-0000afc8-0001d4c1-06019002\.bin$/)
})

const response = Uint8Array.from([2, ...Array(12).fill(0), 5, 0x11, 0x11, 0x11, 0x11, 0xaa, 0xaa, 0xaa, 0xaa, 7, 0x22, 0x22, 0x22, 0x22, 0, 0, 0, 0])
test("AccurateRip's answer is one entry per track", () => {
  expect(parseResponse(response)).toEqual([[{ confidence: 5, crc: 0x11111111, offsetCrc: 0xaaaaaaaa }, { confidence: 7, crc: 0x22222222, offsetCrc: 0 }]])
  expect(() => parseResponse(response.subarray(0, 20))).toThrow("truncated")
})

test("checksums skip the edges of the disc, and v2 folds in the high bits", () => {
  const track = new Uint32Array(10 * SECTOR_SAMPLES).fill(1), n = track.length, middle = checksums(track, false, false), skipped = 5 * SECTOR_SAMPLES - 1
  expect(middle.v1).toBe(n * (n + 1) / 2)
  expect(checksums(track, true, false).v1).toBe(middle.v1 - skipped * (skipped + 1) / 2)
  // 0xffffffff × 2 = 0x1_ffff_fffe, folded to 0xfffffffe + 1
  expect(checksums(Uint32Array.of(0xffffffff, 0xffffffff), false, false).v2).toBe(0xfffffffe)
  // Against whole-number arithmetic, over products of up to 56 bits
  const wild = Uint32Array.from({ length: 300_000 }, (_, i) => Math.imul(i + 1, 2654435761))
  let v2 = 0n
  wild.forEach((s, i) => { const p = BigInt(s) * BigInt(i + 1); v2 += (p & 0xffffffffn) + (p >> 32n) })
  expect(checksums(wild, false, false).v2).toBe(Number(v2 & 0xffffffffn))
})

const stream = Uint32Array.from({ length: 500 * SECTOR_SAMPLES }, (_, i) => Math.imul(i, 2654435761)), AT = 450 * SECTOR_SAMPLES
const pressing = (offsetCrc: number, confidence: number): Entry => ({ confidence, crc: 0, offsetCrc })
test("offsets come with the pressing most submissions agree on first", () => {
  expect(detectOffsets(stream, AT, [pressing(sectorChecksum(stream, AT - 36), 4), pressing(sectorChecksum(stream, AT + 6), 96)])).toEqual([6, -36])
})
test("a flat sector tells no offset", () => {
  const flat = new Uint32Array(500 * SECTOR_SAMPLES).fill(0x00010001)
  expect(detectOffsets(flat, AT, [pressing(sectorChecksum(flat, 0), 10)])).toEqual([])
})

test("AccurateRip is asked again after 30 days, or 7 when the disc was missing; an old entry stands in when it can't be reached", () => {
  let web: () => Response = () => answer(response)
  const host = testHost(() => web()), ids = discIds(CDR1), cache = `${host.root}/accuraterip`, found = `${cache}/dBAR-${discName(ids)}.bin`, missing = `${cache}/dBAR-${discName(ids)}.missing`
  const ask = () => { const before = host.asked.length, result = fetchPressings(host, ids, cache); return { entries: result?.length ?? null, asked: host.asked.length > before } }
  expect(ask()).toEqual({ entries: 1, asked: true })
  older(found, 29)
  expect(ask()).toEqual({ entries: 1, asked: false })
  older(found, 31)
  expect(ask()).toEqual({ entries: 1, asked: true })
  older(found, 90)
  web = offline
  expect(ask()).toEqual({ entries: 1, asked: true })
  host.files.remove(found)
  expect(ask).toThrow("no network")
  web = () => answer("", 404)
  expect(ask()).toEqual({ entries: null, asked: true })
  older(missing, 6)
  expect(ask()).toEqual({ entries: null, asked: false })
  older(missing, 8)
  web = () => answer(response)
  expect(ask()).toEqual({ entries: 1, asked: true })
  expect(host.files.exists(missing)).toBe(false)
})

test("AccurateRip's drive list is matched the way macOS names drives, best-attested entry first", () => {
  const record = (name: string, offset: number, submissions: number) => { const r = Buffer.alloc(69); r.writeInt16LE(offset); r.write(name, 2, "latin1"); r[35] = submissions; return r }
  const data = new Uint8Array(Buffer.concat([record("HL-DT-ST - BD-RE BP71N", 6, 84), record("HL       - BP55EB40", -103, 3), record("HL-DT-ST - BD-RE BP71N", 7, 2)]))
  expect([lookupDrive(data, "HL-DT-ST BD-RE BP71N"), lookupDrive(data, "HL BP55EB40"), lookupDrive(data, "Some Other Drive")]).toEqual([6, -103, null])
})

test("a drive's offset is learned once three discs agree and outnumber the rest", () => {
  const store = new DriveStore()
  for (const offset of [-36, 6, 6]) store.observe("D", offset)
  expect(store.known("D")).toBeNull()
  store.observe("D", 6)
  expect(store.known("D")).toEqual({ offset: 6, source: "learned" })
  store.observe("D", -36)
  store.observe("D", -36)
  expect(store.known("D")).toEqual({ offset: 6, source: "learned" }) // no majority: keep what we had
  // A better source is not overridden by discs
  store.remember("D", 7, "accurate-rip-drives")
  for (let i = 0; i < 5; i++) store.observe("D", -36)
  expect(store.known("D")).toEqual({ offset: 7, source: "accurate-rip-drives" })
  const host = testHost(), path = `${host.root}/drives.json`
  store.save(host, path)
  expect(DriveStore.load(host, path)).toEqual(store)
})

test("the disc ID is the one MusicBrainz knows", () => {
  // Release 47da3ce1-4e09-40c2-a06b-4cf31aa82a0c, disc 1
  expect(discId(CDR1)).toBe("4DEXQtDeHzTzUxGYjGbjYHEJ7ho-")
  expect(discToc(enhanced)).toEqual({ first: 1, last: 2, leadout: 40000 - SESSION_GAP_SECTORS + 150, offsets: [150, 10150] })
})

test("a lookup backs off while MusicBrainz is busy, and an unknown disc is no error", () => {
  let left = 2
  const busy = testHost(() => (left-- ? answer("", 503) : answer('{"releases":[]}')))
  expect(lookup(busy, CDR1)).toEqual([])
  expect(busy.slept).toEqual([2000, 4000])
  expect(busy.asked[0]).toContain("discid/4DEXQtDeHzTzUxGYjGbjYHEJ7ho-?toc=1+11+215543+150+20790+")
  expect(lookup(testHost(() => answer("", 404)), CDR1)).toEqual([])
  expect(() => lookup(testHost(() => answer("", 500)), CDR1)).toThrow("500")
})

test("a release is read from the medium with this disc, and tracks fall back to its artist", () => {
  const [release] = releasesOf({
    id: "abc",
    releases: [{
      id: "rel", title: "Best", date: "2009", country: "JP", barcode: "",
      "artist-credit": [{ name: "A", joinphrase: " & ", artist: { id: "a1" } }, { name: "B", joinphrase: "", artist: { id: "b1" } }],
      "label-info": [{ "catalog-number": "CAT-1", label: { name: "Lbl" } }], "release-group": { id: "rg" },
      media: [{ position: 1, discs: [{ id: "other" }], tracks: [] }, { position: 2, discs: [{ id: "abc" }], tracks: [
        { id: "t1", position: 1, title: "One", length: 1000, recording: { id: "r1" } },
        { id: "t2", position: 2, title: "Two", length: null, "artist-credit": [{ name: "C", artist: { id: "c1" } }], recording: { id: "r2" } },
      ] }],
    }],
  }, "abc", 2)
  expect(release).toMatchObject({ exact: true, discNumber: 2, discTotal: 2, artist: "A & B", barcode: null, catalogNumber: "CAT-1", label: "Lbl" })
  expect(release.tracks.map((track) => [track.artist, track.artistIds])).toEqual([["A & B", ["a1", "b1"]], ["C", ["c1"]]])
})

const FOLDERS = JSON.stringify([{ Name: "Films", CollectionType: "movies", ItemId: "1" }, { Name: "Music", CollectionType: "music", ItemId: "2" }, { Name: "Mixed", ItemId: "3" }])

test("Jellyfin: only music libraries are scanned", () => {
  const host = testHost((_, method) => (method === "GET" ? answer(FOLDERS) : answer("", 204))), server = { url: "http://nas:8096/", token: "k" }
  expect(scanMusic(host, server)).toEqual(["Music"])
  expect(host.asked[0]).toBe("GET http://nas:8096/Library/VirtualFolders")
  expect(host.asked[1]).toMatch(/^POST http:\/\/nas:8096\/Items\/2\/Refresh\?Recursive=true/)
  expect(host.asked.length).toBe(2)
  expect(() => scanMusic(testHost(() => answer("", 401)), server)).toThrow("signed CDR out")
  expect(() => scanMusic(testHost(() => answer("[]")), server)).toThrow("no music library")
})

test("Jellyfin: signs in with a password, and leaves no token behind for an account that can't scan", () => {
  const account = { url: " nas:8096/ ", user: "duan ", password: 'p"w ' }, token = JSON.stringify({ AccessToken: "t", User: { Name: "Duan" } })
  const web = (folders: () => ReturnType<typeof answer>) => testHost((url) => (url.endsWith("ByName") ? answer(token) : url.endsWith("Logout") ? answer("", 204) : folders()))
  const host = web(() => answer(FOLDERS))
  expect(signIn(host, account)).toEqual({ url: "http://nas:8096", token: "t", user: "Duan", libraries: ["Music"] })
  expect(JSON.parse(host.sent[0]!)).toEqual({ Username: "duan", Pw: 'p"w ' })
  expect(host.asked).toEqual(["POST http://nas:8096/Users/AuthenticateByName", "GET http://nas:8096/Library/VirtualFolders"])
  const plain = web(() => answer("", 403))
  expect(() => signIn(plain, account)).toThrow("only lets administrators")
  expect(plain.asked.at(-1)).toBe("POST http://nas:8096/Sessions/Logout")
  expect(() => signIn(testHost(() => answer("", 401)), account)).toThrow("Wrong user name or password")
})
