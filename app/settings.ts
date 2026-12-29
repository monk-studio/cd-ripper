// What the user can set, on the screen that asks for it the first time and in the settings window (⌘,): the library and its
// file names, what happens when a CD goes in, how discs are read, and the Jellyfin server to tell about new albums. Everything is saved as it changes; the API key goes to the Keychain, the rest to the app's storage
import { button, type Color, column, forker, input, password, type Read, row, scroll, signal, type Signal, spacer, text, toggle, type View, when } from "@monk-studio/enso"
import { hairline, line, pane, panel } from "@monk-studio/enso/mac"
import { Secrets, Storage } from "@monk-studio/enso/system"
import { Effect } from "effect"
import type { Server } from "../core/jellyfin"
import { DEFAULT_TEMPLATE, trackPath } from "../core/library"
import type { AutoOpen } from "../core/mac"
import { Backend } from "./backend"
import { Language, type Phrase } from "./language"
import { ACCENT, BAD, BAR, CURRENT, OK, symbol } from "./look"

/** Drives' read offsets are a few hundred samples at most; past ±3000 it is a typo. null: find it; undefined: not an offset */
export const parseOffset = (typed: string): number | null | undefined => {
  const trimmed = typed.trim()
  if (!trimmed) return null
  return /^[+-]?\d+$/.test(trimmed) && Math.abs(Number(trimmed)) <= 3000 ? Number(trimmed) : undefined
}

/** What the user set, shared by the main window and the settings window */
export const loadSettings = Effect.gen(function* () {
  const storage = yield* Storage, secrets = yield* Secrets
  /** As typed; empty is the default, and nothing is kept for it */
  const kept = (store: typeof storage, key: string, valid: (typed: string) => boolean = () => true) => {
    const value = signal(store.load(key) ?? "")
    return { value: value as Read<string>, set: (typed: string) => { value.set(typed); if (valid(typed)) store.save(key, typed.trim() || null) } }
  }
  const library = kept(storage, "library"), template = kept(storage, "template"), secure = kept(storage, "secure"), offset = kept(storage, "offset", (typed) => parseOffset(typed) !== undefined)
  const auto = kept(storage, "auto"), done = kept(storage, "setup")
  const url = kept(storage, "jellyfin.url"), key = kept(secrets, "jellyfin")
  return {
    library, template, offset, url, key,
    secure: { value: () => secure.value() === "1", set: (on: boolean) => secure.set(on ? "1" : "") },
    /** Rips a disc as soon as it goes in, and ejects it. On until turned off */
    auto: { value: () => auto.value() !== "0", set: (on: boolean) => auto.set(on ? "" : "0") },
    /** The first-time screen has been gone through */
    done: { value: () => done.value() === "1", set: () => done.set("1") },
    /** The file-name template to use */
    fileNames: () => template.value().trim() || DEFAULT_TEMPLATE,
    /** Once both its address and key are set */
    server: (): Server | null => { const server = { url: url.value().trim(), apiKey: key.value().trim() }; return server.url && server.apiKey ? server : null },
  }
})
export type Settings = Effect.Success<typeof loadSettings>

/** Where a sample track would go */
const example = (template: string) => trackPath(template, [
  ["ALBUMARTIST", ["Hitsujibungaku"]], ["ARTIST", ["Hitsujibungaku"]], ["ALBUM", ["12 hugs (like butterflies)"]], ["DATE", ["2023"]],
  ["TRACKNUMBER", ["1"]], ["TITLE", ["Hug.m4a"]], ["DISCNUMBER", ["1"]], ["DISCTOTAL", ["1"]],
])

const TABS = { library: ["Library", "folder"], ripping: ["Ripping", "opticaldisc"], servers: ["Servers", "server.rack"] } as const satisfies Record<string, readonly [Phrase, string]>
type Tab = keyof typeof TABS

const LABEL = 130, GAP = 14
/** The label on the left, then the control with a hint under it */
const setting = <R>(label: string, control: View<never, R>, hint: Read<string>, color: Read<Color> = () => "secondary") =>
  row({ gap: GAP, align: "start" },
    column({ width: LABEL, align: "end", padding: [6, 0, 0] }, text({}, label)),
    column({ grow: 1, gap: 4 }, control, text({ size: 11.5, color }, hint)))

/** A switch with its name next to it */
const switched = (id: string, label: string, { value, set }: { readonly value: Read<boolean>; readonly set: (on: boolean) => void }) =>
  row({ gap: 8, padding: [5, 0, 0] }, toggle({ id, label, value, onChange: set }), text({}, label))

const OPENS = { cdr: "Opens CDR", music: "Opens Music", other: "Opens another app", nothing: "Does nothing" } as const satisfies Record<string, Phrase>

export interface Around {
  readonly settings: Settings
  /** What the system opens when a music CD goes in */
  readonly autoOpen: Read<AutoOpen | null>
  readonly shortPath: (path: string) => string
  readonly chooseFolder: () => void
}
/** Each setting, for either screen */
const parts = ({ settings, autoOpen, shortPath, chooseFolder }: Around) => Effect.gen(function* () {
  const { t } = yield* Language, backend = yield* Backend, fork = yield* forker<never>()

  const library = () => setting(t("Library folder"),
    row({ gap: 8 },
      line({ id: "library", grow: 1, text: () => (settings.library.value() ? shortPath(settings.library.value()) : t("No library folder chosen")) }),
      button({ id: "choose-folder", onPress: chooseFolder }, t("Choose…"))),
    () => t("CDR files each album here."))
  const fileNames = () => setting(t("File names"),
    input({ id: "template", placeholder: DEFAULT_TEMPLATE, value: settings.template.value, onInput: settings.template.set }),
    () => t("Uses {albumartist}, {artist}, {album}, {year}, {disc}, {discprefix}, {track} and {title}; / makes a folder. For example: %@", example(settings.fileNames())))

  const opening = () => setting(t("Inserting a CD"),
    row({ gap: 8 },
      line({ id: "opens", grow: 1, color: () => (autoOpen() === "cdr" ? OK : "label"), text: () => t(OPENS[autoOpen() ?? "nothing"]) }),
      button({ id: "open-disc-settings", onPress: backend.openDiscSettings }, t("System Settings…"))),
    () => t(autoOpen() === "cdr" ? "You don't have to open CDR yourself." : "Choose CDR for “When you insert a music CD”, and it opens on its own."))
  const auto = () => setting(t("Ripping"), switched("auto", t("Rip and eject on its own"), settings.auto),
    () => t("CDR starts as soon as you insert a CD that MusicBrainz knows, and ejects it when it's done."))
  const reading = () => setting(t("Reading"), switched("secure", t("Read every track twice"), settings.secure),
    () => t("Slower. Each track is read twice and compared, which matters for discs AccurateRip doesn't know."))
  const bad = () => parseOffset(settings.offset.value()) === undefined
  const offset = () => setting(t("Read offset"),
    row({}, input({ id: "offset", width: 120, placeholder: t("Automatic"), value: settings.offset.value, onInput: settings.offset.set }), spacer()),
    () => (bad() ? t("Type a whole number of samples, like +6 or -1164, or leave it empty.") : t("In samples. Leave it empty and CDR finds your drive's offset from AccurateRip's list of drives or from the discs it rips.")),
    () => (bad() ? BAD : "secondary"))

  /** What checking the server found */
  const found = signal<{ readonly text: string; readonly color: Color }>({ text: "", color: "secondary" })
  const check = () => {
    const server = settings.server()
    if (!server) return found.set({ text: t("Enter the server's address and an API key first."), color: BAD })
    found.set({ text: t("Checking…"), color: "secondary" })
    fork(Effect.match(backend.ask("check", server), {
      onSuccess: (names) => found.set({ text: t("Connected · Music libraries: %@", names.join(", ")), color: OK }),
      onFailure: ({ message }) => found.set({ text: message, color: BAD }),
    }))
  }
  const changes = (set: (typed: string) => void) => (typed: string) => { set(typed); found.set({ text: "", color: "secondary" }) }
  const servers = () => column({ gap: GAP },
    setting(t("Jellyfin (optional)"),
      input({ id: "jellyfin-url", placeholder: "http://nas.local:8096", value: settings.url.value, onInput: changes(settings.url.set) }),
      () => t("The server's address. After each rip, Jellyfin scans its music libraries.")),
    setting(t("API key"),
      password({ id: "jellyfin-key", value: settings.key.value, onInput: changes(settings.key.set) }),
      () => t("Create one in Jellyfin under Dashboard › API Keys. Kept in your Keychain.")),
    row({ gap: 10 },
      column({ width: LABEL + GAP - 10 }),
      button({ id: "check", onPress: check }, t("Check Connection")),
      text({ id: "found", grow: 1, size: 12, color: () => found().color }, () => found().text)))

  return { library, fileNames, opening, auto, reading, offset, servers }
})

export const settingsWindow = (open: Signal<boolean>, around: Around) => Effect.gen(function* () {
  const { t } = yield* Language, part = yield* parts(around)
  const tab = signal<Tab>("library")

  const tabs = row({ justify: "center", gap: 4, padding: 8, background: BAR }, ...(Object.keys(TABS) as Tab[]).map((name) => {
    const [title, icon] = TABS[name], on = () => tab() === name, tint = (): Color => (on() ? ACCENT : "secondary")
    return panel({ id: `tab-${name}`, width: 76, height: 46, radius: 7, gap: 3, align: "center", justify: "center", selected: on, background: () => (on() ? CURRENT : "clear"), onPress: () => tab.set(name) },
      symbol(icon, 17, tint), line({ size: 11, color: tint, text: t(title) }))
  }))

  return yield* pane({ id: "settings", kind: "window", title: () => t(TABS[tab()][0]), width: 560, onClose: () => open.set(false) },
    tabs,
    column({ padding: [20, 28, 24] },
      when(() => tab() === "library", () => column({ gap: GAP }, part.library(), part.fileNames())),
      when(() => tab() === "ripping", () => column({ gap: GAP }, part.auto(), part.opening(), part.reading(), part.offset())),
      when(() => tab() === "servers", part.servers)))
})

/** The first time: what CDR needs to know before discs can go in one after another */
export const setupScreen = (around: Around, start: () => void) => Effect.gen(function* () {
  const { t } = yield* Language, part = yield* parts(around)
  return yield* column({ grow: 1 },
    scroll({ grow: 1 }, column({ align: "center", padding: [32, 24, 24], gap: 28 },
      column({ align: "center", gap: 8 },
        symbol("opticaldisc", 56, ACCENT),
        text({ id: "setup", size: 24, weight: "bold", centered: true }, t("Set up CDR once")),
        text({ size: 14, color: "secondary", centered: true }, t("After that, just insert a CD. CDR rips it into your library and ejects it."))),
      column({ width: 560, gap: 20 }, part.library(), part.opening(), part.servers()))),
    hairline({}),
    row({ height: 60, padding: [0, 24], gap: 12, background: BAR },
      text({ grow: 1, size: 12, color: "secondary" }, t("You can change all of this in Settings.")),
      button({ id: "start-using", kind: "primary", large: true, enabled: () => !!around.settings.library.value(), onPress: start }, t("Start"))))
})
