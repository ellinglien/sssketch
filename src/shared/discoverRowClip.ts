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

/** The shortest a clip can be cropped to: one beat. */
export const MIN_CLIP_BARS = 1 / 4

const EPS = 1e-9

const mod = (n: number, m: number): number => ((n % m) + m) % m
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** To the nearest beat (a quarter bar). */
export function snapToBeat(bars: number): number {
  return Math.round(bars * 4) / 4
}

/** How far the clip's audio sits off the half-beat grid, in milliseconds at `bpm`, rounded: what
 * the fine nudge (DiscoverPanel's `,` and `.`) has added. 0 for no clip or a clip on the grid. */
export function clipFineOffsetMs(clip: DiscoverRowClip | undefined, bpm: number): number {
  if (clip === undefined || !(bpm > 0)) return 0
  const offGrid = clip.anchorBars - Math.round(clip.anchorBars * 8) / 8
  return Math.round((offGrid * 240_000) / bpm) || 0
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

/** A move by drag. A clip that fills the whole loop has nowhere to move, so there it is a slip
 * by the same distance. */
export function moveOrSlipClip(
  clip: DiscoverRowClip | undefined,
  deltaBars: number,
  frame: ClipFrame
): DiscoverRowClip | undefined {
  const c = clampClip(clip, frame)
  return c === undefined || (c.inBars === 0 && c.outBars === null)
    ? slipClip(c, deltaBars, frame)
    : moveClip(c, deltaBars, frame)
}

/** What a drag that starts at a point of the row's window takes hold of: an edge, or the clip.
 * The window shows the loop several laps over; `lapStartBars` is where the lap whose edge was
 * taken starts in the window, so the edge follows the pointer inside that lap. */
export interface ClipGrab {
  kind: 'in' | 'out' | 'move'
  lapStartBars: number
}

/** `atBars` is the pointer in window bars (not snapped), `grabBars` how near an edge counts. The
 * nearer edge wins. Where a lap's right edge meets the next lap's left (a clip that reaches both
 * ends of the loop), the side the pointer is on decides. */
export function clipGrabAt(
  clip: DiscoverRowClip | undefined,
  atBars: number,
  grabBars: number,
  frame: ClipFrame
): ClipGrab {
  const c = clampClip(clip, frame) ?? UNTOUCHED
  const loop = frame.loopBars
  const lap = loop > 0 ? Math.floor(atBars / loop) : 0
  let best: { grab: ClipGrab; dist: number; edge: number } | null = null
  for (let k = Math.max(0, lap - 1); k <= lap + 1 && loop > 0; k++) {
    for (const kind of ['in', 'out'] as const) {
      const edge = k * loop + (kind === 'in' ? c.inBars : (c.outBars ?? loop))
      const dist = Math.abs(atBars - edge)
      if (dist > grabBars) continue
      const tie = best !== null && Math.abs(dist - best.dist) < EPS
      // a tie: left of the meeting point is the clip that ends there, right the one that starts
      if (best === null || (tie ? (kind === 'out') === atBars < edge : dist < best.dist)) {
        best = { grab: { kind, lapStartBars: k * loop }, dist, edge }
      }
    }
  }
  return best?.grab ?? { kind: 'move', lapStartBars: Math.max(0, lap) * loop }
}

/** The clip a drag makes: from `fromBars` to `toBars` in window bars (snap them first). An edge
 * goes to the pointer, the clip moves by the distance. */
export function dragClip(
  clip: DiscoverRowClip | undefined,
  grab: ClipGrab,
  fromBars: number,
  toBars: number,
  frame: ClipFrame
): DiscoverRowClip | undefined {
  if (grab.kind === 'in') return cropClipIn(clip, toBars - grab.lapStartBars, frame)
  if (grab.kind === 'out') return cropClipOut(clip, toBars - grab.lapStartBars, frame)
  return moveOrSlipClip(clip, toBars - fromBars, frame)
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

/** A clip read from a saved file (a pad): the three numbers, or undefined for anything else. */
export function parseClip(value: unknown): DiscoverRowClip | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { anchorBars, inBars, outBars } = value as Record<string, unknown>
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
  if (!ok(anchorBars) || !ok(inBars) || !(outBars === null || ok(outBars))) return undefined
  return { anchorBars, inBars, outBars }
}

/** The share of the loop a CROPPED clip fills, for the silence guard (radioCover's scaledCover),
 * or undefined when nothing is cropped: an untouched or merely slipped row fills what it did. */
export function clipLoopShare(
  clip: DiscoverRowClip | undefined,
  loopBars: number
): number | undefined {
  // any stem length: the edges do not depend on it
  const c = clampClip(clip, { stemBars: 1, loopBars })
  if (c === undefined || (c.inBars === 0 && c.outBars === null)) return undefined
  return ((c.outBars ?? loopBars) - c.inBars) / loopBars
}

/** How a clipped row leaves Discover for a project or the library (keep, add to shelf, add to
 * timeline). The slip goes into the audio: a copy of the stem rotated by `phaseDeltaBars` (on
 * top of whatever rotation the stem already has; the re-one path's sense, where a copy at
 * `bars` plays its original's `x + bars` at `x`), which then sits with its bar 0 on the loop's
 * start. What is left is the `window` it is heard in, in loop bars: Arrange's left crop and
 * played length. null: the whole loop. */
export function clipCarry(
  clip: DiscoverRowClip | undefined,
  frame: ClipFrame
): { phaseDeltaBars: number; window: { inBars: number; outBars: number } | null } {
  const c = clampClip(clip, frame)
  if (c === undefined) return { phaseDeltaBars: 0, window: null }
  return {
    // (0 - 0, not -0, for a clip that is only cropped)
    phaseDeltaBars: 0 - c.anchorBars,
    window:
      c.inBars === 0 && c.outBars === null
        ? null
        : { inBars: c.inBars, outBars: c.outBars ?? frame.loopBars }
  }
}
