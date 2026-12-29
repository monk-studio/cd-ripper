// Where ripped files go in a music library, and how they get there safely.
//
// Library servers group by tags, so the layout only has to be readable and free of collisions. Multi-disc albums stay in
// one folder with a `1-` style prefix, as MusicBrainz Picard does by default.

import { type Host, messageOf } from "./host"
import { type Tags, tag } from "./tags"
import { folderOf, nameOf, utf8 } from "./text"

/**
 * `{albumartist}`, `{artist}`, `{album}`, `{year}`, `{title}`, `{track}` (two digits), `{disc}`, `{discprefix}` (`2-` on
 * multi-disc releases, else empty). `/` separates folders; `.flac` is appended
 */
export const DEFAULT_TEMPLATE = "{albumartist}/{album} ({year})/{discprefix}{track} - {title}"

const COPY_ATTEMPTS = 3
/** Leaves room for a `.part` suffix within the usual 255-byte limit on names */
const MAX_NAME_BYTES = 240

/** Path of a track's FLAC file, from the library's folder */
export const trackPath = (template: string, tags: Tags): string => {
  const number = (key: string) => Number(tag(tags, key)) || 0, two = (n: number) => String(n).padStart(2, "0")
  const track = number("TRACKNUMBER"), disc = number("DISCNUMBER"), artist = tag(tags, "ARTIST"), albumartist = tag(tags, "ALBUMARTIST") || artist || "Unknown Artist"
  const values: Record<string, string> = {
    albumartist, artist: artist || albumartist,
    album: tag(tags, "ALBUM") || `Unknown Album [${tag(tags, "MUSICBRAINZ_DISCID")}]`,
    year: tag(tags, "DATE").slice(0, 4),
    title: tag(tags, "TITLE") || `Track ${two(track)}`,
    track: two(track), disc: String(disc), discprefix: number("DISCTOTAL") > 1 ? `${disc}-` : "",
  }
  // Each value is made safe before it goes in, so a "/" in a title can't make a folder
  const parts = template.split("/").map((part) => safeName(tidy(part.replace(/\{(\w+)\}/g, (all, key: string) => (Object.hasOwn(values, key) ? safeValue(values[key]) : all))))).filter(Boolean)
  return `${parts.join("/") || two(track)}.flac`
}

/** Characters that are illegal (Windows, SMB) or troublesome (macOS `:`) in names */
// oxlint-disable-next-line no-control-regex -- control characters are what it is for
const safeValue = (value: string) => value.replace(/[/\\:*?"<>|\u0000-\u001f\u007f-\u009f]/g, "_")

/** Drops brackets left empty by missing values, and extra spaces */
const tidy = (text: string) => text.replaceAll("()", "").replaceAll("[]", "").trim().split(/\s+/).join(" ")

/** Makes one name safe on every filesystem a library might live on */
export const safeName = (text: string) => {
  // Windows and SMB strip trailing dots and spaces; leading dots hide files
  let name = text.replace(/[. ]+$/, "").replace(/^\.+/, ""), size = 0, kept = ""
  if (utf8(name).length > MAX_NAME_BYTES) {
    for (const char of name) { size += utf8(char).length; if (size > MAX_NAME_BYTES) break; kept += char }
    name = kept.replace(/[. ]+$/, "")
  }
  return /^(CON|PRN|AUX|NUL|(COM|LPT)[0-9])$/i.test(name.split(".")[0]) ? `${name}_` : name
}

/** Copies a file through a hidden `.part` file and a rename, trying again so a flaky network share doesn't leave half a file */
export const install = (host: Host, from: string, to: string) => {
  const { files } = host, folder = folderOf(to) ?? "", part = `${folder}/.${nameOf(to)}.part`
  files.makeFolder(folder)
  for (let attempt = 1; ; attempt++) {
    try { files.copy(from, part); break } catch (error) {
      if (attempt < COPY_ATTEMPTS) { host.sleep(attempt * 1000); continue }
      files.remove(part)
      throw new Error(`copying to ${to} (${COPY_ATTEMPTS} attempts): ${messageOf(error)}`, { cause: error })
    }
  }
  files.rename(part, to)
}
