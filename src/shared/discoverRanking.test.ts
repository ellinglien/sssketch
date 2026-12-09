// src/shared/discoverRanking.test.ts
import { describe, expect, it, vi } from 'vitest'
import {
  rankCandidates,
  pickReroll,
  BALANCE_WEIGHT,
  COVER_WEIGHT,
  KEY_WEIGHT,
  DEFAULT_DISCOVER_CHAOS
} from './discoverRanking'
import type { DiscoverCandidate } from './discoverCandidate'
import { favesBoostScale } from './discoverFaves'

function candidate(overrides: Partial<DiscoverCandidate>): DiscoverCandidate {
  return {
    stemCID: 's1',
    jamCID: 'jam1',
    riffCID: 'r1',
    presetName: 'test',
    creatorUserName: 'elling',
    slotKinds: ['drums'],
    traitValues: {},
    traitPercentiles: {},
    kindSources: {},
    riffCreationTime: null,
    drumSubRole: null,
    riffBpm: 128,
    ...overrides
  }
}

describe('rankCandidates', () => {
  it('scores a candidate at the target BPM higher than one far from it', () => {
    const close = candidate({ stemCID: 'close', riffBpm: 128 })
    const far = candidate({ stemCID: 'far', riffBpm: 90 })
    const ranked = rankCandidates([far, close], { targetBpm: 128 })
    expect(ranked[0].candidate.stemCID).toBe('close')
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score)
  })

  it('returns an empty ranking for an empty candidate list, never throwing', () => {
    expect(() => rankCandidates([], { targetBpm: 128 })).not.toThrow()
    expect(rankCandidates([], { targetBpm: 128 })).toEqual([])
  })

  it('scores every candidate identically when BPM is equidistant and nothing else differs', () => {
    const a = candidate({ stemCID: 'a', riffBpm: 120 })
    const b = candidate({ stemCID: 'b', riffBpm: 136 })
    const ranked = rankCandidates([a, b], { targetBpm: 128 })
    expect(ranked[0].score).toBeCloseTo(ranked[1].score, 5)
  })

  it('ranks a favourited stem above a closer-BPM non-favourite -- a soft boost, not a hard filter', () => {
    const favourited = candidate({ stemCID: 'fav', riffBpm: 90 }) // far from target
    const nonFavourite = candidate({ stemCID: 'plain', riffBpm: 128 }) // exact target
    const ranked = rankCandidates([nonFavourite, favourited], {
      targetBpm: 128,
      favouriteStemCIDs: new Set(['fav'])
    })
    expect(ranked[0].candidate.stemCID).toBe('fav')
    // The non-favourite still scores above zero -- never fully excluded,
    // matching this feature's own soft-boost design (see FAVOURITE_BOOST's
    // own doc comment).
    expect(ranked[1].score).toBeGreaterThan(0)
  })

  it('favouriteStemCIDs is optional -- omitting it ranks purely by BPM, unchanged', () => {
    const close = candidate({ stemCID: 'close', riffBpm: 128 })
    const far = candidate({ stemCID: 'far', riffBpm: 90 })
    const ranked = rankCandidates([far, close], { targetBpm: 128 })
    expect(ranked[0].candidate.stemCID).toBe('close')
  })
})

describe('rankCandidates (favourite weight)', () => {
  it('scales the favourite boost by the weight', () => {
    const plain = candidate({ stemCID: 'plain', riffBpm: 128 })
    const half = candidate({ stemCID: 'half', riffBpm: 128 })
    const full = candidate({ stemCID: 'full', riffBpm: 128 })
    const weights: Record<string, number> = { half: 0.5, full: 1 }
    const ranked = rankCandidates([plain, half, full], {
      targetBpm: 128,
      favouriteWeight: (id) => weights[id] ?? 0
    })
    expect(ranked.map((r) => r.candidate.stemCID)).toEqual(['full', 'half', 'plain'])
    const score = (id: string): number => ranked.find((r) => r.candidate.stemCID === id)!.score
    expect(score('full') - score('plain')).toBeCloseTo(1.5, 10)
    expect(score('half') - score('plain')).toBeCloseTo(0.75, 10)
  })

  it('a weight of 0 scores exactly like a non-favourite', () => {
    const a = candidate({ stemCID: 'a', riffBpm: 120 })
    const withZero = rankCandidates([a], { targetBpm: 128, favouriteWeight: () => 0 })
    const without = rankCandidates([a], { targetBpm: 128 })
    expect(withZero[0].score).toBe(without[0].score)
  })

  it('clamps the weight to [0, 1]', () => {
    const a = candidate({ stemCID: 'a', riffBpm: 128 })
    const base = rankCandidates([a], { targetBpm: 128 })[0].score
    expect(rankCandidates([a], { targetBpm: 128, favouriteWeight: () => 7 })[0].score).toBeCloseTo(
      base + 1.5,
      10
    )
    expect(rankCandidates([a], { targetBpm: 128, favouriteWeight: () => -3 })[0].score).toBe(base)
    expect(rankCandidates([a], { targetBpm: 128, favouriteWeight: () => NaN })[0].score).toBe(base)
  })

  it('a stem in favouriteStemCIDs keeps its full boost whatever its weight', () => {
    const a = candidate({ stemCID: 'a', riffBpm: 128 })
    const setOnly = rankCandidates([a], { targetBpm: 128, favouriteStemCIDs: new Set(['a']) })
    const both = rankCandidates([a], {
      targetBpm: 128,
      favouriteStemCIDs: new Set(['a']),
      favouriteWeight: () => 0.2
    })
    expect(both[0].score).toBe(setOnly[0].score)
  })

  it('with no weight function, a seeded ranking is identical to before', () => {
    let seed = 12345
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    const pool = Array.from({ length: 12 }, (_, i) =>
      candidate({
        stemCID: `s${i}`,
        riffBpm: Math.round(80 + rand() * 80),
        traitPercentiles: { bright: Math.round(rand() * 100) / 100 }
      })
    )
    const ranked = rankCandidates(pool, {
      targetBpm: 120,
      favouriteStemCIDs: new Set(['s3', 's7']),
      targetTraits: ['bright']
    })
    expect(ranked.map((r) => `${r.candidate.stemCID}:${r.score.toFixed(6)}`))
      .toMatchInlineSnapshot(`
      [
        "s3:2.730000",
        "s7:2.580000",
        "s1:1.725000",
        "s4:1.405000",
        "s2:1.320000",
        "s8:1.215000",
        "s9:1.090000",
        "s0:1.000000",
        "s11:0.895000",
        "s5:0.865000",
        "s10:0.695000",
        "s6:0.590000",
      ]
    `)
  })
})

describe('rankCandidates (trait scoring)', () => {
  it('ranks the candidate at the "high" end of the pool first', () => {
    const high = candidate({ stemCID: 'high', traitValues: { bassHeavy: 0.9 } })
    const low = candidate({ stemCID: 'low', traitValues: { bassHeavy: 0.1 } })
    const ranked = rankCandidates([low, high], { targetBpm: 128, targetTraits: ['bassHeavy'] })
    expect(ranked[0].candidate.stemCID).toBe('high')
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score)
  })

  it('warm ("low" direction) ranks the smallest centroid first, in real Hz', () => {
    const warm = candidate({ stemCID: 'warm', traitValues: { warm: 300 } })
    const bright = candidate({ stemCID: 'bright', traitValues: { warm: 4200 } })
    const ranked = rankCandidates([bright, warm], { targetBpm: 128, targetTraits: ['warm'] })
    expect(ranked[0].candidate.stemCID).toBe('warm')
  })

  it('sums scores across traits -- good at both beats great at one', () => {
    const both = candidate({ stemCID: 'both', traitValues: { warm: 300, rhythmic: 0.9 } })
    const onlyWarm = candidate({ stemCID: 'onlyWarm', traitValues: { warm: 300, rhythmic: 0.1 } })
    const onlyRhythm = candidate({
      stemCID: 'onlyRhythm',
      traitValues: { warm: 4000, rhythmic: 0.9 }
    })
    const ranked = rankCandidates([onlyWarm, onlyRhythm, both], {
      targetBpm: 128,
      targetTraits: ['warm', 'rhythmic']
    })
    expect(ranked[0].candidate.stemCID).toBe('both')
  })

  it('a null/missing trait value scores no better than the worst real one', () => {
    const top = candidate({ stemCID: 'top', traitValues: { bright: 0.8 } })
    const bottom = candidate({ stemCID: 'bottom', traitValues: { bright: 0.2 } })
    const unknown = candidate({ stemCID: 'unknown', traitValues: {} })
    const ranked = rankCandidates([unknown, bottom, top], {
      targetBpm: 128,
      targetTraits: ['bright']
    })
    const scoreOf = (id: string): number => ranked.find((r) => r.candidate.stemCID === id)!.score
    expect(ranked[0].candidate.stemCID).toBe('top')
    expect(scoreOf('unknown')).toBeLessThanOrEqual(scoreOf('bottom'))
  })

  it('a non-finite trait value scores 0 instead of poisoning the sort with NaN', () => {
    const top = candidate({ stemCID: 'top', traitValues: { bright: 0.8 } })
    const bottom = candidate({ stemCID: 'bottom', traitValues: { bright: 0.2 } })
    const broken = candidate({ stemCID: 'broken', traitValues: { bright: Number.NaN } })
    const ranked = rankCandidates([broken, bottom, top], {
      targetBpm: 128,
      targetTraits: ['bright']
    })
    expect(ranked.every((r) => Number.isFinite(r.score))).toBe(true)
    expect(ranked[0].candidate.stemCID).toBe('top')
  })

  it('pool fallback: a pool mixing rescanned and old rows ranks everyone on the shared fallback field', () => {
    // 'fresh' has rhythmicStrength (a 0..1 scale); the others only have
    // transientDensity (hits/sec). Mixing the two scales in one min-max
    // would rank 'fresh' (0.9) below 'sparse' (1 hit/sec).
    const fresh = candidate({
      stemCID: 'fresh',
      traitValues: { rhythmic: 0.9 },
      traitFieldValues: { rhythmicStrength: 0.9, transientDensity: 6 }
    })
    const sparse = candidate({
      stemCID: 'sparse',
      traitValues: { rhythmic: 1 },
      traitFieldValues: { rhythmicStrength: null, transientDensity: 1 }
    })
    const busy = candidate({
      stemCID: 'busy',
      traitValues: { rhythmic: 4 },
      traitFieldValues: { rhythmicStrength: null, transientDensity: 4 }
    })
    const ranked = rankCandidates([sparse, busy, fresh], {
      targetBpm: 128,
      targetTraits: ['rhythmic']
    })
    expect(ranked.map((r) => r.candidate.stemCID)).toEqual(['fresh', 'busy', 'sparse'])
  })

  it('pool fallback: a fully rescanned pool ranks on the preferred field', () => {
    const steady = candidate({
      stemCID: 'steady',
      traitValues: { rhythmic: 0.9 },
      traitFieldValues: { rhythmicStrength: 0.9, transientDensity: 2 }
    })
    const noisy = candidate({
      stemCID: 'noisy',
      traitValues: { rhythmic: 0.1 },
      traitFieldValues: { rhythmicStrength: 0.1, transientDensity: 8 }
    })
    const ranked = rankCandidates([noisy, steady], { targetBpm: 128, targetTraits: ['rhythmic'] })
    expect(ranked[0].candidate.stemCID).toBe('steady')
  })

  it('a trait with no spread across the pool adds nothing', () => {
    const a = candidate({ stemCID: 'a', traitValues: { rhythmic: 0.5 } })
    const b = candidate({ stemCID: 'b', traitValues: { rhythmic: 0.5 } })
    const ranked = rankCandidates([a, b], { targetBpm: 128, targetTraits: ['rhythmic'] })
    expect(ranked[0].score).toBeCloseTo(ranked[1].score, 5)
  })

  it('omitting targetTraits ranks purely by BPM', () => {
    const close = candidate({ stemCID: 'close', riffBpm: 128, traitValues: { bright: 0.01 } })
    const far = candidate({ stemCID: 'far', riffBpm: 90, traitValues: { bright: 0.99 } })
    const ranked = rankCandidates([far, close], { targetBpm: 128 })
    expect(ranked[0].candidate.stemCID).toBe('close')
  })
})

describe('rankCandidates (library-percentile trait scoring)', () => {
  it('uses the library percentile as the trait score, not the pool range', () => {
    // Pool-relative, 0.31 would be the pool's max and score a full 1; in
    // library terms it's only the 45th percentile.
    const a = candidate({
      stemCID: 'a',
      traitValues: { bright: 0.31 },
      traitPercentiles: { bright: 0.45 }
    })
    const b = candidate({
      stemCID: 'b',
      traitValues: { bright: 0.3 },
      traitPercentiles: { bright: 0.4 }
    })
    const ranked = rankCandidates([b, a], { targetBpm: 128, targetTraits: ['bright'] })
    const scoreOf = (id: string): number => ranked.find((r) => r.candidate.stemCID === id)!.score
    expect(scoreOf('a')).toBeCloseTo(1 + 0.45)
    expect(scoreOf('b')).toBeCloseTo(1 + 0.4)
  })

  it('percentiles are already direction-adjusted -- warm is not flipped again', () => {
    const warm = candidate({
      stemCID: 'warm',
      traitValues: { warm: 300 },
      traitPercentiles: { warm: 0.9 }
    })
    const ranked = rankCandidates([warm], { targetBpm: 128, targetTraits: ['warm'] })
    expect(ranked[0].score).toBeCloseTo(1 + 0.9)
  })

  it('sums percentiles across requested traits', () => {
    const c = candidate({
      traitValues: { bright: 1, rhythmic: 1 },
      traitPercentiles: { bright: 0.7, rhythmic: 0.8 }
    })
    const ranked = rankCandidates([c], { targetBpm: 128, targetTraits: ['bright', 'rhythmic'] })
    expect(ranked[0].score).toBeCloseTo(1 + 0.7 + 0.8)
  })

  it('falls back to pool-relative min-max only for a candidate lacking a percentile', () => {
    const withP = candidate({
      stemCID: 'withP',
      traitValues: { bright: 0.2 },
      traitPercentiles: { bright: 0.65 }
    })
    const noP = candidate({
      stemCID: 'noP',
      traitValues: { bright: 0.8 },
      traitPercentiles: { bright: null }
    })
    const low = candidate({ stemCID: 'low', traitValues: { bright: 0.2 } })
    const ranked = rankCandidates([withP, noP, low], {
      targetBpm: 128,
      targetTraits: ['bright']
    })
    const scoreOf = (id: string): number => ranked.find((r) => r.candidate.stemCID === id)!.score
    expect(scoreOf('withP')).toBeCloseTo(1.65)
    expect(scoreOf('noP')).toBeCloseTo(2) // max of the pool's raw range
    expect(scoreOf('low')).toBeCloseTo(1) // min of the pool's raw range
  })
})

describe('pickReroll', () => {
  it('always returns null for an empty ranked list', () => {
    expect(pickReroll([], 50)).toBeNull()
  })

  it('at chaos=0 (safest), always picks the single top-ranked candidate', () => {
    const ranked = [
      { candidate: candidate({ stemCID: 'best', riffBpm: 128 }), score: 1 },
      { candidate: candidate({ stemCID: 'worst', riffBpm: 60 }), score: 0.1 }
    ]
    // Run many times -- at chaos=0 the pool is exactly top-1, so there's
    // nothing to randomize; this must be deterministic, not "usually".
    for (let i = 0; i < 20; i++) {
      expect(pickReroll(ranked, 0)?.stemCID).toBe('best')
    }
  })

  it('at chaos=100 (loosest), can pick a candidate other than the top-ranked one', () => {
    const ranked = Array.from({ length: 10 }, (_, i) => ({
      candidate: candidate({ stemCID: `c${i}`, riffBpm: 128 - i }),
      score: 1 - i * 0.05
    }))
    const picks = new Set<string>()
    // Seed Math.random deterministically across calls so this test isn't
    // flaky -- mock it to cycle through a fixed sequence covering the
    // full [0,1) range.
    const values = Array.from({ length: 20 }, (_, i) => i / 20)
    let call = 0
    vi.spyOn(Math, 'random').mockImplementation(() => values[call++ % values.length])
    for (let i = 0; i < 20; i++) {
      const pick = pickReroll(ranked, 100)
      if (pick) picks.add(pick.stemCID)
    }
    vi.restoreAllMocks()
    expect(picks.size).toBeGreaterThan(1)
  })

  it('draws with an injected random instead of Math.random', () => {
    const ranked = [
      { candidate: candidate({ stemCID: 'a' }), score: 1 },
      { candidate: candidate({ stemCID: 'b' }), score: 1 },
      { candidate: candidate({ stemCID: 'c' }), score: 0 },
      { candidate: candidate({ stemCID: 'd' }), score: 0 }
    ]
    const spy = vi.spyOn(Math, 'random')
    // weighted draw: total 2, so 0.1 lands on 'a' and 0.9 on 'b'
    expect(pickReroll(ranked, 100, () => 0.1)?.stemCID).toBe('a')
    expect(pickReroll(ranked, 100, () => 0.9)?.stemCID).toBe('b')
    // an all-zero pool falls back to a uniform draw, through the same generator
    const zeros = ranked.slice(2)
    expect(pickReroll(zeros, 100, () => 0.1)?.stemCID).toBe('c')
    expect(pickReroll(zeros, 100, () => 0.9)?.stemCID).toBe('d')
    expect(spy).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('never returns a candidate outside the ranked list', () => {
    const ranked = [{ candidate: candidate({ stemCID: 'only-one', riffBpm: 128 }), score: 1 }]
    for (const chaos of [0, 25, 50, 75, 100]) {
      expect(pickReroll(ranked, chaos)?.stemCID).toBe('only-one')
    }
  })

  it("weights by each candidate's own score, not its rank position: near-tied scores split much closer to evenly than far-apart scores do", () => {
    // Same deterministic-sequence approach as the chaos=100 test above --
    // 20 evenly spaced draws covering [0,1), so both scenarios see an
    // identical sampling of the RNG and only the scores differ.
    const values = Array.from({ length: 20 }, (_, i) => i / 20)

    function countPicks(scoreA: number, scoreB: number): { a: number; b: number } {
      const ranked = [
        { candidate: candidate({ stemCID: 'a' }), score: scoreA },
        { candidate: candidate({ stemCID: 'b' }), score: scoreB }
      ]
      let call = 0
      vi.spyOn(Math, 'random').mockImplementation(() => values[call++ % values.length])
      const counts = { a: 0, b: 0 }
      for (let i = 0; i < values.length; i++) {
        const pick = pickReroll(ranked, 100)
        if (pick?.stemCID === 'a') counts.a++
        else if (pick?.stemCID === 'b') counts.b++
      }
      vi.restoreAllMocks()
      return counts
    }

    // Two candidates whose scores are almost identical (e.g. ~1 BPM apart)
    // should land close to a 50/50 split.
    const nearTied = countPicks(0.51, 0.5)
    // Two candidates with a large score gap should land heavily skewed
    // toward the higher-scored one.
    const farApart = countPicks(0.9, 0.1)

    const nearTiedGap = Math.abs(nearTied.a - nearTied.b)
    const farApartGap = Math.abs(farApart.a - farApart.b)
    expect(nearTiedGap).toBeLessThan(farApartGap)
  })
})

describe('rankCandidates: favouriteScale (the faves dial)', () => {
  /** mulberry32 */
  function seeded(seed: number): () => number {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  function randomPool(seed: number): { pool: DiscoverCandidate[]; faves: Set<string> } {
    const r = seeded(seed)
    const pool = Array.from({ length: 30 }, (_, i) =>
      candidate({
        stemCID: `s${i}`,
        riffBpm: Math.round(80 + r() * 80),
        traitPercentiles: { warm: r() }
      })
    )
    const faves = new Set(pool.filter(() => r() < 0.3).map((c) => c.stemCID))
    return { pool, faves }
  }

  it('at faves 0 the ranking is identical to one without favourites, across many seeds', () => {
    for (let s = 1; s <= 200; s++) {
      const { pool, faves } = randomPool(s)
      const opts = { targetBpm: 120, targetTraits: ['warm'] as const }
      expect(
        rankCandidates(pool, {
          ...opts,
          targetTraits: [...opts.targetTraits],
          favouriteStemCIDs: faves,
          favouriteScale: favesBoostScale(0)
        })
      ).toEqual(rankCandidates(pool, { ...opts, targetTraits: [...opts.targetTraits] }))
    }
  })

  it('absent, the full boost as before', () => {
    for (let s = 1; s <= 50; s++) {
      const { pool, faves } = randomPool(s)
      expect(
        rankCandidates(pool, { targetBpm: 120, favouriteStemCIDs: faves, favouriteScale: 1 })
      ).toEqual(rankCandidates(pool, { targetBpm: 120, favouriteStemCIDs: faves }))
    }
  })

  it('scales the boost: half the dial, half the boost, for sets and weights alike', () => {
    const fav = candidate({ stemCID: 'fav', riffBpm: 128 })
    const full = rankCandidates([fav], { targetBpm: 128, favouriteStemCIDs: new Set(['fav']) })
    const half = rankCandidates([fav], {
      targetBpm: 128,
      favouriteStemCIDs: new Set(['fav']),
      favouriteScale: favesBoostScale(50)
    })
    expect(full[0].score - 1).toBeCloseTo(1.5, 6)
    expect(half[0].score - 1).toBeCloseTo(0.75, 6)
    const weighted = rankCandidates([fav], {
      targetBpm: 128,
      favouriteWeight: () => 0.5,
      favouriteScale: 0.5
    })
    expect(weighted[0].score - 1).toBeCloseTo(0.375, 6)
  })
})

describe('rankCandidates by the dial', () => {
  it('ranks front by its dial value; one with no value ranks last', () => {
    const high = candidate({
      stemCID: 'high',
      slotKinds: ['front'],
      traitPercentiles: { front: 0.9 }
    })
    const low = candidate({
      stemCID: 'low',
      slotKinds: ['front'],
      traitPercentiles: { front: 0.1 }
    })
    const none = candidate({ stemCID: 'none', slotKinds: ['front'] })
    const ranked = rankCandidates([none, low, high], { targetBpm: 128, targetTraits: ['front'] })
    expect(ranked.map((r) => r.candidate.stemCID)).toEqual(['high', 'low', 'none'])
  })
})

describe('key term', () => {
  const MINOR = 5
  const MAJOR = 0
  const bed = [{ root: 9, scale: MINOR }]
  const cand = candidate
  const fit = cand({ stemCID: 'fit', riffBpm: 120, riffRoot: 9, riffScale: MINOR })
  const clash = cand({ stemCID: 'clash', riffBpm: 120, riffRoot: 6, riffScale: MAJOR })
  const unknown = cand({ stemCID: 'unknown', riffBpm: 120 })

  it('ranks a fitting key over an unknown one over a clash', () => {
    const r = rankCandidates([clash, unknown, fit], { targetBpm: 120, key: { others: bed } })
    expect(r.map((x) => x.candidate.stemCID)).toEqual(['fit', 'unknown', 'clash'])
    expect(r[0].score).toBeCloseTo(1 + KEY_WEIGHT, 5)
    expect(r[1].score).toBeCloseTo(1 + KEY_WEIGHT * 0.5, 5)
    expect(r[2].score).toBeCloseTo(1, 5)
  })
  it('no others, or only unknown others: exactly the ranking without it', () => {
    const plain = rankCandidates([clash, fit], { targetBpm: 120 })
    expect(rankCandidates([clash, fit], { targetBpm: 120, key: { others: [] } })).toEqual(plain)
    expect(
      rankCandidates([clash, fit], {
        targetBpm: 120,
        key: { others: [{ root: null, scale: null }] }
      })
    ).toEqual(plain)
  })
  it('exempt candidates get no term', () => {
    const r = rankCandidates([fit], { targetBpm: 120, key: { others: bed, exempt: true } })
    expect(r[0].score).toBeCloseTo(1, 5)
  })
  it('scores against the mean of the others', () => {
    const r = rankCandidates([fit], {
      targetBpm: 120,
      key: { others: [...bed, { root: 6, scale: MAJOR }] }
    })
    expect(r[0].score).toBeCloseTo(1 + KEY_WEIGHT * 0.5, 5) // fits one fully, clashes with one
  })
  it('at the default matching a fitting stem is drawn about three times as often', () => {
    const pool = Array.from({ length: 100 }, (_, i) =>
      cand({
        stemCID: `s${i}`,
        riffBpm: 120,
        riffRoot: i % 2 ? 9 : 6,
        riffScale: i % 2 ? MINOR : MAJOR
      })
    )
    const ranked = rankCandidates(pool, { targetBpm: 120, key: { others: bed } })
    let seed = 7
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
    let fits = 0
    for (let i = 0; i < 10000; i++)
      if (pickReroll(ranked, DEFAULT_DISCOVER_CHAOS, random)!.riffRoot === 9) fits++
    // top 75: 50 fitting at 3, 25 clashing at 1 -> 150/175 = 0.857
    expect(fits / 10000).toBeGreaterThan(0.83)
    expect(fits / 10000).toBeLessThan(0.88)
  })
})

describe('balance term', () => {
  const cand = candidate
  const strong = cand({ stemCID: 'strong', riffBpm: 120, presence: 0.9 })
  const sparse = cand({ stemCID: 'sparse', riffBpm: 120, presence: 0.1 })
  const unknown = cand({ stemCID: 'unknown', riffBpm: 120 })
  it('a strong bed prefers a sparse pick', () => {
    const r = rankCandidates([strong, sparse, unknown], {
      targetBpm: 120,
      balance: { others: [0.9, 0.3] }
    })
    expect(r.map((x) => x.candidate.stemCID)).toEqual(['sparse', 'strong', 'unknown'])
    expect(r[0].score).toBeCloseTo(1 + BALANCE_WEIGHT * 1, 5) // want 0.1
    expect(r[1].score).toBeCloseTo(1 + BALANCE_WEIGHT * 0.2, 5)
    expect(r[2].score).toBeCloseTo(1, 5) // no presence: no term
  })
  it('a sparse bed prefers a strong pick', () => {
    const r = rankCandidates([sparse, strong], { targetBpm: 120, balance: { others: [0.1] } })
    expect(r[0].candidate.stemCID).toBe('strong')
  })
  it('no others, only unusable others, or exempt: exactly the ranking without it', () => {
    const plain = rankCandidates([strong, sparse], { targetBpm: 120 })
    expect(rankCandidates([strong, sparse], { targetBpm: 120, balance: { others: [] } })).toEqual(
      plain
    )
    expect(
      rankCandidates([strong, sparse], { targetBpm: 120, balance: { others: [NaN, Infinity] } })
    ).toEqual(plain)
    expect(
      rankCandidates([strong, sparse], { targetBpm: 120, balance: { others: [0.9], exempt: true } })
    ).toEqual(plain)
  })
  it('a candidate with a null presence gets no term', () => {
    const r = rankCandidates([cand({ riffBpm: 120, presence: null })], {
      targetBpm: 120,
      balance: { others: [0.9] }
    })
    expect(r[0].score).toBeCloseTo(1, 5)
  })
})

describe('cover: no long silence', () => {
  const pool = (covers: (number | null | undefined)[]): DiscoverCandidate[] =>
    covers.map((cover, i) => candidate({ stemCID: `c${i}`, ...(cover !== undefined && { cover }) }))
  const ids = (r: { candidate: DiscoverCandidate }[]): string[] =>
    r.map((x) => x.candidate.stemCID).sort()
  // eight that fill the time alone, two that are mostly silent
  const mixed = pool([0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.2, 0.1])

  it('alone in the mix, the mostly silent candidates are left out', () => {
    const r = rankCandidates(mixed, { targetBpm: 128, cover: { others: [] } })
    expect(ids(r)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'])
  })
  it('for a cropped row (ownShare) each candidate counts at that share of its cover', () => {
    // alone, 0.9 covers enough; cropped to half the loop it does not, so too few are left and
    // the whole pool stays, leaning to the fuller
    const r = rankCandidates(mixed, { targetBpm: 128, cover: { others: [], ownShare: 0.5 } })
    expect(ids(r)).toEqual(ids(rankCandidates(mixed, { targetBpm: 128 })))
    expect(r[0].score - r[r.length - 1].score).toBeCloseTo(COVER_WEIGHT * (0.45 - 0.05), 9)
    // a share of 1 is no crop
    expect(rankCandidates(mixed, { targetBpm: 128, cover: { others: [], ownShare: 1 } })).toEqual(
      rankCandidates(mixed, { targetBpm: 128, cover: { others: [] } })
    )
  })
  it('beside rows that fill the time, every candidate stays and scores as without it', () => {
    expect(rankCandidates(mixed, { targetBpm: 128, cover: { others: [0.6, 0.6] } })).toEqual(
      rankCandidates(mixed, { targetBpm: 128 })
    )
  })
  it('too few would be left: the whole pool, leaning to the fuller ones', () => {
    const few = pool([0.9, 0.2, 0.1, 0.3])
    const r = rankCandidates(few, { targetBpm: 128, cover: { others: [] } })
    expect(r.map((x) => x.candidate.stemCID)).toEqual(['c0', 'c3', 'c1', 'c2'])
    const none = rankCandidates(pool([0.1, 0.3]), { targetBpm: 128, cover: { others: [0.1] } })
    expect(none.map((x) => x.candidate.stemCID)).toEqual(['c1', 'c0'])
  })
  it('an unmeasured candidate passes; a pool with no measured cover is ranked as without it', () => {
    const r = rankCandidates(pool([null, 0.2, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9]), {
      targetBpm: 128,
      cover: { others: [] }
    })
    expect(ids(r)).not.toContain('c1')
    expect(ids(r)).toContain('c0')
    const blind = pool([null, undefined, null])
    expect(rankCandidates(blind, { targetBpm: 128, cover: { others: [] } })).toEqual(
      rankCandidates(blind, { targetBpm: 128 })
    )
  })
})
