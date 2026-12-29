// Compiles the encoder once, and again only when it changes
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, statSync } from "node:fs"

export const ENCODER = "build/flac"
const SOURCES = ["native/Flac.swift", "native/Failure.swift", "test/flac/main.swift"]
export default () => {
  if (existsSync(ENCODER) && SOURCES.every((path) => statSync(path).mtimeMs < statSync(ENCODER).mtimeMs)) return
  mkdirSync("build", { recursive: true })
  execFileSync("xcrun", ["swiftc", "-O", ...SOURCES, "-o", ENCODER], { stdio: "inherit" })
}
