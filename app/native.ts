// Where the Mac app starts
import { mount } from "@monk-studio/enso"
import { bridge, launch, MacHost, NativeSystem } from "@monk-studio/enso/native"
import { Effect, Layer } from "effect"
import { App } from "./app"
import { Backend, CoreFailure } from "./backend"
import { Language, speech } from "./language"

/** What main.swift adds */
const native = (globalThis as unknown as { readonly __native: {
  /** `done(null, kind, message)` is a failure. "rip" waits its turn after "disc"; "check" and the like don't wait for a rip */
  readonly ask: (name: string, given: string, heard: (event: string) => void, done: (answer: string | null, kind: string, message: string) => void) => void
  readonly stopRip: () => void
  readonly chooseFolder: (use: string, done: (path: string | null) => void) => void
  readonly reveal: (path: string) => void
  readonly openDiscSettings: () => void
  readonly fileExists: (path: string) => boolean
  readonly home: string
} }).__native

const backend = Layer.succeed(Backend, {
  ask: (name, given, heard = () => {}) => Effect.callback((resume) => {
    native.ask(name, JSON.stringify(given), (event) => heard(JSON.parse(event)), (answer, kind, message) =>
      resume(answer === null ? Effect.fail(new CoreFailure({ kind, message })) : Effect.succeed(JSON.parse(answer))))
  }),
  stop: native.stopRip,
  chooseFolder: (use) => Effect.callback((resume) => native.chooseFolder(use, (path) => resume(Effect.succeed(path)))),
  reveal: native.reveal, openDiscSettings: native.openDiscSettings, exists: native.fileExists, home: native.home,
})

launch(mount(App, bridge.root), Layer.mergeAll(MacHost, NativeSystem, backend, Layer.succeed(Language, speech(bridge.words()[0]))))
