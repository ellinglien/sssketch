// src/shared/discoverRowClip.ts
//
// A Discover row's stem as a clip inside the loop (spec 2026-12-09-discover-row-clips-design):
// where the stem's own bar 0 sits, and the two edges it is heard between. All three are in loop
// bars. A row with NO clip is untouched: the stem from the loop's start, repeated to its end.
//
// Every edit takes the row's clip (or undefined) and the frame it is edited in (the stem's length
// and the loop's), and returns the new clip, or undefined when the result is untouched again.

import type { EngineStemClip } from './buildEngineProject'

export interface DiscoverRowClip {
  /** Where the stem's own bar 0 sits in the loop. The stem repeats from there, both ways. */
  anchorBars: number
  /** The left edge: silent before it. */
  inBars: number
  /** The right edge: silent from it on. null is the loop's end, whatever the loop's length. */
  outBars: number | null
}

/** What a clip is edited and played against. */
export interface ClipFrame {
  stemBars: number
  loopBars: number
}

/** The shortest a clip can be cropped to: Endlesss's own grain, a sixteenth of a bar. */
export const MIN_CLIP_BARS = 1 / 16

const EPS = 1e-9

const mod = (n: number, m: number): number => ((n % m) + m) % m
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** To the nearest beat (a quarter bar). */
export function snapToBeat(bars: number): number {
  return Math.round(bars * 4) / 4
}

export function sameClip(a: DiscoverRowClip | undefined, b: DiscoverRowClip | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.anchorBars === b.anchorBars && a.inBars === b.inBars && a.outBars === b.outBars
}

const UNTOUCHED: DiscoverRowClip = { anchorBars: 0, inBars: 0, outBars: null }

/** The clip as it is for this stem and loop: the edges inside the loop (a right edge at or past
 * the loop's end is the loop's end), the anchor wrapped into the stem's length, and undefined
 * when that says nothing. This is also the clamp for a NEW stem on the row: the positions stay
 * in bars. The stored clip is not rewritten by a stem it merely passes through; clamp on use. */
export function clampClip(
  clip: DiscoverRowClip | undefined,
  { stemBars, loopBars }: ClipFrame
): DiscoverRowClip | undefined {
  if (clip === undefined || !(stemBars > 0) || !(loopBars > MIN_CLIP_BARS)) return undefined
  if (![clip.anchorBars, clip.inBars, clip.outBars ?? 0].every(Number.isFinite)) return undefined
  const inBars = clamp(clip.inBars, 0, loopBars - MIN_CLIP_BARS)
  const out =
    clip.outBars === null ? loopBars : clamp(clip.outBars, inBars + MIN_CLIP_BARS, loopBars)
  const outBars = out >= loopBars - EPS ? null : out
  let anchorBars = mod(clip.anchorBars, stemBars)
  if (anchorBars < EPS || stemBars - anchorBars < EPS) anchorBars = 0
  if (anchorBars === 0 && inBars === 0 && outBars === null) return undefined
  return { anchorBars, inBars, outBars }
}

/** Slip: the audio slides under fixed edges. Only the anchor moves. */
export function slipClip(
  clip: DiscoverRowClip | undefined,
  deltaBars: number,
  frame: ClipFrame
): DiscoverRowClip | undefined {
  const c = clampClip(clip, frame) ?? UNTOUCHED
  return clampClip({ ...c, anchorBars: c.anchorBars + deltaBars }, frame)
}

/** Move: the clip and its audio together, stopped at the loop's ends with its length kept. */
export function moveClip(
  clip: DiscoverRowClip | undefined,
  deltaBars: number,
  frame: ClipFrame
): DiscoverRowClip | undefined {
  const c = clampClip(clip, frame) ?? UNTOUCHED
  const out = c.outBars ?? frame.loopBars
  const d = clamp(deltaBars, -c.inBars, frame.loopBars - out)
  return clampClip({ anchorBars: c.anchorBars + d, inBars: c.inBars + d, outBars: out + d }, frame)
}

/** Crop or extend the left edge to `inBars`. */
export function cropClipIn(
  clip: DiscoverRowClip | undefined,
  inBars: number,
  frame: ClipFrame
): DiscoverRowClip | undefined {
  const c = clampClip(clip, frame) ?? UNTOUCHED
  const out = c.outBars ?? frame.loopBars
  return clampClip({ ...c, inBars: clamp(inBars, 0, out - MIN_CLIP_BARS) }, frame)
}

/** Crop or extend the right edge to `outBars`. At the loop's end it is stored as the end. */
export function cropClipOut(
  clip: DiscoverRowClip | undefined,
  outBars: number,
  frame: ClipFrame
): DiscoverRowClip | undefined {
  const c = clampClip(clip, frame) ?? UNTOUCHED
  return clampClip({ ...c, outBars: Math.max(outBars, c.inBars + MIN_CLIP_BARS) }, frame)
}

/** The clip as the engine's per-stem values (buildEngineProject's `stemClips`), or undefined for
 * an untouched row, which then goes to the engine exactly as it always has.
 *
 * The engine lays the stem's tiles from `offsetBars` (which it wraps into [0, stem length)) and
 * plays [leftCropBars, playedBars) relative to it; leftCropBars may be negative. It reads a
 * negative playedBars as "unset", and its anchor cannot sit before the loop's start, so a window
 * that ends BEFORE the anchor cannot be said with the three alone: it is played on to the anchor
 * (playedBars 0) and the stretch between the right edge and the anchor is a mute region. */
export function clipEngineFields(
  clip: DiscoverRowClip | undefined,
  frame: ClipFrame
): EngineStemClip | undefined {
  const c = clampClip(clip, frame)
  if (c === undefined) return undefined
  const out = c.outBars ?? frame.loopBars
  return {
    offsetBars: c.anchorBars,
    leftCropBars: c.inBars - c.anchorBars,
    playedBars: Math.max(0, out - c.anchorBars),
    ...(out < c.anchorBars && { muteRegion: { startBar: out, endBar: c.anchorBars } })
  }
}
