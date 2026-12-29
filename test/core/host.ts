// A host on Node's file system, for the core's tests. It never goes online: requests are answered from `web`
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Host, Response } from "../../core/host"
import { ENCODER } from "../flac/setup"

export const folder = () => mkdtempSync(join(tmpdir(), "cdr-"))
export const answer = (body: string | Uint8Array = "", status = 200, type = ""): Response => ({ status, type, body: new Uint8Array(Buffer.from(body as string)) })
export const offline = (): never => { throw new Error("no network") }

export type TestHost = Host & { asked: string[]; sent: string[]; slept: number[]; root: string }
export const testHost = (web: (url: string, method: string) => Response = offline): TestHost => {
  const root = folder(), asked: string[] = [], sent: string[] = [], slept: number[] = []
  return {
    root, asked, sent, slept, version: "test", temp: join(root, "temp"), now: () => 1_794_320_474,
    sleep: (ms) => { slept.push(ms) },
    http: (method, url, _, body) => { asked.push(`${method} ${url}`); if (body) sent.push(body); return web(url, method) },
    encode: (path, samples) => {
      const { stdout, stderr } = spawnSync(ENCODER, { input: new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), maxBuffer: 1e9 })
      appendFileSync(path, stdout)
      return JSON.parse(stderr.toString())
    },
    md5: (data) => new Uint8Array(createHash("md5").update(data).digest()),
    files: {
      exists: existsSync,
      age: (path) => (existsSync(path) ? (Date.now() - statSync(path).mtimeMs) / 1000 : null),
      read: (path) => (existsSync(path) ? new Uint8Array(readFileSync(path)) : null),
      write: (path, data) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data) },
      overwrite: (path, data) => { const file = openSync(path, "r+"); writeSync(file, data, 0, data.length, 0); closeSync(file) },
      copy: copyFileSync, rename: renameSync,
      makeFolder: (path) => { mkdirSync(path, { recursive: true }) },
      remove: (path) => rmSync(path, { force: true }),
      removeFolder: (path) => { try { rmdirSync(path) } catch {} },
    },
  }
}

/** Makes a file look as if it had been written `days` ago */
export const older = (path: string, days: number) => { const then = Date.now() / 1000 - days * 86400; utimesSync(path, then, then) }
