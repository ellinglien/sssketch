import { describe, expect, it } from 'vitest'
import {
  MIN_CLIP_BARS,
  clampClip,
  clipEngineFields,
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
