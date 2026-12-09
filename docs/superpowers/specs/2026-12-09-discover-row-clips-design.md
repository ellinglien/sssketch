# Discover rows as clips: slip, crop, extend

Status: all three stages built (2026-12-09); see "Where it carries" for what keep leaves off. Decisions 1, 2 and 4 below are Elling's
(2026-12-09); the rest is the draft's.

Elling, 2026-12-09: "select the start point for any stem inside discover ... as you go", then
"and crop as well, and some shifting ... like the main view but within discover", and: "this
might solve the re-one issue without a specific re-one feature. just crop, move to the
beginning, extend to the end (or wherever you want it to stop)".

## What it is

Each Discover row's stem is a clip inside the loop, edited the way a clip is in Arrange:

- **Move:** drag the clip along the row. Its audio moves with it.
- **Crop:** drag either edge inward. Outside the edges the row is **silent** (his decision 1).
- **Extend:** drag an edge outward past the stem's own length and the stem repeats to fill it,
  as a tiled clip does in Arrange. The repeat continues the stem round, so the part cropped off
  the front comes back at the end of each pass.

So a re-one by hand is: crop the lead-in off the left, move the clip to the loop's start, extend
the right edge to the loop's end. The downbeat is now where he put it and nothing was baked.

An untouched row is today's row: the stem from the loop's start, repeated to the loop's end.

## The model

One pure module, `src/shared/discoverRowClip.ts`. A row carries an optional `clip`:

| field | meaning | untouched |
|---|---|---|
| `anchorBars` | where the stem's own bar 0 sits in the loop | 0 |
| `inBars` | the clip's left edge in the loop | 0 |
| `outBars` | the clip's right edge in the loop | the loop's length |

- All three are in loop bars, so they read the same on screen and in the engine.
- Move changes all three by the same amount. Crop and extend change one edge. A **slip**
  (the audio slides under fixed edges) changes only `anchorBars`; it is the modifier-drag.
- `outBars` stored as "the loop's end" stays at the end when the loop's length changes.
- The engine already has the three per stem (`offsetSteps`, `leftCropBars`, `playedBars`,
  `PlaybackEngine.cpp`): tiles are laid from the anchor, and `[leftCropBars, playedBars)` is the
  audible window relative to it. `leftCropBars` may be negative (tiles before the anchor).
  `buildEngineProject` sets them per riff today; it gains a per-stem override
  (`options.stemClips`, keyed by stem key), and Discover passes each row's clip through it.
  No wire-format change.
- **Settled in stage 1:** a window that ends before the anchor would need a negative
  `playedBars`, which the engine reads as "unset", and the anchor cannot sit before the loop's
  start. So the window is played on to the anchor (`playedBars: 0`) and a mute region silences the
  stretch between the right edge and the anchor. No engine change.

## Rules

- **The loop's length doesn't change** (his decision 2). It is what it would be with every row
  untouched; a clip is cropped or repeated inside it. Edges clamp to the loop.
- **It sticks to the row** (his decision 4, "I think?"): a new stem on the row, radio's or his,
  takes the row's clip, as it takes the row's level. Positions are kept in bars and clamped to
  the new stem and loop. Double-click on an edge handle resets the row to untouched.
- **Landing:** an edit is a manual change. While radio plays it lands on the next bar line
  (`radioManualBarLanding`), at once with Cmd or with radio off. During a drag the waveform
  shows the edit; the sound follows on landing.
- **Snap:** to the beat; with alt held, to the half beat (Cmd is taken: it is "at once"). Arrow keys over a row nudge the clip one snap step.
- **Undo:** one step per drag, through Discover's undo.
- **Radio's own moves** (hooks, rests, breakdowns, the density arc) treat the row as before. The
  silence guard counts a cropped row at its stem's cover scaled by the share of the loop the
  clip fills.
- **Fold mode:** a row with a clip is left out of folding. Untouched rows fold as today.

## On screen

The row's waveform draws the clip in the fixed window it already has (`discoverWindowLayout`):
the stem's audio between the edges, nothing outside them, and a tick where each repeat starts.

Gestures, as built in stage 2 (2026-12-09). All with **shift held** over the row's waveform, which
is the clip mode: the waveform is outlined, the clip's edges show as handles and a snap line
follows the pointer. Without shift the waveform is the level, as before.

- **Shift-click:** start here. The clicked beat plays at the loop's start (a slip).
- **Shift-drag from an edge** (within a few pixels, any lap of the window): crop or extend that
  edge. Snapped to the beat, inside the loop, at least one beat long.
- **Shift-drag from anywhere else:** move the clip, audio and edges together, stopped at the
  loop's ends. A clip that fills the loop has nowhere to move, so there the drag slips it.
- **Shift-double-click:** reset to untouched. A shift-click waits about a fifth of a second for a
  second click before it is asked for, so the reset is one edit and the slip is never heard first.
- **Escape** during a drag cancels it.
- While the hand drags, and while an edit waits for its bar line, the row draws the clip it will
  have, dimmed. The sound follows on release: one undo step per gesture.

Nudge, as built in stage 3: shift + left or right with the pointer over a row moves its clip one
beat (half with alt), or slips one that fills the loop. One undo step a press; landing like any
clip edit (Cmd: at once).

Not built: the modifier that frees the snap, handles without shift.

## Where it carries

- **Pads:** a pad saves the stem with its clip, and it comes back with it. Here the pad's clip
  wins over the row's.
- **Add to shelf, add to timeline (as built):** every clip's slip is baked to a rotated copy
  through the existing re-one path (`bakeToPhaseJob`), with its lineage, on top of a seed-phase
  copy's rotation. A crop is then a window in the loop: the riff's left crop and played length.
  Those are per riff, so rows with no crop stay one riff and each distinct window becomes a riff
  of its own, all placed or shelved in one undo step. A row whose rotation can't be baked is left
  out, with a notice.
- **Keep (as built):** the library has no crop fields, so the kept riff has the slips baked and
  the crops left off, and the label says so. Left to do if wanted: render the silence into the
  kept file, which needs a render path that doesn't exist yet.
- **Silence guard:** a cropped row counts at its stem's cover times the share of the loop its clip
  fills.
- **The phone and the web radio:** not in this. The web radio's timeline swaps whole stems only.

## Stages

1. **Model and engine pass-through:** the module, `stemClips` in `buildEngineProject`, Discover
   passing clips, landing and undo. Driven by a temporary shift-click "start here" on the
   waveform (a slip), so it can be heard before the drag UI exists.
2. **The drag UI:** handles, move, slip, snap, nudge, reset, the waveform drawing.
3. **Carrying:** pads, keep and add, the silence guard's share, sticking across stems.

Each stage is usable and testable by itself.

## Not in this

- Removing the re-one feature. It stays until this has been used in its place.
- Pitch, speed, reverse, or cutting a stem into pieces: that is EEEDIT.
- A clip longer than the loop, or one that changes the loop's length.

## Testing

- `discoverRowClip`: move, crop, extend, slip, clamp to the loop, a new stem's clamp, the
  re-one recipe equals a rotation, loop-end tracking (unit).
- `buildEngineProject`: the per-stem override, untouched rows byte-identical to today (unit).
- The engine: a window before the anchor, if the C++ route is taken (`--test`).
- Landing and undo through the existing manual-change tests.
- Listening and the gestures are Elling's: agents can't hear or click it.

## Open questions for Elling

1. **Gestures:** is direction-locking (sideways moves, up and down is level) all right, or
   should the level move off the waveform to its own control in rows?
2. **Sticking across stems:** a re-one made for one stem is wrong for the next. Stick always,
   or stick only crops and extends while a move or slip resets with the stem?
3. **During a drag:** hear it only on landing (draft), or follow the hand live with Cmd held?
