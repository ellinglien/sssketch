import { describe, expect, it } from 'vitest'
import {
  audibleMaskGradient,
  DISCOVER_MAX_TILES,
  DISCOVER_WINDOW_BARS,
  discoverSweepPct,
  discoverWindowLayout
} from './discoverWindowLayout'

describe('discoverWindowLayout', () => {
  it('is 32 bars wide whatever the stem, while the loop fits', () => {
    expect(DISCOVER_WINDOW_BARS).toBe(32)
    expect(discoverWindowLayout({ stemBars: 4, loopBars: 16 }).windowBars).toBe(32)
    expect(discoverWindowLayout({ stemBars: 1, loopBars: 4 }).windowBars).toBe(32)
  })

  it('grows to a loop longer than the window', () => {
    expect(discoverWindowLayout({ stemBars: 48, loopBars: 48 }).windowBars).toBe(48)
  })

  it('tiles the stem from bar 0 across the window', () => {
    const { tiles } = discoverWindowLayout({ stemBars: 4, loopBars: 16 })
    expect(tiles).toHaveLength(8)
    expect(tiles[0]).toEqual({ leftPct: 0, widthPct: 12.5 })
    expect(tiles[7]).toEqual({ leftPct: 87.5, widthPct: 12.5 })
  })

  it('cuts the last tile at the window edge rather than dropping it', () => {
    // 32 / 12 = 2.67 -- three tiles, the third overhanging.
    const { tiles } = discoverWindowLayout({ stemBars: 12, loopBars: 12 })
    expect(tiles.map((t) => t.leftPct)).toEqual([0, 37.5, 75])
  })

  it('draws a loop-top line at every multiple of the loop inside the window', () => {
    expect(discoverWindowLayout({ stemBars: 4, loopBars: 16 }).loopTopLinePcts).toEqual([50])
    expect(discoverWindowLayout({ stemBars: 4, loopBars: 8 }).loopTopLinePcts).toEqual([25, 50, 75])
    expect(discoverWindowLayout({ stemBars: 32, loopBars: 32 }).loopTopLinePcts).toEqual([])
  })

  it('draws a restart line at every repeat except the left edge and any loop top', () => {
    expect(discoverWindowLayout({ stemBars: 4, loopBars: 16 }).restartLinePcts).toEqual([
      12.5, 25, 37.5, 62.5, 75, 87.5
    ])
  })

  it('draws no restart lines for a stem as long as the window', () => {
    expect(discoverWindowLayout({ stemBars: 32, loopBars: 32 }).restartLinePcts).toEqual([])
  })

  it('never draws more than DISCOVER_MAX_TILES tiles', () => {
    expect(DISCOVER_MAX_TILES).toBe(32)
    const { tiles } = discoverWindowLayout({ stemBars: 0.25, loopBars: 4 })
    expect(tiles).toHaveLength(32)
    expect(tiles[1].leftPct).toBeCloseTo(100 / 32)
  })

  it('treats a missing stem or loop length safely', () => {
    expect(discoverWindowLayout({ stemBars: 0, loopBars: 8 }).tiles).toHaveLength(4)
    expect(discoverWindowLayout({ stemBars: 4, loopBars: 0 }).windowBars).toBe(32)
    expect(discoverWindowLayout({ stemBars: 0, loopBars: 0 }).tiles.length).toBeGreaterThan(0)
  })
})

describe('a slipped stem (anchorBars)', () => {
  it('without one, or at a whole stem length, nothing is shifted', () => {
    const plain = discoverWindowLayout({ stemBars: 4, loopBars: 16 })
    expect(plain.tileOffsetPct).toBe(0)
    expect(discoverWindowLayout({ stemBars: 4, loopBars: 16, anchorBars: 0 })).toEqual(plain)
    expect(discoverWindowLayout({ stemBars: 4, loopBars: 16, anchorBars: 8 })).toEqual(plain)
  })

  it('shifts the tiling left so a repeat starts at the anchor, and the restart lines with it', () => {
    const layout = discoverWindowLayout({ stemBars: 8, loopBars: 16, anchorBars: 2 })
    // the repeat before the anchor starts 6 bars left of the window
    expect(layout.tileOffsetPct).toBe(-(6 / 32) * 100)
    expect(layout.restartLinePcts).toEqual([2, 10, 18, 26].map((b) => (b / 32) * 100))
    expect(layout.loopTopLinePcts).toEqual([50])
  })

  it('a stem drawn at the minimum tile width is not shifted', () => {
    const plain = discoverWindowLayout({ stemBars: 0.25, loopBars: 4 })
    expect(discoverWindowLayout({ stemBars: 0.25, loopBars: 4, anchorBars: 0.125 })).toEqual(plain)
  })
})

describe('a cropped clip (inBars, outBars)', () => {
  const pc = (bars: number): number => (bars / 32) * 100

  it('untouched: everything is heard, and the edges are the loop tops', () => {
    const layout = discoverWindowLayout({ stemBars: 4, loopBars: 8 })
    expect(layout.audiblePcts).toBeNull()
    expect(layout.inEdgePcts).toEqual([0, 8, 16, 24].map(pc))
    expect(layout.outEdgePcts).toEqual([8, 16, 24, 32].map(pc))
  })

  it('heard only between the edges, in every lap of the window', () => {
    const layout = discoverWindowLayout({ stemBars: 4, loopBars: 8, inBars: 2, outBars: 6 })
    expect(layout.audiblePcts).toEqual(
      [0, 8, 16, 24].map((lap) => ({ fromPct: pc(lap + 2), toPct: pc(lap + 6) }))
    )
    expect(layout.inEdgePcts).toEqual([2, 10, 18, 26].map(pc))
    expect(layout.outEdgePcts).toEqual([6, 14, 22, 30].map(pc))
    // a restart line in the silence is not drawn: the stem restarts at 4, 12, 20, 28
    expect(layout.restartLinePcts).toEqual([4, 12, 20, 28].map(pc))
    const left = discoverWindowLayout({ stemBars: 4, loopBars: 8, inBars: 5, outBars: null })
    expect(left.restartLinePcts).toEqual([])
    expect(left.audiblePcts?.[0]).toEqual({ fromPct: pc(5), toPct: pc(8) })
  })

  it('the last lap is cut off by the window', () => {
    const layout = discoverWindowLayout({ stemBars: 12, loopBars: 12, inBars: 1, outBars: 11 })
    expect(layout.audiblePcts).toEqual([
      { fromPct: pc(1), toPct: pc(11) },
      { fromPct: pc(13), toPct: pc(23) },
      { fromPct: pc(25), toPct: 100 }
    ])
    expect(layout.inEdgePcts).toEqual([1, 13, 25].map(pc))
    expect(layout.outEdgePcts).toEqual([11, 23].map(pc))
  })
})

describe('audibleMaskGradient', () => {
  it('opaque only over the heard stretches, with hard edges', () => {
    expect(
      audibleMaskGradient([
        { fromPct: 0, toPct: 25 },
        { fromPct: 50, toPct: 100 }
      ])
    ).toBe(
      'linear-gradient(to right, transparent 0%, #000 0%, #000 25%, transparent 25%, transparent 50%, #000 50%, #000 100%, transparent 100%)'
    )
  })
})

describe('discoverSweepPct', () => {
  it('sweeps an 8-bar loop across four laps of a 32-bar window, then comes back', () => {
    expect(discoverSweepPct(0, 0, 8, 32)).toBe(0)
    expect(discoverSweepPct(0, 8 - 1e-9, 8, 32)).toBeCloseTo(25)
    expect(discoverSweepPct(1, 0, 8, 32)).toBe(25)
    expect(discoverSweepPct(1, 4, 8, 32)).toBe(37.5)
    expect(discoverSweepPct(2, 0, 8, 32)).toBe(50)
    expect(discoverSweepPct(3, 0, 8, 32)).toBe(75)
    expect(discoverSweepPct(3, 8 - 1e-9, 8, 32)).toBeCloseTo(100)
    expect(discoverSweepPct(4, 0, 8, 32)).toBe(0)
    expect(discoverSweepPct(5, 4, 8, 32)).toBe(37.5)
  })

  it('sweeps only whole laps: a 12-bar loop covers 24 bars, then returns to the left edge', () => {
    expect(discoverSweepPct(0, 0, 12, 32)).toBe(0)
    expect(discoverSweepPct(0, 12 - 1e-9, 12, 32)).toBeCloseTo(37.5)
    expect(discoverSweepPct(1, 0, 12, 32)).toBe(37.5)
    expect(discoverSweepPct(1, 12 - 1e-9, 12, 32)).toBeCloseTo(75)
    expect(discoverSweepPct(2, 0, 12, 32)).toBe(0)
    expect(discoverSweepPct(2, 6, 12, 32)).toBe(18.75)
  })

  it('is a single sweep when the loop fills or exceeds the window', () => {
    expect(discoverSweepPct(0, 8, 32, 32)).toBe(25)
    expect(discoverSweepPct(7, 8, 32, 32)).toBe(25)
    expect(discoverSweepPct(3, 20, 40, 40)).toBe(50)
  })

  it('wraps a position at or past the loop length into the lap', () => {
    expect(discoverSweepPct(0, 8, 8, 32)).toBe(0)
    expect(discoverSweepPct(1, 10, 8, 32)).toBe(31.25)
    expect(discoverSweepPct(0, -2, 8, 32)).toBe(18.75)
  })

  it('returns null for input it cannot place', () => {
    expect(discoverSweepPct(0, Number.NaN, 8, 32)).toBeNull()
    expect(discoverSweepPct(Number.NaN, 1, 8, 32)).toBeNull()
    expect(discoverSweepPct(0, 1, Number.POSITIVE_INFINITY, 32)).toBeNull()
    expect(discoverSweepPct(0, 1, 8, Number.NaN)).toBeNull()
    expect(discoverSweepPct(0, 1, 0, 32)).toBeNull()
    expect(discoverSweepPct(0, 1, -8, 32)).toBeNull()
    expect(discoverSweepPct(0, 1, 8, 0)).toBeNull()
  })
})
