// Everything the interface does outside itself, so that tests can bring a disc, a drive and a rip of their own
import { Context, Data, type Effect } from "effect"
import type { Asks } from "../core/asks"

/** `kind` is the name of the error in the core: "AccessDenied", "Stopped" (core/host.ts) or any other */
export class CoreFailure extends Data.TaggedError("CoreFailure")<{ readonly kind: string; readonly message: string }> {}

export class Backend extends Context.Service<Backend, {
  readonly ask: <Name extends keyof Asks>(name: Name, given: Asks[Name]["with"], heard?: (event: Asks[Name]["hears"]) => void) => Effect.Effect<Asks[Name]["back"], CoreFailure>
  /** Stops the rip under way */
  readonly stop: () => void
  /** Lets the user pick a folder; null when they don't. `use` is what the button says */
  readonly chooseFolder: (use: string) => Effect.Effect<string | null>
  /** Shows a file in the Finder */
  readonly reveal: (path: string) => void
  /** Opens System Settings where the user says what a music CD opens */
  readonly openDiscSettings: () => void
  readonly exists: (path: string) => boolean
  readonly home: string
}>()("cdr/Backend") {}
