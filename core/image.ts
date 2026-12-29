// A disc made of WAV files, one per track (`01.wav`, `02.wav`, …), for trying the whole rip without a drive. Tracks lie
// back to back from LBA 0, like a plain audio CD whose first track has no pregap

import type { Drive } from "./drive"
import type { Files } from "./host"
import { SECTOR_BYTES, type Toc } from "./toc"

/** The PCM in a 16-bit stereo 44.1 kHz WAV file */
const pcmOf = (file: Uint8Array) => {
  const view = new DataView(file.buffer, file.byteOffset, file.length), id = (at: number) => String.fromCharCode(...file.subarray(at, at + 4))
  if (file.length < 12 || id(0) !== "RIFF" || id(8) !== "WAVE") throw new Error("not a WAV file")
  for (let at = 12; at + 8 <= file.length;) {
    const size = view.getUint32(at + 4, true), body = at + 8
    if (id(at) === "fmt " && (view.getUint16(body + 2, true) !== 2 || view.getUint32(body + 4, true) !== 44100 || view.getUint16(body + 14, true) !== 16)) throw new Error("not CD audio")
    if (id(at) === "data") return file.subarray(body, body + size)
    at = body + size + size % 2
  }
  throw new Error("no data chunk")
}

export const openImage = (files: Files, folder: string): Drive => {
  const pathOf = (number: number) => `${folder}/${String(number).padStart(2, "0")}.wav`, toc: Toc = { tracks: [], leadout: 0 }
  // One track in memory at a time, as they are read in order
  let held: { number: number; pcm: Uint8Array } = { number: 0, pcm: new Uint8Array() }
  const load = (number: number) => {
    if (held.number !== number) held = { number, pcm: pcmOf(files.read(pathOf(number))!) }
    return held.pcm
  }
  for (let number = 1; number < 100 && files.exists(pathOf(number)); number++) {
    const sectors = load(number).length / SECTOR_BYTES
    if (!Number.isInteger(sectors)) throw new Error(`${pathOf(number)} isn't whole CD sectors`)
    toc.tracks.push({ number, session: 1, start: toc.leadout, isAudio: true, preEmphasis: false })
    toc.leadout += sectors
  }
  if (!toc.tracks.length) throw new Error(`no 01.wav in ${folder}`)
  const read = (lba: number, into: Uint8Array) => {
    if (lba + into.length / SECTOR_BYTES > toc.leadout) throw new Error("read past the end of the image")
    for (let done = 0; done < into.length;) {
      const at = lba + done / SECTOR_BYTES, track = toc.tracks.findLast((each) => each.start <= at)!, from = (at - track.start) * SECTOR_BYTES
      const part = load(track.number).subarray(from, from + into.length - done)
      into.set(part, done)
      done += part.length
    }
  }
  // No model: an image isn't a drive, so it has no offset to remember or look up
  return { model: null, toc: () => toc, read, readC2: (lba, into) => { read(lba, into); return null }, setSpeed: () => false }
}
