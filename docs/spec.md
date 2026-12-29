# CDR ripper specification

What CDR does when it rips a CD, and why. The pipeline is
`rip` in `core/album.ts`.

This document describes current behaviour, not plans. A commit that changes
behaviour updates the spec in the same commit. Decisions and measurements
behind the rules live in the GTD tickets (`CDR-n`), cited where useful.

## 1. Reading the disc

### 1.1 Drive access

- The disc is read through the platform's raw CD-DA interface, one sector
  (2352 bytes, 588 stereo samples) at a time, 32 sectors per request.
  On macOS: `DKIOCCDREAD` on `/dev/rdiskN`, which works while the system has
  the disc mounted.
- When the drive supports it, every read also returns C2 error pointers
  (2352 + 294 bytes per sector). Support is probed on first use.
- A request that fails is retried sector by sector, so one bad sector doesn't
  take its neighbours down.
- Sectors outside the audio area (lead-in, lead-out) can't be read. They are
  treated as silence and never flagged.
- Only one track is held in memory at a time.

### 1.2 Fast read first, verified by AccurateRip

Each track is read **once** at full speed. If its checksum matches
AccurateRip (v1 or v2, any pressing), the track is done.

*Why:* the drive's physical speed is the limit (on an LG BP71N: 7–10x near
the centre, 18x at the edge). A second read can't prove more than an
AccurateRip match already proves, and it doubles the time. Measured on the
same disc and drive: CDR 3:06, XLD's default secure mode 6:15, because XLD
always reads twice (CDR-4).

### 1.3 Secure mode

A track enters secure mode when AccurateRip doesn't confirm it (the disc
isn't in the database, or no pressing matches), or always with "Read
every track twice".

1. **Flush the drive cache**: read 2048 sectors (4.8 MB) at whichever end of
   the disc is further from the track, so the next read comes from the disc
   surface and not the drive's cache.
2. **Second full read** of the track.
3. **Compare**: a sector is unsettled if the two reads differ, either read
   had C2 errors, or either read failed.
4. **Re-read rounds**, up to 8. Each round flushes the cache (at full speed),
   then re-reads every unsettled sector. A sector settles when a read
   **without** C2 errors is identical to any earlier read of it. Identical
   reads that both carry C2 errors don't count: drives can repeat the same
   interpolated data.
5. **Slow rounds**: from round 5 on, the drive is slowed to its slowest
   speed for the re-reads and set back to full speed after each round. The
   flush stays at full speed. Drives ignore speeds below their minimum, so
   CDR asks for 1x, 2x, 4x and 8x in turn and keeps the first one the drive
   reports as lower than before (an LG BP71N ignores 1x and accepts 4x).
6. **Suspicious sectors**: whatever is still unsettled keeps the reading seen
   most often (preferring clean reads) and is reported by its position in the
   track.

After secure mode the track's checksums are checked against AccurateRip again.

### 1.4 Read offset

The read offset belongs to the **drive**, and every rip's audio is aligned to
it: corrected sample `n` is raw sample `n + offset`.

The drive offset comes from, in order:

1. **Set by hand** in Settings.
2. **Remembered** for this drive in `drives.json` (a database lookup or an
   offset learned earlier), in CDR's data folder (macOS:
   `~/Library/Application Support/CDR`).
3. **AccurateRip's drive database** (`DriveOffsets.bin`), looked up by the
   drive's model. The result is remembered.
4. **This disc alone**, when nothing above knows the drive: the offset at
   which this disc matches AccurateRip (below). It may be the pressing's
   alignment rather than the drive's, and the log says so.

If none of these gives an offset, the rip stops and asks for one.

**Pressing offset.** For every disc in AccurateRip, CDR also finds where this
disc's pressing lines up with the database: it reads about 11 sectors around
sector 450 of a track and searches ±4 sectors for the database's
offset-finding checksums, track by track until one matches. A disc can line
up with several pressings: CDR keeps every such offset, the one with the most
AccurateRip confidence behind it first (nearest to 0 on a tie). A sector that
matches at more than 8 offsets is too flat to tell and is skipped. On 鋼の錬金術師 the first match found was a
pressing with confidence 4–5 and the best one, 42 samples away, had 96. This
is evidence about the drive, not the drive offset itself.

**Learning.** Each disc's pressing offset is recorded for the drive. Once 3 or
more discs agree on an offset, and they outnumber all other offsets seen,
it becomes the drive's learned offset. A single disc never overrides an offset
set by hand or taken from the drive database.

*Why:* a disc matching AccurateRip at some offset only shows how its
pressing lines up with the pressing in the database. The same LG BP71N gave
+6 on one disc and −36 on another; its real offset is +6 (AccurateRip's drive
database agrees). Aligning each disc to its database match shifts the
track boundaries away from the disc's own layout (CDR-9). XLD instead looks
the model up in a list frozen at its release; it doesn't know the BP71N and
silently uses 0, which left its files 6 samples off (CDR-4).

### 1.5 What is ripped

- Audio tracks only. On an enhanced CD the audio ends 11400 sectors before
  the data session.
- A track's pregap belongs to the track before it (the AccurateRip
  convention). The hidden track before track 1 (HTOA) is not ripped.

## 2. Verification

### 2.1 AccurateRip

- Disc IDs are computed from the audio tracks' start sectors and the audio
  lead-out; the CDDB ID uses all tracks.
- Checksums v1 and v2 skip the first 2939 samples of the first track and the
  last 2940 of the last track, as AccurateRip does.
- A track matches if either checksum equals any pressing's entry, first at
  the drive offset. If nothing matches there, the checksums are also taken at
  each other offset where the disc lines up with a pressing, best first (from
  a few extra sectors read around the track). A match there counts as accurate,
  **other pressing**; the audio is still written at the drive offset.
- The highest confidence among matches is reported.

### 2.2 Disc verdict

| Verdict | When |
|---|---|
| **Perfect** | Every track matches AccurateRip. |
| **Verified** | No track matches AccurateRip (the disc isn't in it, or its pressing isn't), and every track read identically twice. |
| **Check** | A track has suspicious positions; or some tracks match AccurateRip and another, though it read the same twice, matches no pressing. The verdict names the tracks and why. |

*Why the second Check:* pressings differ across a whole disc, not on one
track. When the rest of the disc lines up with AccurateRip, a lone track that
doesn't is more likely a misread the drive repeats than a different pressing,
and two identical reads can't tell those apart. When no track matches, an
unknown pressing is the likely reason, and two identical reads are the best
evidence there is.

Per track the result is `accurate`, `accurate, other pressing`, `secure`,
`secure, not in AccurateRip's pressings` (the disc is in the database but no
track matched a pressing), `CHECK, other tracks match AccurateRip` (the second
Check above), or `SUSPICIOUS`.

## 3. Metadata

- **MusicBrainz**: the disc ID is computed as libdiscid does, from the audio
  session only. One request looks up the disc ID and falls back to a fuzzy
  match on the TOC. Results say which of the two they are.
- With several matching releases, the user chooses in a picker.
- A lookup that **fails** (network error, or a 503 after retries) is not
  treated as "unknown disc": when filing into a library, the rip stops. A disc
  MusicBrainz genuinely doesn't know is filed as unknown (§4.3).
- **Cover art** comes from the Cover Art Archive: the release's front cover at
  1200 px, else its release group's. A missing cover doesn't stop the rip.

## 4. Output

### 4.1 Audio files

- FLAC, 16-bit, 44.1 kHz, stereo, with the PCM MD5 in STREAMINFO.
- Fixed block size: STREAMINFO declares minimum = maximum block size
  (4608, what macOS's encoder uses). Decoders use it to find sample positions, and `flac -t` flags
  every frame otherwise.
- Cover embedded as the front-cover picture.
- Metadata order: STREAMINFO, tags, cover, 1 KB of padding.
- Reproducible: the same audio and tags always give the same bytes (tags
  are written in the order of the table below).
- Encoded by macOS's own FLAC encoder at its highest quality, and written as
  it goes.

### 4.2 Tags

Vorbis comments, named as MusicBrainz Picard names them, so library servers
group albums correctly. Empty values are left out.

| Tag | Value |
|---|---|
| `TITLE`, `ARTIST` | Track title and track artist credit |
| `ALBUM`, `ALBUMARTIST` | Release title and release artist credit |
| `TRACKNUMBER`, `TRACKTOTAL`, `TOTALTRACKS` | Position and count of audio tracks |
| `DISCNUMBER`, `DISCTOTAL`, `TOTALDISCS` | Medium position and count |
| `DATE`, `RELEASECOUNTRY`, `LABEL`, `CATALOGNUMBER`, `BARCODE` | Release details |
| `MUSICBRAINZ_TRACKID` | Recording MBID (Picard's naming) |
| `MUSICBRAINZ_RELEASETRACKID` | Track MBID |
| `MUSICBRAINZ_ALBUMID`, `MUSICBRAINZ_RELEASEGROUPID` | Release and release group |
| `MUSICBRAINZ_ARTISTID`, `MUSICBRAINZ_ALBUMARTISTID` | One value per credited artist |
| `MUSICBRAINZ_DISCID` | Always, even without a release |
| `COMPILATION=1` | When the release artist is Various Artists |

Without a release only the track numbering and the disc ID are written.

### 4.3 Library layout

- Default template: `{albumartist}/{album} ({year})/{discprefix}{track} - {title}`,
  plus `.flac`. `{discprefix}` is `2-` on multi-disc releases, so all discs
  share one album folder. Other placeholders: `{artist}`, `{disc}`.
- Unknown disc: `Unknown Artist/Unknown Album [<MusicBrainz disc ID>]/NN - Track NN.flac`.
- Every folder or file name is made safe for any filesystem a library may
  live on: `/ \ : * ? " < > |` and control characters become `_` (in values,
  so a title can't create a folder); trailing dots and spaces and leading dots
  are removed; Windows reserved names (`CON`, `COM1`, …) get a `_`; names are
  cut to 240 bytes on a character boundary; brackets left empty by a missing
  value are removed.
- `cover.jpg` (or `.png`), `rip.log` and `rip.json` go into the album folder.

### 4.4 Writing into the library

- All destinations are decided **before** reading. If any track already
  exists, the rip stops before touching the disc.
- Files are encoded in a local temporary folder, then copied into the library
  as a hidden `.<name>.part` file and renamed into place. The copy is retried
  3 times (1 s, then 2 s apart); a final failure leaves no partial file.
- **Stopping.** A rip can be stopped: with the Stop button. Reads
  stop within one 32-sector read, the track in progress is thrown away, and
  everything the rip put into the library is removed: the tracks filed so
  far, a cover it added, and the folders it created if they are left empty.
  Files that were there before are kept. The app then shows the disc ready
  to rip again. (A rip that fails for another reason keeps the tracks filed
  before the failure.)

*Why:* libraries usually live on network shares, and their servers scan
folders while we write. They should only ever see finished files.

### 4.5 Library servers

After filing, optionally:

- **Jellyfin**: rescan every library of type *music* (not films or shows).
  Signed in as an administrator, the only ones Jellyfin lets do that.

Each server is asked once every track is filed, before the log is written,
so the log says what it answered (§5). A failed rescan is recorded but doesn't
fail the rip: the files are already in place.

## 5. Rip log

Every filed album gets two records of the same facts.

- **`rip.log`**, for people: tool and date (UTC), drive, read offset and where
  it came from, the pressing offset when it differs, mode, release, disc IDs,
  AccurateRip pressings, what each library server said (`Library:  Jellyfin:
  scanning Music`, or why it wasn't rescanned); one line per track (start, length, CRC v1/v2,
  AccurateRip match, with `@offset` for another pressing, reads, C2, result);
  suspicious positions; each file's audio MD5; the verdict.
- **`rip.json`**, for tools, with `"format": 1`. Fields are only ever added;
  a change in meaning gets a new format number. `offset_source` is one of
  `manual`, `accurate-rip-drives`, `learned`, `this-disc`;
  `pressing_offset` (disc, and per AccurateRip match) is set when a pressing
  lines up elsewhere. `library_servers` (left out when none were asked) has
  `server` and either `scanning` (library names) or `error`.
- The audio MD5 is the FLAC STREAMINFO MD5, so a file can be checked against
  the log years later.
- Positions are written `m:ss.ff` (minutes, seconds, CD frames of 1/75 s).
- Reads: `1`, `2`, `2+Ns` (N sectors re-read), `2+Ns slow` (some re-reads
  at low speed).

## 6. External services

| Service | Rules |
|---|---|
| All | User-Agent `CDR/<version> (+https://monk-studio.com)`. No personal data. |
| AccurateRip | Agreed with Illustrate (2026-11-10, CDR-2): free while CDR is donation-funded, a $250–500/year licence if sold. Identify via User-Agent, cache where possible, **never submit**. The drive database is cached for 30 days. Each disc's entry is cached in `accuraterip/` in CDR's data folder: reused for 30 days, or 7 days when the disc wasn't in the database; when AccurateRip can't be reached, an older entry is used. |
| MusicBrainz | One request per disc. On 503, back off 2, 4 and 8 s. |
| Cover Art Archive | Thumbnails only (1200 px); originals can be tens of MB. |
| CTDB | Not used: AccurateRip is enough (decided 2026-11-19, CDR-2). |

## 7. Known limitations

- Enhanced-CD AccurateRip disc IDs are unverified on a real disc.
- No cache yet for MusicBrainz lookups.
- A drive missing from AccurateRip's drive database needs 3 agreeing discs
  before its offset is learned; until then each disc stands in for it.
- The cache flush runs even on drives without an audio cache (about 7% of
  secure-mode time on a BP71N).
- HTOA, CD-Text, ISRC and pre-emphasis are not handled; pre-emphasis is only
  shown in the TOC (CDR-5).
- A disc whose pressing isn't in AccurateRip can only be "Verified" by two
  identical reads, which a drive that misreads the same way twice would also
  pass.
- Memory: the rip holds about two copies of the track it's on (three in
  secure mode, which compares two reads), and JavaScript frees them when it sees
  fit: 200–350 MB in all while ripping a disc image, up to 440 MB in secure mode.
- Secure mode's behaviour on damaged discs is covered by simulated-fault tests
  only.

## 8. Mac app

### 8.1 No drive

Macs have no CD drive built in. While no optical drive is connected
(`drutil list` lists none), the start screen asks for one and names the drives
CDR is tested on (today the LG BP71N), adding that other USB drives work too.
A drive with no disc gets the usual "Insert an audio CD".

Reading a disc and looking it up takes several seconds; the screen says so
meanwhile. If either fails, it says why and CDR tries again 5 seconds later.

### 8.2 The first time

Until it has been gone through once, CDR shows a setup screen: the library
folder (required), what macOS does when a music CD goes in, and a Jellyfin server
(optional). *Start* ends it, and rips the disc that is already in.

macOS keeps what a music CD opens in `com.apple.digihub`. CDR reads it and has a
button to that page of System Settings, where the user can choose CDR; it doesn't
write the setting itself. If another app opens, the main window says so, since
that app would read the disc at the same time.

### 8.3 One disc after another

With *Rip and eject on its own* (on by default), a disc is ripped as soon as it
is read, and ejected once it is filed, whatever the verdict. The result stays on
screen until the next disc goes in, which starts on its own too.

It waits for the user instead when:

- MusicBrainz doesn't know the disc, or only guesses from its TOC (§3): the
  files could end up under the wrong album. When it knows the disc in several
  releases, the first is used.
- The album is already in the library, or the library folder isn't there (a
  share that isn't connected). Ripping by hand is refused then too.
- A rip was stopped. A rip that failed leaves the disc in the drive.

### 8.4 Settings

Settings (⌘,) holds what most users set once. Each setting is saved as it
changes and applies to the next rip.

- **Library**: the library folder, and the file-name template (§4.3). An
  empty template means the default; the hint shows where a sample track
  would go.
- **Ripping**: *Rip and eject on its own* (§8.3); what inserting a CD opens
  (§8.2); *Read every track twice* (secure mode, §1.3), off by default;
  and the read offset. Empty means automatic (§1.4, steps 2–4); a number is
  the offset set by hand (step 1). Anything else, or beyond ±3000 samples,
  is refused, and Rip won't start until it is fixed.
- **Servers**: a Jellyfin address, user name and password. *Sign In* trades the
  password for an access token and forgets it. The token is kept in the macOS
  Keychain (service `com.monk-studio.cdr`, account `jellyfin`), never in the
  app's settings file, and *Sign Out* ends it. An account that can't scan
  libraries is refused right away, not after a rip. An API key saved by an older
  version works as a token. While signed in, every finished rip (any verdict)
  asks Jellyfin to rescan (§4.5); the result shows in the footer.

*Why:* the defaults are right for most discs (see `docs/vision.md`), so
these stay out of the main window.
