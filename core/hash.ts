// SHA-1, for MusicBrainz disc IDs. JavaScriptCore has no crypto of its own

export const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")

/** What the message ends in: whatever is past its last whole 64 bytes goes at the start of this */
const padding = (length: number) => {
  const out = new Uint8Array((length & 63) < 56 ? 64 : 128), view = new DataView(out.buffer)
  out[length & 63] = 0x80
  view.setUint32(out.length - 8, Math.floor(length / 0x20000000))
  view.setUint32(out.length - 4, (length * 8) >>> 0)
  return out
}

export const sha1 = (data: Uint8Array): Uint8Array => {
  const h = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0), w = new Int32Array(80)
  const whole = data.length >>> 6 << 6, end = padding(data.length)
  end.set(data.subarray(whole))
  const turn = (x: number, by: number) => (x << by) | (x >>> (32 - by))
  for (const part of [data.subarray(0, whole), end]) {
    const view = new DataView(part.buffer, part.byteOffset, part.length)
    for (let at = 0; at < part.length; at += 64) {
      for (let i = 0; i < 80; i++) w[i] = i < 16 ? view.getInt32(at + i * 4) : turn(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)
      let [a, b, c, d, e] = h as unknown as [number, number, number, number, number]
      for (let i = 0; i < 80; i++) {
        const f = i < 20 ? ((b & c) | (~b & d)) + 0x5a827999 : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1 : i < 60 ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc : (b ^ c ^ d) + 0xca62c1d6
        const next = (turn(a, 5) + f + e + w[i]) | 0
        e = d; d = c; c = turn(b, 30); b = a; a = next
      }
      h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e
    }
  }
  const out = new DataView(new ArrayBuffer(20))
  h.forEach((word, i) => out.setInt32(i * 4, word))
  return new Uint8Array(out.buffer)
}
