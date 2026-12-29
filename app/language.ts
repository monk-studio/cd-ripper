// What the interface says: by the English in words.json, with every other language next to it
import { Context } from "effect"
import WORDS from "./words.json"

export type Phrase = keyof typeof WORDS
export interface Speech {
  /** The phrase, with the parts in place of each %@ */
  readonly t: (phrase: Phrase, ...parts: ReadonlyArray<string | number>) => string
  /** What the core said went wrong, which may have no translation */
  readonly said: (message: string) => string
}
export class Language extends Context.Service<Language, Speech>()("cdr/Language") {}

/** `language` as macOS names it: "en", "zh-Hans" */
export const speech = (language: string): Speech => {
  const t: Speech["t"] = (phrase, ...parts) => {
    let next = 0
    return (language.startsWith("zh") ? WORDS[phrase].zh : phrase).replaceAll("%@", () => String(parts[next++] ?? ""))
  }
  return { t, said: (message) => (Object.hasOwn(WORDS, message) ? t(message as Phrase) : message) }
}
