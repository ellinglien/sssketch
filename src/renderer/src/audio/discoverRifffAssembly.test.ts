import { describe, expect, it } from 'vitest'
import {
  assembleDiscoverAdd,
  assembleDiscoverRifff,
  discoverKeepMembers,
  discoverRowDisabledOnAdd,
  type DiscoverRifffMember
} from './discoverRifffAssembly'
import { stemKey } from '@shared/types'
import type { Stem } from '@shared/types'

function fixtureStem(overrides: Partial<Omit<Stem, 'slot'>> = {}): Omit<Stem, 'slot'> {
  return {
    author: 'wren',
    name: 'a stem',
    type: 'fx',
    path: '/a.wav',
    durationSec: 4,
    barLength: 4,
    ...overrides
  }
}

describe('assembleDiscoverRifff', () => {
  it('returns null for an empty member list', () => {
    expect(assembleDiscoverRifff('discover preview', [], 120)).toBeNull()
  })

  it('builds one rifff with one stem per member, in order, 1-indexed slots', () => {
    const assembly = assembleDiscoverRifff(
      'discover: drums+bass',
      [
        { stem: fixtureStem({ path: '/a.wav' }), gain: 1 },
        { stem: fixtureStem({ path: '/b.wav' }), gain: 0.5 }
      ],
      120
    )
    expect(assembly).not.toBeNull()
    expect(assembly!.rifff.stems).toHaveLength(2)
    expect(assembly!.rifff.stems[0]).toMatchObject({ slot: 1, path: '/a.wav' })
    expect(assembly!.rifff.stems[1]).toMatchObject({ slot: 2, path: '/b.wav' })
  })

  it("sets the rifff's own barLength to the LONGEST member's barLength, tiling shorter ones", () => {
    const assembly = assembleDiscoverRifff(
      'discover preview',
      [
        { stem: fixtureStem({ barLength: 1 }), gain: 1 },
        { stem: fixtureStem({ barLength: 8 }), gain: 1 },
        { stem: fixtureStem({ barLength: 4 }), gain: 1 }
      ],
      120
    )
    expect(assembly!.rifff.barLength).toBe(8)
    // Each STEM keeps its own real, unstretched barLength -- only the
    // rifff's own barLength is the max, so shorter stems tile to fill it.
    expect(assembly!.rifff.stems.map((s) => s.barLength)).toEqual([1, 8, 4])
  })

  it('keeps the given members in the given order, up to the ceiling', () => {
    const members = Array.from({ length: 10 }, (_, i) => ({
      stem: fixtureStem({ path: `/${i}.wav` }),
      gain: 1
    }))
    const assembly = assembleDiscoverRifff('discover preview', members, 120)
    expect(assembly!.rifff.stems).toHaveLength(10)
    expect(assembly!.rifff.stems.map((s) => s.path)).toEqual(
      Array.from({ length: 10 }, (_, i) => `/${i}.wav`)
    )
  })

  it('assembles twelve members by default, because a rifff now holds twenty', () => {
    const members = Array.from({ length: 12 }, (_, i) => ({
      stem: fixtureStem({ path: `/stem_${i + 1}.wav` }),
      gain: 1
    }))
    const assembly = assembleDiscoverRifff('discover preview', members, 120)
    expect(assembly?.rifff.stems.map((s) => s.slot)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
    ])
  })

  it('still stops at the ceiling, so nothing is assembled that could not be persisted', () => {
    const members = Array.from({ length: 25 }, (_, i) => ({
      stem: fixtureStem({ path: `/stem_${i + 1}.wav` }),
      gain: 1
    }))
    expect(assembleDiscoverRifff('discover preview', members, 120)?.rifff.stems).toHaveLength(20)
  })

  it('does not cap below 8 when a higher maxMembers is explicitly passed', () => {
    // Real bug, live-reported 2026-09-16: this function is shared by
    // plunkInArranger (a REAL, persisted Rifff, genuinely bound to
    // Riffs.StemCID_1..8's own schema) AND syncPreviewToEngine (a
    // throwaway, never-persisted preview project with no such
    // constraint) -- capping the PREVIEW path at 8 too silently dropped
    // any 9th+ Discover slot from the actual audio mix while still
    // showing it as resolved/toggled-on in the UI. A 9-member preview
    // should keep all 9 when maxMembers is raised past 8.
    const members = Array.from({ length: 9 }, (_, i) => ({
      stem: fixtureStem({ path: `/${i}.wav` }),
      gain: 1
    }))
    const assembly = assembleDiscoverRifff('discover preview', members, 120, 32)
    expect(assembly!.rifff.stems).toHaveLength(9)
    expect(assembly!.rifff.stems[8]).toMatchObject({ slot: 9, path: '/8.wav' })
  })

  it("builds a vol map keyed by stemKey(the rifff's own groupId, slot) for each member's own gain, unscaled", () => {
    // Direct request, 2026-09-16: "the volumes of the loaded stems as
    // they are played should be adjusted using that volume adjust
    // instead of a secret hidden one" -- a same-day loudness-compensation
    // revision (scaling by sqrtGain(memberCount), matching Browse's own
    // preview) was reverted specifically because it meant the SAME
    // displayed gain (DiscoverSlotRow's own drag-on-waveform control)
    // produced different real loudness depending on how many other slots
    // happened to be toggled on -- an invisible second multiplier
    // underneath the one real, visible control. What you see is what you
    // hear now, full stop.
    const assembly = assembleDiscoverRifff(
      'discover preview',
      [
        { stem: fixtureStem(), gain: 0.7 },
        { stem: fixtureStem(), gain: 0.3 }
      ],
      120
    )
    const groupId = assembly!.rifff.groupId
    expect(assembly!.vol).toEqual({
      [stemKey(groupId, 1)]: 0.7,
      [stemKey(groupId, 2)]: 0.3
    })
  })

  it('passes name and bpm through verbatim', () => {
    const assembly = assembleDiscoverRifff(
      'discover: lead',
      [{ stem: fixtureStem(), gain: 1 }],
      140
    )
    expect(assembly!.rifff.name).toBe('discover: lead')
    expect(assembly!.rifff.bpm).toBe(140)
  })

  it("preserves every other field of each member's own stem, including immutable phase provenance", () => {
    const stem = fixtureStem({
      author: 'wren',
      name: 'kick',
      type: 'drums',
      durationSec: 2.5,
      path: '/derived/one.baked.wav',
      phaseSourcePath: '/warehouse/original',
      phaseBars: 0.0625
    })
    const assembly = assembleDiscoverRifff('discover preview', [{ stem, gain: 1 }], 120)
    expect(assembly!.rifff.stems[0]).toMatchObject({
      author: 'wren',
      name: 'kick',
      type: 'drums',
      durationSec: 2.5,
      path: '/derived/one.baked.wav',
      phaseSourcePath: '/warehouse/original',
      phaseBars: 0.0625
    })
  })

  it('sets folderPath to an empty string (no real folder backs an ephemeral Discover rifff)', () => {
    const assembly = assembleDiscoverRifff(
      'discover preview',
      [{ stem: fixtureStem(), gain: 1 }],
      120
    )
    expect(assembly!.rifff.folderPath).toBe('')
  })

  it('uses barLengthOverride instead of the max-member computation when given', () => {
    // Real bug, live-reported 2026-09-16: "sometimes soloing or muting
    // causes the discover loop to restart from the beginning." Root
    // cause: syncPreviewToEngine's own assembleDiscoverRifff call
    // previously derived barLength ONLY from currently-previewingSlotIds
    // members -- muting/soloing the longest currently-included slot
    // shrank the assembled rifff's own barLength/loop length sent to the
    // engine on every toggle, causing a position-wrap jump. Passing a
    // stable override (computed from ALL resolved slots, independent of
    // mute/solo) keeps the loop length constant across toggles.
    const assembly = assembleDiscoverRifff(
      'discover preview',
      [
        { stem: fixtureStem({ barLength: 1 }), gain: 1 },
        { stem: fixtureStem({ barLength: 4 }), gain: 1 }
      ],
      120,
      undefined,
      16
    )
    expect(assembly!.rifff.barLength).toBe(16)
    // Each member's own real, unstretched barLength is still untouched.
    expect(assembly!.rifff.stems.map((s) => s.barLength)).toEqual([1, 4])
  })

  it('falls back to the max-member computation when barLengthOverride is omitted', () => {
    const assembly = assembleDiscoverRifff(
      'discover preview',
      [
        { stem: fixtureStem({ barLength: 1 }), gain: 1 },
        { stem: fixtureStem({ barLength: 4 }), gain: 1 }
      ],
      120
    )
    expect(assembly!.rifff.barLength).toBe(4)
  })

  it('mints a fresh, non-empty groupId on every call', () => {
    const members = [{ stem: fixtureStem(), gain: 1 }]
    const a = assembleDiscoverRifff('discover preview', members, 120)
    const b = assembleDiscoverRifff('discover preview', members, 120)
    expect(a!.rifff.groupId).not.toBe('')
    expect(a!.rifff.groupId).not.toBe(b!.rifff.groupId)
  })
})

describe('Disabled members (what you hear is what you get)', () => {
  const member = (name: string, gain: number, disabled?: boolean): DiscoverRifffMember => ({
    stem: {
      author: 'wren',
      name,
      type: 'drums',
      path: `/tmp/${name}`,
      durationSec: 2,
      barLength: 4
    },
    gain,
    ...(disabled === undefined ? {} : { disabled })
  })

  it('marks a disabled member in `mute` and keeps its real gain', () => {
    const assembly = assembleDiscoverRifff(
      'd',
      [member('a', 0.9), member('b', 0.7, true), member('c', 0.5, false)],
      120
    )!
    const key = (slot: number): string => stemKey(assembly.rifff.groupId, slot)
    expect(assembly.mute).toEqual({ [key(2)]: true })
    expect(assembly.vol[key(2)]).toBe(0.7)
  })

  it('has an empty `mute` when every member is heard', () => {
    expect(assembleDiscoverRifff('d', [member('a', 1)], 120)!.mute).toEqual({})
  })
})

describe('discoverRowDisabledOnAdd', () => {
  const previewing = new Set(['a', 'b'])

  it('without a solo, a row is Disabled when it is muted (out of the preview mix)', () => {
    expect(discoverRowDisabledOnAdd('a', previewing, null)).toBe(false)
    expect(discoverRowDisabledOnAdd('c', previewing, null)).toBe(true)
  })

  it('with a solo, every row but the soloed one is Disabled', () => {
    expect(discoverRowDisabledOnAdd('a', previewing, 'b')).toBe(true)
    expect(discoverRowDisabledOnAdd('b', previewing, 'b')).toBe(false)
  })

  it('a soloed row is heard, so it comes in even when it was muted underneath', () => {
    expect(discoverRowDisabledOnAdd('c', previewing, 'c')).toBe(false)
  })
})

describe('discoverKeepMembers (keep: what you hear is what you get)', () => {
  const previewing = new Set(['a', 'b'])
  const rows = [
    { id: 'a', gain: 0.9 },
    { id: 'b', gain: 0.7 },
    { id: 'c', gain: 0.5 }
  ]
  const keptGains = (soloed: string | null): number[] => {
    const assembly = assembleDiscoverRifff(
      'd',
      rows.map((row) => ({
        stem: fixtureStem({ name: row.id, path: `/${row.id}.wav` }),
        gain: row.gain,
        disabled: discoverRowDisabledOnAdd(row.id, previewing, soloed)
      })),
      120
    )!
    return discoverKeepMembers(assembly).map((m) => m.gain)
  }

  it('without a solo, keeps every row and saves a muted one silent', () => {
    expect(keptGains(null)).toEqual([0.9, 0.7, 0])
  })

  it('with a solo, saves only the soloed row at its level, the rest silent', () => {
    expect(keptGains('b')).toEqual([0, 0.7, 0])
  })

  it('a soloed row muted underneath is heard, so it is kept at its level', () => {
    expect(keptGains('c')).toEqual([0, 0, 0.5])
  })

  it('carries each stem as the library needs it, in slot order', () => {
    const assembly = assembleDiscoverRifff(
      'd',
      [{ stem: fixtureStem({ name: 'x', path: '/x.wav', barLength: 2 }), gain: 0.4 }],
      120
    )!
    expect(discoverKeepMembers(assembly)).toEqual([
      { path: '/x.wav', gain: 0.4, name: 'x', author: 'wren', barLength: 2, durationSec: 4 }
    ])
  })
})

describe('assembleDiscoverAdd: rows with clips leave as they were heard', () => {
  const a = { stem: fixtureStem({ path: '/a.wav', barLength: 8 }), gain: 0.5 }
  const b = { stem: fixtureStem({ path: '/b.wav', barLength: 4 }), gain: 0.7, disabled: true }
  const c = { stem: fixtureStem({ path: '/c.wav', barLength: 2 }), gain: 0.9 }

  it('with no window on any row it is one rifff, exactly assembleDiscoverRifff', () => {
    const add = assembleDiscoverAdd('discover: x', [a, b, c], 120)
    const one = assembleDiscoverRifff('discover: x', [a, b, c], 120)
    expect(add?.rifffs).toHaveLength(1)
    const sameIds = (r: unknown): string =>
      JSON.stringify(r).split(add!.rifffs[0].groupId).join(one!.rifff.groupId)
    expect(sameIds(add!.rifffs[0])).toBe(JSON.stringify(one!.rifff))
    expect(sameIds(add!.vol)).toBe(JSON.stringify(one!.vol))
    expect(sameIds(add!.mute)).toBe(JSON.stringify(one!.mute))
    expect(add!.leftCrop).toEqual({})
    expect(add!.playedBars).toEqual({})
    expect(assembleDiscoverAdd('discover: x', [], 120)).toBeNull()
  })

  it('rows with a window become rifffs of their own, one per window, each the loop long', () => {
    const w = { inBars: 2, outBars: 6 }
    const add = assembleDiscoverAdd(
      'discover: x',
      [c, { ...a, window: w }, { ...b, window: { inBars: 2, outBars: 6 } }, { ...c, window: null }],
      120
    )!
    expect(add.rifffs.map((r) => r.stems.map((s) => s.path))).toEqual([
      ['/c.wav', '/c.wav'],
      ['/a.wav', '/b.wav']
    ])
    const [whole, cropped] = add.rifffs
    // the loop is the longest stem's, whichever rifff it went to
    expect(add.rifffs.map((r) => r.barLength)).toEqual([8, 8])
    expect(add.leftCrop).toEqual({ [cropped.groupId]: 2 })
    expect(add.playedBars).toEqual({ [cropped.groupId]: 6 })
    expect(add.vol).toEqual({
      [stemKey(whole.groupId, 1)]: 0.9,
      [stemKey(whole.groupId, 2)]: 0.9,
      [stemKey(cropped.groupId, 1)]: 0.5,
      [stemKey(cropped.groupId, 2)]: 0.7
    })
    expect(add.mute).toEqual({ [stemKey(cropped.groupId, 2)]: true })
  })

  it('different windows are different rifffs, and every row may be cropped', () => {
    const add = assembleDiscoverAdd(
      'discover: x',
      [
        { ...a, window: { inBars: 0, outBars: 4 } },
        { ...c, window: { inBars: 4, outBars: 8 } }
      ],
      120
    )!
    expect(add.rifffs).toHaveLength(2)
    expect(add.rifffs.map((r) => r.barLength)).toEqual([8, 8])
    expect(Object.values(add.leftCrop).sort()).toEqual([0, 4])
    expect(Object.values(add.playedBars).sort()).toEqual([4, 8])
  })
})
