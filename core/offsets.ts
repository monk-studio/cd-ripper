// Drive read offsets: a property of the drive, not of each disc.
//
// A disc matching AccurateRip at some offset only says how its pressing lines up with the pressing in the database; the
// same drive gave +6 on one disc and −36 on another (CDR-9). So rips always use the drive's offset, found in this order:
// set by hand, remembered for the drive, AccurateRip's drive database, or learned from several discs that agree. Only
// when none of those is known does one disc's match stand in for it.

import { get, type Host } from "./host"
import { parse, utf8 } from "./text"

const DRIVE_DB_URL = "http://www.accuraterip.com/accuraterip/DriveOffsets.bin"
/** The drive database changes slowly; AccurateRip asks clients to cache */
const DRIVE_DB_MAX_AGE = 30 * 24 * 3600
/** Discs that must agree on an offset before it is learned for a drive */
const LEARN_AFTER_DISCS = 3

export type OffsetSource = "manual" | "accurate-rip-drives" | "learned" | "this-disc"

export const describeSource: Record<OffsetSource, string> = {
  manual: "set by hand",
  "accurate-rip-drives": "AccurateRip drive database",
  learned: "learned from earlier discs",
  "this-disc": "from this disc only (drive offset unknown)",
}

/** "HL-DT-ST - BD-RE BP71N" and "HL-DT-ST BD-RE BP71N" become the same: the database pads vendors and adds " - " */
const normalize = (name: string) => name.replaceAll(" - ", " ").trim().split(/\s+/).join(" ").toUpperCase()

/** Looks a drive up in `DriveOffsets.bin`: 69-byte records of a little-endian i16 offset, a 32-byte "VENDOR - MODEL" and a submission count. The best-attested entry wins */
export const lookupDrive = (data: Uint8Array, model: string): number | null => {
  const want = normalize(model)
  let best = -1, offset: number | null = null
  for (let at = 0; at + 69 <= data.length; at += 69) {
    const name = data.subarray(at + 2, at + 34), end = name.indexOf(0), count = data[at + 35]
    if (count < best || normalize(String.fromCharCode(...name.subarray(0, end < 0 ? 32 : end))) !== want) continue
    best = count
    offset = (data[at] | (data[at + 1] << 8)) << 16 >> 16
  }
  return offset
}

/** AccurateRip's offset for a drive, from the copy at `cache` when that is fresh enough; null when it isn't known or can't be asked */
export const offsetFromDatabase = (host: Host, cache: string, model: string): number | null => {
  const age = host.files.age(cache)
  if (age !== null && age < DRIVE_DB_MAX_AGE) { const data = host.files.read(cache); return data && lookupDrive(data, model) }
  try {
    const data = get(host, DRIVE_DB_URL)?.body
    if (!data) return null
    host.files.write(cache, data)
    return lookupDrive(data, model)
  } catch { return null }
}

/** What is known about one drive. `observed` counts how many discs matched AccurateRip at each offset */
type DriveRecord = { offset: number | null; source: OffsetSource | null; observed: Record<string, number> }

/** Remembered drives, kept as JSON (`drives.json` in the data folder) */
export class DriveStore {
  drives: Record<string, DriveRecord> = {}

  static load(host: Host, path: string) {
    const store = new DriveStore()
    try { const data = host.files.read(path); if (data) store.drives = (parse(data) as { drives?: Record<string, DriveRecord> }).drives ?? {} } catch {}
    return store
  }
  save(host: Host, path: string) { host.files.write(path, utf8(JSON.stringify({ drives: this.drives }, null, 2))) }

  private record(model: string) { return (this.drives[normalize(model)] ??= { offset: null, source: null, observed: {} }) }

  known(model: string): { offset: number; source: OffsetSource } | null {
    const { offset, source } = this.drives[normalize(model)] ?? {}
    return offset != null && source ? { offset, source } : null
  }
  remember(model: string, offset: number, source: OffsetSource) { Object.assign(this.record(model), { offset, source }) }

  /**
   * Records that a disc matched AccurateRip at `offset`. Once enough discs agree, and they outnumber every other offset
   * seen combined, it becomes the drive's offset, unless one came from a better source already
   */
  observe(model: string, offset: number) {
    const record = this.record(model), observed = (record.observed ??= {})
    observed[offset] = (observed[offset] ?? 0) + 1
    if (record.source === "manual" || record.source === "accurate-rip-drives") return
    const total = Object.values(observed).reduce((sum, n) => sum + n, 0)
    for (const [value, n] of Object.entries(observed)) if (n >= LEARN_AFTER_DISCS && n * 2 > total) Object.assign(record, { offset: Number(value), source: "learned" })
  }
}
