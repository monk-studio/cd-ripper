# CDR

## Vision

"Insert a CD. Get a perfect copy in your own library." `docs/vision.md` says
what that promises (accurate, fast, intuitive) and how to use it to decide
unclear choices.

## Behaviour spec

`docs/spec.md` says what the ripper does and why: reading, verification,
offset, verdicts, output, logs, external services, known limitations. Read it
before changing behaviour, and update it in the same commit when you do.

## How it is built

A Mac app in Enso (our framework, checked out at `../enso`; its docs are in
that repo). `package.json` pins one of its commits on GitHub: push Enso first,
then move the pin.
TypeScript decides everything; Swift does what only the system can, or what
is heavy.

- `core/` runs in JavaScriptCore contexts of its own, off the main thread
  (`native/Core.swift`), and blocks like ordinary code: every native call
  returns its answer. `core/host.ts` is all it needs from outside, so tests run it
  in Node. `core/worker.ts` is its entry in the app, `core/asks.ts` what the
  interface can ask it. There are two contexts: "disc", and "side" for what must
  not wait for a rip.
- `app/` is the interface. It reaches the core only through `Backend`
  (`app/backend.ts`), which tests replace.
- FLAC frames come from macOS's own encoder (`native/Flac.swift`); the container,
  tags and cover are written in `core/flac.ts`.
- What the interface says is in `app/words.json`, by the English phrase; the
  system menus are in `native/*.lproj/words.json`.
- Test builds take a folder of WAV files as the disc: `CDR_IMAGE` (and
  `CDR_DATA`, `STORE` for their data). `rips/` (git-ignored) has real ones.

## Releasing the Mac app

`./release.sh` releases the version in `CDR.xcodeproj` (`MARKETING_VERSION`;
bump it first). It runs `asc publish-web cdr --skip-upload` (the `asc` CLI,
`~/@monk-studio/asc`; `bun run install-bin` there after changing it), which
archives the app with Xcode, signs it with Developer ID and the hardened runtime,
and notarizes and staples the app and its DMG with the App Store Connect API key from
`asc login`. Then it
publishes the DMG as GitHub release `v<version>` (`gh`) and updates
`Casks/cdr.rb` in the Homebrew tap, github.com/monk-studio/homebrew-tap,
checked out at `../homebrew-tap`. The repo is public on GitHub
(github.com/monk-studio/cd-ripper); use `gh` for it.

The bundle id is `com.monk-studio.cdr`; don't change it after a release,
since permissions and settings are tied to it.

## Reference sources

Other rippers' source, for studying how they solve the same problems. Read
for ideas only: XLD's files say "All rights reserved", so copy no code.

- **XLD 20250302** (build 157.2): `~/oss/sourceforge/xld`. The same version
  as the XLD.app we benchmark against. Ripping is in `XLD/XLDCDDABackend.c`
  (drive I/O), `XLD/XLDSecureRipperEngine.m` (secure mode) and
  `XLD/XLDController.m` (offset list lookup).
- **CUETools** (CTDB client): `~/oss/github/gchudov/cuetools.net`. The CTDB
  lookup protocol is in `CUETools.CTDB/CUEToolsDB.cs`.
