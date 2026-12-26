# sssketch — agent handoff

Read this before touching code. It's a map of the project and a list of things that have
already burned a session — re-reading `git log` and the specs in `docs/superpowers/` will
tell you *what* was built; this file is about *how this codebase actually behaves*.

## What this is

An Electron + React desktop app (macOS-first) for arranging Endlesss "rifff" stem exports
into a timeline/DAW-like project, with real-time playback and plugin hosting handled by a
separate native JUCE/C++ audio engine subprocess. Formerly named **ssstitch** — renamed to
**sssketch** on 2026-08-01 (repo, app id, project filenames `.sssketchproj`, all internal
`namespace`/identifiers). If you see "ssstitch" anywhere outside `docs/superpowers/specs/`,
`docs/superpowers/plans/`, or `native-engine/PHASE*_FINDINGS.md` (deliberately preserved as
historical records), that's a bug — the rest of the rename was exhaustive.

## Running it

```bash
npm run dev          # electron-vite dev — hot-reloads the Electron/React side only
npm run typecheck    # tsc, node + web configs
npm run lint         # eslint --cache .
npm test             # vitest run (TypeScript/shared logic only)
```

The native engine is a **separate build**, not part of `npm run dev`:

```bash
cd native-engine && cmake -B build && cmake --build build
```

Then run its own test suite (JUCE `UnitTestRunner`, compiled into the same binary):

```bash
native-engine/build/sssketch_engine_artefacts/sssketch-engine.app/Contents/MacOS/sssketch-engine --test
```

`--test <name>` runs only the tests whose name or category is `<name>` (e.g. `--test ChannelChainRegistry`):
handy for looping one suite under stress or AddressSanitizer.

**Build type (optimisation).** The Makefile generator is single-config: optimisation comes from
`-DCMAKE_BUILD_TYPE=...` **at configure time**, and `cmake --build ... --config Release` does nothing.
A plain `cmake -B build` (the local default above) has an empty build type: JUCE still defines `NDEBUG`,
so asserts are off, but there is no `-O` at all, i.e. an unoptimised build. That's fine for local
iteration. **Shipped** engines are Release (`-O3`, `NDEBUG`): `release.yml` and
`scripts/build-x64-test.sh` configure with `-DCMAKE_BUILD_TYPE=Release` (engine and bridge). Until
2026-10-01 they didn't, and every release shipped the unoptimised build: an offline render of 8 stems
over 35 s took ~0.95 s, against ~0.11 s at Release, with bit-identical output. `scripts/rebuild-app.sh`
and `npm run build:mac` package whatever `native-engine/build` is configured as, so for a locally packaged
app that should perform like a release, configure that dir with `-DCMAKE_BUILD_TYPE=Release` (one-time;
`cmake -B build -DCMAKE_BUILD_TYPE=Release`, then rebuild). The Faust sources keep `-ffp-contract=off`, and
nothing may use `-ffast-math`/`-Ofast` (see `native-engine/CMakeLists.txt`), so `FaustStageTests`'
bit-exact golden match holds at `-O3` too. Use `-DCMAKE_BUILD_TYPE=Debug` for an asserting build. An
out-of-tree build (e.g. ASan in a temp dir) needs `SSSKETCH_GOLDEN_DIR=<repo>/native-engine/test/golden`
for `FaustStageTests` to find its vectors.

**The single most expensive mistake made in this codebase's history:** the native engine does
NOT hot-reload, and it's only spawned once at app startup (`startPlaybackEngine()` in
`src/main/index.ts`). After editing anything under `native-engine/Source/`:
1. Rebuild it (`cmake --build build`) — do this immediately, not "later."
2. **Fully quit (Cmd+Q) and relaunch** the Electron app. A renderer reload is not enough —
   the engine subprocess itself needs to restart to pick up the new binary.

If you're testing against a *packaged* build (`dist/mac-arm64/sssketch.app` or similar from
`electron-builder`), know that it's a completely separate, frozen artifact — rebuilding
`native-engine/` or running `npm run dev` never touches it. Rebuild the package itself
(`npm run build:mac` / `dist:mac`) if that's genuinely what needs testing. Prefer `npm run dev`
for iteration; only use a packaged build when you specifically need to test packaging/signing.

## Architecture

```
Electron main (src/main/)  <---IPC--->  Renderer/React (src/renderer/src/)
        |
        | spawns + talks to over a local socket (engineClient.ts / IpcServer.cpp)
        v
Native engine subprocess (native-engine/, JUCE/C++, built separately)
```

- **`src/main/`** — Electron main process. File I/O, project save/load (`projectFile.ts`),
  audio import (`importRifff.ts`), plugin scanning (`pluginScan.ts`, `runFullScan.ts`,
  `pluginCatalog.ts`), the riff library integration (`riffLibraryStore.ts`, `riffLibrarySchema.ts`,
  `riffLibrarySync.ts`, `riffLibraryWriter.ts` — sssketch's own self-built, always-on riff-sync
  database, plus an optional connection to a real external LORE-synced archive if the user already
  has one), and the engine subprocess lifecycle (`engineProcess.ts` spawns it, `engineClient.ts`
  talks to it, `playbackEngineLifecycle.ts` wires it into app startup). Every `ipcMain.handle(...)`
  call in `index.ts` is the full IPC surface — grep there first when tracing a feature end to end.
- **`src/preload/`** — thin bridge exposing `window.rifffApi` to the renderer. Any new
  IPC channel needs a matching entry here.
- **`src/renderer/src/`** — the React UI. `state/store.ts` is a single reducer (see its
  action types for the full list of things that can happen to a project); `state/
  StoreContext.tsx` wires that reducer plus several derived contexts (plugin catalog, scan
  progress, etc.) into React. `components/` is mostly presentational; `audio/` holds
  browser-side (Web Audio) analysis and caching — see "Analysis caches" below.
- **`src/shared/`** — pure, framework-agnostic TypeScript imported by *both* main and
  renderer (and mirrored in spirit by native-engine C++ in a few places — see "Wire format
  twins" below). This is where you want new logic to live if it doesn't need Electron or
  DOM APIs: it's the only layer with real unit test coverage by convention.
- **`native-engine/`** — a JUCE `juce_add_gui_app` target (yes, GUI app, not console — see
  "Why the engine is a GUI app" below) providing real-time playback, plugin hosting (VST3 +
  AU), and offline rendering/export. Talks to Electron over a local socket server
  (`IpcServer.cpp`). Has several CLI modes on the same binary, dispatched in `Main.cpp`:
  `--test` (unit tests), `--serve <port>` (the real IPC server mode Electron spawns),
  `--scan-one-json <path>` (isolated single-plugin scan probe, see "Plugin scanning" below),
  `--render-test`, `--spike`, `--test-client`. Check `Main.cpp`'s argv dispatch before adding
  a new mode.

### Wire format twins

`EngineProject` (native-engine's C++ struct) and `buildEngineProject.ts` (the TS function
that serializes renderer state into the JSON blob the engine consumes over IPC) are a
**hand-synced pair, not code-shared**. If you change one side's shape, you must change the
other and every test that constructs either. This has been the single largest-blast-radius
kind of change all session (see the "Channel plugins Task 9" and "Plugin scan Task 9" work in
`docs/superpowers/plans/`) — go file by file, methodically, when touching this boundary.

### Analysis caches (`src/renderer/src/audio/`)

Several path-keyed caches (`peakCache.ts`, `bandEnergyCache.ts`, `pitchCache.ts`) decode a
stem's audio once and memoize the result by file path — because the same stem's waveform/
glyph can render in many places at once (shelf, library browser, timeline, inspector) and a
naive implementation would re-decode+re-analyze on every mount. When adding a new per-stem
analysis, follow this pattern (cache by path, evict on rejection so a transient failure
doesn't permanently poison it) rather than decoding inline in a component. `peakCache.ts`
specifically computes peaks AND zero-crossing brightness from the *same* decode — don't split
that back into two decodes for two cheap derived values.

### One running app (single-instance lock)

`src/main/singleInstance.ts`'s `claimSingleInstance()` runs at module load in `index.ts`, before
`app.whenReady()`. Two copies of the app meant two playback engines playing the same project a few
ms apart (comb filtering that sounds like underruns). A second launch calls `app.exit(0)` (not
`quit()`: it must never reach `whenReady`, open the databases or spawn an engine), and the first
instance's `second-instance` handler brings its window forward. The `whenReady` handler also
returns early when `isPrimaryInstance` is false. Keep that check first if you restructure startup.

### Stopping the engine: the `transport-stopped` handshake

Stop is confirmed, not fire-and-forget, because a Web Audio preview (Shelf tile, import riff,
loop folder, backup) must not start until the arrangement is actually silent. The renderer's
`engine-stop` IPC goes through `src/main/engineStop.ts` (one shared, token-correlated request for
concurrent callers): main sends `stop { token }`, and the engine answers
`transport-stopped { token, stopped }` once the audio callback has finished its 15 ms halt fade.
`stopped: false` means a newer Play (or arming a recording) superseded it
(`playSupersedingStops` in `IpcServer.cpp`). When the audio device isn't rendering at all, the
engine answers at once instead of waiting for a fade that can't run (`native-engine/Source/
HaltAck.h`). `EngineClient` removes a waiter that times out, so it can't take a later reply.
Renderer callers use `pauseArrangementBeforeShelfPreview()` (`audio/shelfPreviewHandoff.ts`),
which resolves `true`/`false` and never rejects: on `false`, don't start the preview, but don't
skip unrelated work either (an import riff's stems still download).

### Disable, Mute and Solo: three layers

- **Disable** is `state.mute` (stem keys): saved with the project, in exports, undoable
  (`TOGGLE_MUTE`, `SET_GROUP_MUTE`).
- **Mute** is `state.mixerMute` (stem and riser keys): what a row's `m` writes
  (`SET_CHANNEL_MUTE`). Temporary: not saved (`serializeProject` drops it), not in exports, not
  an undo step (`history.ts` lists it as transient and pins it across undo/redo).
- **Solo** is `state.mixerSolo` (the exact keys allowed through, or `null`): temporary like Mute,
  and separate from both, so clearing Solo restores the exact Mute state underneath. It's drawn
  blue (`--ra-solo-on`), the one chrome colour Elling accepted outside audio information.

Only the engine snapshot sees Mute and Solo: `stateWithMixerMute()` (`state/mixerMute.ts`)
overlays them in `StoreContext`'s engine sync. Disable always wins. A riser's own saved `muted`
is legacy from the old row `m`: nothing sets it now, `risersForRowMute()` lights the row's `m` for
it, and unmuting the row clears it (`rowMuteToggleActions()` in `selectors.ts`).

### Phase lineage and the `.bakes` folder

A re-one (downbeat correction) is baked into new audio files, never into the source:
`src/main/bakeOffset.ts` renders a whole riff's stems as one all-or-nothing batch into
`<library root>/.bakes/<recipe>.baked.wav` (`bakeAssetsDir()` in `projectLibrary.ts`). A published
copy is never rewritten; a different rotation is a different file. Results don't come back in job order (WAVs render before
LORE stems), so always match them to stems by `path`. Each stem records where its audio came from
(`phaseSourcePath`) and how far it has been rotated (`phaseBars`). Each riff can carry a
`phaseLinkId`: a re-one moves exactly the riffs sharing it (`bakeTargetGroupIds()` in
`src/shared/bakePropagation.ts`). Auto-arrange's window copies keep their source's id, so they
follow it; a pasted riff or stem, an ungrouped stem and a Cross child get their own id and stay
independent, even when they point at the same file. Riffs saved before the field fall back to the
old path-based rule.

Auditioning never adopts a bake: Cross (`components/crossFromSketch.ts`) and a Discover seed
render a riff's live offset to `.bakes` and use those files without dispatching `APPLY_BAKE`, so
the project isn't edited or marked unsaved.

Two more places bake to a riff's rotation (`bakeToPhaseJob` in `reonedRotation.ts`, recipe-named
like every copy):
- **Late stems.** Importing a riff again merges stems that finished downloading since. When the
  riff was re-oned in between, they are baked to its rotation first (`rotateJoiningStems`,
  `audio/importResolvedRiff.ts`), all or nothing; if that fails they aren't added, and
  `ReoneNotice.tsx` says so. It also names the riffs of a batch import whose re-one failed.
- **Discover candidates from the seed's jam.** Seeding Discover from a project riff looks up each
  seed original's jam (`riff-library-stem-jams`, `src/main/stemJams.ts`) and keeps the rotation
  per jam (`discoverSeedPhase`, `src/shared/discoverSeedPhase.ts`; App's `discoverSeedPhase`
  state). A candidate from that jam, or one of the seed's own stems, resolves to a copy at the
  seed's rotation (`resolveCandidateStem(candidate, seedPhase)`), rendered, never adopted. Every
  Discover caller passes the phase, so rows, radio's warm-up and add share one cache entry.
  Candidates from other jams keep their own phase. The rules:
  - "Jam" is the riff index's on both sides (the jam of the riff a stem is mapped to,
    `findRiffForStemPath`), which is what every candidate's `jamCID` carries. Never
    `Stems.OwnerJamCID`: that is whichever jam first wrote the stem's row.
  - Only real jams carry a rotation (`isClockJam`). The discovered room and the Shared Feed's
    `shared:` jams collect stems of many jams with no clock between them.
  - The phase holds only while a seed row is in Discover (`activeSeedPhase`); it isn't reset by a
    project open, because Discover's rows (the seed's among them) stay through one.
  - Alignments are gathered into shared bakes (`createBakeBatcher`, `src/shared/bakeBatcher.ts`):
    each `bakeOffset` call with a LORE stem spawns an engine (about 0.4 s), so 8 rows rolled at
    once are one or two calls, not eight. A failed batch is baked again one job at a time. A
    failed alignment leaves its row unresolved and shows "couldn't line up a stem from <jam> ·
    skipped" (throttled to once a minute per jam).
  - An aligned candidate kept with Keep is a `.bakes` file with no Stems row, so the discovered
    room gives it a new `discovered-<uuid>` StemCID and copies the rotated audio. Its analysis,
    categories and favourite (all keyed by StemCID) don't carry over from the original.
- **A riff's rotation** (`sharedPhaseBars`) is the rotation most stems sound at, compared within
  each stem's own loop: a stem the rotation wraps to nothing for (a 1-bar stem in a riff re-oned
  by whole bars) joins as it is, with no copy and no lineage, and still counts as agreeing.

`.bakes` is a rebuildable cache. A copy is named by its recipe (`src/main/reonedRecipe.ts`: the
original's path, size and mtime, the rotation in samples, `BAKER_VERSION`), and a re-one bakes
from the stem's original (`phaseSourcePath`) by the total rotation (`phaseBars`), falling back to
the current file only while the original is away. So the same riff at the same phase, whether
re-oned, crossed or seeded into Discover, reuses one file. A saved lineage counts only while the
stem's file is a `.baked.wav` copy (`phaseLineage()` in `src/shared/reonedRotation.ts`); a stretched
one-shot drops it. A riff's first re-one gives it a `phaseLinkId`, so two riffs that merely reuse
one copy never move together. A copy a project names but that is missing is rebuilt from that
lineage when the project opens (`state/reonedRepairOnOpen.ts`) and before any export
(`ensureReonedCopiesForState`, `reonedRebuild.ts`, placed riffs only). It lands on the same name,
so the project isn't marked unsaved. One that can't be rebuilt shows "re-oned copy missing ·
rebuilds when its original is back" (`ReonedCopyMissingNotice.tsx`, the Inspector) and is retried
every 15 s while its original is unreachable. Each round first drops entries no stem in the open
project names any more (`reconcileReonedMissing`, also run when an open fails after its repair),
so the timer stops once nothing is left to retry. A copy rebuilt under a new name is repointed by
`REPAIR_REONED_PATHS` in the present and every undo and redo step (`history.ts`): it is the same
audio, and no undo step is added. Unused copies are cleaned by the launch notice
(`ReonedCopiesNotice.tsx`, from 200 MB, "not now" for 7 days) and the gear menu's "clean up
unused stem copies…". Their IPC (rebuild, library check, survey, clean, not now) is in
`src/main/reonedCopiesIpc.ts`, registered from `index.ts`. The same survey and clean also remove
EEEDIT's leftovers in `<library>/.shapes` (a crashed render's dot-named staging folder and preview
cache files, each more than a day old; `surveyShapes`/`cleanShapes` in `reonedUsage.ts`). EEEDIT's
renders themselves (`<uuid>.shape.wav` lanes, `<uuid>.shape-base.wav` bakes) are kept, never
cleaned: they can't be rebuilt (a bake doesn't even record what made it), so even one no project
names may still be needed. A copy named only by an EEEDIT recipe (`stem.shape.source`) is rebuilt
on open like any other, but not reported missing: nothing plays it.

"Used" means named by:
- the autosave or its aside snapshot, read first (a recover deletes the autosave; it is written to
  a temporary and renamed over, so it is never read half-written);
- any project file under the library root: the scan walks the whole tree (`reonedUsage.ts`), every
  `.sssketchproj` at any depth, dot-named and symlinked folders included (each real folder once),
  and every file in any `.backups` folder. It skips only `.bakes`, `.shapes`, `.samples-cache` and macOS's
  volume folders (`.Trashes`, `.Spotlight-V100`, ...), and stops at a folder it can't list or a
  symlink whose target is away. `isInsideLibrary` (`projectFile.ts`) uses the walk's own rule
  (`isReadByLibraryWalk`), so a project the walk doesn't read is remembered instead;
- a remembered outside project (`reonedCopiesStore.ts`, 50 kept). A store that can't be read is
  never written over; a corrupt one is moved aside to `reonedCopies.corrupt-<time>.json`, and the
  survey and the clean stop until that file is deleted;
- the open project, its undo history, Cross, Discover and Discover's undo and redo, and the open
  EEEDIT draft with its undo and redo (`state/reonedInUse.ts`);
- this session (`reonedCopiesSession.ts`, read again inside the `.bakes` lock at delete time):
  copies handed out, and copies named by any project text main handed to the renderer or wrote
  (open, library open, backup read or restore, autosave offer, save, autosave). That covers a
  project opened, recovered or saved while a clean's scan runs.

The survey and the clean read the library root once, for the scan and the delete alike.

A copy is deleted only if it is unused and more than a day old (`reonedUsage.ts`). Rules:
- Bump `BAKER_VERSION` whenever the baker's bytes change (rotation, seam blend, `BakeStem.cpp`).
  `bakeOffset.test.ts`'s golden hashes fail with "baker output changed: bump BAKER_VERSION".
- Anything new that can hold a stem path, such as a new session type or a new saved file, must
  join the used set.
- A failed bake never deletes a copy it didn't create.
- Never delete outside `.bakes` (and `.shapes`' leftovers, never its renders), and leave the legacy
  `.sssketch-bakes/` folders alone.
- `bakeOffset` and the scans are async and yield between stems and slices: the library is often
  on a USB drive.

Known limit: the scan finds a copy name only as plain text. A name inside a plugin's base64
state (or any other encoded blob in a project) isn't seen, so a plugin that stored a `.bakes` path
in its own state doesn't keep that copy. No shipped feature puts one there.

Costs, known and accepted:
- **The `.bakes` lock is held for the whole delete phase** (`cleanBakes`: the re-survey and every
  unlink). The scan runs outside it, but while the delete runs, every bake waits: a re-one, a
  Cross or Discover-seed audition, an export's rebuild and the missing-copy retry.
- **A rebuild spawns one engine per riff** (`rebuildReonedCopies` runs riffs one at a time, and
  each riff with Ogg/LORE stems to render gets its own engine process via `bakeNativeJobs`). A
  project with many missing LORE copies opens slowly; WAV stems are rotated in-process.
- **The missing-copy retry has no cap.** It runs every 15 s for as long as a copy is unreachable,
  but each round only sends the riffs that name a retryable copy, and main fails fast with an
  `access` check while the original or library is away, so a round costs a few file checks.

### Cross

Cross combines two selected riffs into a new one. Open it from exactly two riffs selected in
Sketch or the Shelf (`openCrossFromRiffs` in `App.tsx`); it's a full-window workspace like
Discover. The draft model is pure, in `src/shared/cross.ts`: the two parents, the center rows,
gains, mute/solo, undo/redo, and `assembleCrossRifff()`, which builds the committed riff (with
`phaseLinkId` set to its own id). `components/CrossPanel.tsx` is the UI. `state/useCrossPreview.ts`
plays a throwaway engine project under an engine-ownership token and restores the real project on
stop, Back or unmount. The draft is session-only and disposable (closing discards it), and nothing
in Cross touches the project until "add to shelf" / "add to timeline". That includes its tempo
control, which changes only `draft.targetBpm`.

### EEEDIT (one-riff editor; "Shape" in the code)

EEEDIT edits inside one riff: cut, move, copy, disable, repitch (Transpose, Detune, Formant), Rate
with Smooth or Raw, Reverse, Rotate, and offline treatments ("interventions") baked into a clip.
Opened from the Inspector with one riff selected, always available (deliberately not behind the
advanced features switch: the owner's call). The draft is pure, in `src/shared/shape.ts` (fragments, transforms, undo and
redo, the saved recipe `stem.shape`); `components/ShapePanel.tsx` is the UI. Like Cross, it never
edits the project until "add to shelf" / "add to timeline" (its Cmd+S adds to the shelf); a save
that leaves the project (quit, New, open) or the Save item while it is open first adds an
unpublished draft to the shelf (`saveProjectBeforeLeavingNow` in `App.tsx`). Drafts are
session-only: no crash recovery for them. Cmd+Z goes to EEEDIT's history through `useClaimUndo`.

- **Rendering:** `src/main/shapeMaterialize.ts` renders through engine processes it spawns (at
  most two at once, never `--link`) with `render-shape-stem`, `render-shape-raw-source` and
  `render-shape-process-source` (`IpcServer.cpp`, `ShapeRender.cpp`), replying `*-result`.
  Preview and commit use the same float-WAV path; a commit is all or nothing. Staging folders sit
  beside their destination (a rename across volumes fails), and file work is async.
- **`.shapes`:** `<library>/.shapes` holds committed lanes (`<uuid>.shape.wav`), intervention
  bakes (`<uuid>.shape-base.wav`) and `.preview-cache` (1 GB, least recently used first). The
  renders are kept, not cleaned, because they aren't rebuildable; the re-oned copies cleanup removes
  only crashed render folders and old preview cache files (see above).
- **Preview loads:** `load-project` is fire-and-forget for everyone else. EEEDIT's previews use
  `engine-load-project-acked`: wrapped `{ token, project, fadeSwap }`, answered by
  `project-load-result` once the engine has published the project. `fadeSwap` is the swap dip
  (`Transport::requestSwapDip`): the output fades to silence over 3 ms, the load handler swaps under
  it and the next block fades back in. Nothing else dips: radio's staged swaps and live edits
  replace the project under full level. Separately, every Play from the app fades in over 3 ms
  (`play`'s `fadeIn`, sent by StoreContext, Cross, Discover and EEEDIT), after holding silent for
  the master stage's latency so the audio arrives at the start of the fade. A seek fades as before.
  Discover's and radio's Solo halts and resumes from the position reported before the halt, so it
  steps back up to the 15 ms halt plus one position update (about 33 ms): known, left as is.

### Held stems (Discover and radio, keys 1 to 9)

Nine slots, each holding one Discover candidate, to drop a known loop in quickly. Spec:
`docs/superpowers/specs/2026-11-22-held-stems-design.md`.

- **State:** `DiscoverSettings.heldStems` (`src/main/discoverSettingsStore.ts`), saved with the
  app, not the project; read through `normalizeHeldStems` (a bad or old file gives nine empty
  slots). App's `holdStem(index, candidate | null)` assigns or clears, merged onto the latest
  settings. The pure rules are in `src/shared/heldStems.ts`.
- **A slot has no kind of its own.** A held stem keeps the kinds of the row it was saved from,
  in its candidate's `slotKinds` (`heldStemFromRow`), and the row it adds takes them
  (`heldStemKinds`; a saved stem with none joins as `front`). So a stem saved from a bass row
  comes back as a bass row, and radio treats it as bass.
- **Keys** (`handleHeldKey` in `DiscoverPanel.tsx`, by `e.code`, not in a text field, no
  repeats): shift + number assigns the candidate of the row under the pointer (found by
  `[data-slot-row]:hover`, an attribute on `DiscoverSlotRow`'s root); a plain number plays;
  Cmd + number plays at once. `0` is no slot. The tiles are `components/HeldStemsStrip.tsx`,
  under the rows (click plays, Cmd-click at once, `x` clears).
- **Play** (`playHeldStem`): a row that holds the stem, or has it waiting to land
  (`rowHoldingStem`), is removed through `removeSlot`. Otherwise an empty row is added and the
  stem joins it.
- **Landing:** while radio runs, at the next **bar line** through `queueManualChange`, as every
  change the user makes there does (skip, random, nearby, add, duplicate, the phone); with Cmd or
  radio off, at once (`commitSlotPick`). The rule is `radioManualBarLanding`
  (`src/shared/radioManualChanges.ts`), wired in `stepRadioStage` (3) and the clock effect's
  `crossedManualBar`:
  - The user's ready changes (`barLine` on the queue entry) go out alone on their own stage, as
    cuts, aimed at the first bar line at least a beat ahead; the entries that stage carried are
    committed when the playhead crosses it, or when the engine's `applied` says it already
    swapped.
  - **The loop top instead** when no bar line is left in the lap, when a hole, a riser or a
    drop-out is armed (a stage at a bar replaces the live project, curves and all), and for a
    change that would lengthen or shorten the loop (a held stem longer than the loop): the
    engine adopts a staged project's loop length mid-lap.
  - A hook's and the intensity arc's landings, the density arc's adds and an artist change's
    turnover are radio's own moves and always take the loop top.
  - One stage at a time: radio's change held for the wrap is staged after the user's bar has
    landed; radio's cut already aimed at a bar goes first and the user's takes the next line.
    Neither is moved to the other's boundary or dropped.
- **The row is `radioAdded: true`**, gain 1 with no balance: it lands at the stem's levelled
  gain, radio may turn its stem over like any unlocked row, and the density arc may thin it
  (the arc removes only `radioAdded` rows).

On screen they are **pads**. The mouse's way to save: click a pad's number (`armedPad` in
`DiscoverPanel.tsx`), then a row; while a pad is armed each row with a stem shows a full-row
"save to pad N" button (`padSave`, `DiscoverSlotRow.tsx`). Escape or the number again cancels.

### Discover row clips

Spec `docs/superpowers/specs/2026-12-09-discover-row-clips-design.md`. A Discover row can carry a
`clip` (`DiscoverSlot.clip`, `src/shared/discoverRowClip.ts`): `anchorBars`, `inBars`, `outBars`
in loop bars (`outBars: null` is the loop's end). Outside its edges the row is silent; an edge
dragged back out repeats the stem. No clip is untouched, and such a row is built exactly as before.

- **To the engine:** `clipEngineFields` gives `buildEngineProject`'s `stemClips` option (by stem
  key), which replaces the riff's offset, left crop and played length for that stem. The toolkit's
  `originBar` is not moved: Discover's curves stay anchored at the loop top. The engine reads a
  negative `playedBars` as unset, so a window that ends before the anchor is played to the anchor
  (`playedBars: 0`) with a mute region over the rest. No engine change.
- **It is the row's:** the stored clip is never rewritten by a stem passing through. It is clamped
  to the stem and loop where it is used (`buildAndPushPreview`, the row's drawing).
- **Gestures** (`DiscoverSlotRow.tsx`, all with shift held on the waveform, so the plain vertical
  drag stays the level's): click is "start here" (a slip); a drag from within `CLIP_GRAB_PX` of an
  edge crops or extends it (any lap of the window); a drag from anywhere else moves the clip, or
  slips one that fills the loop; double-click resets. Snapped to the beat, at least one beat long
  (`MIN_CLIP_BARS`). The pure half is `clipGrabAt` and `dragClip`. A click waits
  `CLIP_CLICK_WAIT_MS` before it is asked for, so a double-click is one edit. Escape cancels a
  drag.
- **Edits** end in one `onClipEdit(clip)` call to `editRowClip` (`DiscoverPanel.tsx`): one undo
  step, and while radio plays a manual change on the next bar line. It rides the queue as a
  `SlotPick` with `clip` set and the row's own stem; the stage carries the clip
  (`RadioStageRequest.clips`), and `commitSlotPick` sets only the clip for such a pick. An edit
  made while another waits replaces it under the same undo step. Any new code that commits or
  counts queue entries as stem changes must skip `pick.clip`.
- **Drawing:** `discoverWindowLayout` takes the clip (`anchorBars`, `inBars`, `outBars`) and gives
  the rotation, the heard stretches per lap (`audiblePcts`) and the edges. The row cuts the silence
  out of its waveform layers with one mask on a wrapper (`audibleMaskGradient`); a row with no
  crop has no wrapper. A clip not heard yet (under a drag, a click waiting, an edit waiting for
  its bar line: `clipWaiting`, from the panel's `waitingClips`) is drawn dimmed in the row's place.
- **Resync:** one effect keyed on the rows' clips pushes the project after any change of one
  (commit, landing, undo, redo).
- **Fold mode:** a stem with a clip is left out of `stemCycleRows`, and its row shows no fold
  label or dot.
- **Nudge:** shift + left or right with the pointer over a row moves its clip a beat (alt: half),
  or slips one that fills the loop (`handleClipNudgeKey`, beside `handleHeldKey`). Not in a text
  field or on a slider, and not a key something else already took (`defaultPrevented`). `,` and
  `.` are the fine nudge (`FINE_NUDGE_MS`, 1 ms at Discover's tempo, as the arranger Inspector's):
  always a slip, always at once, one undo step per press. The row shows how far it sits off the
  half-beat grid ("+3 ms", `clipFineOffsetMs`) in its waveform's corner.
- **Leaving Discover** (`resolveDiscoverRifff`, the one path under add to timeline, add to shelf
  and keep): a row goes out as it was heard. `clipCarry` splits the clip in two:
  - the slip is baked into the audio, a rotated copy through the re-oned copies path
    (`rotateStemBy`, `discoverCandidateStem.ts`: recipe-named, with `phaseSourcePath`/`phaseBars`,
    on top of a seed-phase copy's rotation). A row whose bake fails is left out, with a notice;
  - what is left of a crop is a window. Arrange's left crop and played length are per riff, so
    the rows with no window stay one riff and each distinct window is a riff of its own, cropped
    (`assembleDiscoverAdd`), all the loop long. `ADD_TO_SHELF` (`more`) and
    `PLACE_LOOP_ON_TIMELINE` take them with `leftCrop`/`playedBars` in one step.
  - **Keep has no crop:** the library stores none, so keep saves the one riff with the slips baked
    and says "kept · crops left off". Baking silence into a file needs a render path that
    doesn't exist.
- **Pads:** a pad saves the row's clip with the stem (`heldClip`, `heldStemFromRow`'s third
  argument) and the row it adds gets it (`heldStemClip`, `playHeldStem`). Read through `parseClip`:
  an old or damaged pad has none. A row's candidate never carries `heldClip` (`heldStemCandidate`).
- **Silence guard:** a cropped row counts at its cover times the share of the loop its clip fills
  (`clipLoopShare`, `scaledCover`; the panel's `rowCoverShare`), in a pick (`rankCoverFor`'s
  `shareOf`, `RankCover.ownShare`), the density arc's removal and the intensity arc's rows. A row
  with no crop, slipped or not, counts exactly as before.

### Metronome

On/off and volume (`metronomeVolume`, drag the metronome button up/down) are app state, not saved
with the project. Main keeps the last `set-metronome` it sent (`src/main/metronomeSetting.ts`) and
re-sends it to a respawned engine, which otherwise starts at its own defaults. The button is one
component, `components/MetronomeButton.tsx`, used by the main transport and by Cross. The click has
no tempo of its own: the engine clicks at the loaded project's bpm, so during a Cross preview it
follows `draft.targetBpm` and after it the project's tempo (`PlaybackEngineTests`).

### Four categories

Stored roles and buses are unchanged; the UI shows four (drums, bass, back, front) through
`src/shared/stemCategory.ts`. Discover's mask kinds are the four: back and front rank by the dial
(`stemCategoryDial.ts`, `frontScoreCache.ts`), and a saved `'lead'` goes through `parseSlotKind`.
One model guesses (`stemCategoryModel.ts` + `.json`), trained offline by
`scripts/train-stem-category-model.mts` from a COPY of a library db, never a live one. Pass
`--stems-db` pointing at a COPY of the LORE archive db too, so archive stems get their jams. The
script refuses weights below `FLOOR` (front/back at least 0.6; drums/bass precision at least 0.5
through the shipped 0.8 rule). A model guess is stored with `Source = 'model:<CLASSIFIER_VERSION>.<version>'`
(`modelAutoCategorySource`). Readers take any model row (`PLACED_AUTO_CATEGORY_SQL`); the classifier
takes only the current tag (`currentAutoCategorySql`). So a retrain (a new `version`) or a
`CLASSIFIER_VERSION` bump re-guesses every stem not placed by a label or the mask, once, and the old
guess serves until then. The dev and packaged apps share the db, so two different versions re-guess
each other's rows on every switch. Labels write through the plain upserts (`upsertStemCategoryBus`/`Role`):
nothing trains on device, so a label write wakes nothing. The old centroid, nearest-neighbour and
zero-shot guessers are gone. The web radio imports `src/shared`, so renaming a shared export breaks
its build, and its branch `four-categories` in `ell.ing/radio` must merge together with this one.

### Better picks (key, level, balance)

Spec `docs/superpowers/specs/2026-11-21-picking-key-level-groove-design.md`. Three things ride
on every Discover and radio pick (`pickForSlot` in `DiscoverPanel.tsx`, the one `rankCandidates`
call; the web radio's `pick.ts` does the same), each absent-safe: without its input the ranking is
exactly what it was.

- **Key.** A candidate carries its riff's `Riffs.Root`/`Scale` (`riffRoot`, `riffScale`; the riff
  index stores them, `RIFF_INDEX_VERSION` in `discoverIndexCache.ts` rebuilds an older saved index
  once). `keyFit` (`src/shared/keyFit.ts`) scores two keys by shared notes; `rankCandidates`' `key`
  term (`KEY_WEIGHT` 2, a strong lean, not a rule) is the mean fit against the other sounding rows
  (`rankKeyFor`, `src/shared/discoverKey.ts`). Drums are exempt both ways. An unknown or chromatic
  key is neutral (0.5), never a clash: the stored key is evidence, not proof.
- **Level.** Main attaches `arrivalGain` (`stemLevel.ts`: down toward the library's 25th
  percentile of `loudnessLufs`, never up, floor 0.25) and `presence` to every roll
  (`attachLevelAndPresence`). It reads only the in-memory trait value table: when that table isn't
  current the attach is skipped (rows arrive at 1, no presence) so a roll never pays disk reads.
  A row's gain is the ordinary visible one. A row also keeps its `balance` (its gain over its
  stem's arrival gain, unclamped, set when the gain is dragged), so a boost survives rerolls and a
  hook's return; `landedLevel` applies it at a landing. `rowGainFor(row, stem)` gives the gain a row has for a
  given stem, and every landing goes through it (`commitSlotPick`), as do the staged engine project
  and `pushMasterLevel`, so an incoming stem is staged at the gain its row will have. Anything new
  that writes a stem's volume from row state must use `rowGainFor` with the stem actually sounding.
- **Balance.** `presence` (`stemPresence`, `radioIntensity.ts`: the mean of the intensity score's
  `busy` and `full` parts) is how much a stem demands. The `balance` term (`BALANCE_WEIGHT` 1) wants
  `1 - the strongest other row's presence`. Bass, back and front count; drums don't
  (`rankBalanceFor`, whose `countDrums` flag is for the next design's rotating focus).

Radio's density arc peaks at 3 or 4 rows (`DENSITY_PEAK`, `DENSITY_MAX` 4; the intensity arc's
ordinary peak follows), and a leg always aims at least one row away from where it starts. The web
index carries the same values as `kr`, `ks`, `g` and `p`, all optional.

**No long silence** (`src/shared/radioCover.ts`). A candidate's `cover` is its stem's
`activeFraction` (the share of its 100 ms hops that sound), attached with the level by
`attachLevelAndPresence`. `mixCover` estimates how much of the time a set of rows sounds
(`1 - product(1 - cover)`, as if their gaps were independent), and a mix must cover
`MIN_MIX_COVER` (0.75). An unmeasured stem counts as `UNKNOWN_COVER` (0.75 too: the rule acts only
on what was measured). Three decisions keep to it, each in one place and each absent-safe:
- a pick: `rankCandidates`' `cover` input (`rankCoverFor` over `rowsForFit`'s rows, drums
  included) leaves out candidates that would leave the mix under it; with fewer than
  `COVER_POOL_MIN` (8) left, the whole pool stays and leans to fuller stems (`COVER_WEIGHT`);
- the density arc's removal and the intensity arc's strip-back: `pickArcRemoval` skips a row whose
  going would leave the heard rows under it (`ArcRow.cover`; 0 for a row out of the mix);
- a breakdown's rests: `radioBreakdownRests` keeps the fullest resting rows sounding until the
  rows left (and the carry row, `carryCover`) cover enough.

It is an estimate from stored numbers; nothing listens to the output. Hooks' rests and a mute by
hand are not checked. The web radio doesn't pass covers yet (its index has no such field), so
there the three behave as before.

### Previews, Cmd+Z and the mixer rail (renderer conventions)

- **Web Audio previews** connect to `previewOutput(ctx)` (`audio/previewOutput.ts`), never to
  `ctx.destination`: that's the import view's "preview level" dial (saved in `previewLevel.json`,
  `src/main/previewLevelStore.ts`). A new preview that skips it ignores the dial.
- **Cmd+Z** goes to the project's history unless an overlay with its own undo has claimed it with
  `useClaimUndo` (`state/undoRouting.ts`; Discover/radio and Cross do). A new overlay with an undo
  should claim it too, or Cmd+Z silently undoes arrangement edits hidden under it.
- **Arrange's row controls** (m/s/fx, gain) hang off `MixerRailAnchor`: a zero-width sticky box at
  the row's end. A full-width sticky box can't move inside a timeline-wide row, which is how they
  once ended up at the timeline's far end.

### Windows (experimental)

`.github/workflows/windows-build.yml` builds an unsigned x64 NSIS installer as a workflow artifact
(by hand, or on a push to the `windows` branch); it is never released and has no update feed (the
update check is macOS-only in `index.ts`). Nobody has run it on a Windows machine yet. What differs:
- The engine is a bare `sssketch-engine.exe` (`engineBinaries.ts` resolves both platforms; WIN32
  subsystem entered through `main()`, `/ENTRY:mainCRTStartup`, static MSVC runtime). JUCE logs to
  OutputDebugString there, so `Main.cpp` installs a stderr logger: Electron reads the readiness line
  from stderr.
- No bridge and no AU: `SharedAudioChannel.cpp` is stubbed (every channel fails to open, which
  BridgeClient already treats as "bridging unavailable"); its tests and BridgeClient's are left out.
- VST3s are scanned in `%CommonProgramFiles%\VST3` (`pluginDirectories`).
- rubberband is Breakfast Quay's prebuilt CLI (`scripts/vendor-rubberband-windows.sh`, pinned).
- MSVC flags: `/fp:precise` stands in for `-ffp-contract=off`; the Faust goldens hold to the bit
  under MSVC (FaustStageTests pass on the runner). The CI test steps are still informational.
- Engine tests that write a stem path into hand-made JSON must escape it (Windows backslashes).
- Intel (Windows and Intel Macs): JUCE's `snapToZero()` zeroes filter state under 1e-8 there
  (a no-op on Apple Silicon), which made the filters' output depend on block size. ChannelFilter
  and the riser flush denormals with `ScopedNoDenormals` under `JUCE_INTEL` instead.
- Known untested risk: Windows refuses to rename over a file another process holds open
  (antivirus, an indexer), and much of the app writes a temporary and renames it over.

## Why the engine is a GUI app, and why its plugin editor windows are `setAlwaysOnTop`

The engine started as a `juce_add_console_app` and was converted to `juce_add_gui_app`
specifically so hosted VST3/AU plugin editor windows could exist at all on macOS. It runs as
an `LSUIElement` (no Dock icon) accessory app.

**Do not try to "fix" plugin editor windows not coming to the front by chasing process
activation.** Three different mechanisms were tried and empirically failed on recent macOS:
`juce::Process::makeForegroundProcess()` (self-activation), `open -a <bundle>` from Electron,
and `NSRunningApplication::activateWithOptions:` via osascript from Electron. All three were
verified to execute successfully with no error, and still didn't bring the window forward —
this isn't a "try harder" problem. The actual fix (see `PluginChain.h`'s `EditorWindow`) is
`setAlwaysOnTop(true)` on the window itself: pin it above everything at the window-server
level, which macOS enforces independent of which app is "active." This works and is what's
shipped. If you're tempted to touch this again, read the comment directly above the
`setAlwaysOnTop(true)` call first.

Also already investigated and ruled out: swapping `Main.cpp`'s `--serve` mode's custom
`MessageManager::runDispatchLoopUntil(50)` polling loop for the standard `runDispatchLoop()`
(which blocks on `[NSApp run]`). Confirmed by actually testing it that `[NSApp run]` still
exits immediately in this context — not the cause of anything, don't re-attempt without new
evidence.

## Plugin scanning

Scanning a plugin directory naively (loading every candidate's code in-process) is unsafe —
see `native-engine/PHASE0_FINDINGS.md` for a documented real hang in JUCE's AU scanner
against certain system component bundles. The mitigation already in place:
`pluginScan.ts`'s `scanOneCandidate()` spawns the engine binary in `--scan-one-json` mode as
an isolated, timeout-and-kill subprocess *per candidate*. A hang or crash on one bad plugin
costs only that candidate's timeout; it never blocks the rest of a scan. Don't reintroduce a
bulk in-process scan.

## Design system

`src/renderer/src/styles/tokens.css` is the single source of truth — read it before adding
any UI. Summary: near-black monochrome shell, Silkscreen font throughout, sharp corners
everywhere (no `border-radius`), color spent *only* on things that carry audio information
(stem waveforms/glyphs, the playhead, mute/danger state) — never on chrome. UI copy is
lowercase, no emoji, no exclamation marks. `typeColorVar(soundType)` is the one legitimate
way to get a color; don't hand-roll a second color table.

## Testing conventions

- **TypeScript/shared logic**: TDD by convention — write the failing test, verify it fails,
  implement, verify it passes. `vitest run` for the full suite. Pure logic lives in
  `src/shared/` specifically so it's easy to test without mocking Electron.
- **Electron-dependent code** (anything importing from `'electron'`): this codebase's
  convention is to avoid mocking the `electron` module wholesale. Where a function needs a
  real binary/process (`engineProcess.ts`, `pluginScan.ts`), tests use a real compiled
  artifact via an injectable `binaryPathOverride`/similar rather than a fake. Where a function
  only needs `app.getPath(...)`, tests mock just that narrow surface (see
  `pluginCatalog.test.ts`, `bandEnergyCache.test.ts` for the pattern).
- **React components**: generally untested directly in this codebase — verified via
  typecheck + lint + the underlying pure logic's own tests, plus manual verification. This
  environment has no GUI/audio interaction tooling, so a coding agent cannot itself click
  through the app — say so explicitly rather than claiming a UI change was "tested."
- **Native C++**: JUCE `UnitTestRunner`, run via the binary's own `--test` flag (see above).
  Some native functionality (real plugin scanning against whatever's actually installed,
  live playback) has no automated test and is verified by manual walkthrough instead —
  that's an intentional, documented choice in this codebase, not a gap to "fix" by mocking.

## Faust DSPs (the radio sound's master stages)

`native-engine/Source/dsp/faust/*.dsp` are the single copy of the web radio's Faust DSPs:
ell.ing/radio compiles them to wasm, `scripts/build-faust-cpp.mjs` compiles them to the committed
C++ in `generated/` with the native `faust` pinned in `FAUST_VERSION` (Homebrew, `brew pin`ned).
After editing a `.dsp`: run that script here, `node scripts/build-faust.mjs` and
`node scripts/golden-vectors.mjs` in the radio repo, then rebuild the engine. After editing `saturate.dsp`,
`glue.dsp` or `truepeak.dsp` (or the radio's `masterChain.ts`), also re-render the whole master chain's goldens here with
`node scripts/golden-master-chain.mjs` (headless Chrome running the radio's own chain, saturation off and on;
`MasterGlueToneTests`, `MasterSaturationTests`). CI checks only that
the hashes agree (no `faust` there, so the regenerate-and-compare test skips, as expected); the
full drift check and the bit-exact `FaustStageTests` against the web's output run locally. See
`native-engine/Source/dsp/faust/LICENSES.md`. The dub echo (`DubDelay.h`) is hand-written C++, not
Faust, but is matched to the web the same way: after editing the radio's `dubDelay.ts` or the `DUB_*`
numbers, re-render `node scripts/golden-dub-delay.mjs` (`DubDelayBusTests`).

## Where the history actually lives

`docs/superpowers/specs/*.md` and `docs/superpowers/plans/*.md` are a complete, dated record
of every feature built this way (design doc → implementation plan → executed). If you need to
understand *why* something is shaped the way it is, check there before re-deriving it from
scratch — grep by topic (`master-plugin-chain`, `plugin-scan-favourites`, `daw-mode`,
`channel-plugin-inserts`, `signed-notarized-auto-update`, `spectral-viz` mockup discussion in
chat history, etc.). `native-engine/PHASE0_FINDINGS.md` through `PHASE3_FINDINGS.md` are the
native engine's own build-out history — also worth reading before touching engine
architecture.
