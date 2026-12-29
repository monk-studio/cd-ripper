import type { Toc } from "./toc"

/** A drive with a disc in it. Everything above this is the same on every platform */
export interface Drive {
  /** "VENDOR MODEL" as the drive reports it, if known */
  model: string | null
  toc(): Toc
  /** Fills `into` with raw CD-DA sectors from `lba`: little-endian 16-bit stereo. Throws when any of them can't be read */
  read(lba: number, into: Uint8Array): void
  /** The same, and says for each sector whether the drive reported C2 (uncorrectable) errors; null when it can't tell */
  readC2(lba: number, into: Uint8Array): boolean[] | null
  /**
   * Multiples of playback speed (1 is 176.4 kB/s): at most that, or the slowest the drive accepts; null for its fastest.
   * False when the speed didn't change, as on drives without speed control
   */
  setSpeed(speed: number | null): boolean
}
