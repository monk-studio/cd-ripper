// FLAC files. The frames come from macOS's own encoder (native/Flac.swift); what goes in front of them is made here

import type { Cover } from "./coverart"
import type { Encoded, Host } from "./host"
import type { Tags } from "./tags"
import { utf8 } from "./text"

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}
const le32 = (n: number) => Uint8Array.of(n, n >> 8, n >> 16, n >> 24)
const be32 = (n: number) => Uint8Array.of(n >> 24, n >> 16, n >> 8, n)

/** A metadata block: its type, whether it's the last, and its length */
const block = (type: number, body: Uint8Array, last = false) => join([be32(((last ? 0x80 : 0) | type) << 24 | body.length), body])

/** 44.1 kHz, 16-bit stereo. Minimum and maximum block size are the same: decoders find positions by that, and `flac -t` flags every frame otherwise */
const streamInfo = (samples: number, { block, smallest, largest }: Encoded, md5: Uint8Array) => join([
  Uint8Array.of(block >> 8, block, block >> 8, block, smallest >> 16, smallest >> 8, smallest, largest >> 16, largest >> 8, largest),
  be32((44100 << 12) | (1 << 9) | (15 << 4) | Math.floor(samples / 2 ** 32)), be32(samples), md5,
])

const vorbisComment = (vendor: string, tags: Tags) => {
  const text = (value: string) => { const bytes = utf8(value); return join([le32(bytes.length), bytes]) }
  const comments = tags.flatMap(([key, values]) => values.map((value) => text(`${key}=${value}`)))
  return join([text(vendor), le32(comments.length), ...comments])
}

const picture = ({ type, data }: Cover) => {
  const mime = utf8(type)
  // 3: front cover. Then no description, and sizes left at 0: unknown
  return join([be32(3), be32(mime.length), mime, new Uint8Array(20), be32(data.length), data])
}

/** Writes CD audio (left in the low half of each sample) to `path`. `md5` is of the samples. The same input always gives the same bytes */
export const writeFlac = (host: Host, path: string, samples: Uint32Array, md5: Uint8Array, tags: Tags, cover: Cover | null) => {
  const start = (encoded: Encoded) => join([utf8("fLaC"), block(0, streamInfo(samples.length, encoded, md5))])
  // The stream info is known only once every frame is written; its size doesn't change, so it's written again in place at the end
  host.files.write(path, join([
    start({ block: 0, smallest: 0, largest: 0 }), block(4, vorbisComment(`CDR ${host.version}`, tags)), ...(cover ? [block(6, picture(cover))] : []), block(1, new Uint8Array(1024), true),
  ]))
  host.files.overwrite(path, start(host.encode(path, samples)))
}
