// Discs and drives that exist only in memory
import { samplesOf } from "../../core/accuraterip"
import type { Drive } from "../../core/drive"
import { SECTOR_BYTES, type Toc } from "../../core/toc"

export const tocOf = (starts: number[], leadout: number): Toc => ({ tracks: starts.map((start, i) => ({ number: i + 1, session: 1, start, isAudio: true, preEmphasis: false })), leadout })

/** Noise, so every sector is different */
export const noise = (sectors: number) => Uint8Array.from({ length: sectors * SECTOR_BYTES }, (_, i) => Math.imul(i, 2654435761) >>> 13)
export const truth = (pcm: Uint8Array, from: number, to: number) => samplesOf(pcm.slice(from * SECTOR_BYTES, to * SECTOR_BYTES))

/**
 * What is wrong with a sector. `bad`: the first `times` physical reads return different wrong data. `sticky`: they return
 * the same wrong data, C2-flagged. `unstable`: always different. `unreadable`: always fails. `slow`: wrong unless at 1x
 */
type Fault = { kind: "bad" | "sticky"; times: number } | { kind: "unstable" | "unreadable" | "slow" }

/** Has a cache, first in first out, so re-reads without a flush return whatever was read last, like real drives */
export class FakeDrive implements Drive {
  model: string | null = null
  faults = new Map<number, Fault>()
  physicalReads = new Map<number, number>()
  c2 = false
  speed: number | null = null
  speedChanges: (number | null)[] = []
  private cache: { lba: number; data: Uint8Array; bad: boolean }[] = []
  constructor(readonly pcm: Uint8Array, private disc: Toc) {}
  toc() { return this.disc }
  read(lba: number, into: Uint8Array) { this.readC2(lba, into) }
  readC2(lba: number, into: Uint8Array) {
    const flags = Array.from({ length: into.length / SECTOR_BYTES }, (_, k) => { const { data, bad } = this.sector(lba + k); into.set(data, k * SECTOR_BYTES); return bad })
    return this.c2 ? flags : null
  }
  setSpeed(speed: number | null) { this.speed = speed; this.speedChanges.push(speed); return true }
  private sector(lba: number) {
    const held = this.cache.find((each) => each.lba === lba)
    if (held) return held
    const count = (this.physicalReads.get(lba) ?? 0) + 1, right = this.pcm.subarray(lba * SECTOR_BYTES, (lba + 1) * SECTOR_BYTES), fault = this.faults.get(lba)
    this.physicalReads.set(lba, count)
    if (right.length < SECTOR_BYTES || fault?.kind === "unreadable") throw new Error(`medium error at ${lba}`)
    const garble = (seed: number) => right.map((b) => b ^ ((seed & 255) | 1))
    const wrong = fault && (fault.kind === "bad" || fault.kind === "sticky" ? count <= fault.times : fault.kind === "unstable" || this.speed !== 1)
    const read = { lba, data: wrong ? garble(fault.kind === "sticky" ? 0x40 : count * 2) : right, bad: !!wrong }
    this.cache.push(read)
    if (this.cache.length > 48) this.cache.shift()
    return read
  }
}
