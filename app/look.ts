// The app's colors, in light and dark, and what its screens are made of
import { button, type Color, column, row, text } from "@monk-studio/enso"
import { image } from "@monk-studio/enso/mac"

type Value<A> = A | (() => A)

export const ACCENT: Color = "#5856D6/#6E6AF0"
export const OK: Color = "#248A3D/#32D74B", OK_BACK: Color = "#EEF8F0/#1D2A20"
export const WARN: Color = "#B25E00/#FF9F0A", WARN_BACK: Color = "#FFF6EA/#2A2318"
export const BAD: Color = "#D70015/#FF453A", BAD_BACK: Color = "#FDEEEE/#2E1C1B"
/** The footer, and the settings' tabs */
export const BAR: Color = "#00000009/#FFFFFF0A"
/** Every other track */
export const STRIPE: Color = "#00000008/#FFFFFF08"
/** The track being read, and the chosen release */
export const CURRENT: Color = "#5856D61A/#6E6AF033"

/** Room on either side of everything in the main window */
export const EDGE = 24

export const symbol = (name: Value<string>, size: number, color: Value<Color>) => image({ source: () => `symbol:${typeof name === "function" ? name() : name}`, size, color })

/** A colored box with an icon in front of what it says */
export const notice = (id: string, says: () => string, again: { readonly title: string; readonly press: () => void }) =>
  column({ padding: [14, 12, 0] },
    row({ gap: 12, padding: [10, 12], radius: 10, background: WARN_BACK },
      symbol("exclamationmark.circle", 18, WARN),
      text({ id, grow: 1 }, says),
      button({ id: `${id}-again`, onPress: again.press }, again.title)))
