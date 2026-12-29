// CDR's window: set up once, then insert a CD and it is ripped into the library and ejected. The work happens in the core (core/worker.ts),
// on a thread of its own, and is reported back through the Backend
import { button, type Color, column, each, forker, input, type Read, row, scroll, signal, text, when } from "@monk-studio/enso"
import { chrome, hairline, image, line, panel, progress } from "@monk-studio/enso/mac"
import { Effect } from "effect"
import { destinations, type RipEvent } from "../core/album"
import type { Disc } from "../core/asks"
import type { AutoOpen } from "../core/mac"
import { discId, type Release } from "../core/musicbrainz"
import { unconfirmedTracks, type Verdict } from "../core/report"
import { folderOf } from "../core/text"
import { audioTracks } from "../core/toc"
import { Backend } from "./backend"
import { blankRelease, details, fractionOf, leftLine, offsetLine, positionLine, type Row, rowsFor, statusOf, tookLine, verdictLine } from "./disc"
import { Language } from "./language"
import { ACCENT, BAD, BAD_BACK, BAR, CURRENT, EDGE, notice, OK, OK_BACK, STRIPE, symbol, WARN } from "./look"
import { loadSettings, parseOffset, settingsWindow, setupScreen } from "./settings"

/** Drives CDR is developed and tested on, recommended when none is connected */
const TESTED_DRIVES = ["LG BP71N"]

type Phase =
  | { readonly at: "no-disc" | "ready" | "ripping" }
  /** The verdict and what it means for this disc, then how long it took */
  | { readonly at: "done"; readonly verdict: Verdict; readonly text: string }
  | { readonly at: "failed"; readonly text: string }

export const App = Effect.gen(function* () {
  const speech = yield* Language, { t, said } = speech, backend = yield* Backend, settings = yield* loadSettings
  // Buttons come and go (Rip disappears once ripping starts), so what they start belongs to the app
  const fork = yield* forker<never>()

  const phase = signal<Phase>({ at: "no-disc" }), at = () => phase().at
  const disc = signal<Disc | undefined>(undefined)
  const chosen = signal(0), picking = signal(false), settingsOpen = signal(false)
  /** The user's tags, over the chosen release; and the draft while editing */
  const edited = signal<Release | undefined>(undefined), draft = signal<Release | undefined>(undefined)
  const rows = signal<ReadonlyArray<Row>>([])
  /** What the system opens when a CD goes in. Any app but CDR would read the disc too */
  const autoOpen = signal<AutoOpen | null>(null)
  /** Why there is no disc to show. Macs have no drive built in */
  const denied = signal(false), noDrive = signal(false)
  /** There is one: it is being read and looked up, or that failed (and is tried again) */
  const reading = signal(false), unread = signal("")
  /** Above the footer: a problem, or just what happened */
  const message = signal<{ readonly text: string; readonly problem: boolean } | undefined>(undefined)
  /** What Jellyfin said after the rip */
  const rescan = signal<{ readonly scanning?: string; readonly error?: string }>({})
  const offset = signal(""), stopping = signal(false)
  /** The disc whose rip is on screen is out of the drive */
  const ejected = signal(false)
  let started = 0
  const seconds = () => (Date.now() - started) / 1000

  const releases = () => disc()?.releases ?? []
  const release = (): Release | undefined => edited() ?? releases()[chosen()]
  const shortPath = (path: string) => (backend.home && path.startsWith(backend.home) ? `~${path.slice(backend.home.length)}` : path)
  const refresh = () => { const now = disc(); if (now) rows.set(rowsFor(speech, now, release())) }
  const problem = (text: string) => message.set({ text, problem: true })

  const checkAutoOpen = () => fork(Effect.match(backend.ask("autoOpen", null), { onSuccess: (app) => autoOpen.set(app), onFailure: () => {} }))
  checkAutoOpen()

  const settingUp = () => !settings.done.value(), interferes = () => autoOpen() === "music" || autoOpen() === "other"
  /** Ready for the next disc */
  const reset = () => { phase.set({ at: "no-disc" }); disc.set(undefined); rows.set([]); message.set(undefined); rescan.set({}); draft.set(undefined); picking.set(false); ejected.set(false) }

  // Looks for a disc every two seconds while there is none
  fork(Effect.forever(Effect.gen(function* () {
    // The user may be changing it in System Settings right now
    if (settingUp() || settingsOpen() || interferes()) checkAutoOpen()
    if (at() === "no-disc" || ejected()) {
      // The last rip stays on screen until there is another disc
      const found = yield* Effect.match(backend.ask("disc", null, () => { if (ejected()) reset(); reading.set(true) }), {
        onSuccess: (disc) => ({ disc, denied: false, why: "" }),
        onFailure: ({ kind, message }) => (kind === "AccessDenied" ? { disc: null, denied: true, why: "" } : { disc: null, denied: false, why: message }),
      })
      reading.set(false)
      denied.set(found.denied)
      unread.set(found.why)
      if (found.disc) {
        noDrive.set(false); chosen.set(0); picking.set(false); edited.set(undefined); draft.set(undefined)
        disc.set(found.disc)
        refresh()
        phase.set({ at: "ready" })
        ripByItself()
      } else noDrive.set(yield* Effect.match(backend.ask("drive", null), { onSuccess: (drive) => drive === null, onFailure: () => false }))
    }
    // Not so soon after a failure: it may be MusicBrainz that is busy
    yield* Effect.sleep(unread() ? 5000 : 2000)
  })))

  // ---- Tags ----
  const choose = (index: number) => { chosen.set(index); edited.set(undefined); picking.set(false); refresh() }
  const startEditing = () => { const now = disc(); if (now) { picking.set(false); draft.set(release() ?? blankRelease(now)) } }
  const finishEditing = () => {
    const now = draft(), before = release()?.artist ?? ""
    if (!now) return
    // Track artists that followed the album artist keep following it
    edited.set({ ...now, tracks: now.tracks.map((track) => (track.artist && track.artist !== before ? track : { ...track, artist: now.artist })) })
    draft.set(undefined)
    refresh()
  }

  // ---- The library ----
  const plan = () => {
    const root = settings.library.value(), now = disc()
    return root && now ? destinations(root, settings.fileNames(), release() ?? null, discId(now.toc), audioTracks(now.toc).length) : undefined
  }
  const albumFolder = () => { const first = plan()?.dests[0]; return first && shortPath(folderOf(first) ?? "") }
  const chooseFolder = () => fork(Effect.map(backend.chooseFolder(t("Use as Library")), (path) => { if (path) settings.library.set(path) }))
  const reveal = () => { const first = plan()?.dests[0]; if (first) backend.reveal(first) }

  // ---- Ripping ----
  const change = (track: number, by: Partial<Row>) => rows.update((all) => all.map((row, n) => (n === track ? { ...row, ...by } : row)))
  const hear = (event: RipEvent) => {
    if (event.kind === "offset") offset.set(offsetLine(speech, event.offset, event.source))
    else if (event.kind === "progress") { const progress = event.done / Math.max(event.total, 1); change(event.track, { progress, status: t("Reading %@%", Math.round(progress * 100)) }) }
    else change(event.track, { progress: 1, done: true, status: statusOf(speech, event.report), good: !!event.report.accuraterip || !event.report.suspicious.length })
  }
  const rip = () => {
    const now = disc(), to = plan(), byHand = parseOffset(settings.offset.value())
    if (!now || !to) return
    if (byHand === undefined) return problem(t("The read offset in Settings isn't a number of samples."))
    // Such as a server that isn't connected: its folder must not be made on this Mac instead
    if (!backend.exists(settings.library.value())) return problem(t("The library folder isn't there: %@", shortPath(settings.library.value())))
    const existing = to.dests.find(backend.exists)
    if (existing) return problem(t("Already in the library: %@", existing))
    message.set(undefined); rescan.set({}); picking.set(false); offset.set(""); stopping.set(false)
    refresh()
    started = Date.now()
    phase.set({ at: "ripping" })
    const request = { ...to, release: release() ?? null, offset: byHand, secure: settings.secure.value(), server: settings.server() }
    fork(Effect.match(backend.ask("rip", { disc: now, request }, hear), {
      onSuccess: (report) => {
        const { verdict, text } = verdictLine(speech, report)
        // Known only once the whole disc is read: tracks that read the same twice but match no pressing of a disc AccurateRip has
        const unconfirmed = unconfirmedTracks(report), scan = report.library_servers?.[0]
        rows.update((all) => all.map((row) => (unconfirmed.includes(row.number) ? { ...row, good: false, status: t("Not in AccurateRip") } : row)))
        if (scan) rescan.set(scan.error === undefined ? { scanning: scan.scanning?.join(", ") ?? "" } : { error: scan.error })
        phase.set({ at: "done", verdict, text: `${text} · ${tookLine(speech, rows(), seconds())}` })
        if (settings.auto.value()) eject(() => ejected.set(true))
      },
      onFailure: ({ kind, message: why }) => {
        if (kind !== "Stopped") return phase.set({ at: "failed", text: why })
        // Back to where it was before Rip, with nothing kept
        refresh()
        message.set({ text: t("Stopped. Nothing from this rip was kept in the library."), problem: false })
        phase.set({ at: "ready" })
      },
    }))
  }
  /** Starts without being asked, unless the album could be the wrong one */
  const ripByItself = () => {
    if (settingUp() || !settings.auto.value()) return
    if (release()?.exact) rip()
    else message.set({ text: t(release() ? "This is only MusicBrainz's best guess. Check the album, then press Rip CD." : "MusicBrainz doesn't know this disc. Add its tags, then press Rip CD."), problem: false })
  }
  const finishSetup = () => { settings.done.set(); if (at() === "ready") ripByItself() }
  const stop = () => { stopping.set(true); backend.stop() }
  // Ejects rather than just starting over: the disc still in the drive would be found again
  const eject = (then: () => void) => {
    const now = disc()
    if (now) fork(Effect.match(backend.ask("eject", now.device), {
      onSuccess: then,
      onFailure: ({ message }) => problem(t("Couldn't eject: %@", message)),
    }))
  }

  // ---- What it looks like ----
  /** The album's cover, or a plain square while there is none */
  const cover = (of: Read<Release | undefined>, size: number) => column({ width: size, height: size, radius: size > 80 ? 8 : 5, background: "card" },
    image({ source: () => (of()?.id ? `https://coverartarchive.org/release/${of()!.id}/front-250` : ""), fallback: "music.note", color: "tertiary", size: size / 3, width: size, height: size, radius: size > 80 ? 8 : 5 }))
  const albumTitle = () => release()?.title || t("Unknown album")

  /** No disc yet: what to do, and where the albums will go. Without a drive, which drive to get */
  const waiting = () => column({ grow: 1, align: "center", justify: "center", gap: 14, padding: EDGE },
    symbol("opticaldisc", 84, "tertiary"),
    text({ id: "start", size: 22, weight: "semibold", centered: true }, () => t(unread() ? "This disc isn't ready yet" : reading() ? "Reading the disc…" : noDrive() ? "Connect a CD drive" : "Insert an audio CD")),
    text({ size: 14, color: "secondary", centered: true, width: 440 }, () => (unread() ? t("CDR keeps trying. %@", unread()) : t(reading() ? "CDR is looking the album up on MusicBrainz." : noDrive() ? "Macs don't have a CD drive built in. Plug in a USB CD, DVD or Blu-ray drive and CDR finds it on its own." : "CDR reads it, checks every track against AccurateRip and files it into your library."))),
    when(noDrive, () => column({ width: 440, padding: [12, 16], gap: 4, radius: 10, background: "card" },
      text({ id: "tested", weight: "semibold" }, t("Tested with CDR: %@", TESTED_DRIVES.join(", "))),
      text({ size: 12, color: "secondary" }, t("Other USB drives work too. CDR finds each drive's read offset from AccurateRip's list of drives or from the discs you rip.")))),
    when(denied, () => text({ id: "denied", width: 480, centered: true, color: BAD }, t("CDR isn't allowed to read discs. Allow it in System Settings › Privacy & Security › Files & Folders › CDR › Removable Volumes."))),
    row({ gap: 6, padding: [10, 0, 0] }, symbol("folder", 12, "secondary"),
      line({ size: 12, color: "secondary", text: () => (settings.library.value() ? t("Library: %@", shortPath(settings.library.value())) : t("No library folder chosen")) })))

  /** Before ripping: the album, which release it is, and its tags */
  const known = () => !!release()?.id
  const albumHeader = () => row({ gap: 20, padding: [20, EDGE, 18], align: "stretch" },
    cover(release, 132),
    column({ grow: 1, gap: 2 },
      line({ id: "known", size: 11, weight: "semibold", color: () => (known() ? OK : WARN), text: () => t(known() ? "Found on MusicBrainz" : "Not found on MusicBrainz") }),
      line({ id: "album", size: 24, weight: "bold", text: albumTitle }),
      line({ id: "artist", size: 15, color: "secondary", text: () => release()?.artist ?? "" }),
      line({ id: "details", size: 12, color: "secondary", text: () => { const now = release(); return now ? [details(now), t("%@ tracks", now.tracks.length)].filter(Boolean).join(" · ") : "" } }),
      column({ grow: 1 }),
      when(() => !draft(), () => row({ gap: 8 },
        when(() => releases().length > 1, () => button({ id: "releases", symbol: "chevron.down", onPress: () => picking.update((on) => !on) }, () => t("Release %@ of %@", chosen() + 1, releases().length))),
        button({ id: "edit", symbol: "pencil", onPress: startEditing }, () => t(release() ? "Edit Tags" : "Add Tags"))))))

  /** While ripping and after: smaller, with the album's progress */
  const progressHeader = () => row({ gap: 18, padding: [16, EDGE] },
    cover(release, 64),
    column({ grow: 1, gap: 7 },
      row({ gap: 10 },
        line({ id: "album", size: 18, weight: "bold", shrink: 1, text: albumTitle }),
        line({ id: "artist", color: "secondary", grow: 1, text: () => release()?.artist ?? "" })),
      when(() => at() === "ripping", () => column({ gap: 7 },
        progress({ id: "progress", label: albumTitle, value: () => fractionOf(rows()) }),
        row({}, line({ id: "position", size: 12, color: "secondary", grow: 1, text: () => positionLine(speech, rows()) }),
          line({ id: "left", size: 12, color: "secondary", text: () => leftLine(speech, rows(), seconds()) }))))))

  /** After the rip: the verdict, big. Failures show here too */
  const good = () => { const now = phase(); return now.at === "done" && now.verdict !== "check" }
  const TITLES = { perfect: "Perfect rip", verified: "Verified", check: "Check the rip" } as const
  const banner = () => column({ padding: [16, 12, 0] },
    row({ gap: 16, padding: [15, 12], radius: 12, background: () => (good() ? OK_BACK : BAD_BACK) },
      symbol(() => (good() ? "checkmark.circle.fill" : "exclamationmark.circle.fill"), 38, () => (good() ? OK : BAD)),
      column({ grow: 1, gap: 3 },
        text({ id: "verdict", size: 18, weight: "bold" }, () => { const now = phase(); return now.at === "done" ? t(TITLES[now.verdict]) : t("Rip failed") }),
        text({ id: "verdict-text", color: "secondary", selectable: true }, () => { const now = phase(); return "text" in now ? now.text : "" }))))

  /** Only when MusicBrainz knows several releases with this disc: each with its cover and what tells pressings apart */
  const releasePicker = () => scroll({ grow: 1 }, column({ padding: [8, 12], gap: 4 },
    each(() => releases().map((release, index) => ({ release, index })), ({ release, index }) => `${index} ${release.id}`, (item) =>
      panel({ id: () => `release-${item().index + 1}`, padding: [8, 12], radius: 8, selected: () => chosen() === item().index, background: () => (chosen() === item().index ? CURRENT : "clear"), onPress: () => choose(item().index) },
        row({ gap: 12 }, cover(() => item().release, 40),
          column({ grow: 1, gap: 2 }, line({ text: () => item().release.title, weight: "semibold" }), line({ size: 12, color: "secondary", text: () => details(item().release) })))))))

  /** The album's and every track's tags. Album and album artist are needed to file the album; empty track titles become "Track N" */
  const LABEL = 110
  const edit = (by: (release: Release) => Partial<Release>) => draft.update((now) => now && { ...now, ...by(now) })
  const tagEditor = () => {
    const field = (id: string, label: string, value: (release: Release) => string, set: (text: string) => Partial<Release>) => row({ gap: 12 },
      column({ width: LABEL, align: "end" }, text({ color: "secondary" }, label)),
      input({ id, grow: 1, value: () => { const now = draft(); return now ? value(now) : "" }, onInput: (text) => edit(() => set(text)) }))
    return column({ grow: 1, gap: 8, padding: [16, EDGE, 12] },
      field("album-title", t("Album"), (now) => now.title, (title) => ({ title })),
      field("album-artist", t("Album artist"), (now) => now.artist, (artist) => ({ artist })),
      field("album-year", t("Year"), (now) => now.date ?? "", (year) => ({ date: year.trim() || null })),
      scroll({ grow: 1 }, column({ gap: 6, padding: [8, 0] },
        each(() => draft()?.tracks ?? [], (track) => track.number, (track) => row({ gap: 12 },
          column({ width: LABEL, align: "end" }, text({ color: "secondary" }, () => track().number)),
          input({
            id: () => `track-title-${track().number}`, grow: 1, placeholder: t("Track %@", track().number), value: () => track().title,
            onInput: (title) => edit((now) => ({ tracks: now.tracks.map((each) => (each.number === track().number ? { ...each, title } : each)) })),
          }))))),
      row({ justify: "end" }, button({ id: "done", kind: "primary", large: true, enabled: () => !!draft()?.title.trim() && !!draft()?.artist.trim(), onPress: finishEditing }, t("Done"))))
  }

  const trackList = () => scroll({ grow: 1 }, column({ padding: [6, 12] },
    each(() => rows().map((row, index) => ({ row, index })), ({ row }) => row.number, (item) => {
      const track = () => item().row, ripping = () => at() === "ripping" && !track().done, current = () => ripping() && track().progress > 0
      const tint = (): Color => (!track().done ? ACCENT : track().good ? OK : WARN)
      return row({ gap: 12, height: 30, padding: [0, 12], radius: 6, background: () => (current() ? CURRENT : item().index % 2 ? STRIPE : "clear") },
        column({ width: 24, align: "end" }, line({ color: "secondary", text: () => String(track().number) })),
        row({ grow: 1, gap: 8 },
          line({ id: () => `title-${track().number}`, shrink: 1, color: () => (ripping() && !current() ? "tertiary" : "label"), text: () => track().title }),
          line({ size: 12, shrink: 1, color: "secondary", text: () => track().artist })),
        when(current, () => progress({ label: track().title, width: 120, value: () => track().progress })),
        when(() => track().status, () => row({ gap: 5 },
          when(() => track().done, () => symbol(() => (track().good ? "checkmark" : "exclamationmark.circle"), 11, tint)),
          line({ id: () => `status-${track().number}`, size: 12, color: tint, text: () => track().status }))),
        column({ width: 40, align: "end" }, text({ color: "secondary" }, () => track().length)))
    })))

  /** Where the album goes, and what to do next */
  const place = () => {
    if (at() === "ripping") return offset()
    const folder = albumFolder()
    if (at() !== "done") return folder ?? t("No library folder chosen")
    const { scanning } = rescan()
    return [folder && t("Saved to %@", folder), scanning !== undefined && t("Jellyfin is scanning %@", scanning)].filter(Boolean).join(" · ")
  }
  const ready = () => at() === "ready"
  const footer = () => column({}, hairline({}), row({ gap: 12, height: 60, padding: [0, EDGE], background: BAR },
    when(() => at() !== "ripping", () => symbol("folder", 13, "secondary")),
    line({ id: "place", grow: 1, size: 12, color: "secondary", text: place }),
    when(() => at() === "ripping", () => button({ id: "stop", large: true, enabled: () => !stopping(), onPress: stop }, () => t(stopping() ? "Stopping…" : "Stop"))),
    when(() => at() === "done", () => button({ id: "reveal", large: true, onPress: reveal }, t("Show in Finder"))),
    when(ready, () => button({ id: "eject", large: true, onPress: () => eject(reset) }, t("Eject"))),
    when(ready, () => button({ id: "rip", kind: "primary", large: true, enabled: () => !!settings.library.value(), onPress: rip }, t("Rip CD"))),
    when(ejected, () => line({ id: "next", color: "secondary", text: t("Insert the next CD") })),
    when(() => (at() === "done" && !ejected()) || at() === "failed", () => button({ id: "eject", kind: "primary", large: true, onPress: () => eject(reset) }, t("Eject")))))

  const note = (id: string, says: Read<string>, color: Read<Color>) => column({ padding: [8, EDGE] }, text({ id, size: 12, color, selectable: true }, says))
  const withDisc = () => column({ grow: 1 },
    when(() => at() === "done" || at() === "failed", banner),
    when(ready, albumHeader, progressHeader),
    hairline({}),
    when(draft, tagEditor, () => when(picking, releasePicker, trackList)),
    when(() => rescan().error !== undefined, () => note("rescan-failed", () => t("Saved, but Jellyfin didn't rescan: %@", said(rescan().error ?? "")), () => WARN)),
    when(message, () => note("message", () => message()?.text ?? "", () => (message()?.problem ? BAD : "secondary"))),
    footer())

  const around = { settings, autoOpen, shortPath, chooseFolder }
  return yield* column({ grow: 1 },
    chrome({ title: "CDR", accent: ACCENT, menus: [{ name: "CDR", title: "CDR", items: [{ title: t("Settings…"), command: "settings", key: "⌘,", front: true }] }], onCommand: (name) => { if (name === "settings" && !settingUp()) settingsOpen.set(true) } }),
    when(settingsOpen, () => settingsWindow(settingsOpen, around)),
    // Above every screen: it matters most while ripping
    when(() => interferes() && !settingUp(), () => notice("auto-open", () => t(autoOpen() === "other"
      ? "macOS opens another app when you insert a CD, and it reads the disc at the same time as CDR. In System Settings, choose CDR for “When you insert a music CD”."
      : "macOS opens the Music app when you insert a CD, and it reads the disc at the same time as CDR. In System Settings, choose CDR for “When you insert a music CD”."), { title: t("System Settings…"), press: backend.openDiscSettings })),
    when(settingUp, () => setupScreen(around, finishSetup), () => when(() => at() === "no-disc", waiting, withDisc)))
})
