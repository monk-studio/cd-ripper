// The interface in memory, with a disc, a drive and a rip of the test's own. The real app is in mac.test.ts
import { Effect, Layer } from "effect"
import { tmpdir } from "node:os"
import { expect, test } from "vitest"
import { Secrets, Storage } from "@monk-studio/enso/system"
import { type Driver, findNode, flatten, lint, memoryDriver, type Node, textOf, until } from "@monk-studio/enso/testing"
import { App } from "../app/app"
import { Backend, CoreFailure } from "../app/backend"
import { Language, speech } from "../app/language"
import { parseOffset } from "../app/settings"
import type { RipEvent, RipRequest } from "../core/album"
import type { Asks, Disc } from "../core/asks"
import type { Server } from "../core/jellyfin"
import type { AutoOpen } from "../core/mac"
import type { Release } from "../core/musicbrainz"
import type { RipReport, TrackReport } from "../core/report"

const RELEASE: Release = {
  id: "rel", releaseGroupId: null, title: "12 hugs (like butterflies)", artist: "羊文学", artistIds: [], date: "2023-12-06", country: "JP", label: "F.C.L.S.", catalogNumber: "KSCL-3482", barcode: null,
  discNumber: 1, discTotal: 1, exact: true,
  tracks: ["Hug.m4a", "more than words", "Addiction"].map((title, i) => ({ number: i + 1, title, artist: "羊文学", artistIds: [], trackId: `t${i}`, recordingId: `r${i}`, lengthMs: null })),
}
const TAIWAN: Release = { ...RELEASE, id: "rel-tw", country: "TW", label: "Universal", catalogNumber: "X-1" }
const TOC: Disc["toc"] = { tracks: [0, 4844, 26532].map((start, i) => ({ number: i + 1, session: 1, start, isAudio: true, preEmphasis: false })), leadout: 41625 }
/** Never made: the rip is fake */
const LIBRARY = `${tmpdir()}/cdr-app-test`

/** Rips at once, every track accurate at confidence 40, and remembers what it was asked */
class Fake {
  releases = [RELEASE]
  inserted = true; driven = true; denied = false
  /** Reading the disc fails, saying this */
  unread = ""
  /** How long reading the disc takes, in ms */
  slow = 0
  /** The rip goes on until it is stopped */
  endless = false
  /** Tracks (from 0) that match no pressing but read the same twice */
  unmatched: number[] = []
  autoOpen: AutoOpen | null = null
  ripped: RipRequest | undefined
  rescanned: unknown[] = []
  /** The library folder is there */
  mounted = true
  /** Set up, and leaving ripping to the user, which most of these tests want to do themselves */
  readonly storage = new Map([["setup", "1"], ["auto", "0"], ["library", LIBRARY]])
  settingsOpened = 0
  readonly secrets = new Map<string, string>()
  private halt = () => {}

  signedOut: unknown[] = []
  private readonly scan = ({ token }: Server) => { if (token !== "token") throw new Error("Jellyfin has signed CDR out. Sign in again in Settings."); return ["Music"] }
  private rip({ disc, request }: Asks["rip"]["with"], heard: (event: RipEvent) => void): RipReport {
    this.ripped = request
    heard({ kind: "offset", offset: 6, source: "accurate-rip-drives" })
    const tracks = disc.toc.tracks.map(({ number, start }, track): TrackReport => {
      heard({ kind: "progress", track, done: 50, total: 100 })
      const report = {
        number, title: null, artist: null, start_sector: start, length_sectors: 0, file: null, audio_md5: "", crc_v1: "", crc_v2: "", passes: 1, reread_sectors: 0, suspicious: [], c2_errors: false, slowed_down: false,
        accuraterip: this.unmatched.includes(track) ? null : { confidence: 40, version: "v2" as const, pressing_offset: null },
      }
      heard({ kind: "track", track, report })
      return report
    })
    const scan = () => { this.rescanned.push(request.server); try { return { server: "Jellyfin", scanning: this.scan(request.server!) } } catch (error) { return { server: "Jellyfin", error: (error as Error).message } } }
    return {
      format: 1, tool: "fake", date: "", drive: null, read_offset: 6, offset_detected: false, offset_source: "accurate-rip-drives", pressing_offset: null, secure_mode: request.secure, artist: null, album: null,
      musicbrainz_disc_id: "", musicbrainz_release_id: null, accuraterip_disc_id: "", accuraterip_submissions: 1, tracks, ...(request.server && { library_servers: [scan()] }),
    }
  }
  private readonly answers: { [Name in keyof Asks]: (given: Asks[Name]["with"], heard: (event: RipEvent) => void) => Asks[Name]["back"] } = {
    drive: () => (this.driven ? "HL-DT-ST BD-RE BP71N" : null),
    disc: () => {
      if (this.denied) throw new CoreFailure({ kind: "AccessDenied", message: "opening /dev/rdisk9" })
      if (this.unread) throw new Error(this.unread)
      return this.driven && this.inserted ? { device: "/dev/disk9", toc: TOC, releases: this.releases } : null
    },
    rip: (given, heard) => this.rip(given, heard),
    eject: () => { this.inserted = false; return null },
    autoOpen: () => this.autoOpen,
    signIn: ({ url, password }) => { if (password !== "secret") throw new Error("Wrong user name or password."); return { url, token: "token", user: "Duan", libraries: ["Music"] } },
    signOut: (server) => { this.signedOut.push(server); return null },
  }
  private readonly backend = Layer.succeed(Backend, {
    ask: (name, given, heard = () => {}) => {
      if (name === "rip" && this.endless) return Effect.callback((resume) => {
        heard({ kind: "progress", track: 0, done: 10, total: 100 })
        this.halt = () => resume(Effect.fail(new CoreFailure({ kind: "Stopped", message: "the rip was stopped" })))
      })
      if (name === "disc" && this.driven && this.inserted) (heard as (event: Asks["disc"]["hears"]) => void)({ kind: "reading" })
      return Effect.andThen(Effect.sleep(name === "disc" ? this.slow : 1), Effect.try({ try: () => this.answers[name](given, heard), catch: (error) => (error instanceof CoreFailure ? error : new CoreFailure({ kind: "Error", message: (error as Error).message })) }))
    },
    stop: () => this.halt(), chooseFolder: () => Effect.succeed(LIBRARY), reveal: () => {}, openDiscSettings: () => { this.settingsOpened++ }, exists: (path) => this.mounted && path === LIBRARY, home: "/Users/me",
  })
  private readonly keep = (all: Map<string, string>) => ({ load: (key: string) => all.get(key) ?? null, save: (key: string, value: string | null) => { if (value === null) all.delete(key); else all.set(key, value) } })
  start(language = "en") {
    return memoryDriver([App], Layer.mergeAll(this.backend, Layer.succeed(Storage, this.keep(this.storage)), Layer.succeed(Secrets, this.keep(this.secrets)), Layer.succeed(Language, speech(language))), { width: 860, height: 640 })
  }
}

const says = (tree: Node, text: string) => flatten(tree).some((node) => node.text?.includes(text))
const shows = (ui: Driver, text: string) => until(ui, text, (tree) => says(tree, text))
const enabled = async (ui: Driver, id: string) => findNode(await ui.tree(), id)!.enabled
/** With a library and the disc in: ready to rip */
const ready = async (change: (fake: Fake) => void = () => {}, language?: string) => {
  const fake = new Fake()
  change(fake)
  const ui = await fake.start(language)
  await until(ui, "the disc", (tree) => !!findNode(tree, "rip"))
  expect(lint(await ui.tree())).toEqual([])
  return { fake, ui }
}
const rips = async (ui: Driver, verdict = "Perfect rip") => { await ui.press("rip"); const tree = await shows(ui, verdict); expect(lint(tree)).toEqual([]) }
const settings = async (ui: Driver, tab?: string) => { await ui.command("settings"); if (tab) await ui.press(`tab-${tab}`); expect(lint(await ui.tree())).toEqual([]) }
const tag = ({ ripped }: Fake, track: number, key: string) => ripped!.tags[track].find(([name]) => name === key)?.[1][0]

test("shows the disc", async () => {
  const { ui } = await ready()
  const tree = await ui.tree()
  for (const text of ["12 hugs (like butterflies)", "more than words", `${LIBRARY}/羊文学`, "2023-12-06 · JP · F.C.L.S. · KSCL-3482 · 3 tracks", "1:04"]) expect(says(tree, text), text).toBe(true)
})

test("rips into the library and shows the verdict", async () => {
  const { ui, fake } = await ready()
  await rips(ui)
  const tree = await ui.tree()
  expect([1, 2, 3].map((n) => findNode(tree, `status-${n}`)?.text)).toEqual(Array(3).fill("Accurate (40)"))
  expect([!!findNode(tree, "reveal"), !!findNode(tree, "eject"), findNode(tree, "place")?.text]).toEqual([true, true, `Saved to ${LIBRARY}/羊文学/12 hugs (like butterflies) (2023)`])
  // Nothing set by hand, no server
  expect([fake.ripped!.offset, fake.ripped!.secure, fake.ripped!.server, fake.rescanned]).toEqual([null, false, null, []])
})

test("reading everything twice is set once and remembered", async () => {
  const { ui, fake } = await ready()
  await settings(ui, "ripping")
  await ui.press("secure")
  await ui.dismiss()
  await rips(ui)
  expect(fake.ripped!.secure).toBe(true)
  const again = await ready((next) => { for (const [key, value] of fake.storage) next.storage.set(key, value) })
  await rips(again.ui)
  expect(again.fake.ripped!.secure).toBe(true)
})

test("ejecting after a rip waits for the next disc", async () => {
  const { ui, fake } = await ready()
  await rips(ui)
  await ui.press("eject")
  await shows(ui, "Insert an audio CD")
  expect(fake.inserted).toBe(false)
  // Looks every 2 seconds, and stays put
  await new Promise((done) => setTimeout(done, 2500))
  const tree = await ui.tree()
  expect([says(tree, "12 hugs"), says(tree, "Connect a CD drive")]).toEqual([false, false])
})

test("warns while Music opens on insert, until that is fixed", async () => {
  const { ui, fake } = await ready((fake) => { fake.autoOpen = "music" })
  await shows(ui, "macOS opens the Music app when you insert a CD")
  await ui.press("auto-open-fix")
  expect(fake.settingsOpened).toBe(1)
  // CDR itself is what should open
  fake.autoOpen = "cdr"
  await until(ui, "the warning to go", (tree) => !findNode(tree, "auto-open"))
})

test("says when the system refuses access to the disc", async () => {
  const fake = new Fake()
  fake.denied = true
  const ui = await fake.start()
  expect(says(await shows(ui, "CDR isn't allowed to read discs"), "Insert an audio CD")).toBe(true)
})

test("says that it is reading a disc, and why it can't", { timeout: 20_000 }, async () => {
  const fake = new Fake()
  fake.slow = 300
  const ui = await fake.start()
  expect(says(await shows(ui, "Reading the disc…"), "Insert an audio CD")).toBe(false)
  await shows(ui, "12 hugs (like butterflies)")
  const offline = new Fake()
  offline.unread = "The Internet connection appears to be offline."
  const other = await offline.start()
  await shows(other, "CDR keeps trying. The Internet connection appears to be offline.")
  offline.unread = ""
  await until(other, "the disc", (tree) => says(tree, "12 hugs (like butterflies)"), 10_000)
})

test("recommends a drive until one is plugged in", async () => {
  const fake = new Fake()
  fake.driven = false
  const ui = await fake.start()
  expect(says(await shows(ui, "Connect a CD drive"), "Tested with CDR: LG BP71N")).toBe(true)
  fake.driven = true
  await shows(ui, "12 hugs (like butterflies)")
})

test("speaks Chinese when the system does", async () => {
  const { ui } = await ready(undefined, "zh-Hans")
  await settings(ui)
  await shows(ui, "曲库文件夹")
  await ui.dismiss()
  await rips(ui, "完美抓取")
  const tree = await ui.tree()
  expect([findNode(tree, "status-1")?.text, findNode(tree, "eject")?.text]).toEqual(["准确（40）", "弹出"])
})

test("several releases can be chosen between", async () => {
  const { ui } = await ready((fake) => { fake.releases = [RELEASE, TAIWAN] })
  const count = (tree: Node, text: string) => flatten(tree).filter((node) => node.text?.startsWith(text)).length, tw = "2023-12-06 · TW · Universal · X-1"
  expect([findNode(await ui.tree(), "releases")?.text, count(await ui.tree(), tw)]).toEqual(["Release 1 of 2", 0])
  await ui.press("releases")
  expect(count(await ui.tree(), tw)).toBe(1)
  await ui.press("release-2")
  // The picker closes and the header follows the choice
  const tree = await ui.tree()
  expect([findNode(tree, "releases")?.text, findNode(tree, "details")?.text, findNode(tree, "release-2")]).toEqual(["Release 2 of 2", `${tw} · 3 tracks`, undefined])
})

test("an unknown disc gets its tags typed in", async () => {
  const { ui, fake } = await ready((fake) => { fake.releases = [] })
  await shows(ui, "Unknown album")
  await ui.press("edit")
  expect(lint(await ui.tree())).toEqual([])
  expect(await enabled(ui, "done")).toBe(false) // album and artist come first
  for (const [id, text] of [["album-title", "Live Tape"], ["album-artist", "Someone"], ["album-year", "2024"], ["track-title-1", "Intro"]] as const) await ui.type(id, text)
  await ui.press("done")
  expect(says(await shows(ui, "Live Tape"), "Intro")).toBe(true)
  await rips(ui)
  expect(["ALBUM", "ALBUMARTIST", "ARTIST", "TITLE", "DATE"].map((key) => tag(fake, 0, key))).toEqual(["Live Tape", "Someone", "Someone", "Intro", "2024"])
  expect(tag(fake, 1, "TITLE")).toBeUndefined() // untyped titles stay empty
  expect(fake.ripped!.dests[0]).toBe(`${LIBRARY}/Someone/Live Tape (2024)/01 - Intro.flac`)
})

test("edits to a known release keep its MusicBrainz IDs", async () => {
  const { ui, fake } = await ready()
  await ui.press("edit")
  await ui.type("track-title-2", "more than words (live)")
  await ui.press("done")
  await shows(ui, "more than words (live)")
  await rips(ui)
  expect([tag(fake, 1, "TITLE"), tag(fake, 1, "MUSICBRAINZ_ALBUMID"), tag(fake, 0, "TITLE")]).toEqual(["more than words (live)", "rel", "Hug.m4a"])
})

test("the file name template shapes the library path", async () => {
  const { ui, fake } = await ready()
  await settings(ui)
  await ui.type("template", "{album}/{track} {title}")
  await shows(ui, "For example: 12 hugs (like butterflies)/01 Hug.m4a.flac")
  await ui.dismiss()
  await rips(ui)
  expect(fake.ripped!.dests[1]).toBe(`${LIBRARY}/12 hugs (like butterflies)/02 more than words.flac`)
})

test("a read offset set by hand reaches the rip, and nonsense doesn't", async () => {
  expect(["", " +6 ", "-1164", "6 samples", "30000"].map(parseOffset)).toEqual([null, 6, -1164, undefined, undefined])
  const { ui, fake } = await ready()
  await settings(ui, "ripping")
  await ui.type("offset", "six")
  await shows(ui, "Type a whole number of samples")
  await ui.press("rip")
  await shows(ui, "The read offset in Settings isn't a number of samples")
  expect([fake.ripped, fake.storage.has("offset")]).toEqual([undefined, false])
  await ui.type("offset", "+6")
  await ui.dismiss()
  await rips(ui)
  expect(fake.ripped!.offset).toBe(6)
})

test("signs in to Jellyfin, which rescans after the rip, and out again", async () => {
  const { ui, fake } = await ready(), server = { url: "http://nas.local:8096", token: "token" }
  await settings(ui, "servers")
  await ui.press("sign-in")
  await shows(ui, "Enter the server's address and your user name first")
  await ui.type("jellyfin-url", server.url)
  await ui.type("jellyfin-user", "duan")
  await ui.type("jellyfin-password", "wrong")
  await ui.press("sign-in")
  await shows(ui, "Wrong user name or password")
  await ui.type("jellyfin-password", "secret")
  await ui.press("sign-in")
  await shows(ui, "Signed in as Duan")
  // The token goes to the Keychain, the password nowhere
  const kept = [...fake.storage.values(), ...fake.secrets.values()]
  expect([fake.secrets.get("jellyfin"), [...fake.storage.values()].includes("token"), kept.includes("secret")]).toEqual(["token", false, false])
  await ui.dismiss()
  await rips(ui)
  await shows(ui, "Jellyfin is scanning Music")
  expect(fake.rescanned).toEqual([server])
  await settings(ui, "servers")
  await ui.press("sign-out")
  await until(ui, "the way back in", (tree) => !!findNode(tree, "sign-in"))
  expect([fake.signedOut, fake.secrets.size]).toEqual([[server], 0])
})

test("setup signs in before it starts", async () => {
  const fake = new Fake()
  fake.storage.delete("setup")
  const ui = await fake.start()
  await until(ui, "setup", (tree) => !!findNode(tree, "setup"))
  await ui.type("jellyfin-url", "http://nas.local:8096")
  await ui.type("jellyfin-user", "duan")
  await ui.press("start-using")
  await shows(ui, "Wrong user name or password")
  expect(fake.storage.has("setup")).toBe(false)
  await ui.type("jellyfin-password", "secret")
  await ui.press("start-using")
  await until(ui, "setup to end", (tree) => !findNode(tree, "setup"))
  expect(fake.secrets.get("jellyfin")).toBe("token")
})

test("a key without an address doesn't count as signed in while one is typed", async () => {
  const { ui, fake } = await ready((fake) => { fake.secrets.set("jellyfin", "old") })
  await settings(ui, "servers")
  await ui.type("jellyfin-url", "h")
  await ui.type("jellyfin-user", "duan")
  await ui.type("jellyfin-url", "http://nas.local:8096")
  expect(fake.storage.has("jellyfin.url")).toBe(false)
  await ui.type("jellyfin-password", "secret")
  await ui.press("sign-in")
  await shows(ui, "Signed in as Duan")
  expect([fake.storage.get("jellyfin.url"), fake.secrets.get("jellyfin")]).toEqual(["http://nas.local:8096", "token"])
})

test("says so when Jellyfin can't be told", async () => {
  const { ui } = await ready((fake) => { fake.storage.set("jellyfin.url", "http://nas.local"); fake.secrets.set("jellyfin", "old") })
  await rips(ui)
  await shows(ui, "Saved, but Jellyfin didn't rescan: Jellyfin has signed CDR out")
})

test("a rip can be stopped and started again", async () => {
  const { ui, fake } = await ready((fake) => { fake.endless = true })
  await ui.press("rip")
  expect(findNode(await until(ui, "the rip", (tree) => !!findNode(tree, "stop")), "status-1")?.text).toBe("Reading 10%")
  await ui.press("stop")
  await shows(ui, "Nothing from this rip was kept")
  fake.endless = false
  await rips(ui)
  expect(textOf(await ui.tree())).not.toContain("Nothing from this rip was kept")
})

test("a lone track AccurateRip doesn't know is flagged; a pressing it lacks is verified", async () => {
  const lone = await ready((fake) => { fake.unmatched = [1] })
  await rips(lone.ui, "Check the rip")
  const tree = await shows(lone.ui, "AccurateRip knows this disc but not the audio on tracks 2")
  expect(findNode(tree, "status-2")?.text).toBe("Not in AccurateRip")
  const all = await ready((fake) => { fake.unmatched = [0, 1, 2] })
  await rips(all.ui, "Verified")
  expect(says(await shows(all.ui, "AccurateRip doesn't have this pressing yet"), "Not in AccurateRip")).toBe(false)
})

test("is set up once, and rips the disc that is already in", async () => {
  const fake = new Fake()
  fake.storage.clear()
  fake.autoOpen = "music"
  const ui = await fake.start()
  const tree = await until(ui, "what a CD opens", (tree) => findNode(tree, "opens")?.text === "Opens Music")
  expect(lint(tree)).toEqual([])
  expect([findNode(tree, "setup")?.text, findNode(tree, "start-using")?.enabled, !!findNode(tree, "auto-open")]).toEqual(["Set up CDR once", false, false])
  await ui.press("open-disc-settings")
  fake.autoOpen = "cdr"
  await until(ui, "the change in System Settings", (tree) => findNode(tree, "opens")?.text === "Opens CDR")
  await ui.press("choose-folder")
  await until(ui, "the library", (tree) => findNode(tree, "start-using")?.enabled === true)
  expect(fake.ripped).toBeUndefined()
  await ui.press("start-using")
  await shows(ui, "Perfect rip")
  expect([fake.storage.get("setup"), fake.storage.get("library"), fake.settingsOpened]).toEqual(["1", LIBRARY, 1])
})

/** Set up, with a disc in, ripping on its own */
const alone = async (change: (fake: Fake) => void = () => {}) => {
  const fake = new Fake()
  fake.storage.delete("auto")
  change(fake)
  return { fake, ui: await fake.start() }
}

test("rips and ejects each disc that goes in", async () => {
  const { fake, ui } = await alone()
  const tree = await until(ui, "the disc to come out", (tree) => !!findNode(tree, "next"))
  expect(lint(tree)).toEqual([])
  // What came of it stays on screen
  expect([fake.inserted, findNode(tree, "verdict")?.text, !!findNode(tree, "eject"), !!findNode(tree, "reveal")]).toEqual([false, "Perfect rip", false, true])
  fake.releases = [{ ...TAIWAN, title: "Another album" }]
  fake.inserted = true
  await shows(ui, "Another album")
  await until(ui, "the next disc to come out", (tree) => !!findNode(tree, "next") && says(tree, "Another album"))
  expect([fake.ripped!.release!.id, fake.inserted]).toEqual(["rel-tw", false])
})

test("waits for the user when the album isn't certain", async () => {
  const unknown = await alone((fake) => { fake.releases = [] })
  await shows(unknown.ui, "MusicBrainz doesn't know this disc")
  const guess = await alone((fake) => { fake.releases = [{ ...RELEASE, exact: false }] })
  await shows(guess.ui, "only MusicBrainz's best guess")
  expect([unknown.fake.ripped, guess.fake.ripped]).toEqual([undefined, undefined])
  // Then ejects as always
  await guess.ui.press("rip")
  await until(guess.ui, "the disc to come out", (tree) => !!findNode(tree, "next"))
})

test("doesn't start without the library folder, or again once stopped", async () => {
  const away = await alone((fake) => { fake.mounted = false })
  await shows(away.ui, "The library folder isn't there")
  expect([away.fake.ripped, away.fake.inserted]).toEqual([undefined, true])
  const { fake, ui } = await alone((fake) => { fake.endless = true })
  await until(ui, "the rip", (tree) => !!findNode(tree, "stop"))
  await ui.press("stop")
  await shows(ui, "Nothing from this rip was kept")
  await new Promise((done) => setTimeout(done, 2500))
  expect([!!findNode(await ui.tree(), "rip"), fake.inserted]).toEqual([true, true])
})
