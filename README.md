# CDR

> **Insert a CD. Get a perfect copy in your own library.**

CDR is a CD ripper for macOS. Set it up once; from then on, insert a CD and it
finds the album on MusicBrainz, reads every track, checks it against
AccurateRip, files tagged FLAC into your music library, tells Jellyfin to pick it
up, and ejects the disc. You don't
need to know about read offsets or C2 errors to get a perfect copy.

## Features

- **Verified rips**: every track is checked against AccurateRip, and the
  album gets a verdict: Perfect, Verified, or which tracks to check.
- **Fast**: reads at the drive's full speed and only rereads when a track
  can't be confirmed. "Read every track twice" is there for discs AccurateRip
  doesn't know.
- **Read offset handled for you**: from AccurateRip's list of drives, or worked
  out from the discs you rip.
- **Your library, open files**: FLAC with standard tags and cover art, named
  like MusicBrainz Picard does (`Artist/Album (Year)/01 - Title.flac`), with
  a `rip.log` you can check later.
- **Jellyfin**: rescans its music libraries after each rip. Sign in once;
  CDR doesn't keep your password.
- **Pick the right release** when MusicBrainz knows several pressings, or type
  the tags in for a disc it doesn't know.
- English and Chinese.

## Install

With Homebrew (macOS 14+):

```sh
brew tap monk-studio/tap
brew install --cask monk-studio/tap/cdr
```

Or download the DMG from
[Releases](https://github.com/monk-studio/cd-ripper/releases). It is signed
and notarized.

You'll need a USB CD, DVD or Blu-ray drive: Macs don't have one built in.
CDR is tested on the LG BP71N; other drives work too.

On first use, macOS asks whether CDR may read removable volumes; allow it.
To have CDR open when you insert a CD, choose it in System Settings under
"When you insert a music CD"; CDR takes you there.

## From source

Requires Xcode 27, Node and pnpm. The interface is built with
[Enso](https://github.com/monk-studio/enso), which pnpm installs.

```sh
pnpm install
open CDR.xcodeproj     # and run
pnpm test              # the core and the interface
pnpm test:mac          # the real app, ripping a disc made of files
```

To run it from Xcode, choose your own team under Signing & Capabilities; the
tests need none.

## Layout

```
core/            TypeScript: reading, verification, tagging, library output
app/             TypeScript: the interface, in Enso
native/          Swift: the drive, files, network, the FLAC encoder
test/
docs/vision.md   what CDR promises
docs/spec.md     what the ripper does and why
release.sh       notarized build, GitHub release, Homebrew cask
```

## License

[MIT](LICENSE).

The license covers the code, not the services it talks to. AccurateRip belongs
to Illustrate, who let CDR use it while CDR runs on donations. If you publish
your own version, ask them for permission yourself and change the User-Agent
(`userAgent` in `core/host.ts`), which MusicBrainz also uses to tell apps apart.
