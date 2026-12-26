# sssketch

sssketch takes rifffs from [Endlesss](https://endlesss.fm/), helps you arrange them into a track, and exports files that are easy to finish in a full DAW.

It's a desktop app for macOS, built on Electron with a real-time native audio engine (JUCE) for playback and (basic) plugin hosting.

**Status:** early beta. Expect rough edges — see [Known issues](#known-issues).

This app isn't affiliated with or endorsed by Endlesss or Hablab London. Use at your own risk. AI disclosure: this codebase is AI-generated, see [AI_DISCLOSURE.md](AI_DISCLOSURE.md). The latest unreleased work is in the [changelog](CHANGELOG.md).

![sssketch arranger view](docs/screenshots/app.png)

## Installing

Latest version: **1.8.0** (macOS 12 or newer)

- [**sssketch-1.8.0-arm64.dmg**](https://github.com/ellinglien/sssketch/releases/download/v1.8.0/sssketch-1.8.0-arm64.dmg) — Apple Silicon (M1/M2/M3/M4)
- [**sssketch-1.8.0-x64.dmg**](https://github.com/ellinglien/sssketch/releases/download/v1.8.0/sssketch-1.8.0-x64.dmg) — Intel (most Macs from 2020 or earlier)

Not sure which? Apple menu → About This Mac names the chip. Picking the wrong one does no harm: it just won't open.

Drag `sssketch.app` from the `.dmg` into Applications. It's signed and notarized, and it checks for updates itself (it asks before downloading one). Older versions and their notes are on the [Releases page](../../releases).

**Windows:** there's an untested [preview](../../releases/tag/windows-preview). It isn't signed (click **More info**, then **Run anyway**), doesn't update itself, and the phone remote can't play stems there yet. Please [tell us](../../issues) what breaks.

## What you need

- **An Endlesss account**, really. You can drag in any stems without one, but discover and radio work from your riff library, and the easy way to fill it is to click "import", log in and sync your jams. sssketch asks before the first big sync, because it can be a lot of audio.
- **LORE** is optional. If you already have an [OUROVEON](https://github.com/OUROcorp/OUROVEON) LORE archive, gear menu → `change riff archive location…` reads it directly.

## What it does

- **re-one** — after an import, mark where each loop really starts. The downloaded audio isn't changed.
- **tidy up** — groups similar-sounding stems onto shared buses and says what each one is (drums, bass, back or front). It guesses; you approve or ask for another go.
- **sketch, arrange, map** — three views of the same arrangement (Tab switches). Sketch out a rough order of rifffs, fine-tune in arrange, or work zoomed out in the map. The first rifff you add sets the tempo.
- **a built-in sound toolkit** — filter sweeps, reverb sends and volume curves per clip, drawn in an automation lane, plus white-noise risers.
- **discover and radio** — discover rolls up stems from your library that should work together: keep the ones you like, reroll the rest. Radio is discover on a clock, swapping a layer at a time so it slowly drifts through your library.
- **EEEDIT and Cross** — edit inside a single riff, or combine two riffs into a new one.
- **advanced features** (gear menu, off to start) — VST3 and Audio Unit plugins, recording, and a phone remote for discover and radio.

## Exporting

From the project menu:

- **export mix** — one stereo file of the whole arrangement.
- **export stems** — one file per bus or per stem, all starting at bar one so they line up anywhere.
- **export project…** — a real Ableton Live 12 or REAPER project, with your buses as tracks.

Toolkit moves are baked into the audio by default, or can go out as automation on the DAW's own stock devices (editable there, but it won't sound identical). Plugins only survive in mix and stem audio, not in a project.

## Your files and privacy

- **`~/Music/sssketch`** — your sketches and the riff library database.
- **`~/Library/Application Support/sssketch`** — settings, caches and the audio of every synced riff. This one can grow to many gigabytes.

To uninstall, drag `sssketch.app` to the Trash, and delete those two folders if you want everything gone.

sssketch has no accounts, analytics or crash reporting. It only talks to Endlesss (while you're logged in; your password is never stored), GitHub (to check for updates), ell.ing (only if you enter a hearts key, for the web radio) and your own phone (only with the phone remote on, on your local network). Library analysis runs on your Mac.

## Known issues

- Audio recording feels buggy as hell. I just wanted to see if I could add it really, but right now it's not very fun to use yet.
- Not all plugins will work, and they won't carry into project exports.
- If the phone remote can't connect, your router may be keeping devices apart (common on guest and mesh networks). A VPN like [Tailscale](https://tailscale.com/) on both works around it.

[Open an issue](../../issues) if you hit something.

## Acknowledgments

[Endlesss](https://endlesss.fm/) rules. When I first downloaded it to my phone in 2020 it changed my relationship with music for the better, instantly connected me with a world of amazing people, and finally made me think of myself as a musician. Thank you to Tim Exile and the Endlesss team
for building it, and thank you to Imogen Heap and Hablab London for resuscitating it after the closure.

sssketch would not exist without [OUROVEON](https://github.com/OUROcorp/OUROVEON), an open-source toolkit for the Endlesss ecosystem created by @ishani, who reverse-engineered Endlesss's backend and released that work openly. Parts of sssketch's Endlesss integration are read directly from OUROVEON's source and ported. [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) lists exactly which, along with the libraries sssketch is built with (JUCE, Ableton Link, Rubber Band, zita-rev1, Electron, React and more).

## License

[GPL-3.0-or-later](LICENSE).
