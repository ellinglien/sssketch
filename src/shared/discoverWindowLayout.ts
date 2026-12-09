// src/shared/discoverWindowLayout.ts
//
// Discover's rows all show the same window of bars, so a bar is the same
// width everywhere and no row rescales when a longer or shorter stem
// arrives elsewhere (Elling, 2026-09-29; docs/superpowers/specs/2026-09-29-
// discover-fixed-waveform-window-design.md). Everything here is a
// percentage of that window, so the row stays fluid-width with no DOM
// measurement -- the same trick the old inline tiling used.

/** 32 bars covers essentially every stem in a real library -- in Elling's
 * own (545,299 stems) only 1.2% are longer than 16 bars. A longer LOOP
 * grows the window rather than being cropped. */
export const DISCOVER_WINDOW_BARS = 32

/** Tiles are CSS mask repeats of one drawing (RepeatedWaveform.tsx), not
 * a <Waveform> each any more, but a sub-bar one-shot tiled hundreds of
 * times would still be unreadable noise: such a stem is drawn at the
 * minimum tile width instead. One tile per bar at the default window. */
export const DISCOVER_MAX_TILES = 32

const EPS = 1e-9

export interface DiscoverWindowLayout {
  windowBars: number
  tiles: { leftPct: number; widthPct: number }[]
  /** The row's own stem starting over -- arrange's restart line. Never at
   * the left edge, never where a loop-top line already is. */
  restartLinePcts: number[]
  /** The whole loop wrapping, on every row -- where changes land. */
  loopTopLinePcts: number[]
  /** A slipped stem (a row clip's anchor): how far the tiling is shifted, as RepeatedWaveform's
   * maskPositionPct. 0 or negative: the repeat that straddles the left edge starts that far
   * before it. 0 for a row with no slip. */
  tileOffsetPct: number
  /** A cropped clip: the stretches of the window the row is heard in, one per lap of the loop.
   * null when nothing is cropped (the whole window). */
  audiblePcts: { fromPct: number; toPct: number }[] | null
  /** The clip's left and right edge in every lap of the window (the loop tops, uncropped). */
  inEdgePcts: number[]
  outEdgePcts: number[]
}

export function discoverWindowLayout({
  stemBars,
  loopBars,
  minWindowBars = DISCOVER_WINDOW_BARS,
  anchorBars = 0,
  inBars = 0,
  outBars = null
}: {
  stemBars: number
  loopBars: number
  minWindowBars?: number
  /** Where the stem's own bar 0 sits (discoverRowClip's anchor). Absent or 0: the left edge. */
  anchorBars?: number
  /** The clip's edges in loop bars (discoverRowClip, clamped). Absent: the whole loop. */
  inBars?: number
  outBars?: number | null
}): DiscoverWindowLayout {
  const stem = stemBars > 0 ? stemBars : loopBars > 0 ? loopBars : 1
  const loop = loopBars > 0 ? loopBars : stem
  const windowBars = Math.max(minWindowBars, loop)
  const tileBars = Math.max(stem, windowBars / DISCOVER_MAX_TILES)
  const pct = (bars: number): number => (bars / windowBars) * 100

  const tileCount = Math.ceil(windowBars / tileBars - EPS)
  const tiles = Array.from({ length: tileCount }, (_, i) => ({
    leftPct: pct(i * tileBars),
    widthPct: pct(tileBars)
  }))

  const loopTopLinePcts: number[] = []
  for (let i = 1; i * loop < windowBars - EPS; i++) loopTopLinePcts.push(pct(i * loop))

  // Only a stem drawn at its own length can be shown slipped (a sub-bar one is drawn wider).
  const wrapped = tileBars === stem ? ((anchorBars % stem) + stem) % stem : 0
  const anchor = wrapped > EPS && stem - wrapped > EPS ? wrapped : 0
  const starts =
    anchor === 0
      ? tiles.slice(1).map((t) => t.leftPct)
      : tiles.map((_, i) => pct(anchor + i * tileBars)).filter((p) => p < 100 - EPS)
  const out = outBars ?? loop
  const cropped = inBars > EPS || out < loop - EPS
  const laps: number[] = []
  for (let i = 0; i * loop < windowBars - EPS; i++) laps.push(i * loop)
  const audiblePcts = cropped
    ? laps
        .map((lap) => ({ fromPct: pct(lap + inBars), toPct: Math.min(100, pct(lap + out)) }))
        .filter((a) => a.toPct > a.fromPct)
    : null
  const restartLinePcts = starts.filter(
    (p) =>
      !loopTopLinePcts.some((q) => Math.abs(q - p) < 1e-6) &&
      // no restart line in a cropped clip's silence, or on its edges
      (audiblePcts === null || audiblePcts.some((a) => p > a.fromPct + 1e-6 && p < a.toPct - 1e-6))
  )

  return {
    windowBars,
    tiles,
    restartLinePcts,
    loopTopLinePcts,
    tileOffsetPct: anchor === 0 ? 0 : -pct(tileBars - anchor),
    audiblePcts,
    inEdgePcts: laps.map((lap) => pct(lap + inBars)).filter((p) => p < 100 - EPS),
    outEdgePcts: laps.map((lap) => pct(lap + out)).filter((p) => p <= 100 + EPS)
  }
}

/** A CSS mask for a cropped clip: opaque over the heard stretches (the layout's audiblePcts),
 * transparent over the silence, with hard edges. */
export function audibleMaskGradient(
  audible: readonly { fromPct: number; toPct: number }[]
): string {
  const stops = audible.flatMap((a) => [
    `transparent ${a.fromPct}%`,
    `#000 ${a.fromPct}%`,
    `#000 ${a.toPct}%`,
    `transparent ${a.toPct}%`
  ])
  return `linear-gradient(to right, ${stops.join(', ')})`
}

/** Where the ONE playhead sits, as a percentage of the window. It sweeps
 * across as many WHOLE laps as fit, then returns to the left edge -- so a
 * 12-bar loop in a 32-bar window sweeps 24 bars and never restarts mid-lap
 * at the left edge, where every row's tiles show bar 0 of their stem. A
 * loop at least as long as the window is a single sweep. `lapIndex` counts
 * loop wraps since the preview started (DiscoverPanel keeps it); `pos` is
 * the transport position in bars and is wrapped into the lap here.
 * Elling, 2026-09-30: "shouldn't it be one long one moving across all of
 * them?" -- replacing the earlier one-playhead-per-lap. */
export function discoverSweepPct(
  lapIndex: number,
  pos: number,
  loopBars: number,
  windowBars: number
): number | null {
  if (
    !Number.isFinite(lapIndex) ||
    !Number.isFinite(pos) ||
    !Number.isFinite(loopBars) ||
    !Number.isFinite(windowBars) ||
    !(loopBars > 0) ||
    !(windowBars > 0)
  ) {
    return null
  }
  const inLap = ((pos % loopBars) + loopBars) % loopBars
  const lapsPerSweep = Math.max(1, Math.floor(windowBars / loopBars + EPS))
  const lap = Math.floor(lapIndex)
  const lapInSweep = ((lap % lapsPerSweep) + lapsPerSweep) % lapsPerSweep
  return ((lapInSweep * loopBars + inLap) / windowBars) * 100
}
