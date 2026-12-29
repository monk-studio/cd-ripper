// The real app (`pnpm test:mac`), ripping a disc made of WAV files through the Swift side: files, encoder, threads. It asks
// MusicBrainz and AccurateRip about a disc they don't know
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { expect, test } from "vitest"
import { findNode, lint, type Node, until } from "@monk-studio/enso/testing"
import { appDriver } from "@monk-studio/enso/testing-native"
import { SECTOR_BYTES } from "../core/toc"
import { noise } from "./core/disc"

const app = process.env.APP
/** Where to keep pictures of the windows, if they are wanted */
const shots = process.env.SHOTS
/** A WAV file of so many CD sectors */
const wav = (sectors: number) => {
  const head = Buffer.alloc(44), data = Buffer.from(noise(sectors).buffer), size = sectors * SECTOR_BYTES
  head.write("RIFF"); head.writeUInt32LE(36 + size, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22); head.writeUInt32LE(44100, 24)
  head.writeUInt32LE(176400, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(size, 40)
  return Buffer.concat([head, data])
}

test.skipIf(!app).each(["en", "zh-Hans"])("rips a disc in the real app, in %s", { timeout: 60_000 }, async (language) => {
  const root = mkdtempSync(`${tmpdir()}/cdr-mac-`), disc = `${root}/disc`, library = `${root}/library`
  mkdirSync(disc)
  mkdirSync(library)
  mkdirSync(`${root}/store`)
  for (const n of [1, 2, 3]) writeFileSync(`${disc}/0${n}.wav`, wav(750 + n))
  for (const [key, value] of [["library", library], ["offset", "+6"]]) writeFileSync(`${root}/store/${key}`, value)
  // As much of Jellyfin as CDR uses
  const asked: string[] = []
  const jellyfin = createServer((request, response) => {
    asked.push(`${request.method} ${request.url!.split("?")[0]} ${request.headers.authorization?.includes('Token="a-key"')}`)
    response.end(request.url === "/Users/AuthenticateByName" ? JSON.stringify({ AccessToken: "a-key", User: { Name: "Duan" } }) : request.method === "GET" ? JSON.stringify([{ Name: "Films", CollectionType: "movies", ItemId: "f" }, { Name: "Music", CollectionType: "music", ItemId: "m" }]) : "")
  }).listen(0, "127.0.0.1")
  await new Promise((done) => jellyfin.once("listening", done))
  const ui = await appDriver(app!, { STORE: `${root}/store`, CDR_DATA: `${root}/data`, CDR_IMAGE: disc }, ["-AppleLanguages", `(${language})`])
  const seen = async (name: string, what: (tree: Node) => boolean, pane = false) => {
    const tree = await until(ui, name, what, 30_000)
    expect(lint(tree), name).toEqual([])
    if (shots) await ui.shot(`${shots}/${language}-${name}.png`, pane)
  }
  await seen("setup", (tree) => findNode(tree, "start-using")?.enabled === true)
  await ui.press("start-using")
  // MusicBrainz doesn't know this disc, so it waits
  await seen("ready", (tree) => findNode(tree, "rip")?.enabled === true && !!findNode(tree, "message"))
  await ui.command("settings")
  await seen("library", (tree) => !!findNode(tree, "template"), true)
  await ui.press("tab-ripping")
  await seen("ripping", (tree) => !!findNode(tree, "offset"), true)
  await ui.press("tab-servers")
  await seen("servers", (tree) => !!findNode(tree, "jellyfin-url"), true)
  await ui.type("jellyfin-url", `http://127.0.0.1:${(jellyfin.address() as AddressInfo).port}/`)
  await ui.type("jellyfin-user", "duan")
  await ui.type("jellyfin-password", "secret")
  await ui.press("sign-in")
  await seen("signed-in", (tree) => !!findNode(tree, "signed-in")?.text?.includes("Duan"), true)
  await ui.dismiss()
  await ui.press("edit")
  await ui.type("album-title", "Noise")
  await ui.type("album-artist", "Nobody")
  await seen("tags", (tree) => findNode(tree, "done")?.enabled === true)
  await ui.press("done")
  await ui.press("rip")
  await seen("done", (tree) => !!findNode(tree, "verdict") && !!findNode(tree, "next"))
  expect(ui.logs).toEqual([])
  expect(findNode(await ui.tree(), "place")?.text).toContain("Jellyfin")
  await ui.quit()
  jellyfin.close()
  expect(asked).toEqual(["POST /Users/AuthenticateByName false", "GET /Library/VirtualFolders true", "GET /Library/VirtualFolders true", "POST /Items/m/Refresh true"])

  const folder = `${library}/Nobody/Noise`, files = readdirSync(folder).sort(), flacs = files.filter((file) => file.endsWith(".flac"))
  expect([flacs.length, files.includes("rip.log"), files.includes("rip.json")]).toEqual([3, true, true])
  if (existsSync("/opt/homebrew/bin/flac")) execFileSync("/opt/homebrew/bin/flac", ["-t", "-s", "--warnings-as-errors", ...flacs.map((file) => `${folder}/${file}`)])
})
