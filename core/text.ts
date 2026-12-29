// UTF-8 both ways: JavaScriptCore on its own has no TextEncoder

export const utf8 = (text: string): Uint8Array => {
  const out: number[] = []
  for (const char of text) {
    const c = char.codePointAt(0)!
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return Uint8Array.from(out)
}

/** Expects valid UTF-8, as JSON is */
export const fromUtf8 = (bytes: Uint8Array): string => {
  const parts: string[] = []
  let units: number[] = []
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i++], next = () => bytes[i++] & 63
    const c = b < 0x80 ? b : b < 0xe0 ? ((b & 31) << 6) | next() : b < 0xf0 ? ((b & 15) << 12) | (next() << 6) | next() : ((b & 7) << 18) | (next() << 12) | (next() << 6) | next()
    if (c >= 0x10000) units.push(0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 0x3ff))
    else units.push(c)
    if (units.length > 8000) { parts.push(String.fromCharCode(...units)); units = [] }
  }
  return parts.join("") + String.fromCharCode(...units)
}

export const parse = (bytes: Uint8Array): unknown => JSON.parse(fromUtf8(bytes))

/** The folder a path is in; null for the root */
export const folderOf = (path: string) => { const at = path.lastIndexOf("/"); return at > 0 ? path.slice(0, at) : null }
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)
