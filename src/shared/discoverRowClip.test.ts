import { describe, expect, it } from 'vitest'
import {
  clipFineOffsetMs,
  MIN_CLIP_BARS,
  clampClip,
  clipCarry,
  clipEngineFields,
  clipGrabAt,
  clipLoopShare,
  parseClip,
  dragClip,
  moveOrSlipClip,
  cropClipIn,
  cropClipOut,
  moveClip,
  sameClip,
  slipClip,
  snapToBeat,
  type DiscoverRowClip
} from './discoverRowClip'
import type { EngineStemClip } from './buildEngineProject'

const frame = { stemBars: 4, loopBars: 8 }

/** What the engine plays at loop bar `x` for these fields, as PlaybackEngine.cpp's tile loop
 * does it: tiles of `stemBars` laid from the anchor, heard inside [leftCropBars, playedBars)
 * relative to it, less the mute region. The stem position in bars, or null for silence. */
function heardAt(
  fields: EngineStemClip | undefined,
  x: number,
  f: { stemBars: number; loopBars: number }
): number | null {
  const mod = (n: number, m: number): number => ((n % m) + m) % m
  // no override: today's row, the stem from the loop's start to its end
  if (fields === undefined) return mod(x, f.stemBars)
  // the engine's own guards
  expect(fields.offsetBars).toBeGreaterThanOrEqual(0)
  expect(fields.offsetBars).toBeLessThan(f.stemBars)
  expect(fields.playedBars).toBeGreaterThanOrEqual(0) // negative reads as "unset"
  expect(fields.playedBars).toBeGreaterThan(fields.leftCropBars)
  const rel = x - fields.offsetBars
  if (rel < fields.leftCropBars || rel >= fields.playedBars) return null
  const m = fields.muteRegion
  if (m && x >= m.startBar && x < m.endBar) return null
  return mod(rel, f.stemBars)
}

/** What the model says is heard at loop bar `x`. */
function wantedAt(
  clip: DiscoverRowClip | undefined,
  x: number,
  f: { stemBars: number; loopBars: number }
): number | null {
  const mod = (n: number, m: number): number => ((n % m) + m) % m
  if (clip === undefined) return mod(x, f.stemBars)
  if (x < clip.inBars || x >= (clip.outBars ?? f.loopBars)) return null
  return mod(x - clip.anchorBars, f.stemBars)
}

function expectEngineMatches(
  clip: DiscoverRowClip | undefined,
  f: { stemBars: number; loopBars: number }
): void {
  const fields = clipEngineFields(clip, f)
  for (let x = 0; x < f.loopBars; x += 0.25) {
    const want = wantedAt(clampClip(clip, f), x, f)
    const got = heardAt(fields, x, f)
    if (want === null) expect(got, `bar ${x}`).toBeNull()
    else expect(got, `bar ${x}`).toBeCloseTo(want, 9)
  }
}

describe('untouched', () => {
  it('is no clip, and no engine override', () => {
    expect(clampClip(undefined, frame)).toBeUndefined()
    expect(clipEngineFields(undefined, frame)).toBeUndefined()
  })

  it('a clip that says nothing normalises to none', () => {
    expect(clampClip({ anchorBars: 0, inBars: 0, outBars: null }, frame)).toBeUndefined()
    // a whole stem length round is the same audio
    expect(clampClip({ anchorBars: 4, inBars: 0, outBars: null }, frame)).toBeUndefined()
    expect(clampClip({ anchorBars: 0, inBars: 0, outBars: 8 }, frame)).toBeUndefined()
  })
})

describe('slipClip', () => {
  it('moves only the anchor, wrapped into the stem', () => {
    expect(slipClip(undefined, 1, frame)).toEqual({ anchorBars: 1, inBars: 0, outBars: null })
    expect(slipClip(undefined, -1, frame)).toEqual({ anchorBars: 3, inBars: 0, outBars: null })
    expect(slipClip({ anchorBars: 3, inBars: 1, outBars: 6 }, 2, frame)).toEqual({
      anchorBars: 1,
      inBars: 1,
      outBars: 6
    })
  })

  it('back to where it began is untouched', () => {
    expect(slipClip(slipClip(undefined, 1, frame), -1, frame)).toBeUndefined()
    expect(slipClip(undefined, 4, frame)).toBeUndefined()
  })
})

describe('moveClip', () => {
  it('moves all three by the same amount', () => {
    expect(moveClip({ anchorBars: 0, inBars: 1, outBars: 5 }, 2, frame)).toEqual({
      anchorBars: 2,
      inBars: 3,
      outBars: 7
    })
  })

  it('stops at the loop, keeping its length', () => {
    expect(moveClip({ anchorBars: 0, inBars: 1, outBars: 5 }, 10, frame)).toEqual({
      anchorBars: 3,
      inBars: 4,
      outBars: null
    })
    expect(moveClip({ anchorBars: 0, inBars: 1, outBars: 5 }, -10, frame)).toEqual({
      anchorBars: 3,
      inBars: 0,
      outBars: 4
    })
  })

  it('a clip that fills the loop has nowhere to go', () => {
    expect(moveClip(undefined, 1, frame)).toBeUndefined()
  })
})

describe('crop and extend', () => {
  it('the left edge, clamped to the loop and to the right edge', () => {
    expect(cropClipIn(undefined, 1, frame)).toEqual({ anchorBars: 0, inBars: 1, outBars: null })
    expect(cropClipIn({ anchorBars: 0, inBars: 2, outBars: 6 }, -3, frame)).toEqual({
      anchorBars: 0,
      inBars: 0,
      outBars: 6
    })
    expect(cropClipIn({ anchorBars: 0, inBars: 2, outBars: 6 }, 7, frame)).toEqual({
      anchorBars: 0,
      inBars: 6 - MIN_CLIP_BARS,
      outBars: 6
    })
  })

  it('the right edge, clamped to the left edge and to the loop', () => {
    expect(cropClipOut(undefined, 3, frame)).toEqual({ anchorBars: 0, inBars: 0, outBars: 3 })
    expect(cropClipOut({ anchorBars: 0, inBars: 2, outBars: 6 }, 1, frame)).toEqual({
      anchorBars: 0,
      inBars: 2,
      outBars: 2 + MIN_CLIP_BARS
    })
  })

  it('extended to the loop end it is stored as the loop end', () => {
    expect(cropClipOut({ anchorBars: 0, inBars: 2, outBars: 6 }, 99, frame)).toEqual({
      anchorBars: 0,
      inBars: 2,
      outBars: null
    })
    // and back to untouched when nothing else was changed
    expect(cropClipOut({ anchorBars: 0, inBars: 0, outBars: 6 }, 8, frame)).toBeUndefined()
  })
})

describe('clampClip', () => {
  it('a loop-end edge follows the loop length', () => {
    const clip: DiscoverRowClip = { anchorBars: 1, inBars: 2, outBars: null }
    expect(clampClip(clip, { stemBars: 4, loopBars: 16 })?.outBars).toBeNull()
    expect(clipEngineFields(clip, { stemBars: 4, loopBars: 16 })?.playedBars).toBe(15)
    expect(clipEngineFields(clip, { stemBars: 4, loopBars: 8 })?.playedBars).toBe(7)
  })

  it('a shorter loop pulls the edges in', () => {
    expect(clampClip({ anchorBars: 1, inBars: 2, outBars: 12 }, frame)).toEqual({
      anchorBars: 1,
      inBars: 2,
      outBars: null
    })
    expect(clampClip({ anchorBars: 0, inBars: 12, outBars: 14 }, frame)).toEqual({
      anchorBars: 0,
      inBars: 8 - MIN_CLIP_BARS,
      outBars: null
    })
  })

  it('a new stem keeps the positions in bars, the anchor wrapped into its length', () => {
    const clip: DiscoverRowClip = { anchorBars: 5, inBars: 1, outBars: 6 }
    expect(clampClip(clip, { stemBars: 8, loopBars: 8 })).toEqual(clip)
    expect(clampClip(clip, { stemBars: 2, loopBars: 8 })).toEqual({ ...clip, anchorBars: 1 })
    // a slip that is a whole number of the new stem's lengths says nothing for it
    expect(
      clampClip({ anchorBars: 4, inBars: 0, outBars: null }, { stemBars: 2, loopBars: 8 })
    ).toBeUndefined()
  })

  it('nothing to clamp against gives no clip', () => {
    const clip: DiscoverRowClip = { anchorBars: 1, inBars: 0, outBars: null }
    expect(clampClip(clip, { stemBars: 0, loopBars: 8 })).toBeUndefined()
    expect(clampClip(clip, { stemBars: 4, loopBars: 0 })).toBeUndefined()
    expect(clampClip(clip, { stemBars: Number.NaN, loopBars: 8 })).toBeUndefined()
  })
})

describe('clipEngineFields', () => {
  it('a slip: tiles from the wrapped anchor, the window the whole loop', () => {
    expect(clipEngineFields({ anchorBars: 1, inBars: 0, outBars: null }, frame)).toEqual({
      offsetBars: 1,
      leftCropBars: -1,
      playedBars: 7
    })
  })

  it('plays what the model says, bar for bar', () => {
    const clips: (DiscoverRowClip | undefined)[] = [
      undefined,
      { anchorBars: 1, inBars: 0, outBars: null },
      { anchorBars: 3.5, inBars: 0, outBars: null },
      { anchorBars: 0, inBars: 2, outBars: 6 },
      { anchorBars: 2, inBars: 1, outBars: 5 },
      { anchorBars: 2, inBars: 3, outBars: null },
      { anchorBars: 1, inBars: 0, outBars: 1 } // the window ends exactly at the anchor
    ]
    for (const clip of clips) {
      expectEngineMatches(clip, frame)
      expectEngineMatches(clip, { stemBars: 8, loopBars: 8 })
      expectEngineMatches(clip, { stemBars: 1.5, loopBars: 8 })
    }
  })

  it('a window that ends before the anchor: played to the anchor, the rest muted', () => {
    // The engine reads a negative playedBars as "unset", and its anchor cannot go below the
    // loop's start, so the window runs on to the anchor and a mute region silences the rest.
    const clip: DiscoverRowClip = { anchorBars: 3, inBars: 0, outBars: 2 }
    expect(clipEngineFields(clip, frame)).toEqual({
      offsetBars: 3,
      leftCropBars: -3,
      playedBars: 0,
      muteRegion: { startBar: 2, endBar: 3 }
    })
    expectEngineMatches(clip, frame)
    expectEngineMatches({ anchorBars: 7, inBars: 1, outBars: 1.5 }, { stemBars: 8, loopBars: 8 })
  })
})

describe('a re-one by hand', () => {
  it('crop the lead-in, move to the start, extend to the end: a rotation of the stem', () => {
    const f = { stemBars: 8, loopBars: 8 }
    const leadIn = 1.25
    const cropped = cropClipIn(undefined, leadIn, f)
    const moved = moveClip(cropped, -leadIn, f)
    const extended = cropClipOut(moved, f.loopBars, f)
    // the same clip a slip makes: nothing but the anchor
    expect(extended).toEqual({ anchorBars: 8 - leadIn, inBars: 0, outBars: null })
    expect(sameClip(extended, slipClip(undefined, -leadIn, f))).toBe(true)
    // and in the engine: the loop plays the stem from the lead-in's end, round to it again
    const fields = clipEngineFields(extended, f)
    for (let x = 0; x < f.loopBars; x += 0.25) {
      expect(heardAt(fields, x, f)).toBeCloseTo((x + leadIn) % f.stemBars, 9)
    }
  })
})

describe('snapToBeat', () => {
  it('rounds to the nearest quarter bar', () => {
    expect(snapToBeat(1.1)).toBe(1)
    expect(snapToBeat(1.13)).toBe(1.25)
    expect(snapToBeat(0.05)).toBe(0)
  })
})

describe('sameClip', () => {
  it('compares by value, untouched included', () => {
    expect(sameClip(undefined, undefined)).toBe(true)
    expect(sameClip(undefined, { anchorBars: 1, inBars: 0, outBars: null })).toBe(false)
    expect(
      sameClip(
        { anchorBars: 1, inBars: 0, outBars: null },
        { anchorBars: 1, inBars: 0, outBars: null }
      )
    ).toBe(true)
  })
})

describe('moveOrSlipClip', () => {
  it('moves a cropped clip, edges and audio together', () => {
    expect(moveOrSlipClip({ anchorBars: 0, inBars: 1, outBars: 5 }, 2, frame)).toEqual({
      anchorBars: 2,
      inBars: 3,
      outBars: 7
    })
  })

  it('a clip that fills the loop has nowhere to move: it slips by the same distance', () => {
    expect(moveOrSlipClip(undefined, 1, frame)).toEqual({ anchorBars: 1, inBars: 0, outBars: null })
    expect(moveOrSlipClip({ anchorBars: 1, inBars: 0, outBars: null }, -2, frame)).toEqual({
      anchorBars: 3,
      inBars: 0,
      outBars: null
    })
  })
})

describe('clipGrabAt', () => {
  const clip: DiscoverRowClip = { anchorBars: 0, inBars: 2, outBars: 6 }

  it('near an edge it is that edge, in whichever lap of the window', () => {
    expect(clipGrabAt(clip, 2.1, 0.2, frame)).toEqual({ kind: 'in', lapStartBars: 0 })
    expect(clipGrabAt(clip, 5.9, 0.2, frame)).toEqual({ kind: 'out', lapStartBars: 0 })
    expect(clipGrabAt(clip, 9.9, 0.2, frame)).toEqual({ kind: 'in', lapStartBars: 8 })
    expect(clipGrabAt(clip, 22.1, 0.2, frame)).toEqual({ kind: 'out', lapStartBars: 16 })
  })

  it('anywhere else it is a move', () => {
    expect(clipGrabAt(clip, 4, 0.2, frame).kind).toBe('move')
    expect(clipGrabAt(clip, 7, 0.2, frame).kind).toBe('move')
  })

  it('where one lap ends and the next begins, the side the pointer is on decides', () => {
    // untouched: the loop top is the right edge of one lap and the left edge of the next
    expect(clipGrabAt(undefined, 7.9, 0.2, frame)).toEqual({ kind: 'out', lapStartBars: 0 })
    expect(clipGrabAt(undefined, 8.1, 0.2, frame)).toEqual({ kind: 'in', lapStartBars: 8 })
    expect(clipGrabAt(undefined, 0.1, 0.2, frame)).toEqual({ kind: 'in', lapStartBars: 0 })
  })

  it('the nearer edge wins when two are in reach', () => {
    const short: DiscoverRowClip = { anchorBars: 0, inBars: 2, outBars: 2.25 }
    expect(clipGrabAt(short, 2.05, 0.5, frame).kind).toBe('in')
    expect(clipGrabAt(short, 2.2, 0.5, frame).kind).toBe('out')
  })
})

describe('dragClip', () => {
  it('an edge follows the pointer within its own lap, clamped, at least a beat long', () => {
    const grabIn = { kind: 'in' as const, lapStartBars: 8 }
    expect(dragClip(undefined, grabIn, 8, 9.5, frame)).toEqual({
      anchorBars: 0,
      inBars: 1.5,
      outBars: null
    })
    expect(dragClip({ anchorBars: 0, inBars: 2, outBars: 6 }, grabIn, 10, 7, frame)).toEqual({
      anchorBars: 0,
      inBars: 0,
      outBars: 6
    })
    const grabOut = { kind: 'out' as const, lapStartBars: 0 }
    expect(dragClip({ anchorBars: 0, inBars: 2, outBars: 6 }, grabOut, 6, 1, frame)).toEqual({
      anchorBars: 0,
      inBars: 2,
      outBars: 2.25
    })
    expect(MIN_CLIP_BARS).toBe(0.25)
  })

  it('a move goes by the distance dragged', () => {
    const grab = { kind: 'move' as const, lapStartBars: 0 }
    expect(dragClip({ anchorBars: 0, inBars: 2, outBars: 6 }, grab, 4, 3, frame)).toEqual({
      anchorBars: 3,
      inBars: 1,
      outBars: 5
    })
    expect(dragClip(undefined, grab, 4, 5, frame)).toEqual({
      anchorBars: 1,
      inBars: 0,
      outBars: null
    })
  })

  it('the re-one recipe by drags is a pure rotation', () => {
    const f = { stemBars: 8, loopBars: 8 }
    const leadIn = 1.25
    const grab = 0.1
    // crop the lead-in off the left
    let clip = dragClip(undefined, clipGrabAt(undefined, 0.02, grab, f), 0, leadIn, f)
    expect(clip).toEqual({ anchorBars: 0, inBars: leadIn, outBars: null })
    // move the clip to the loop's start
    const body = clipGrabAt(clip, 4, grab, f)
    expect(body.kind).toBe('move')
    clip = dragClip(clip, body, 4, 4 - leadIn, f)
    expect(clip).toEqual({ anchorBars: 8 - leadIn, inBars: 0, outBars: 8 - leadIn })
    // extend the right edge to the loop's end
    const edge = clipGrabAt(clip, 8 - leadIn - 0.05, grab, f)
    expect(edge.kind).toBe('out')
    clip = dragClip(clip, edge, 8 - leadIn, 8, f)
    expect(sameClip(clip, slipClip(undefined, -leadIn, f))).toBe(true)
    const fields = clipEngineFields(clip, f)
    for (let x = 0; x < f.loopBars; x += 0.25) {
      expect(heardAt(fields, x, f)).toBeCloseTo((x + leadIn) % f.stemBars, 9)
    }
  })

  it('whatever drags make, the engine plays it bar for bar', () => {
    const move = { kind: 'move' as const, lapStartBars: 0 }
    const out = { kind: 'out' as const, lapStartBars: 0 }
    const inn = { kind: 'in' as const, lapStartBars: 0 }
    for (const f of [frame, { stemBars: 8, loopBars: 8 }, { stemBars: 1.5, loopBars: 8 }]) {
      let clip: DiscoverRowClip | undefined = undefined
      clip = dragClip(clip, out, 8, 5, f) // crop the right
      expectEngineMatches(clip, f)
      clip = dragClip(clip, inn, 0, 1, f) // crop the left
      expectEngineMatches(clip, f)
      clip = dragClip(clip, move, 2, 4.5, f) // move right: the anchor follows
      expectEngineMatches(clip, f)
      clip = dragClip(clip, move, 4, 0, f) // and hard left, stopped at the loop's start
      expectEngineMatches(clip, f)
      clip = dragClip(clip, inn, 0, 3.75, f) // down to one beat
      expectEngineMatches(clip, f)
    }
    // a window that ends before the anchor, reached by hand: crop the right, then slip
    const early = slipClip(dragClip(undefined, out, 8, 2, frame), 3, frame)
    expect(early).toEqual({ anchorBars: 3, inBars: 0, outBars: 2 })
    expect(clipEngineFields(early, frame)?.muteRegion).toEqual({ startBar: 2, endBar: 3 })
    expectEngineMatches(early, frame)
    // and by a move: a clip cropped short on the left, moved so its stem start lands past it
    const moved = dragClip({ anchorBars: 3, inBars: 2, outBars: 3 }, move, 2, 0, frame)
    expect(moved).toEqual({ anchorBars: 1, inBars: 0, outBars: 1 })
    expectEngineMatches(moved, frame)
    const before = dragClip({ anchorBars: 3.5, inBars: 2, outBars: 3 }, move, 2, 0, frame)
    expect(clipEngineFields(before, frame)?.muteRegion).toEqual({ startBar: 1, endBar: 1.5 })
    expectEngineMatches(before, frame)
  })
})

describe('parseClip', () => {
  it('reads a saved clip, and nothing from anything else', () => {
    expect(parseClip({ anchorBars: 1, inBars: 0, outBars: null })).toEqual({
      anchorBars: 1,
      inBars: 0,
      outBars: null
    })
    expect(parseClip({ anchorBars: 1, inBars: 0.5, outBars: 3, extra: 'x' })).toEqual({
      anchorBars: 1,
      inBars: 0.5,
      outBars: 3
    })
    for (const bad of [
      undefined,
      null,
      'clip',
      7,
      [],
      {},
      { anchorBars: 1, inBars: 0 },
      { anchorBars: '1', inBars: 0, outBars: null },
      { anchorBars: Number.NaN, inBars: 0, outBars: null },
      { anchorBars: 1, inBars: Number.POSITIVE_INFINITY, outBars: null },
      { anchorBars: 1, inBars: 0, outBars: 'end' }
    ]) {
      expect(parseClip(bad)).toBeUndefined()
    }
  })
})

describe('clipLoopShare', () => {
  it('the share of the loop a cropped clip fills', () => {
    expect(clipLoopShare({ anchorBars: 0, inBars: 2, outBars: 6 }, 8)).toBe(0.5)
    expect(clipLoopShare({ anchorBars: 3, inBars: 6, outBars: null }, 8)).toBe(0.25)
    // clamped to the loop it is in now
    expect(clipLoopShare({ anchorBars: 0, inBars: 2, outBars: 12 }, 8)).toBe(0.75)
  })

  it('no crop is no share to scale by: untouched, or only slipped', () => {
    expect(clipLoopShare(undefined, 8)).toBeUndefined()
    expect(clipLoopShare({ anchorBars: 3, inBars: 0, outBars: null }, 8)).toBeUndefined()
    expect(clipLoopShare({ anchorBars: 0, inBars: 0, outBars: 8 }, 8)).toBeUndefined()
    expect(clipLoopShare({ anchorBars: 0, inBars: 2, outBars: 6 }, 0)).toBeUndefined()
  })
})

describe('clipCarry: how a row leaves Discover', () => {
  it('untouched: nothing to do', () => {
    expect(clipCarry(undefined, frame)).toEqual({ phaseDeltaBars: 0, window: null })
  })

  it('a slip is a rotation of the stem, against the anchor, and no window', () => {
    expect(clipCarry({ anchorBars: 1, inBars: 0, outBars: null }, frame)).toEqual({
      phaseDeltaBars: -1,
      window: null
    })
  })

  it('a crop is the rotation and the window left over, the loop end as a number', () => {
    expect(clipCarry({ anchorBars: 0, inBars: 2, outBars: 6 }, frame)).toEqual({
      phaseDeltaBars: 0,
      window: { inBars: 2, outBars: 6 }
    })
    expect(clipCarry({ anchorBars: 3, inBars: 1, outBars: null }, frame)).toEqual({
      phaseDeltaBars: -3,
      window: { inBars: 1, outBars: 8 }
    })
  })

  it('the rotated stem in its window is what the clip plays', () => {
    const clip: DiscoverRowClip = { anchorBars: 3, inBars: 0, outBars: 2 } // the mute-region case
    const carry = clipCarry(clip, frame)
    for (let x = 0; x < frame.loopBars; x += 0.25) {
      const want = wantedAt(clip, x, frame)
      // a copy rotated by phaseDeltaBars plays original(x + phaseDeltaBars) at x, tiled from 0
      const inWindow =
        carry.window === null || (x >= carry.window.inBars && x < carry.window.outBars)
      const got = inWindow
        ? (((x + carry.phaseDeltaBars) % frame.stemBars) + frame.stemBars) % frame.stemBars
        : null
      if (want === null) expect(got).toBeNull()
      else expect(got).toBeCloseTo(want, 9)
    }
  })
})

describe('clipFineOffsetMs', () => {
  // 120 bpm: a bar is 2000 ms, so 1 ms is 1/2000 bar
  const at = (anchorBars: number): DiscoverRowClip => ({ anchorBars, inBars: 0, outBars: null })
  it('is 0 with no clip, or on the half-beat grid', () => {
    expect(clipFineOffsetMs(undefined, 120)).toBe(0)
    expect(clipFineOffsetMs(at(0.375), 120)).toBe(0)
  })
  it('reads the nudges off the grid, both ways', () => {
    expect(clipFineOffsetMs(at(1 + 3 / 2000), 120)).toBe(3)
    expect(clipFineOffsetMs(at(0.25 - 2 / 2000), 120)).toBe(-2)
    expect(clipFineOffsetMs(at(7.5 - 1 / 2000), 120)).toBe(-1)
  })
})
