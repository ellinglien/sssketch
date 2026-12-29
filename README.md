# sssketch

sssketch takes rifffs from [Endlesss](https://endlesss.fm/), helps you arrange them into a track, and exports files that are easy to finish in a full DAW.

It's a desktop app for macOS, built on Electron with a real-time native audio engine (JUCE) for playback and (basic) plugin hosting.

**Status:** early beta. Expect rough edges.

This app isn't affiliated with or endorsed by Endlesss or Hablab London. Use at your own risk. AI disclosure: this codebase is AI-generated, see [AI_DISCLOSURE.md](AI_DISCLOSURE.md). The latest unreleased work is in the [changelog](CHANGELOG.md).

**Watch the walkthrough** (28 min):

[![sssketch walkthrough on YouTube](https://img.youtube.com/vi/m5ecbPhgrgw/maxresdefault.jpg)](https://www.youtube.com/watch?v=m5ecbPhgrgw)

![sssketch arranger view](docs/screenshots/app.png)

## Installing

Latest version: **1.8.0** (macOS 12 or newer)

- [**sssketch-1.8.0-arm64.dmg**](https://github.com/ellinglien/sssketch/releases/download/v1.8.0/sssketch-1.8.0-arm64.dmg) — Apple Silicon (M1/M2/M3/M4)
- [**sssketch-1.8.0-x64.dmg**](https://github.com/ellinglien/sssketch/releases/download/v1.8.0/sssketch-1.8.0-x64.dmg) — Intel (most Macs from 2020 or earlier)

Not sure which? Apple menu → About This Mac names the chip. Picking the wrong one does no harm: it just won't open.

**Windows:** there's an untested [preview](../../releases/tag/windows-preview). It isn't signed (click **More info**, then **Run anyway**), doesn't update itself, and the phone remote can't play stems there yet. Please [tell us](../../issues) what breaks.

## Useful stuff

- **re-one** — a quick way to mark where each loop starts when you import it from your Endlesss history. 
- **tidy up** — a process to group similar-sounding stems onto shared buses. This is to prevent it being such a mess when you switch over to a real DAW.
- **sketch, arrange, map** — three views of the same arrangement. Sketch is for creating a rough order of rifffs, Arrange is a more familiar DAW layout, and Map is for a more birds-eye view
- **discover and radio** — a super fun way to explore your Endlesss history. It calls up stems semi-randomly so you can layer them and find interesting combinations. Radio is an automated version of this, just press play and listen for interesting combinations.

## Exporting

From the project menu:

- **export mix** — one stereo file of the whole arrangement.
- **export stems** — one file per bus or per stem, all starting at bar one so they line up anywhere.
- **export project…** — a real Ableton Live 12 or REAPER project, with your buses as tracks.

## Your files and privacy

- **`~/Music/sssketch`** — your sketches and the riff library database.
- **`~/Library/Application Support/sssketch`** — settings, caches and the audio of every synced riff. Be prepared for this to get huge.

## Acknowledgments

[Endlesss](https://endlesss.fm/) rules. When I first downloaded it to my phone in 2020 it changed my relationship with music for the better, instantly connected me with a world of amazing people, and finally made me think of myself as a musician. Thank you to Tim Exile and the Endlesss team for building it, and thank you to Imogen Heap and Hablab London for resuscitating it after the closure.

sssketch would not exist without [OUROVEON](https://github.com/OUROcorp/OUROVEON), an open-source toolkit for the Endlesss ecosystem created by @ishani, who reverse-engineered Endlesss's backend and released that work openly. Parts of sssketch's Endlesss integration are read directly from OUROVEON's source and ported. [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) lists exactly which, along with the libraries sssketch is built with (JUCE, Ableton Link, Rubber Band, zita-rev1, Electron, React and more).

## License

[GPL-3.0-or-later](LICENSE).
