import { build } from "vite"
import { defineConfig } from "vitest/config"

// Xcode builds in the mode "native": the whole app in one file, put into the app next to what is already there. The core
// runs in a context of its own (native/Core.swift), so it is a file of its own, built right after
export default defineConfig(({ mode }) => {
  const file = (entry: string, name: string) => ({ emptyOutDir: false, lib: { entry, formats: ["iife" as const], name, fileName: () => `${name}.js` } })
  let out = ""
  return {
    build: mode === "native" ? file("app/native.ts", "app") : mode === "core" ? file("core/worker.ts", "core") : {},
    plugins: mode === "native" ? [{ name: "core", configResolved: (config) => { out = config.build.outDir }, closeBundle: async () => { await build({ mode: "core", logLevel: "warn", build: { outDir: out } }) } }] : [],
    test: { globalSetup: "test/flac/setup.ts" },
  }
})
