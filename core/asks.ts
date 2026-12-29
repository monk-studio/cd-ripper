// What the interface can ask the core. Requests and answers cross between their contexts as JSON
import type { RipEvent, RipRequest } from "./album"
import type { Account, Server, SignedIn } from "./jellyfin"
import type { AutoOpen } from "./mac"
import type { Release } from "./musicbrainz"
import type { RipReport } from "./report"
import type { Toc } from "./toc"

/** A disc read and looked up, ready to rip */
export type Disc = { device: string; toc: Toc; releases: Release[] }

/** `hears` is what comes before the answer */
export type Asks = {
  /** The drive connected, disc or not, by model; null when there is none */
  drive: { with: null; hears: never; back: string | null }
  /** The disc in the first drive; null when there is none. An error is a failed read or lookup. Says so once there is a disc: reading it takes seconds */
  disc: { with: null; hears: { kind: "reading" }; back: Disc | null }
  rip: { with: { disc: Disc; request: RipRequest }; hears: RipEvent; back: RipReport }
  eject: { with: string; hears: never; back: null }
  /** The app the system opens when a music CD goes in, if any. It reads the disc at the same time and slows ripping down */
  autoOpen: { with: null; hears: never; back: AutoOpen | null }
  /** Signs in to Jellyfin */
  signIn: { with: Account; hears: never; back: SignedIn }
  signOut: { with: Server; hears: never; back: null }
}
