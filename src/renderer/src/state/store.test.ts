import { describe, expect, it } from 'vitest'
import { initialState, reducer, stemPreviewOverrides, type AppState } from './store'
import { stemKey, type Rifff } from '@shared/types'
import { sqrtGain } from '@shared/mixGain'
import { MIN_RISER_LENGTH_BARS, createRiser } from '@shared/riser'
import { normalizeSoundSettings } from '@shared/radioSound'
import {
  channelAllMuted,
  channelsInOrder,
  loopLengthBars,
  risersForRowMute,
  rowMuteToggleActions
} from './selectors'
import { risersOnChannel } from '@shared/riser'
import { createHistoryState, historyReducer } from './history'
import { bakeTargetGroupIds } from '@shared/bakePropagation'
import type { DiscoverSlotKind } from '@shared/discoverSlotKind'
import { lockClimaxFromArrangeRoles, type CoachSlotSnapshot } from '@shared/coachClimax'
import { startCoach } from '@shared/coach'
import { buildCoachMapSections } from '@shared/coachMapTemplate'
import { buildMapRebuildActions } from './coachMapPlacement'

function makeRifff(overrides: Partial<Rifff> = {}): Rifff {
  return {
    groupId: 'r1',
    name: 'test rifff',
    bpm: 150,
    barLength: 8,
    folderPath: '/x',
    stems: [
      {
        slot: 1,
        author: 'elling',
        name: 'Highpass',
        type: 'fx',
        path: '/x/1.wav',
        durationSec: 12.8,
        barLength: 8
      },
      {
        slot: 6,
        author: 'elling',
        name: 'Freezer',
        type: 'fx',
        path: '/x/6.wav',
        durationSec: 3.2,
        barLength: 2
      }
    ],
    ...overrides
  }
}

describe('reducer', () => {
  it('adds a rifff to the shelf without placing it on the timeline', () => {
    const state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    expect(state.rifffs.r1).toBeDefined()
    expect(state.rifffs.r1.startBar).toBeUndefined()
  })

  it('seeds each stem’s initial volume so the rifff’s stems don’t clip when they all play together', () => {
    // makeRifff() has 2 stems (slots 1 and 6) -> sqrtGain(2) = 1/sqrt(2)
    const state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    expect(state.vol['r1:1']).toBeCloseTo(1 / Math.sqrt(2), 10)
    expect(state.vol['r1:6']).toBeCloseTo(1 / Math.sqrt(2), 10)
  })

  it('re-adding the same rifff (re-import) does not clobber a volume the user already adjusted', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'SET_VOLUME', stemKey: 'r1:1', volume: 0.3 })
    state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    expect(state.vol['r1:1']).toBe(0.3)
  })

  it('an explicit vol entry wins over the computed sqrtGain default, per stem', () => {
    // makeRifff() has 2 stems: slot 1 and slot 6 -> keys 'r1:1' and 'r1:6'.
    // Supplying vol only for 'r1:1' must use that value verbatim for slot 1,
    // while slot 6 (no matching entry) still falls back to sqrtGain(2) --
    // both code paths need to coexist correctly within the SAME dispatch,
    // not just work in isolation.
    const state = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff(),
      vol: { 'r1:1': 0.42 }
    })
    expect(state.vol['r1:1']).toBe(0.42)
    expect(state.vol['r1:6']).toBe(sqrtGain(2))
  })

  it('an explicit vol entry of 0 survives as a real override, not swallowed by a falsy check', () => {
    const state = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r2' }),
      vol: { 'r2:1': 0 }
    })
    expect(state.vol['r2:1']).toBe(0)
  })

  it('placing on the timeline sets startBar, selects, and enables stretch, without forcing it expanded', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 4 })
    expect(state.rifffs.r1.startBar).toBe(4)
    expect(state.sel).toBe('r1')
    expect(state.exp.r1).toBeUndefined()
    expect(state.stretch.r1).toBe(true)
  })

  it('placing on the timeline clamps a negative startBar to 0', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: -3 })
    expect(state.rifffs.r1.startBar).toBe(0)
  })

  it('the first clip placed on an empty timeline adopts its bpm as the project tempo', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff({ bpm: 150 }) })
    expect(state.bpm).toBe(80) // untouched default until something is actually placed
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
    expect(state.bpm).toBe(150)
  })

  it('a second clip placed alongside an already-placed one does not retrigger tempo adoption', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff({ bpm: 150 }) })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
    state = reducer(state, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r2', bpm: 90 })
    })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 8 })
    expect(state.bpm).toBe(150) // still the first clip's tempo, not the second's
  })

  it('repositioning an already-placed clip does not retrigger tempo adoption', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff({ bpm: 150 }) })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
    state = { ...state, bpm: 120 } // user manually changed tempo afterward
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 4 }) // dragged to a new spot
    expect(state.bpm).toBe(120)
  })

  describe('channels', () => {
    it('a placed rifff gets its own channel, added to the end of channelOrder', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      // r2 was added to the shelf second, but placed on the timeline first —
      // channelOrder should reflect placement order, not shelf-add order.
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 4 })
      expect(state.channelOrder).toEqual(['r2', 'r1'])
      expect(state.channelOf).toEqual({ r2: 'r2', r1: 'r1' })
    })

    it('repositioning an already-placed clip (same PLACE_ON_TIMELINE action) leaves its channel untouched', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 8 }) // dragged
      expect(state.channelOrder).toEqual(['r1', 'r2'])
      expect(state.channelOf).toEqual({ r1: 'r1', r2: 'r2' })
    })

    it('removing from the timeline drops its now-empty channel; re-placing gets a fresh one at the bottom', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'REMOVE_FROM_TIMELINE', groupId: 'r1' })
      expect(state.channelOrder).toEqual(['r2'])
      expect(state.channelOf.r1).toBeUndefined()
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      expect(state.channelOrder).toEqual(['r2', 'r1'])
    })

    it('MOVE_TO_CHANNEL on a first-ever placement still adopts the clip’s own bpm as project tempo', () => {
      // Regression test: an earlier version of MOVE_TO_CHANNEL didn't share
      // PLACE_ON_TIMELINE's placeOnTimeline() logic and silently dropped
      // this — since a later task (Task 11) routes every Timeline drop
      // (including first-ever shelf placements) through MOVE_TO_CHANNEL when
      // a specific channel target is known, this must work here too, not
      // just via PLACE_ON_TIMELINE.
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1', bpm: 150 })
      })
      expect(state.bpm).toBe(80) // untouched default
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'r1'
      })
      expect(state.bpm).toBe(150)
    })

    it('MOVE_TO_CHANNEL reassigns to an existing channel and drops the old one once it is empty', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 6,
        channelId: 'r2'
      })
      expect(state.channelOf).toEqual({ r1: 'r2', r2: 'r2' })
      expect(state.channelOrder).toEqual(['r2']) // r1's own now-empty channel is gone
      expect(state.rifffs.r1.startBar).toBe(6)
      expect(state.sel).toBe('r1')
    })

    it('MOVE_TO_CHANNEL onto a brand new channel id creates it', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'fresh-channel'
      })
      expect(state.channelOf.r1).toBe('fresh-channel')
      expect(state.channelOrder).toEqual(['fresh-channel']) // r1's own default channel is gone, replaced
    })

    it('two clips can share one channel (MOVE_TO_CHANNEL onto an occupied one)', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r2',
        startBar: 8,
        channelId: 'r1'
      })
      expect(state.channelOf).toEqual({ r1: 'r1', r2: 'r1' })
      expect(state.channelOrder).toEqual(['r1'])
    })
  })

  it('selects a rifff', () => {
    const state = reducer(initialState, { type: 'SELECT', groupId: 'r1' })
    expect(state.sel).toBe('r1')
  })

  it('re-expands the inspector on select, if it was collapsed', () => {
    const collapsed = { ...initialState, inspectorCollapsed: true }
    const state = reducer(collapsed, { type: 'SELECT', groupId: 'r1' })
    expect(state.inspectorCollapsed).toBe(false)
  })

  it('clamps tempo to 40..200', () => {
    expect(reducer(initialState, { type: 'SET_TEMPO', bpm: 500 }).bpm).toBe(200)
    expect(reducer(initialState, { type: 'SET_TEMPO', bpm: 1 }).bpm).toBe(40)
    expect(reducer(initialState, { type: 'SET_TEMPO', bpm: 120 }).bpm).toBe(120)
  })

  it('cycles snap index through 0..4 and wraps', () => {
    // SNAP_DIVS is [1, 2, 4, 8, 16] -- 1/16 on the fine end (1/32 removed,
    // was finer than anyone needed), 1/1 and 1/2 added on the coarse end.
    let state = initialState // snapIdx starts at 0 (1/1, the default)
    state = reducer(state, { type: 'CYCLE_SNAP' })
    expect(state.snapIdx).toBe(1)
    state = reducer(state, { type: 'CYCLE_SNAP' })
    expect(state.snapIdx).toBe(2)
    state = reducer(state, { type: 'CYCLE_SNAP' })
    expect(state.snapIdx).toBe(3)
    state = reducer(state, { type: 'CYCLE_SNAP' })
    expect(state.snapIdx).toBe(4)
    state = reducer(state, { type: 'CYCLE_SNAP' })
    expect(state.snapIdx).toBe(0) // wraps past the end of the array, back to start
  })

  it('clamps nudged offset to -8..8', () => {
    let state = initialState
    for (let i = 0; i < 20; i++) {
      state = reducer(state, { type: 'NUDGE_OFFSET', key: 'r1', delta: 1 })
    }
    expect(state.off.r1).toBe(8)
    for (let i = 0; i < 20; i++) {
      state = reducer(state, { type: 'NUDGE_OFFSET', key: 'r1', delta: -1 })
    }
    expect(state.off.r1).toBe(-8)
  })

  it('zeroes an offset', () => {
    let state = reducer(initialState, { type: 'NUDGE_OFFSET', key: 'r1', delta: 5 })
    state = reducer(state, { type: 'ZERO_OFFSET', key: 'r1' })
    expect(state.off.r1).toBe(0)
  })

  it('sets an exact offset in steps, unclamped unlike NUDGE_OFFSET', () => {
    const state = reducer(initialState, { type: 'SET_OFFSET_STEPS', key: 'r1', steps: -40 })
    expect(state.off.r1).toBe(-40)
  })

  it('removing from timeline clears startBar but keeps the rifff (and its settings) around', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 4 })
    state = reducer(state, { type: 'SET_VOLUME', stemKey: 'r1:1', volume: 0.3 })
    state = reducer(state, { type: 'REMOVE_FROM_TIMELINE', groupId: 'r1' })
    expect(state.rifffs.r1.startBar).toBeUndefined()
    expect(state.rifffs.r1).toBeDefined()
    expect(state.vol['r1:1']).toBe(0.3)
  })

  it('removing the selected clip from the timeline also clears selection', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 4 })
    expect(state.sel).toBe('r1')
    state = reducer(state, { type: 'REMOVE_FROM_TIMELINE', groupId: 'r1' })
    expect(state.sel).toBeNull()
  })

  describe('DELETE_RIFFFS', () => {
    it('removes the rifff entirely, not just from the timeline', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.rifffs.r1).toBeUndefined()
    })

    it('scrubs per-stem fields (vol, mute) for every stem of the deleted rifff', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_VOLUME', stemKey: 'r1:1', volume: 0.3 })
      state = reducer(state, { type: 'TOGGLE_MUTE', stemKey: 'r1:6' })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.vol['r1:1']).toBeUndefined()
      expect(state.mute['r1:6']).toBeUndefined()
    })

    it('scrubs off/playedBars entries for the deleted rifff', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'NUDGE_OFFSET', key: 'r1', delta: 2 })
      state = reducer(state, { type: 'SET_PLAYED_BARS', key: 'r1', bars: 2 })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.off.r1).toBeUndefined()
      expect(state.playedBars.r1).toBeUndefined()
    })

    it('drops a deleted rifff’s channel from channelOrder if nothing else is on it', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.channelOrder).toEqual([])
      expect(state.channelOf.r1).toBeUndefined()
    })

    it('clears selection only if the selected rifff was one of the deleted ones', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2' })
      })
      state = reducer(state, { type: 'SELECT', groupId: 'r2' })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.sel).toBe('r2') // untouched — r2 wasn't deleted
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r2'] })
      expect(state.sel).toBeNull()
    })

    it('deletes multiple rifffs in one dispatch', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2' })
      })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1', 'r2'] })
      expect(state.rifffs).toEqual({})
    })

    it('clears gatedRecordingTargetGroupId when the targeted rifff is among those deleted', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_GATED_RECORDING_TARGET', groupId: 'r1' })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.gatedRecordingTargetGroupId).toBeNull()
    })

    it('leaves gatedRecordingTargetGroupId untouched when a different rifff is deleted', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2' })
      })
      state = reducer(state, { type: 'SET_GATED_RECORDING_TARGET', groupId: 'r1' })
      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r2'] })
      expect(state.gatedRecordingTargetGroupId).toBe('r1')
    })
  })

  it('applying a bake repoints every stem at its baked path and resets offsets to 0', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'r1', steps: -6 })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['r1'],
      results: [
        { path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.8 },
        { path: '/x/6.wav', bakedPath: '/x/6.baked.wav', durationSec: 3.2 }
      ]
    })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.path).toBe('/x/1.baked.wav')
    expect(state.rifffs.r1.stems.find((s) => s.slot === 6)?.path).toBe('/x/6.baked.wav')
    expect(state.off.r1).toBe(0)
    expect(state.off['r1:1']).toBeUndefined()
    expect(state.off['r1:6']).toBeUndefined()
  })

  it("a riff's first re-one gives it a phaseLinkId, so another riff later re-oned onto the same reused copy stays independent", () => {
    const placed = (groupId: string): Rifff =>
      makeRifff({ groupId, startBar: 0, stems: [makeRifff().stems[0]] })
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: placed('a') })
    state = reducer(state, { type: 'ADD_TO_SHELF', rifff: placed('w') }) // a window copy of a
    const COPY = '/lib/.bakes/0123456789abcdef0123456789abcdef.baked.wav'
    const result = {
      path: '/x/1.wav',
      bakedPath: COPY,
      durationSec: 12.8,
      phaseSourcePath: '/x/1.wav',
      phaseBars: 1
    }
    state = reducer(state, { type: 'APPLY_BAKE', targetGroupIds: ['a', 'w'], results: [result] })
    expect(state.rifffs.a.phaseLinkId).toBe('a')
    expect(state.rifffs.w.phaseLinkId).toBe('a') // moved together, so linked together
    // An independent riff, re-oned on its own to the same spot, reuses the same copy.
    state = reducer(state, { type: 'ADD_TO_SHELF', rifff: placed('b') })
    state = reducer(state, { type: 'APPLY_BAKE', targetGroupIds: ['b'], results: [result] })
    expect(state.rifffs.b.stems[0].path).toBe(COPY)
    expect(state.rifffs.b.phaseLinkId).toBe('b')
    expect(bakeTargetGroupIds(state.rifffs, 'a').sort()).toEqual(['a', 'w'])
    expect(bakeTargetGroupIds(state.rifffs, 'b')).toEqual(['b'])
  })

  it('a riff that already has a phaseLinkId keeps it through a re-one', () => {
    let state = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ phaseLinkId: 'lineage-x' })
    })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['r1'],
      results: [
        { path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.8 },
        { path: '/x/6.wav', bakedPath: '/x/6.baked.wav', durationSec: 3.2 }
      ]
    })
    expect(state.rifffs.r1.phaseLinkId).toBe('lineage-x')
  })

  describe('REPAIR_REONED_PATHS', () => {
    const COPY = '/lib/.bakes/0123456789abcdef0123456789abcdef.baked.wav'
    const NEW = '/lib/.bakes/ffffffffffffffffffffffffffffffff.baked.wav'
    const onCopy = (groupId: string): Rifff =>
      makeRifff({
        groupId,
        stems: [
          {
            ...makeRifff().stems[0],
            path: COPY,
            phaseSourcePath: '/x/1.wav',
            phaseBars: 1
          },
          makeRifff().stems[1]
        ]
      })

    it('repoints every stem naming the copy and leaves off and phase lineage alone', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: onCopy('a') })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: onCopy('b') })
      state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'a', steps: 3 })
      const next = reducer(state, {
        type: 'REPAIR_REONED_PATHS',
        results: [{ path: COPY, bakedPath: NEW, durationSec: 12.81 }]
      })
      for (const id of ['a', 'b']) {
        expect(next.rifffs[id].stems[0]).toMatchObject({
          path: NEW,
          durationSec: 12.81,
          phaseSourcePath: '/x/1.wav',
          phaseBars: 1
        })
        expect(next.rifffs[id].stems[1]).toBe(state.rifffs[id].stems[1])
      }
      expect(next.off).toBe(state.off)
    })

    it('returns the same state when no stem names the path, or the path is unchanged', () => {
      const state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: onCopy('a') })
      expect(
        reducer(state, {
          type: 'REPAIR_REONED_PATHS',
          results: [{ path: '/elsewhere.baked.wav', bakedPath: NEW, durationSec: 1 }]
        })
      ).toBe(state)
      expect(
        reducer(state, {
          type: 'REPAIR_REONED_PATHS',
          results: [{ path: COPY, bakedPath: COPY, durationSec: 1 }]
        })
      ).toBe(state)
    })
  })

  it('stores immutable phase provenance with a completed bake', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['r1'],
      results: [
        {
          path: '/x/1.wav',
          bakedPath: '/derived/one.baked.wav',
          durationSec: 12.8,
          phaseSourcePath: '/x/1.wav',
          phaseBars: 0.25
        },
        {
          path: '/x/6.wav',
          bakedPath: '/derived/six.baked.wav',
          durationSec: 3.2,
          phaseSourcePath: '/x/6.wav',
          phaseBars: 0.25
        }
      ]
    })

    expect(state.rifffs.r1.stems[0]).toMatchObject({
      path: '/derived/one.baked.wav',
      phaseSourcePath: '/x/1.wav',
      phaseBars: 0.25
    })
    expect(state.rifffs.r1.stems[1]).toMatchObject({
      path: '/derived/six.baked.wav',
      phaseSourcePath: '/x/6.wav',
      phaseBars: 0.25
    })
  })

  it('applying an incomplete bake leaves the entire target untouched', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['r1'],
      // slot 6's file failed to bake
      results: [{ path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.8 }]
    })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.path).toBe('/x/1.wav')
    expect(state.rifffs.r1.stems.find((s) => s.slot === 6)?.path).toBe('/x/6.wav')
  })

  it("updates a stem's durationSec to the baked file's own real measured length, not left stale", () => {
    // Real bug this covers: a LORE stem's durationSec is derived from the
    // warehouse database's BPM/Length16s metadata, not measured from the
    // actual audio — after baking (which decodes the REAL file), leaving
    // the old value in place could desync the native engine's own
    // tile-boundary scheduling from what the baked file actually contains,
    // heard as clicking/stuttering right at tile boundaries.
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['r1'],
      // Deliberately different from makeRifff's own defaults (12.8, 3.2) so
      // a test that silently kept the old value would fail loudly.
      results: [
        { path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.85 },
        { path: '/x/6.wav', bakedPath: '/x/6.baked.wav', durationSec: 3.19 }
      ]
    })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.durationSec).toBe(12.85)
    expect(state.rifffs.r1.stems.find((s) => s.slot === 6)?.durationSec).toBe(3.19)
  })

  it("leaves a stem's durationSec unchanged if its path is missing from the results", () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['r1'],
      results: [{ path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.85 }]
    })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.durationSec).toBe(12.8)
    expect(state.rifffs.r1.stems.find((s) => s.slot === 6)?.durationSec).toBe(3.2) // unchanged default
  })

  it('preserves the runtime offset when a bake fails for every stem (e.g. LORE-sourced, not WAV)', () => {
    // bakeOffset silently skips any file it can't rewrite in place (Ogg
    // Vorbis LORE stems) rather than throwing — real bug this covers: the
    // reducer used to unconditionally zero every offset regardless, silently
    // discarding the picked downbeat correction for a riff that could never
    // actually be baked, with no other place that correction was captured.
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'r1', steps: -6 })
    state = reducer(state, { type: 'APPLY_BAKE', targetGroupIds: ['r1'], results: [] })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.path).toBe('/x/1.wav')
    expect(state.rifffs.r1.stems.find((s) => s.slot === 6)?.path).toBe('/x/6.wav')
    expect(state.off.r1).toBe(-6)
  })

  it("preserves the group offset when only some of a linked group's stems bake successfully", () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'r1', steps: -6 })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['r1'],
      results: [{ path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.8 }] // slot 6 failed
    })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.path).toBe('/x/1.wav')
    expect(state.off.r1).toBe(-6)
    expect(state.off['r1:1']).toBeUndefined()
    expect(state.off['r1:6']).toBeUndefined()
  })

  // The reported bug, 2026-09-23: "the loop start point for the rifff i
  // started with for auto arrange just now.. it's in the wrong place. is
  // there a way to adjust all of the clips at once to move the start
  // point?" Auto-arrange gives every window-copy a fresh groupId over one
  // shared file (pasteStemWindowAction), so a bake scoped to one groupId
  // reached one clip out of the many made of that audio.
  it('applying a bake repoints every explicitly linked clip, not just the source', () => {
    const shared = makeRifff({ groupId: 'src' })
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: shared })
    state = reducer(state, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'copyA', stems: shared.stems.map((s) => ({ ...s })) })
    })
    state = reducer(state, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'copyB', stems: shared.stems.map((s) => ({ ...s })) })
    })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['src', 'copyA', 'copyB'],
      results: [
        { path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.85 },
        { path: '/x/6.wav', bakedPath: '/x/6.baked.wav', durationSec: 3.19 }
      ]
    })
    for (const groupId of ['src', 'copyA', 'copyB']) {
      const stems = state.rifffs[groupId].stems
      expect(stems.find((s) => s.slot === 1)?.path).toBe('/x/1.baked.wav')
      expect(stems.find((s) => s.slot === 6)?.path).toBe('/x/6.baked.wav')
      // The measured length has to land on every copy too, or the copies
      // that missed it desync the engine's tile scheduling.
      expect(stems.find((s) => s.slot === 1)?.durationSec).toBe(12.85)
    }
  })

  it('does not mutate another shelf riff merely because it shares the same paths', () => {
    const source = makeRifff({ groupId: 'source' })
    const independent = makeRifff({
      groupId: 'independent',
      stems: source.stems.map((stem) => ({ ...stem }))
    })
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: source })
    state = reducer(state, { type: 'ADD_TO_SHELF', rifff: independent })
    state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'independent', steps: 3 })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['source'],
      results: [
        { path: '/x/1.wav', bakedPath: '/x/source-1.baked.wav', durationSec: 12.8 },
        { path: '/x/6.wav', bakedPath: '/x/source-6.baked.wav', durationSec: 3.2 }
      ]
    })

    expect(state.rifffs.source.stems[0].path).toBe('/x/source-1.baked.wav')
    expect(state.rifffs.independent.stems.map((stem) => stem.path)).toEqual([
      '/x/1.wav',
      '/x/6.wav'
    ])
    expect(state.off.independent).toBe(3)
  })

  it('zeroes the runtime offset on every clip the bake reached', () => {
    const shared = makeRifff({ groupId: 'src' })
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: shared })
    state = reducer(state, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'copyA', stems: shared.stems.map((s) => ({ ...s })) })
    })
    state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'src', steps: -6 })
    state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'copyA', steps: -6 })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['src', 'copyA'],
      results: [
        { path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.8 },
        { path: '/x/6.wav', bakedPath: '/x/6.baked.wav', durationSec: 3.2 }
      ]
    })
    expect(state.off.src).toBe(0)
    expect(state.off.copyA).toBe(0)
    expect(state.off['copyA:1']).toBeUndefined()
  })

  it('leaves a clip built from a different file completely alone', () => {
    let state = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'src' })
    })
    state = reducer(state, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({
        groupId: 'unrelated',
        stems: [
          {
            slot: 1,
            author: 'elling',
            name: 'other',
            type: 'fx',
            path: '/x/other.wav',
            durationSec: 5,
            barLength: 8
          }
        ]
      })
    })
    state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'unrelated', steps: -4 })
    state = reducer(state, {
      type: 'APPLY_BAKE',
      targetGroupIds: ['src'],
      results: [{ path: '/x/1.wav', bakedPath: '/x/1.baked.wav', durationSec: 12.8 }]
    })
    expect(state.rifffs.unrelated.stems[0].path).toBe('/x/other.wav')
    expect(state.off.unrelated).toBe(-4)
  })

  it('sets a stem volume', () => {
    const state = reducer(initialState, { type: 'SET_VOLUME', stemKey: 'r1:1', volume: 0.5 })
    expect(state.vol['r1:1']).toBe(0.5)
  })

  it('toggles mute', () => {
    let state = reducer(initialState, { type: 'TOGGLE_MUTE', stemKey: 'r1:1' })
    expect(state.mute['r1:1']).toBe(true)
    state = reducer(state, { type: 'TOGGLE_MUTE', stemKey: 'r1:1' })
    expect(state.mute['r1:1']).toBe(false)
  })

  it('toggles stretch', () => {
    let state = reducer(initialState, { type: 'TOGGLE_STRETCH', groupId: 'r1' })
    expect(state.stretch.r1).toBe(true)
    state = reducer(state, { type: 'TOGGLE_STRETCH', groupId: 'r1' })
    expect(state.stretch.r1).toBe(false)
  })

  describe('SET_ARRANGER_MODE', () => {
    it('sets the mode field directly', () => {
      let state = reducer(initialState, { type: 'SET_ARRANGER_MODE', mode: 'sketch' })
      expect(state.mode).toBe('sketch')
      state = reducer(state, { type: 'SET_ARRANGER_MODE', mode: 'normal' })
      expect(state.mode).toBe('normal')
      state = reducer(state, { type: 'SET_ARRANGER_MODE', mode: 'map' })
      expect(state.mode).toBe('map')
    })
  })

  describe('SEQUENCE_RIFFFS', () => {
    it('repacks rifffs into contiguous bar positions in the given order, starting at 0', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2', barLength: 4 })
      })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r3', barLength: 2 })
      })
      state = reducer(state, { type: 'SEQUENCE_RIFFFS', groupIds: ['r2', 'r3', 'r1'] })
      expect(state.rifffs.r2.startBar).toBe(0)
      expect(state.rifffs.r3.startBar).toBe(4) // right after r2's 4 bars
      expect(state.rifffs.r1.startBar).toBe(6) // right after r3's 2 bars
    })

    it("packs against a playedBars trim, not raw barLength — sketch mode's own beat-count menu", () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1', barLength: 4 })
      })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2', barLength: 4 })
      })
      state = { ...state, playedBars: { ...state.playedBars, r1: 2 } }
      state = reducer(state, { type: 'SEQUENCE_RIFFFS', groupIds: ['r1', 'r2'] })
      expect(state.rifffs.r1.startBar).toBe(0)
      expect(state.rifffs.r2.startBar).toBe(2) // right after r1's TRIMMED 2 bars, not its raw 4
    })

    it('replaces channelOrder with the new sequence order, one channel per clip', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'SEQUENCE_RIFFFS', groupIds: ['r2', 'r1'] })
      expect(state.channelOrder).toEqual(['r2', 'r1'])
      expect(state.channelOf).toEqual({ r2: 'r2', r1: 'r1' })
    })

    it('forces stretch on for every sequenced rifff, even one that had it off', () => {
      // Real bug: SEQUENCE_RIFFFS packs positions using each rifff's raw
      // barLength, which only matches clipGeometry's rendered width when
      // stretch is on. A rifff carried into a sketch sequence with stretch
      // off (e.g. via pasteRifffAction copying a stretch-off source) would
      // pack correctly here but then render at a different width once
      // viewed back in Normal/Compact mode, leaving a visible gap.
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = { ...state, stretch: { ...state.stretch, r1: false } }
      state = reducer(state, { type: 'SEQUENCE_RIFFFS', groupIds: ['r1', 'r2'] })
      expect(state.stretch.r1).toBe(true)
      expect(state.stretch.r2).toBe(true)
    })

    // Real bug, same class as ADD_RECORDING_CHANNEL's own missing guard
    // (see that describe block): this reducer assigned channelOrder from
    // action.groupIds verbatim, with no de-dup. A caller that ever passes a
    // duplicate groupId (defense-in-depth -- no known legitimate caller does
    // today) would leave channelOrder with a duplicate entry, which
    // channelsInOrder then renders as two literal <ChannelRow> elements for
    // one channel/clip.
    it('de-duplicates channelOrder even if groupIds contains a repeat', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'SEQUENCE_RIFFFS', groupIds: ['r1', 'r2', 'r1'] })
      expect(state.channelOrder.filter((id) => id === 'r1')).toHaveLength(1)
      expect(state.channelOrder).toEqual(['r1', 'r2'])
    })
  })

  describe('initialState', () => {
    it('defaults mode to sketch', () => {
      expect(initialState.mode).toBe('sketch')
    })
  })

  describe('SET_PLAYED_BARS', () => {
    it('sets playedBars for the given key', () => {
      const next = reducer(initialState, { type: 'SET_PLAYED_BARS', key: 'r1', bars: 12 })
      expect(next.playedBars.r1).toBe(12)
    })

    it('clamps to a minimum of 0.25 bars', () => {
      const next = reducer(initialState, { type: 'SET_PLAYED_BARS', key: 'r1', bars: -3 })
      expect(next.playedBars.r1).toBe(0.25)
    })
  })

  describe('SET_LEFT_CROP_BARS', () => {
    it('sets leftCrop for the given group', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 6 })
      state = reducer(state, { type: 'SET_LEFT_CROP_BARS', groupId: 'r1', bars: 2 })
      expect(state.leftCrop.r1).toBe(2)
    })

    it('does not touch startBar or offsetSteps -- the whole point of this action', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 6 })
      state = reducer(state, { type: 'SET_OFFSET_STEPS', key: 'r1', steps: 5 })
      state = reducer(state, { type: 'SET_LEFT_CROP_BARS', groupId: 'r1', bars: 2 })
      expect(state.rifffs.r1.startBar).toBe(6)
      expect(state.off.r1).toBe(5)
    })

    it('allows a negative value (extending left, revealing the loop before its original start)', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 6 })
      state = reducer(state, { type: 'SET_LEFT_CROP_BARS', groupId: 'r1', bars: -3 })
      expect(state.leftCrop.r1).toBe(-3)
    })
  })

  describe('mute regions', () => {
    it('ADD_MUTE_REGION appends a region to each listed stem', () => {
      const state = reducer(initialState, {
        type: 'ADD_MUTE_REGION',
        stemKeys: ['r1:0', 'r1:1'],
        startBar: 4,
        endBar: 8
      })
      expect(state.muteRegions['r1:0']).toEqual([{ startBar: 4, endBar: 8 }])
      expect(state.muteRegions['r1:1']).toEqual([{ startBar: 4, endBar: 8 }])
    })

    it('ADD_MUTE_REGION appends onto an existing list rather than replacing it', () => {
      const seeded = reducer(initialState, {
        type: 'ADD_MUTE_REGION',
        stemKeys: ['r1:0'],
        startBar: 0,
        endBar: 2
      })
      const state = reducer(seeded, {
        type: 'ADD_MUTE_REGION',
        stemKeys: ['r1:0'],
        startBar: 4,
        endBar: 8
      })
      expect(state.muteRegions['r1:0']).toEqual([
        { startBar: 0, endBar: 2 },
        { startBar: 4, endBar: 8 }
      ])
    })

    it('REMOVE_MUTE_REGION removes only the exact matching region', () => {
      const seeded = reducer(initialState, {
        type: 'ADD_MUTE_REGION',
        stemKeys: ['r1:0'],
        startBar: 0,
        endBar: 2
      })
      const withTwo = reducer(seeded, {
        type: 'ADD_MUTE_REGION',
        stemKeys: ['r1:0'],
        startBar: 4,
        endBar: 8
      })
      const state = reducer(withTwo, {
        type: 'REMOVE_MUTE_REGION',
        stemKey: 'r1:0',
        startBar: 0,
        endBar: 2
      })
      expect(state.muteRegions['r1:0']).toEqual([{ startBar: 4, endBar: 8 }])
    })

    it('REMOVE_MUTE_REGION is a no-op if no exact match exists', () => {
      const seeded = reducer(initialState, {
        type: 'ADD_MUTE_REGION',
        stemKeys: ['r1:0'],
        startBar: 0,
        endBar: 2
      })
      const state = reducer(seeded, {
        type: 'REMOVE_MUTE_REGION',
        stemKey: 'r1:0',
        startBar: 1,
        endBar: 3
      })
      expect(state.muteRegions['r1:0']).toEqual([{ startBar: 0, endBar: 2 }])
    })

    it('SET_REGION_SELECTION sets and clears the transient selection', () => {
      const selection = { stemKeys: ['r1:0'], startBar: 1, endBar: 3, mode: 'mute' as const }
      const set = reducer(initialState, { type: 'SET_REGION_SELECTION', selection })
      expect(set.regionSelection).toEqual(selection)
      const cleared = reducer(set, { type: 'SET_REGION_SELECTION', selection: null })
      expect(cleared.regionSelection).toBeNull()
    })

    it('DELETE_RIFFFS strips muteRegions for every deleted stem', () => {
      const rifff = {
        groupId: 'r1',
        name: 'x',
        bpm: 120,
        barLength: 4,
        folderPath: '/f',
        stems: [
          {
            slot: 0,
            author: 'a',
            name: 's',
            type: 'fx' as const,
            path: '/p',
            durationSec: 1,
            barLength: 1
          }
        ]
      }
      const seeded = reducer(
        { ...initialState, rifffs: { r1: rifff } },
        { type: 'ADD_MUTE_REGION', stemKeys: ['r1:0'], startBar: 0, endBar: 2 }
      )
      const state = reducer(seeded, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.muteRegions['r1:0']).toBeUndefined()
    })
  })

  describe('SET_DRAG_PREVIEW', () => {
    it('sets a volume preview for the given stem key, without touching committed vol', () => {
      const next = reducer(initialState, {
        type: 'SET_DRAG_PREVIEW',
        field: 'volume',
        key: 'r1:1',
        value: 0.3
      })
      expect(next.dragVol['r1:1']).toBe(0.3)
      expect(next.vol['r1:1']).toBeUndefined()
    })

    it('clears a preview when value is undefined', () => {
      let state = reducer(initialState, {
        type: 'SET_DRAG_PREVIEW',
        field: 'volume',
        key: 'r1:1',
        value: 0.5
      })
      expect(state.dragVol['r1:1']).toBe(0.5)
      state = reducer(state, {
        type: 'SET_DRAG_PREVIEW',
        field: 'volume',
        key: 'r1:1',
        value: undefined
      })
      expect(state.dragVol['r1:1']).toBeUndefined()
    })

    it('supports each of the three fields independently', () => {
      let state = reducer(initialState, {
        type: 'SET_DRAG_PREVIEW',
        field: 'volume',
        key: 'r1:1',
        value: 0.25
      })
      state = reducer(state, {
        type: 'SET_DRAG_PREVIEW',
        field: 'playedBars',
        key: 'r1',
        value: 8
      })
      state = reducer(state, {
        type: 'SET_DRAG_PREVIEW',
        field: 'leftCropBars',
        key: 'r1',
        value: -1
      })
      expect(state.dragVol['r1:1']).toBe(0.25)
      expect(state.dragPlayedBars.r1).toBe(8)
      expect(state.dragLeftCropBars.r1).toBe(-1)
    })
  })

  describe('SET_DRAG_PREVIEW_GROUP_VOLUME', () => {
    it("sets a volume preview for every stem in the group, matching SET_GROUP_VOLUME's own fan-out", () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'SET_DRAG_PREVIEW_GROUP_VOLUME',
        groupId: 'r1',
        value: 0.4
      })
      expect(state.dragVol['r1:1']).toBe(0.4)
      expect(state.dragVol['r1:6']).toBe(0.4)
    })

    it("clears every stem's preview when value is undefined", () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'SET_DRAG_PREVIEW_GROUP_VOLUME',
        groupId: 'r1',
        value: 0.4
      })
      state = reducer(state, {
        type: 'SET_DRAG_PREVIEW_GROUP_VOLUME',
        groupId: 'r1',
        value: undefined
      })
      expect(state.dragVol['r1:1']).toBeUndefined()
      expect(state.dragVol['r1:6']).toBeUndefined()
    })

    it('does not affect other rifffs', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, {
        type: 'SET_DRAG_PREVIEW_GROUP_VOLUME',
        groupId: 'r1',
        value: 0.4
      })
      expect(state.dragVol['r1:1']).toBe(0.4)
      expect(state.dragVol['r2:1']).toBeUndefined()
    })
  })

  describe('UNGROUP', () => {
    it('splits every stem into its own independent, selected one-stem rifff', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 6 })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })

      expect(state.rifffs.r1).toBeUndefined()
      const newRifffs = Object.values(state.rifffs)
      expect(newRifffs).toHaveLength(2) // makeRifff() has 2 stems
      expect(newRifffs.every((r) => r.stems.length === 1)).toBe(true)
      expect(newRifffs.every((r) => r.startBar === 6)).toBe(true)
      expect(newRifffs.every((r) => r.phaseLinkId === r.groupId)).toBe(true)
      expect(new Set(newRifffs.map((r) => r.phaseLinkId)).size).toBe(2)
      expect(state.sel).toBe(newRifffs[0].groupId)
    })

    it('lands every new clip on the SAME channel the parent was on', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      const parentChannel = state.channelOf.r1
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })
      const newGroupIds = Object.keys(state.rifffs)
      expect(newGroupIds).toHaveLength(2)
      for (const groupId of newGroupIds) {
        expect(state.channelOf[groupId]).toBe(parentChannel)
      }
      expect(state.channelOrder).toContain(parentChannel)
    })

    it('carries over each stem’s own volume and mute, keyed to its new groupId', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_VOLUME', stemKey: 'r1:1', volume: 0.4 })
      state = reducer(state, { type: 'TOGGLE_MUTE', stemKey: 'r1:6' })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })

      const slot1Rifff = Object.values(state.rifffs).find((r) => r.stems[0].slot === 1)!
      const slot6Rifff = Object.values(state.rifffs).find((r) => r.stems[0].slot === 6)!
      expect(state.vol[`${slot1Rifff.groupId}:1`]).toBe(0.4)
      expect(state.mute[`${slot6Rifff.groupId}:6`]).toBe(true)
      expect(state.vol['r1:1']).toBeUndefined() // old keys scrubbed
      expect(state.mute['r1:6']).toBeUndefined()
    })

    it('carries over each stem’s own tidy-up bus assignment, keyed to its new groupId', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'ASSIGN_TO_BUS', stemKey: 'r1:1', busId: 'drums' })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })

      const slot1Rifff = Object.values(state.rifffs).find((r) => r.stems[0].slot === 1)!
      const slot6Rifff = Object.values(state.rifffs).find((r) => r.stems[0].slot === 6)!
      expect(state.busOf[`${slot1Rifff.groupId}:1`]).toBe('drums')
      expect(state.busOf[`${slot6Rifff.groupId}:6`]).toBeUndefined() // never tidied
      expect(state.busOf['r1:1']).toBeUndefined() // old key scrubbed
    })

    it('renames a split-out stem to its bus name only if it actually has a bus assigned', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'ASSIGN_TO_BUS', stemKey: 'r1:1', busId: 'drums' })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })

      const slot1Rifff = Object.values(state.rifffs).find((r) => r.stems[0].slot === 1)!
      const slot6Rifff = Object.values(state.rifffs).find((r) => r.stems[0].slot === 6)!
      expect(slot1Rifff.name).toBe('drums 1 — Highpass') // tidied -- gets the bus name
      expect(slot6Rifff.name).toBe('Freezer') // never tidied -- keeps its plain stem name
    })

    it('copies group-level stretch identically to every new clip', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })

      for (const groupId of Object.keys(state.rifffs)) {
        expect(state.stretch[groupId]).toBe(true)
      }
    })

    it('uses the group’s current resolved playedBars as each new clip’s own barLength', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() }) // barLength 8
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'SET_PLAYED_BARS', key: 'r1', bars: 3 })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })
      for (const rifff of Object.values(state.rifffs)) {
        expect(rifff.barLength).toBe(3)
      }
    })

    it('deletes the parent rifff’s own now-orphaned per-group state', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'NUDGE_OFFSET', key: 'r1', delta: 1 })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })
      expect(state.off.r1).toBeUndefined()
      expect(state.stretch.r1).toBeUndefined()
      expect(state.channelOf.r1).toBeUndefined()
    })

    it('clears gatedRecordingTargetGroupId when the targeted rifff is the one being ungrouped', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_GATED_RECORDING_TARGET', groupId: 'r1' })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r1' })
      expect(state.gatedRecordingTargetGroupId).toBeNull()
    })

    it('leaves gatedRecordingTargetGroupId untouched when a different rifff is ungrouped', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2' })
      })
      state = reducer(state, { type: 'SET_GATED_RECORDING_TARGET', groupId: 'r1' })
      state = reducer(state, { type: 'UNGROUP', groupId: 'r2' })
      expect(state.gatedRecordingTargetGroupId).toBe('r1')
    })
  })

  it('cycles a stem sound-type through all 8 types and back to the start', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    for (let i = 0; i < 8; i++) {
      state = reducer(state, { type: 'CYCLE_TYPE', groupId: 'r1', slot: 1 })
    }
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.type).toBe('fx')
  })

  it('applies an auto-guessed stem type while it is still the untouched default', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'SET_STEM_TYPE', groupId: 'r1', slot: 1, soundType: 'bass' })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.type).toBe('bass')
  })

  it('does not let an auto-guess clobber a type already changed by hand', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'CYCLE_TYPE', groupId: 'r1', slot: 1 }) // fx -> extFx
    state = reducer(state, { type: 'SET_STEM_TYPE', groupId: 'r1', slot: 1, soundType: 'bass' })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.type).toBe('extFx')
  })

  it('renames a rifff', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'RENAME_RIFFF', groupId: 'r1', name: 'new name' })
    expect(state.rifffs.r1.name).toBe('new name')
  })

  it('renames a single stem, leaving the others alone', () => {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, { type: 'RENAME_STEM', groupId: 'r1', slot: 1, name: 'new stem name' })
    expect(state.rifffs.r1.stems.find((s) => s.slot === 1)?.name).toBe('new stem name')
    expect(state.rifffs.r1.stems.find((s) => s.slot === 6)?.name).toBe('Freezer')
  })

  // PLAY/PAUSE/STOP/SET_POS used to be tested here via reducer() directly —
  // they're no longer part of Action at all (see store.ts's own comment on
  // Action), having moved to StoreContext.tsx's own transport state
  // entirely outside this reducer.

  describe('TOGGLE_EXPAND', () => {
    it('starts undefined (collapsed) and toggles true/false', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      expect(state.exp.r1).toBeUndefined()
      state = reducer(state, { type: 'TOGGLE_EXPAND', groupId: 'r1' })
      expect(state.exp.r1).toBe(true)
      state = reducer(state, { type: 'TOGGLE_EXPAND', groupId: 'r1' })
      expect(state.exp.r1).toBe(false)
    })
  })

  describe('TOGGLE_INSPECTOR_COLLAPSED', () => {
    it('starts false and toggles true/false', () => {
      expect(initialState.inspectorCollapsed).toBe(false)
      let state = reducer(initialState, { type: 'TOGGLE_INSPECTOR_COLLAPSED' })
      expect(state.inspectorCollapsed).toBe(true)
      state = reducer(state, { type: 'TOGGLE_INSPECTOR_COLLAPSED' })
      expect(state.inspectorCollapsed).toBe(false)
    })
  })

  function makeOneShotRifff(overrides: Partial<Rifff> = {}): Rifff {
    return {
      groupId: 'r1',
      name: 'kick',
      bpm: 120,
      barLength: 1,
      folderPath: '/x/kick.wav',
      stems: [
        {
          slot: 1,
          author: '',
          name: 'kick',
          type: 'fx',
          path: '/x/kick.wav',
          durationSec: 0.6,
          barLength: 1,
          oneShot: true
        }
      ],
      ...overrides
    }
  }

  describe('SET_ONE_SHOT_TRIM', () => {
    it('sets trimStartSec/trimEndSec on the stem and startBar on the rifff', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeOneShotRifff() })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, {
        type: 'SET_ONE_SHOT_TRIM',
        groupId: 'r1',
        trimStartSec: 0.1,
        trimEndSec: 0.4,
        startBar: 2
      })
      const stem = state.rifffs.r1.stems[0]
      expect(stem.trimStartSec).toBe(0.1)
      expect(stem.trimEndSec).toBe(0.4)
      expect(state.rifffs.r1.startBar).toBe(2)
    })

    it('clamps a negative startBar to 0', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeOneShotRifff() })
      state = reducer(state, {
        type: 'SET_ONE_SHOT_TRIM',
        groupId: 'r1',
        trimStartSec: 0,
        trimEndSec: 0.5,
        startBar: -3
      })
      expect(state.rifffs.r1.startBar).toBe(0)
    })
  })

  describe('SET_ONE_SHOT_STRETCHED', () => {
    it("replaces the stem's path/durationSec, clears any prior trim, and updates startBar", () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeOneShotRifff({
          stems: [
            {
              slot: 1,
              author: '',
              name: 'kick',
              type: 'fx',
              path: '/x/kick.wav',
              durationSec: 0.6,
              barLength: 1,
              oneShot: true,
              trimStartSec: 0.1,
              trimEndSec: 0.4
            }
          ]
        })
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 4 })
      state = reducer(state, {
        type: 'SET_ONE_SHOT_STRETCHED',
        groupId: 'r1',
        path: '/x/kick-stretched.wav',
        durationSec: 0.9,
        startBar: 3
      })
      const stem = state.rifffs.r1.stems[0]
      expect(stem.path).toBe('/x/kick-stretched.wav')
      expect(stem.durationSec).toBe(0.9)
      expect(stem.trimStartSec).toBeUndefined()
      expect(stem.trimEndSec).toBeUndefined()
      expect(state.rifffs.r1.startBar).toBe(3)
    })

    it('drops the phase lineage: the stretched render is a new original, so a later re-one bakes it, not the unstretched source', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeOneShotRifff({
          stems: [
            {
              slot: 1,
              author: '',
              name: 'kick',
              type: 'fx',
              path: '/lib/.bakes/0123456789abcdef0123456789abcdef.baked.wav',
              durationSec: 0.6,
              barLength: 1,
              oneShot: true,
              phaseSourcePath: '/x/kick.wav',
              phaseBars: 0.5
            }
          ]
        })
      })
      state = reducer(state, {
        type: 'SET_ONE_SHOT_STRETCHED',
        groupId: 'r1',
        path: '/x/kick-stretched.wav',
        durationSec: 0.9,
        startBar: 3
      })
      const stem = state.rifffs.r1.stems[0]
      expect(stem.phaseSourcePath).toBeUndefined()
      expect(stem.phaseBars).toBeUndefined()
    })
  })

  describe('SET_GROUP_MUTE', () => {
    it('mutes every stem in the rifff at once', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_GROUP_MUTE', groupId: 'r1', muted: true })
      expect(state.mute['r1:1']).toBe(true)
      expect(state.mute['r1:6']).toBe(true)
    })

    it('unmutes every stem in the rifff at once', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_GROUP_MUTE', groupId: 'r1', muted: true })
      state = reducer(state, { type: 'SET_GROUP_MUTE', groupId: 'r1', muted: false })
      expect(state.mute['r1:1']).toBe(false)
      expect(state.mute['r1:6']).toBe(false)
    })

    it('does not affect other rifffs', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2' })
      })
      state = reducer(state, { type: 'SET_GROUP_MUTE', groupId: 'r1', muted: true })
      expect(state.mute['r1:1']).toBe(true)
      expect(state.mute['r2:1']).toBeUndefined()
    })
  })

  describe('SOLO_GROUP', () => {
    it('targets every stem in this placed rifff without rewriting Mute', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })
      expect(state.mixerSolo).toEqual(['r1:1', 'r1:6'])
      expect(state.mixerMute).toEqual({})
    })

    it('keeps a durable disabled stem disabled while the rifff is soloed', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'TOGGLE_MUTE', stemKey: 'r1:1' })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })
      expect(state.mute['r1:1']).toBe(true)
      expect(state.mixerSolo).toContain('r1:1')
    })

    it('toggles Solo off without changing the underlying Mute layer', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })
      expect(state.mixerSolo).toBeNull()
      expect(state.mixerMute).toEqual({})
    })

    it('re-solos (does not toggle off) when dispatched for a DIFFERENT rifff than the one currently soloed', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r2' })
      expect(state.mixerSolo).toEqual(['r2:1', 'r2:6'])
    })

    it('does not touch a rifff still sitting unplaced in the shelf — regression test for a real bug where soloing anything would silently mute every shelf-only rifff, so a brand new clip could arrive pre-muted the moment it was later dragged onto the timeline', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      // r2 is deliberately left unplaced, still sitting in the shelf.
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })
      expect(state.mute['r2:1']).toBeUndefined()
      expect(state.mute['r2:6']).toBeUndefined()
      expect(state.mixerMute['r2:1']).toBeUndefined()
      expect(state.mixerMute['r2:6']).toBeUndefined()
      expect(state.mixerSolo).toEqual(['r1:1', 'r1:6'])
    })

    it('preserves a temporary channel Mute across a Solo round-trip', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'SET_CHANNEL_MUTE', channelId: 'r2', muted: true })
      const muteBeforeSolo = state.mixerMute

      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r1' })

      expect(state.mixerMute).toEqual(muteBeforeSolo)
      expect(state.mixerMute['r2:1']).toBe(true)
    })
  })

  describe('SET_CHANNEL_MUTE', () => {
    it('mutes every rifff currently assigned to the channel, even across several rifffs sharing one channel', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'chan-a'
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r2',
        startBar: 4,
        channelId: 'chan-a'
      })
      state = reducer(state, { type: 'SET_CHANNEL_MUTE', channelId: 'chan-a', muted: true })
      expect(state.mixerMute['r1:1']).toBe(true)
      expect(state.mixerMute['r2:1']).toBe(true)
    })

    it('does not affect a rifff on a different channel', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'chan-a'
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r2',
        startBar: 0,
        channelId: 'chan-b'
      })
      state = reducer(state, { type: 'SET_CHANNEL_MUTE', channelId: 'chan-a', muted: true })
      expect(state.mixerMute['r1:1']).toBe(true)
      expect(state.mixerMute['r2:1']).toBeUndefined()
    })

    it('does not erase a durable stem disable after mute and unmute', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'chan-a'
      })
      state = reducer(state, { type: 'TOGGLE_MUTE', stemKey: 'r1:1' })
      state = reducer(state, { type: 'SET_CHANNEL_MUTE', channelId: 'chan-a', muted: true })
      state = reducer(state, { type: 'SET_CHANNEL_MUTE', channelId: 'chan-a', muted: false })

      expect(state.mute['r1:1']).toBe(true)
      expect(state.mixerMute['r1:1']).toBe(false)
    })
  })

  describe('SOLO_CHANNEL', () => {
    it('targets every stem on this channel without rewriting Mute', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r3' }) })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'chan-a'
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r2',
        startBar: 4,
        channelId: 'chan-a'
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r3',
        startBar: 0,
        channelId: 'chan-b'
      })
      state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'chan-a' })
      expect(state.mixerSolo).toEqual(['r1:1', 'r1:6', 'r2:1', 'r2:6'])
      expect(state.mixerMute).toEqual({})
    })

    it('toggles back to fully unmuted when dispatched again for the already-soloed channel', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'chan-a'
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r2',
        startBar: 0,
        channelId: 'chan-b'
      })
      state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'chan-a' })
      state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'chan-a' })
      expect(state.mixerSolo).toBeNull()
    })

    it('restores the full mix without re-enabling durably disabled stems', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'chan-a'
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r2',
        startBar: 0,
        channelId: 'chan-b'
      })
      state = reducer(state, { type: 'TOGGLE_MUTE', stemKey: 'r1:1' })
      state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'chan-b' })
      state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'chan-b' })

      expect(state.mute['r1:1']).toBe(true)
      expect(state.mixerSolo).toBeNull()
    })
  })

  describe('SOLO_STEMS', () => {
    it('solos an arbitrary set of stems without rewriting durable Disable', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r3' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r3', startBar: 8 })
      // Cluster spans one stem from r1, one stem from r2 -- neither whole
      // rifff, which SOLO_GROUP/SOLO_CHANNEL couldn't express.
      state = reducer(state, { type: 'SOLO_STEMS', stemKeys: ['r1:1', 'r2:6'] })
      expect(state.mixerSolo).toEqual(['r1:1', 'r2:6'])
      expect(state.mute).toEqual({})
    })

    it('does not touch a rifff still sitting unplaced in the shelf', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      // r2 is deliberately left unplaced, still sitting in the shelf.
      state = reducer(state, { type: 'SOLO_STEMS', stemKeys: ['r1:1'] })
      expect(state.mute['r2:1']).toBeUndefined()
      expect(state.mute['r2:6']).toBeUndefined()
      expect(state.mixerSolo).toEqual(['r1:1'])
    })

    it('stays soloed (does NOT toggle off) when dispatched again with the same stemKeys', () => {
      // Real bug this guards against: the cluster-labelling UI dispatches
      // SOLO_STEMS every time a thumbnail is clicked, including clicking
      // the SAME thumbnail again (e.g. to scrub to a different point in
      // the same clip) -- a toggle-back-when-already-soloed design (this
      // action's original behavior) would silently un-solo everything back
      // to the full mix on that second identical click, reported as
      // "clicking around... I hear everything come back."
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'SOLO_STEMS', stemKeys: ['r1:1'] })
      state = reducer(state, { type: 'SOLO_STEMS', stemKeys: ['r1:1'] })
      expect(state.mixerSolo).toEqual(['r1:1'])
      expect(state.mute).toEqual({})
    })

    it('re-solos (does not toggle off) when dispatched for a DIFFERENT stemKeys set than the one currently soloed', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'SOLO_STEMS', stemKeys: ['r1:1'] })
      state = reducer(state, { type: 'SOLO_STEMS', stemKeys: ['r2:1'] })
      expect(state.mixerSolo).toEqual(['r2:1'])
      expect(state.mute).toEqual({})
    })
  })

  describe('RESTORE_MIXER_SOLO', () => {
    it('restores the Solo layer without touching a pre-existing Disable', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'ADD_TO_SHELF', rifff: makeRifff({ groupId: 'r2' }) })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 4 })
      state = reducer(state, { type: 'TOGGLE_MUTE', stemKey: 'r2:1' })
      state = reducer(state, { type: 'SOLO_GROUP', groupId: 'r2' })
      const snapshot = state.mixerSolo

      state = reducer(state, { type: 'SOLO_STEMS', stemKeys: ['r1:1'] })
      expect(state.mixerSolo).toEqual(['r1:1'])

      state = reducer(state, { type: 'RESTORE_MIXER_SOLO', mixerSolo: snapshot })
      expect(state.mixerSolo).toEqual(snapshot)
      expect(state.mute['r2:1']).toBe(true)
    })
  })

  describe('RESTORE_VOL', () => {
    it('replaces the whole vol map verbatim, undoing whatever a preview boost did since', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      // A real pre-existing volume the user had set deliberately, before any
      // preview boost happened -- this is the exact state RESTORE_VOL must
      // bring back, not a blanket "reset everything to unity."
      state = reducer(state, { type: 'SET_VOLUME', stemKey: 'r1:1', volume: 0.2 })
      const snapshot = state.vol

      state = reducer(state, { type: 'SET_VOLUME', stemKey: 'r1:1', volume: 1 })
      expect(state.vol).not.toEqual(snapshot)

      state = reducer(state, { type: 'RESTORE_VOL', vol: snapshot })
      expect(state.vol).toEqual(snapshot)
      expect(state.vol['r1:1']).toBe(0.2)
    })
  })

  describe('SET_GROUP_VOLUME', () => {
    it('sets every stem in the rifff to the same volume at once', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_GROUP_VOLUME', groupId: 'r1', volume: 0.3 })
      expect(state.vol['r1:1']).toBe(0.3)
      expect(state.vol['r1:6']).toBe(0.3)
    })

    it('clamps to [0, 1]', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, { type: 'SET_GROUP_VOLUME', groupId: 'r1', volume: 1.5 })
      expect(state.vol['r1:1']).toBe(1)
      state = reducer(state, { type: 'SET_GROUP_VOLUME', groupId: 'r1', volume: -1 })
      expect(state.vol['r1:1']).toBe(0)
    })

    it('does not affect other rifffs', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r2' })
      })
      state = reducer(state, { type: 'SET_GROUP_VOLUME', groupId: 'r1', volume: 0.3 })
      expect(state.vol['r1:1']).toBe(0.3)
      expect(state.vol['r2:1']).not.toBe(0.3)
    })
  })

  describe('SET_MASTER_CHAIN_PLUGIN', () => {
    it('sets the given slot to the given plugin id, leaving other slots untouched', () => {
      let state = reducer(initialState, {
        type: 'SET_MASTER_CHAIN_PLUGIN',
        slot: 1,
        pluginId: 'pro-q-3'
      })
      expect(state.masterChain).toEqual([null, 'pro-q-3', null, null])

      state = reducer(state, { type: 'SET_MASTER_CHAIN_PLUGIN', slot: 3, pluginId: 'soothe2' })
      expect(state.masterChain).toEqual([null, 'pro-q-3', null, 'soothe2'])
    })

    it('clears a slot back to null', () => {
      let state = reducer(initialState, {
        type: 'SET_MASTER_CHAIN_PLUGIN',
        slot: 0,
        pluginId: 'pro-q-3'
      })
      state = reducer(state, { type: 'SET_MASTER_CHAIN_PLUGIN', slot: 0, pluginId: null })
      expect(state.masterChain).toEqual([null, null, null, null])
    })
  })

  describe('SET_MASTER_CHAIN_PLUGIN (migration overwrite case)', () => {
    it('overwrites an old allowlist slug with a real catalog id', () => {
      let state = reducer(initialState, {
        type: 'SET_MASTER_CHAIN_PLUGIN',
        slot: 0,
        pluginId: 'solid-bus-comp'
      })
      state = reducer(state, {
        type: 'SET_MASTER_CHAIN_PLUGIN',
        slot: 0,
        pluginId: 'VST3-1234-real-identifier-string'
      })
      expect(state.masterChain[0]).toBe('VST3-1234-real-identifier-string')
    })
  })

  describe('SET_CHANNEL_CHAIN_PLUGIN', () => {
    it('sets the given channel+slot to the given plugin id, leaving other channels/slots untouched', () => {
      let state = reducer(initialState, {
        type: 'SET_CHANNEL_CHAIN_PLUGIN',
        channelId: 'ch-1',
        slot: 0,
        pluginId: 'pro-q-3'
      })
      expect(state.channelPlugins['ch-1']).toEqual(['pro-q-3', null])

      state = reducer(state, {
        type: 'SET_CHANNEL_CHAIN_PLUGIN',
        channelId: 'ch-1',
        slot: 1,
        pluginId: 'soothe2'
      })
      expect(state.channelPlugins['ch-1']).toEqual(['pro-q-3', 'soothe2'])
      expect(state.channelPlugins['ch-2']).toBeUndefined()
    })
  })

  describe('channelPlugins cleanup on channel removal', () => {
    it('REMOVE_FROM_TIMELINE deletes channelPlugins for a channel that becomes empty', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, {
        type: 'SET_CHANNEL_CHAIN_PLUGIN',
        channelId: 'r1',
        slot: 0,
        pluginId: 'pro-q-3'
      })
      expect(state.channelPlugins['r1']).toEqual(['pro-q-3', null])

      state = reducer(state, { type: 'REMOVE_FROM_TIMELINE', groupId: 'r1' })
      expect(state.channelPlugins['r1']).toBeUndefined()
    })

    it('DELETE_RIFFFS deletes channelPlugins for a channel that becomes empty', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, {
        type: 'SET_CHANNEL_CHAIN_PLUGIN',
        channelId: 'r1',
        slot: 0,
        pluginId: 'pro-q-3'
      })

      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.channelPlugins['r1']).toBeUndefined()
    })

    it('MOVE_TO_CHANNEL deletes channelPlugins for the previous channel once it becomes empty, keeps the destination channel untouched', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
      state = reducer(state, {
        type: 'SET_CHANNEL_CHAIN_PLUGIN',
        channelId: 'r1',
        slot: 0,
        pluginId: 'pro-q-3'
      })
      state = reducer(state, {
        type: 'SET_CHANNEL_CHAIN_PLUGIN',
        channelId: 'other-channel',
        slot: 0,
        pluginId: 'soothe2'
      })

      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'other-channel'
      })
      expect(state.channelPlugins['r1']).toBeUndefined()
      expect(state.channelPlugins['other-channel']).toEqual(['soothe2', null])
    })

    // channelPlugins' own doc comment states it's "deleted in lockstep with
    // channelOrder's own cleanup ... never a separate pass" -- a recording
    // channel is exempt from that cleanup in channelOrder (see "a recording
    // channel survives..." below), so its channelPlugins must be exempt the
    // same way, or the two silently fall out of lockstep the moment a
    // recording channel's last clip is deleted this way.
    it('DELETE_RIFFFS keeps channelPlugins for a recording channel that becomes empty', () => {
      let state = reducer(initialState, { type: 'ADD_RECORDING_CHANNEL', channelId: 'rec-1' })
      state = reducer(state, {
        type: 'ADD_TO_SHELF',
        rifff: makeRifff({ groupId: 'r1' })
      })
      state = reducer(state, {
        type: 'MOVE_TO_CHANNEL',
        groupId: 'r1',
        startBar: 0,
        channelId: 'rec-1'
      })
      state = reducer(state, {
        type: 'SET_CHANNEL_CHAIN_PLUGIN',
        channelId: 'rec-1',
        slot: 0,
        pluginId: 'pro-q-3'
      })

      state = reducer(state, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.channelOrder).toContain('rec-1')
      expect(state.channelPlugins['rec-1']).toEqual(['pro-q-3', null])
    })
  })

  describe('SET_LOOP_REGION', () => {
    it('sets the loop region', () => {
      const next = reducer(initialState, {
        type: 'SET_LOOP_REGION',
        region: { startBar: 4, endBar: 12 }
      })
      expect(next.loopRegion).toEqual({ startBar: 4, endBar: 12 })
    })

    it('clears the loop region when given null', () => {
      const withRegion = reducer(initialState, {
        type: 'SET_LOOP_REGION',
        region: { startBar: 4, endBar: 12 }
      })
      const cleared = reducer(withRegion, { type: 'SET_LOOP_REGION', region: null })
      expect(cleared.loopRegion).toBeNull()
    })
  })

  describe('ADD_RECORDING_CHANNEL', () => {
    it('creates a new channel id, marked as a recording channel', () => {
      const next = reducer(initialState, { type: 'ADD_RECORDING_CHANNEL', channelId: 'rec-1' })
      expect(next.channelOrder).toContain('rec-1')
      expect(next.recordingChannelIds['rec-1']).toBe(true)
    })

    // Real bug: this reducer pushed onto channelOrder unconditionally, unlike
    // its siblings MOVE_TO_CHANNEL/PLACE_ON_TIMELINE, which both guard with
    // an .includes() check first. A caller dispatching this twice for the
    // SAME channelId (e.g. a rapid double-press of the "+ rec channel"
    // button/`/` hotkey, neither of which debounces) duplicated the id in
    // channelOrder -- which channelsInOrder then rendered as two literal
    // <ChannelRow> elements for one channel, showing the same clips twice
    // ("double images... left on the timeline" bug report).
    it('does not duplicate the channelId in channelOrder if dispatched twice', () => {
      const once = reducer(initialState, { type: 'ADD_RECORDING_CHANNEL', channelId: 'rec-1' })
      const twice = reducer(once, { type: 'ADD_RECORDING_CHANNEL', channelId: 'rec-1' })
      expect(twice.channelOrder.filter((id) => id === 'rec-1')).toHaveLength(1)
    })
  })

  describe('REMOVE_RECORDING_CHANNEL', () => {
    it('removes the channel from channelOrder and recordingChannelIds', () => {
      const withChannel = reducer(initialState, {
        type: 'ADD_RECORDING_CHANNEL',
        channelId: 'rec-1'
      })
      const next = reducer(withChannel, { type: 'REMOVE_RECORDING_CHANNEL', channelId: 'rec-1' })
      expect(next.channelOrder).not.toContain('rec-1')
      expect(next.recordingChannelIds['rec-1']).toBeUndefined()
    })

    it('disarms the channel first if it was armed', () => {
      const withChannel = reducer(initialState, {
        type: 'ADD_RECORDING_CHANNEL',
        channelId: 'rec-1'
      })
      const armed = reducer(withChannel, { type: 'ARM_RECORDING_CHANNEL', channelId: 'rec-1' })
      const next = reducer(armed, { type: 'REMOVE_RECORDING_CHANNEL', channelId: 'rec-1' })
      expect(next.armedChannelId).toBeNull()
    })

    it('un-places (but does not delete) a committed take still parked on the channel', () => {
      const withChannel = reducer(initialState, {
        type: 'ADD_RECORDING_CHANNEL',
        channelId: 'rec-1'
      })
      const rifff = { ...makeRifff({ groupId: 'g1' }), startBar: 0 }
      const withTake: AppState = {
        ...withChannel,
        rifffs: { g1: rifff },
        channelOf: { g1: 'rec-1' }
      }
      const next = reducer(withTake, { type: 'REMOVE_RECORDING_CHANNEL', channelId: 'rec-1' })
      expect(next.channelOf.g1).toBeUndefined()
      expect(next.rifffs.g1).toBeDefined()
      expect(next.rifffs.g1.startBar).toBeUndefined()
    })

    it('cleans up channelPlugins for the removed channel', () => {
      const withChannel = reducer(initialState, {
        type: 'ADD_RECORDING_CHANNEL',
        channelId: 'rec-1'
      })
      const withPlugins: AppState = {
        ...withChannel,
        channelPlugins: { 'rec-1': [null, null] }
      }
      const next = reducer(withPlugins, { type: 'REMOVE_RECORDING_CHANNEL', channelId: 'rec-1' })
      expect(next.channelPlugins['rec-1']).toBeUndefined()
    })
  })

  describe('a recording channel survives REMOVE_FROM_TIMELINE emptying it', () => {
    it('does not evict a recording channel from channelOrder just because its last clip left', () => {
      const withChannel = reducer(initialState, {
        type: 'ADD_RECORDING_CHANNEL',
        channelId: 'rec-1'
      })
      const rifff = { ...makeRifff({ groupId: 'g1' }), startBar: 0 }
      const withClip: AppState = {
        ...withChannel,
        rifffs: { g1: rifff },
        channelOf: { g1: 'rec-1' }
      }
      const next = reducer(withClip, { type: 'REMOVE_FROM_TIMELINE', groupId: 'g1' })
      expect(next.channelOrder).toContain('rec-1')
    })
  })

  describe('ARM_RECORDING_CHANNEL / DISARM_RECORDING_CHANNEL', () => {
    it('arms the given channel', () => {
      const withChannel = reducer(initialState, {
        type: 'ADD_RECORDING_CHANNEL',
        channelId: 'rec-1'
      })
      const next = reducer(withChannel, { type: 'ARM_RECORDING_CHANNEL', channelId: 'rec-1' })
      expect(next.armedChannelId).toBe('rec-1')
    })

    it('disarms back to null', () => {
      const withChannel = reducer(initialState, {
        type: 'ADD_RECORDING_CHANNEL',
        channelId: 'rec-1'
      })
      const armed = reducer(withChannel, { type: 'ARM_RECORDING_CHANNEL', channelId: 'rec-1' })
      const next = reducer(armed, { type: 'DISARM_RECORDING_CHANNEL' })
      expect(next.armedChannelId).toBeNull()
    })
  })

  describe('SET_AVAILABLE_INPUT_DEVICES / SET_SELECTED_INPUT_DEVICE', () => {
    it('stores the device list', () => {
      const next = reducer(initialState, {
        type: 'SET_AVAILABLE_INPUT_DEVICES',
        devices: ['BlackHole 2ch', 'MacBook Pro Microphone']
      })
      expect(next.availableInputDevices).toEqual(['BlackHole 2ch', 'MacBook Pro Microphone'])
    })

    it('stores the selected device', () => {
      const next = reducer(initialState, {
        type: 'SET_SELECTED_INPUT_DEVICE',
        device: 'BlackHole 2ch'
      })
      expect(next.selectedInputDevice).toBe('BlackHole 2ch')
    })
  })

  describe('SET_GATED_RECORDING_TARGET', () => {
    it('sets gatedRecordingTargetGroupId', () => {
      const state = reducer(initialState, {
        type: 'SET_GATED_RECORDING_TARGET',
        groupId: 'r1'
      })
      expect(state.gatedRecordingTargetGroupId).toBe('r1')
    })

    it('clears it back to null', () => {
      let state = reducer(initialState, { type: 'SET_GATED_RECORDING_TARGET', groupId: 'r1' })
      state = reducer(state, { type: 'SET_GATED_RECORDING_TARGET', groupId: null })
      expect(state.gatedRecordingTargetGroupId).toBeNull()
    })
  })

  describe('SET_PENDING_LOCK_IN_CONFIRM', () => {
    it('sets pendingLockInConfirm', () => {
      const state = reducer(initialState, {
        type: 'SET_PENDING_LOCK_IN_CONFIRM',
        pending: true
      })
      expect(state.pendingLockInConfirm).toBe(true)
    })

    it('clears it back to false', () => {
      let state = reducer(initialState, { type: 'SET_PENDING_LOCK_IN_CONFIRM', pending: true })
      state = reducer(state, { type: 'SET_PENDING_LOCK_IN_CONFIRM', pending: false })
      expect(state.pendingLockInConfirm).toBe(false)
    })
  })

  describe('ADD_STEM_TO_RIFFF', () => {
    it("appends the stem to the rifff's own stems array", () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      const newStem: Rifff['stems'][number] = {
        slot: 7,
        author: '',
        name: 'groovy sparrow 1:00:00 PM',
        type: 'audioIn',
        path: '/x/take.wav',
        durationSec: 4,
        barLength: 4,
        recordedInApp: true
      }
      state = reducer(state, { type: 'ADD_STEM_TO_RIFFF', groupId: 'r1', stem: newStem })
      expect(state.rifffs.r1.stems).toHaveLength(3)
      expect(state.rifffs.r1.stems[2]).toEqual(newStem)
    })

    it("extends rifff.barLength to the new stem's barLength when it's longer", () => {
      // makeRifff()'s own barLength is 8 (from its own stems, slot 1's barLength).
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      const newStem: Rifff['stems'][number] = {
        slot: 7,
        author: '',
        name: 'take',
        type: 'audioIn',
        path: '/x/take.wav',
        durationSec: 40,
        barLength: 16,
        recordedInApp: true
      }
      state = reducer(state, { type: 'ADD_STEM_TO_RIFFF', groupId: 'r1', stem: newStem })
      expect(state.rifffs.r1.barLength).toBe(16)
    })

    it('leaves rifff.barLength unchanged when the new stem is shorter', () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      const newStem: Rifff['stems'][number] = {
        slot: 7,
        author: '',
        name: 'take',
        type: 'audioIn',
        path: '/x/take.wav',
        durationSec: 2,
        barLength: 2,
        recordedInApp: true
      }
      state = reducer(state, { type: 'ADD_STEM_TO_RIFFF', groupId: 'r1', stem: newStem })
      expect(state.rifffs.r1.barLength).toBe(8)
    })

    it('is a no-op when groupId refers to a rifff that no longer exists', () => {
      // Guards the stale-closure race documented in
      // useGatedRecordingControls.ts's lockInGatedRecording: a rifff can be
      // deleted/ungrouped while a gated-recording take is still in flight,
      // so this reducer case must not crash by spreading `undefined` when
      // dispatched against a groupId that's already gone.
      const state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      const newStem: Rifff['stems'][number] = {
        slot: 7,
        author: '',
        name: 'take',
        type: 'audioIn',
        path: '/x/take.wav',
        durationSec: 4,
        barLength: 4,
        recordedInApp: true
      }
      const result = reducer(state, {
        type: 'ADD_STEM_TO_RIFFF',
        groupId: 'does-not-exist',
        stem: newStem
      })
      expect(result).toBe(state)
      expect(result.rifffs['does-not-exist']).toBeUndefined()
    })

    it("seeds the new stem's vol with headroom-scaled gain instead of leaving it at unity", () => {
      // makeRifff() has 2 pre-existing stems, so the new stem joins a
      // 3-stem mix -- it should be seeded at sqrtGain(3), matching what
      // ADD_TO_SHELF would have used had this stem been part of the
      // original import, not left to default to unity gain (the bug).
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      const newStem: Rifff['stems'][number] = {
        slot: 7,
        author: '',
        name: 'groovy sparrow 1:00:00 PM',
        type: 'audioIn',
        path: '/x/take.wav',
        durationSec: 4,
        barLength: 4,
        recordedInApp: true
      }
      state = reducer(state, { type: 'ADD_STEM_TO_RIFFF', groupId: 'r1', stem: newStem })
      expect(state.vol[stemKey('r1', 7)]).toBe(sqrtGain(3))
    })

    it("leaves existing stems' vol entries untouched, including user-adjusted ones", () => {
      let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
      // Simulate a user having already adjusted one stem's volume away from
      // its original import-time seed.
      state = { ...state, vol: { ...state.vol, [stemKey('r1', 1)]: 0.91 } }
      const newStem: Rifff['stems'][number] = {
        slot: 7,
        author: '',
        name: 'take',
        type: 'audioIn',
        path: '/x/take.wav',
        durationSec: 4,
        barLength: 4,
        recordedInApp: true
      }
      state = reducer(state, { type: 'ADD_STEM_TO_RIFFF', groupId: 'r1', stem: newStem })
      expect(state.vol[stemKey('r1', 1)]).toBe(0.91)
      expect(state.vol[stemKey('r1', 6)]).toBe(sqrtGain(2))
    })
  })

  describe('bus assignment', () => {
    it("ASSIGN_TO_BUS sets a stem's bus", () => {
      const state = reducer(initialState, {
        type: 'ASSIGN_TO_BUS',
        stemKey: 'r1:0',
        busId: 'drums'
      })
      expect(state.busOf['r1:0']).toBe('drums')
    })

    it('ASSIGN_TO_BUS overwrites a previous assignment for the same stem', () => {
      const first = reducer(initialState, {
        type: 'ASSIGN_TO_BUS',
        stemKey: 'r1:0',
        busId: 'drums'
      })
      const state = reducer(first, { type: 'ASSIGN_TO_BUS', stemKey: 'r1:0', busId: 'bass' })
      expect(state.busOf['r1:0']).toBe('bass')
    })

    it('ASSIGN_STEMS_TO_BUS assigns every given stemKey to the busId in one dispatch', () => {
      const state = reducer(initialState, {
        type: 'ASSIGN_STEMS_TO_BUS',
        stemKeys: ['r1:0', 'r1:1', 'r2:0'],
        busId: 'lead'
      })
      expect(state.busOf['r1:0']).toBe('lead')
      expect(state.busOf['r1:1']).toBe('lead')
      expect(state.busOf['r2:0']).toBe('lead')
    })

    it('ASSIGN_STEMS_TO_BUS overwrites any previous per-stem assignments', () => {
      const first = reducer(initialState, {
        type: 'ASSIGN_TO_BUS',
        stemKey: 'r1:0',
        busId: 'drums'
      })
      const state = reducer(first, {
        type: 'ASSIGN_STEMS_TO_BUS',
        stemKeys: ['r1:0', 'r1:1'],
        busId: 'backing'
      })
      expect(state.busOf['r1:0']).toBe('backing')
      expect(state.busOf['r1:1']).toBe('backing')
    })

    it('ASSIGN_TO_BUS renames a newly bus-assigned rifff to "{bus} 1 — {original name}"', () => {
      const rifff = makeRifff({ name: 'Audio In', stems: [makeRifff().stems[0]] })
      const state = reducer(
        { ...initialState, rifffs: { r1: rifff } },
        { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r1', 1), busId: 'drums' }
      )
      expect(state.rifffs.r1.name).toBe('drums 1 — Audio In')
    })

    it('ASSIGN_TO_BUS names aux and backing rifffs across one back category', () => {
      const r1 = makeRifff({ groupId: 'r1', name: 'X', stems: [makeRifff().stems[0]] })
      const r2 = makeRifff({ groupId: 'r2', name: 'Y', stems: [makeRifff().stems[0]] })
      let state = reducer(
        { ...initialState, rifffs: { r1, r2 } },
        { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r1', 1), busId: 'aux' }
      )
      expect(state.rifffs.r1.name).toBe('back 1 — X')
      state = reducer(state, { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r2', 1), busId: 'backing' })
      expect(state.rifffs.r2.name).toBe('back 2 — Y')
    })

    it('ASSIGN_TO_BUS overwrites a rifff that already has a real, hand-typed name -- keeping it, not discarding it', () => {
      const rifff = makeRifff({ name: 'my jam 150', stems: [makeRifff().stems[0]] })
      const state = reducer(
        { ...initialState, rifffs: { r1: rifff } },
        { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r1', 1), busId: 'drums' }
      )
      expect(state.rifffs.r1.name).toBe('drums 1 — my jam 150')
    })

    it('ASSIGN_TO_BUS numbers sequentially past existing same-bus names', () => {
      const r1 = makeRifff({ groupId: 'r1', name: 'drums 1 — Kick', stems: [makeRifff().stems[0]] })
      const r2 = makeRifff({ groupId: 'r2', name: 'Audio In', stems: [makeRifff().stems[0]] })
      const state = reducer(
        { ...initialState, rifffs: { r1, r2 } },
        { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r2', 1), busId: 'drums' }
      )
      expect(state.rifffs.r2.name).toBe('drums 2 — Audio In')
    })

    it('ASSIGN_TO_BUS re-tidying an already bus-named rifff into a different bus does not nest prefixes', () => {
      const rifff = makeRifff({ name: 'drums 1 — Highpass', stems: [makeRifff().stems[0]] })
      const state = reducer(
        { ...initialState, rifffs: { r1: rifff } },
        { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r1', 1), busId: 'bass' }
      )
      expect(state.rifffs.r1.name).toBe('bass 1 — Highpass')
    })

    it('ASSIGN_STEMS_TO_BUS renames every newly-affected rifff, numbered sequentially', () => {
      const r1 = makeRifff({ groupId: 'r1', name: 'Audio In', stems: [makeRifff().stems[0]] })
      const r2 = makeRifff({ groupId: 'r2', name: 'Audio In', stems: [makeRifff().stems[0]] })
      const state = reducer(
        { ...initialState, rifffs: { r1, r2 } },
        {
          type: 'ASSIGN_STEMS_TO_BUS',
          stemKeys: [stemKey('r1', 1), stemKey('r2', 1)],
          busId: 'bass'
        }
      )
      expect([state.rifffs.r1.name, state.rifffs.r2.name].sort()).toEqual([
        'bass 1 — Audio In',
        'bass 2 — Audio In'
      ])
    })

    it('names a multi-stem rifff for whichever bus most of its own stems are on', () => {
      const rifff = makeRifff({ name: 'Audio In' }) // stems at slot 1 and slot 6
      const state = reducer(
        {
          ...initialState,
          rifffs: { r1: rifff },
          busOf: { [stemKey('r1', 6)]: 'lead' } // slot 6 already on lead
        },
        // Only slot 1 is being assigned now, to drums -- but lead still
        // has the other stem, so this is a genuine 1-vs-1 tie broken by
        // BUS_ORDER (drums first).
        { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r1', 1), busId: 'drums' }
      )
      expect(state.rifffs.r1.name).toBe('drums 1 — Audio In')
    })

    it('leaves a rifff untouched by this assignment alone, real name or not', () => {
      const r1 = makeRifff({ groupId: 'r1', name: 'Audio In', stems: [makeRifff().stems[0]] })
      const r2 = makeRifff({ groupId: 'r2', name: 'my jam 150', stems: [makeRifff().stems[0]] })
      const state = reducer(
        { ...initialState, rifffs: { r1, r2 } },
        { type: 'ASSIGN_TO_BUS', stemKey: stemKey('r1', 1), busId: 'drums' }
      )
      expect(state.rifffs.r1.name).toBe('drums 1 — Audio In')
      expect(state.rifffs.r2.name).toBe('my jam 150')
    })

    it('DELETE_RIFFFS strips busOf for every deleted stem', () => {
      const rifff = {
        groupId: 'r1',
        name: 'x',
        bpm: 120,
        barLength: 4,
        folderPath: '/f',
        stems: [
          {
            slot: 0,
            author: 'a',
            name: 's',
            type: 'fx' as const,
            path: '/p',
            durationSec: 1,
            barLength: 1
          }
        ]
      }
      const seeded = reducer(
        { ...initialState, rifffs: { r1: rifff } },
        { type: 'ASSIGN_TO_BUS', stemKey: 'r1:0', busId: 'drums' }
      )
      const state = reducer(seeded, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
      expect(state.busOf['r1:0']).toBeUndefined()
    })
  })

  // Places several whole new rifffs (one per Discover slot) in a single
  // dispatch -- the "N items, one undo step" shape ASSIGN_STEMS_TO_BUS
  // already established, but for fresh PASTE_RIFFF-shaped whole rifffs
  // rather than mutating existing entries. The actual "one undo step"
  // property is a consequence of this being a single, non-transient Action
  // (see history.ts's TRANSIENT_ACTION_TYPES) and is verified against
  // historyReducer in history.test.ts, not here -- this file's `reducer`
  // doesn't understand UNDO/REDO at all (that's a history.ts-only concept).
  describe('PLACE_LOOP_ON_TIMELINE', () => {
    it('adds one new rifff per loop stem, each on its own channel, in one action', () => {
      const before = Object.keys(initialState.rifffs).length
      const next = reducer(initialState, {
        type: 'PLACE_LOOP_ON_TIMELINE',
        startBar: 4,
        stems: [
          {
            groupId: 'discover-drums',
            name: 'discover: drums',
            bpm: 128,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'kick.wav',
                path: '/tmp/kick.wav',
                type: 'drums',
                durationSec: 2,
                barLength: 4
              }
            ]
          },
          {
            groupId: 'discover-bass',
            name: 'discover: bass',
            bpm: 128,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'bass.wav',
                path: '/tmp/bass.wav',
                type: 'bass',
                durationSec: 2,
                barLength: 4
              }
            ]
          }
        ]
      })
      expect(Object.keys(next.rifffs).length).toBe(before + 2)
      expect(next.rifffs['discover-drums'].startBar).toBe(4)
      expect(next.rifffs['discover-bass'].startBar).toBe(4)
      expect(next.channelOf['discover-drums']).toBe('discover-drums')
      expect(next.channelOf['discover-bass']).toBe('discover-bass')
      expect(next.channelOrder).toEqual(expect.arrayContaining(['discover-drums', 'discover-bass']))
    })

    it('never touches an existing placed rifff already on the timeline', () => {
      let state = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: {
          groupId: 'existing',
          name: 'existing',
          bpm: 120,
          barLength: 4,
          folderPath: '',
          stems: [
            {
              slot: 1,
              author: 'elling',
              name: 'x.wav',
              path: '/tmp/x.wav',
              type: 'drums',
              durationSec: 2,
              barLength: 4
            }
          ]
        }
      })
      state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'existing', startBar: 0 })
      const before = state.rifffs['existing']

      const next = reducer(state, {
        type: 'PLACE_LOOP_ON_TIMELINE',
        startBar: 8,
        stems: [
          {
            groupId: 'new',
            name: 'new',
            bpm: 120,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'y.wav',
                path: '/tmp/y.wav',
                type: 'bass',
                durationSec: 2,
                barLength: 4
              }
            ]
          }
        ]
      })
      expect(next.rifffs['existing']).toEqual(before)
    })

    // Bug fix: every other "place a fresh rifff" path (placeOnTimeline,
    // PASTE_RIFFF's own case) initializes stretch[groupId] = true at
    // placement time. PLACE_LOOP_ON_TIMELINE originally skipped this --
    // UI reads default the absence to true via `?? true`, so it LOOKED
    // right, but TOGGLE_STRETCH's own naked `!state.stretch[groupId]`
    // negation has no such fallback, so the first toggle after placement
    // silently wrote `true` right back instead of turning stretch off.
    it('initializes stretch[groupId] to true for every placed loop stem', () => {
      const next = reducer(initialState, {
        type: 'PLACE_LOOP_ON_TIMELINE',
        startBar: 4,
        stems: [
          {
            groupId: 'discover-drums',
            name: 'discover: drums',
            bpm: 128,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'kick.wav',
                path: '/tmp/kick.wav',
                type: 'drums',
                durationSec: 2,
                barLength: 4
              }
            ]
          }
        ]
      })
      expect(next.stretch['discover-drums']).toBe(true)

      // Proves the actual bug: a single TOGGLE_STRETCH right after placement
      // must flip stretch off on the first click, not require two clicks.
      const toggled = reducer(next, { type: 'TOGGLE_STRETCH', groupId: 'discover-drums' })
      expect(toggled.stretch['discover-drums']).toBe(false)
    })

    // Discover's own per-slot volume slider -- each placed rifff's committed
    // gain travels with it onto the real timeline, same PASTE_RIFFF-style
    // `vol` merge, so a loop built quiet/loud in Discover stays that way
    // once plunked in.
    it('merges the optional vol map into state.vol, keyed by stemKey', () => {
      const next = reducer(initialState, {
        type: 'PLACE_LOOP_ON_TIMELINE',
        startBar: 0,
        vol: { 'discover-drums:1': 0.4 },
        stems: [
          {
            groupId: 'discover-drums',
            name: 'discover: drums',
            bpm: 128,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'kick.wav',
                path: '/tmp/kick.wav',
                type: 'drums',
                durationSec: 2,
                barLength: 4
              }
            ]
          }
        ]
      })
      expect(next.vol['discover-drums:1']).toBe(0.4)
    })

    it('leaves state.vol untouched when vol is omitted', () => {
      const next = reducer(initialState, {
        type: 'PLACE_LOOP_ON_TIMELINE',
        startBar: 0,
        stems: [
          {
            groupId: 'discover-drums',
            name: 'discover: drums',
            bpm: 128,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'kick.wav',
                path: '/tmp/kick.wav',
                type: 'drums',
                durationSec: 2,
                barLength: 4
              }
            ]
          }
        ]
      })
      expect(next.vol).toEqual(initialState.vol)
    })

    // Bug fix: channelOrder has a codebase-wide invariant (see its own doc
    // comment and channelsInOrder's dedup fallback in selectors.ts, documented
    // as a safety net only) that reducers never write a duplicate entry. The
    // original channelOrder.push(rifff.groupId) was unconditional.
    it('never writes a duplicate channelOrder entry, even for a repeated groupId', () => {
      // Case 1: two stems in the same dispatch share a groupId.
      const dupeInSameDispatch = reducer(initialState, {
        type: 'PLACE_LOOP_ON_TIMELINE',
        startBar: 0,
        stems: [
          {
            groupId: 'dupe',
            name: 'a',
            bpm: 120,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'a.wav',
                path: '/tmp/a.wav',
                type: 'drums',
                durationSec: 2,
                barLength: 4
              }
            ]
          },
          {
            groupId: 'dupe',
            name: 'b',
            bpm: 120,
            barLength: 4,
            folderPath: '',
            stems: [
              {
                slot: 1,
                author: 'elling',
                name: 'b.wav',
                path: '/tmp/b.wav',
                type: 'bass',
                durationSec: 2,
                barLength: 4
              }
            ]
          }
        ]
      })
      expect(dupeInSameDispatch.channelOrder.filter((id) => id === 'dupe').length).toBe(1)

      // Case 2: the targeted groupId already exists in channelOrder from
      // prior state (e.g. re-placing over a stale/reused groupId).
      const alreadyPresent = reducer(
        { ...initialState, channelOrder: ['pre-existing'] },
        {
          type: 'PLACE_LOOP_ON_TIMELINE',
          startBar: 0,
          stems: [
            {
              groupId: 'pre-existing',
              name: 'c',
              bpm: 120,
              barLength: 4,
              folderPath: '',
              stems: [
                {
                  slot: 1,
                  author: 'elling',
                  name: 'c.wav',
                  path: '/tmp/c.wav',
                  type: 'drums',
                  durationSec: 2,
                  barLength: 4
                }
              ]
            }
          ]
        }
      )
      expect(alreadyPresent.channelOrder.filter((id) => id === 'pre-existing').length).toBe(1)
    })

    // What you hear is what you get: a row muted (or left out by a solo) in
    // Discover arrives Disabled, the saved layer, so it stays silent in the
    // arrangement after a save, at its own real level.
    it('Disables the stems given in `mute`, keeping their levels', () => {
      const discoverRifff = {
        groupId: 'disc',
        name: 'discover: drums+bass',
        bpm: 120,
        barLength: 4,
        folderPath: '',
        stems: [1, 2].map((slot) => ({
          slot,
          author: 'wren',
          name: `${slot}.wav`,
          path: `/tmp/${slot}.wav`,
          type: 'drums' as const,
          durationSec: 2,
          barLength: 4
        }))
      }
      const next = reducer(initialState, {
        type: 'PLACE_LOOP_ON_TIMELINE',
        startBar: 0,
        stems: [discoverRifff],
        vol: { 'disc:1': 0.8, 'disc:2': 0.6 },
        mute: { 'disc:2': true }
      })
      expect(next.mute['disc:2']).toBe(true)
      expect(next.mute['disc:1']).toBeFalsy()
      expect(next.vol['disc:2']).toBe(0.6)
      expect(next.mixerMute['disc:2']).toBeUndefined()
    })
  })

  describe('ADD_TO_SHELF from Discover', () => {
    it('Disables the stems given in `mute`, keeping their levels', () => {
      const next = reducer(initialState, {
        type: 'ADD_TO_SHELF',
        rifff: {
          groupId: 'disc',
          name: 'discover: drums',
          bpm: 120,
          barLength: 4,
          folderPath: '',
          stems: [1, 2].map((slot) => ({
            slot,
            author: 'wren',
            name: `${slot}.wav`,
            path: `/tmp/${slot}.wav`,
            type: 'drums' as const,
            durationSec: 2,
            barLength: 4
          }))
        },
        vol: { 'disc:1': 0.8, 'disc:2': 0.6 },
        mute: { 'disc:2': true }
      })
      expect(next.mute['disc:2']).toBe(true)
      expect(next.mute['disc:1']).toBeFalsy()
      expect(next.vol['disc:2']).toBe(0.6)
    })

    it("a merge without `mute` leaves the riff's Disables alone", () => {
      const rifff = {
        groupId: 'r',
        name: 'r',
        bpm: 120,
        barLength: 4,
        folderPath: '',
        stems: [
          {
            slot: 1,
            author: 'wren',
            name: '1.wav',
            path: '/tmp/1.wav',
            type: 'drums' as const,
            durationSec: 2,
            barLength: 4
          }
        ]
      }
      const disabled = { ...reducer(initialState, { type: 'ADD_TO_SHELF', rifff }) }
      disabled.mute = { 'r:1': true }
      const next = reducer(disabled, { type: 'ADD_TO_SHELF', rifff })
      expect(next.mute['r:1']).toBe(true)
    })
  })
})

describe('metronome volume', () => {
  it('uses an audible default and clamps drag updates', () => {
    expect(initialState.metronomeVolume).toBe(1.5)
    expect(
      reducer(initialState, { type: 'SET_METRONOME_VOLUME', volume: 99 }).metronomeVolume
    ).toBe(2)
    expect(
      reducer(initialState, { type: 'SET_METRONOME_VOLUME', volume: -1 }).metronomeVolume
    ).toBe(0)
  })
})

describe('automation curves', () => {
  it('stores a drawn curve on one clip, normalised', () => {
    const state = reducer(initialState, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'filterCutoff',
      points: [
        { bar: 8, value: 1.4 },
        { bar: 0, value: -0.2 }
      ]
    })
    expect(state.stemAutomation['r1:0'].filterCutoff).toEqual([
      { bar: 0, value: 0 },
      { bar: 8, value: 1 }
    ])
  })

  it('keeps each parameter on a clip independent', () => {
    let state = reducer(initialState, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'filterCutoff',
      points: [{ bar: 0, value: 0.5 }]
    })
    state = reducer(state, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'reverbSend',
      points: [{ bar: 2, value: 0.25 }]
    })
    expect(state.stemAutomation['r1:0'].filterCutoff).toEqual([{ bar: 0, value: 0.5 }])
    expect(state.stemAutomation['r1:0'].reverbSend).toEqual([{ bar: 2, value: 0.25 }])
  })

  it('keeps two stems of the SAME rifff independent -- one lane per placed stem', () => {
    let state = reducer(initialState, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'volume',
      points: [{ bar: 0, value: 0.25 }]
    })
    state = reducer(state, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:1',
      param: 'volume',
      points: [{ bar: 0, value: 0.75 }]
    })
    expect(state.stemAutomation['r1:0'].volume).toEqual([{ bar: 0, value: 0.25 }])
    expect(state.stemAutomation['r1:1'].volume).toEqual([{ bar: 0, value: 0.75 }])
  })

  it('REMOVES an emptied curve rather than storing [], so the clip can go fully neutral again', () => {
    let state = reducer(initialState, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'volume',
      points: [{ bar: 0, value: 0.5 }]
    })
    state = reducer(state, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'volume',
      points: []
    })
    expect(state.stemAutomation['r1:0']).toBeUndefined()
    expect(Object.keys(state.stemAutomation)).toEqual([])
  })

  it('clearing one parameter leaves the clip entry when another is still drawn', () => {
    let state = reducer(initialState, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'volume',
      points: [{ bar: 0, value: 0.5 }]
    })
    state = reducer(state, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'reverbSend',
      points: [{ bar: 0, value: 0.5 }]
    })
    state = reducer(state, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'volume',
      points: []
    })
    expect(state.stemAutomation['r1:0']).toEqual({ reverbSend: [{ bar: 0, value: 0.5 }] })
  })

  it('does not mutate the previous state -- undo snapshots have to stay intact', () => {
    const before = reducer(initialState, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'volume',
      points: [{ bar: 0, value: 0.5 }]
    })
    reducer(before, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:0',
      param: 'volume',
      points: [{ bar: 0, value: 0.9 }]
    })
    expect(before.stemAutomation['r1:0'].volume).toEqual([{ bar: 0, value: 0.5 }])
  })

  it("a collapsed clip's lane writes the same curve to every stem in the rifff", () => {
    const shelved = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r1' })
    })
    const state = reducer(shelved, {
      type: 'SET_GROUP_AUTOMATION',
      groupId: 'r1',
      param: 'volume',
      points: [{ bar: 0, value: 0.4 }]
    })
    // makeRifff's own two stems live in slots 1 and 6.
    expect(state.stemAutomation['r1:1'].volume).toEqual([{ bar: 0, value: 0.4 }])
    expect(state.stemAutomation['r1:6'].volume).toEqual([{ bar: 0, value: 0.4 }])
  })

  it('a group clear empties every stem in the rifff', () => {
    const shelved = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r1' })
    })
    let state = reducer(shelved, {
      type: 'SET_GROUP_AUTOMATION',
      groupId: 'r1',
      param: 'volume',
      points: [{ bar: 0, value: 0.4 }]
    })
    state = reducer(state, {
      type: 'SET_GROUP_AUTOMATION',
      groupId: 'r1',
      param: 'volume',
      points: []
    })
    expect(Object.keys(state.stemAutomation)).toEqual([])
  })

  it('deleting a clip takes its curves with it', () => {
    const shelved = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r1' })
    })
    const drawn = reducer(shelved, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:1',
      param: 'volume',
      points: [{ bar: 0, value: 0.4 }]
    })
    const deleted = reducer(drawn, { type: 'DELETE_RIFFFS', groupIds: ['r1'] })
    expect(Object.keys(deleted.stemAutomation)).toEqual([])
  })

  it("ungrouping carries each stem's curve onto its new one-stem rifff", () => {
    let state = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r1' })
    })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
    state = reducer(state, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: 'r1:6',
      param: 'volume',
      points: [{ bar: 0, value: 0.3 }]
    })
    const ungrouped = reducer(state, { type: 'UNGROUP', groupId: 'r1' })
    expect(ungrouped.stemAutomation['r1:6']).toBeUndefined()
    const carried = Object.values(ungrouped.stemAutomation)
    expect(carried).toEqual([{ volume: [{ bar: 0, value: 0.3 }] }])
  })

  it('remembers which parameter each lane is editing', () => {
    let state = reducer(initialState, {
      type: 'SET_AUTOMATION_PARAM',
      laneId: 'r1:0',
      param: 'reverbSend'
    })
    state = reducer(state, {
      type: 'SET_AUTOMATION_PARAM',
      laneId: 'r2',
      param: 'volume'
    })
    expect(state.automationParamOf).toEqual({ 'r1:0': 'reverbSend', r2: 'volume' })
  })

  it('showing and hiding the automation lanes changes nothing but that flag', () => {
    const placed = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r1' })
    })
    const there = reducer(placed, { type: 'SET_AUTOMATION_LANES', on: true })
    const back = reducer(there, { type: 'SET_AUTOMATION_LANES', on: false })
    expect(back).toEqual(placed)
  })
})

describe('the automation lanes toggle', () => {
  it('starts hidden', () => {
    expect(initialState.automationLanes).toBe(false)
  })

  it('shows the lanes and hides them again', () => {
    const on = reducer(initialState, { type: 'SET_AUTOMATION_LANES', on: true })
    expect(on.automationLanes).toBe(true)
    expect(reducer(on, { type: 'SET_AUTOMATION_LANES', on: false }).automationLanes).toBe(false)
  })

  it('is not a view -- it never touches which view is showing', () => {
    const inMap = reducer(initialState, { type: 'SET_ARRANGER_MODE', mode: 'map' })
    expect(reducer(inMap, { type: 'SET_AUTOMATION_LANES', on: true }).mode).toBe('map')
  })
})

describe('the filter lane resonance dial', () => {
  it("stores one clip's resonance, clamped, without touching its mode or cutoff", () => {
    const state = reducer(initialState, {
      type: 'SET_STEM_FILTER_RESONANCE',
      stemKey: 'r1:0',
      resonance: 1.4
    })
    expect(state.stemFilters['r1:0']).toEqual({ mode: 'lowpass', cutoff: 1, resonance: 1 })
  })

  it('turning the dial back to zero removes the entry, so the clip leaves the wire again', () => {
    const turned = reducer(initialState, {
      type: 'SET_STEM_FILTER_RESONANCE',
      stemKey: 'r1:0',
      resonance: 0.6
    })
    const back = reducer(turned, {
      type: 'SET_STEM_FILTER_RESONANCE',
      stemKey: 'r1:0',
      resonance: 0
    })
    expect(Object.keys(back.stemFilters)).toEqual([])
  })

  it('keeps a clip whose filter is non-default even once its resonance is zeroed', () => {
    const withFilter = {
      ...initialState,
      stemFilters: { 'r1:0': { mode: 'lowpass' as const, cutoff: 0.3, resonance: 0.5 } }
    }
    const state = reducer(withFilter, {
      type: 'SET_STEM_FILTER_RESONANCE',
      stemKey: 'r1:0',
      resonance: 0
    })
    expect(state.stemFilters['r1:0']).toEqual({ mode: 'lowpass', cutoff: 0.3, resonance: 0 })
  })

  it("a collapsed clip's dial writes the same value to every stem in the rifff", () => {
    const shelved = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r1' })
    })
    const state = reducer(shelved, {
      type: 'SET_GROUP_FILTER_RESONANCE',
      groupId: 'r1',
      resonance: 0.4
    })
    // makeRifff's own two stems live in slots 1 and 6.
    expect(state.stemFilters['r1:1'].resonance).toBe(0.4)
    expect(state.stemFilters['r1:6'].resonance).toBe(0.4)
  })

  it('ignores a group dial for a rifff that is gone', () => {
    const state = reducer(initialState, {
      type: 'SET_GROUP_FILTER_RESONANCE',
      groupId: 'long-deleted',
      resonance: 0.4
    })
    expect(state).toBe(initialState)
  })

  it('does not mutate the previous state -- undo snapshots have to stay intact', () => {
    const before = reducer(initialState, {
      type: 'SET_STEM_FILTER_RESONANCE',
      stemKey: 'r1:0',
      resonance: 0.5
    })
    reducer(before, { type: 'SET_STEM_FILTER_RESONANCE', stemKey: 'r1:0', resonance: 0.9 })
    expect(before.stemFilters['r1:0'].resonance).toBe(0.5)
  })

  it('never stores a non-finite value a hand-edited action could carry', () => {
    const state = reducer(initialState, {
      type: 'SET_STEM_FILTER_RESONANCE',
      stemKey: 'r1:0',
      resonance: Number.NaN
    })
    expect(Object.keys(state.stemFilters)).toEqual([])
  })
})

describe('noise risers', () => {
  const riser = createRiser({ id: 'riser-1', channelId: 'ch1', startBar: 8 })

  function placedOnChannel(channelId = 'ch1'): AppState {
    const state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    return reducer(state, {
      type: 'MOVE_TO_CHANNEL',
      groupId: 'r1',
      startBar: 0,
      channelId
    })
  }

  it('drops a riser onto a channel, normalised', () => {
    const state = reducer(initialState, {
      type: 'ADD_RISER',
      riser: { ...riser, level: 4, startBar: -1 }
    })
    expect(state.risers['riser-1'].level).toBe(1)
    expect(state.risers['riser-1'].startBar).toBe(0)
  })

  it('gives a riser dropped on a brand-new channel a real row of its own', () => {
    const state = reducer(initialState, { type: 'ADD_RISER', riser })
    expect(state.channelOrder).toEqual(['ch1'])
    expect(channelsInOrder(state).map((c) => c.channelId)).toEqual(['ch1'])
  })

  it('keeps a row alive when its last CLIP leaves but a riser stays', () => {
    let state = placedOnChannel()
    state = reducer(state, { type: 'ADD_RISER', riser })
    state = reducer(state, { type: 'REMOVE_FROM_TIMELINE', groupId: 'r1' })
    expect(state.channelOrder).toContain('ch1')
    expect(channelsInOrder(state).map((c) => c.channelId)).toEqual(['ch1'])
  })

  it('evicts the row once the last riser leaves it too', () => {
    let state = placedOnChannel()
    state = reducer(state, { type: 'ADD_RISER', riser })
    state = reducer(state, { type: 'REMOVE_FROM_TIMELINE', groupId: 'r1' })
    state = reducer(state, { type: 'REMOVE_RISER', id: 'riser-1' })
    expect(state.risers).toEqual({})
    expect(state.channelOrder).not.toContain('ch1')
  })

  it('moves a riser in time without touching its sweep', () => {
    let state = reducer(initialState, { type: 'ADD_RISER', riser })
    state = reducer(state, { type: 'MOVE_RISER', id: 'riser-1', startBar: 24 })
    expect(state.risers['riser-1'].startBar).toBe(24)
    expect(state.risers['riser-1'].curve).toEqual(riser.curve)
  })

  it('takes a riser dragged to another row off the row it left', () => {
    let state = reducer(initialState, { type: 'ADD_RISER', riser })
    state = reducer(state, {
      type: 'MOVE_RISER',
      id: 'riser-1',
      startBar: 8,
      channelId: 'ch2'
    })
    expect(state.risers['riser-1'].channelId).toBe('ch2')
    expect(state.channelOrder).toEqual(['ch2'])
  })

  it('resizes from either edge, never below the minimum length', () => {
    let state = reducer(initialState, { type: 'ADD_RISER', riser })
    state = reducer(state, { type: 'RESIZE_RISER', id: 'riser-1', startBar: 8, lengthBars: 16 })
    expect(state.risers['riser-1'].lengthBars).toBe(16)
    state = reducer(state, { type: 'RESIZE_RISER', id: 'riser-1', startBar: 8, lengthBars: 0 })
    expect(state.risers['riser-1'].lengthBars).toBe(MIN_RISER_LENGTH_BARS)
  })

  it('stores a drawn sweep, and keeps an emptied one as a real (fall-back-to-ramp) value', () => {
    let state = reducer(initialState, { type: 'ADD_RISER', riser })
    state = reducer(state, {
      type: 'SET_RISER_CURVE',
      id: 'riser-1',
      points: [
        { bar: 4, value: 2 },
        { bar: 0, value: 0.25 }
      ]
    })
    expect(state.risers['riser-1'].curve).toEqual([
      { bar: 0, value: 0.25 },
      { bar: 4, value: 1 }
    ])
    // Unlike a stem's cleared lane (which deletes the entry), an empty riser
    // curve is meaningful: it means "play the declared ramp".
    state = reducer(state, { type: 'SET_RISER_CURVE', id: 'riser-1', points: [] })
    expect(state.risers['riser-1']).toBeDefined()
    expect(state.risers['riser-1'].curve).toEqual([])
  })

  it('clamps the level dial', () => {
    let state = reducer(initialState, { type: 'ADD_RISER', riser })
    state = reducer(state, { type: 'SET_RISER_LEVEL', id: 'riser-1', level: Number.NaN })
    expect(state.risers['riser-1'].level).toBe(0)
  })

  it('ignores every edit aimed at a riser that is gone', () => {
    const state = reducer(initialState, { type: 'ADD_RISER', riser })
    expect(reducer(state, { type: 'MOVE_RISER', id: 'nope', startBar: 1 })).toBe(state)
    expect(reducer(state, { type: 'RESIZE_RISER', id: 'nope', startBar: 1, lengthBars: 2 })).toBe(
      state
    )
    expect(reducer(state, { type: 'SET_RISER_CURVE', id: 'nope', points: [] })).toBe(state)
    expect(reducer(state, { type: 'SET_RISER_LEVEL', id: 'nope', level: 0.5 })).toBe(state)
    expect(reducer(state, { type: 'REMOVE_RISER', id: 'nope' })).toBe(state)
  })

  it('does not mutate the previous state -- undo snapshots have to stay intact', () => {
    const before = reducer(initialState, { type: 'ADD_RISER', riser })
    reducer(before, { type: 'MOVE_RISER', id: 'riser-1', startBar: 32 })
    expect(before.risers['riser-1'].startBar).toBe(8)
  })

  it('stretches the timeline so a riser past the last clip is not cut off by the loop wrap', () => {
    let state = placedOnChannel()
    const before = loopLengthBars(state)
    state = reducer(state, {
      type: 'ADD_RISER',
      riser: createRiser({ id: 'riser-1', channelId: 'ch1', startBar: 64, lengthBars: 4 })
    })
    expect(before).toBeLessThan(68)
    expect(loopLengthBars(state)).toBe(68)
  })
})

describe('the guided flow (sssketchy)', () => {
  const NOW = 1_700_000_000_000
  const MINUTE = 60_000

  it('has no flow until one is started', () => {
    expect(initialState.coach).toBeNull()
  })

  it('COACH_START begins a flow on the first step', () => {
    const state = reducer(initialState, { type: 'COACH_START', now: NOW })
    expect(state.coach?.status).toBe('active')
    expect(state.coach?.stepId).toBe('p2-first')
  })

  it('COACH_START restarts a finished flow rather than reviving it mid-step', () => {
    let state = reducer(initialState, { type: 'COACH_START', now: NOW })
    let n = 1
    while (state.coach?.status !== 'finished') {
      state = reducer(state, { type: 'COACH_ADVANCE', now: NOW + n * MINUTE, outcome: 'done' })
      n += 1
      expect(n).toBeLessThan(50)
    }
    expect(state.coach?.status).toBe('finished')
    state = reducer(state, { type: 'COACH_START', now: NOW + (n + 1) * MINUTE })
    expect(state.coach?.stepId).toBe('p2-first')
    expect(state.coach?.outcomes).toEqual({})
  })

  it('COACH_ADVANCE records next and skip differently', () => {
    let state = reducer(initialState, { type: 'COACH_START', now: NOW })
    state = reducer(state, { type: 'COACH_ADVANCE', now: NOW + MINUTE, outcome: 'skipped' })
    expect(state.coach?.stepId).toBe('p2-section')
    expect(state.coach?.outcomes).toEqual({ 'p2-first': 'skipped' })
  })

  it('COACH_MINIMISE, COACH_RESTORE, COACH_DISMISS and COACH_RESUME move the status', () => {
    let state = reducer(initialState, { type: 'COACH_START', now: NOW })
    state = reducer(state, { type: 'COACH_MINIMISE' })
    expect(state.coach?.status).toBe('minimised')
    state = reducer(state, { type: 'COACH_RESTORE', now: NOW + MINUTE })
    expect(state.coach?.status).toBe('active')
    state = reducer(state, { type: 'COACH_DISMISS', now: NOW + 2 * MINUTE })
    expect(state.coach?.status).toBe('dismissed')
    state = reducer(state, { type: 'COACH_RESUME', now: NOW + 3 * MINUTE })
    expect(state.coach?.status).toBe('active')
    expect(state.coach?.stepId).toBe('p2-first')
  })

  it('every coach action but START is a no-op when no flow exists', () => {
    expect(reducer(initialState, { type: 'COACH_RESUME', now: NOW }).coach).toBeNull()
    expect(
      reducer(initialState, { type: 'COACH_ADVANCE', now: NOW, outcome: 'done' }).coach
    ).toBeNull()
    expect(reducer(initialState, { type: 'COACH_MINIMISE' }).coach).toBeNull()
    expect(reducer(initialState, { type: 'COACH_RESTORE', now: NOW }).coach).toBeNull()
    expect(reducer(initialState, { type: 'COACH_DISMISS', now: NOW }).coach).toBeNull()
  })

  const resolvedSlot = (
    kinds: DiscoverSlotKind[],
    id = `slot-${kinds.join('-')}`
  ): CoachSlotSnapshot => ({
    id,
    kinds,
    stem: {
      path: `/stems/${id}.wav`,
      name: id,
      author: 'someone',
      type: 'notes' as const,
      durationSec: 8,
      barLength: 4
    },
    gain: 1,
    audible: true,
    rolling: false
  })

  it('COACH_LOCK_CLIMAX freezes the loop onto the flow', () => {
    let state = reducer(initialState, { type: 'COACH_START', now: NOW })
    state = reducer(state, {
      type: 'COACH_LOCK_CLIMAX',
      now: NOW + MINUTE,
      slots: [resolvedSlot(['bass'])],
      bpm: 96
    })
    expect(state.coach?.lockedClimax?.bpm).toBe(96)
    expect(state.coach?.lockedClimax?.stems[0].role).toBe('bass')
  })

  it('is a no-op when no flow exists', () => {
    expect(
      reducer(initialState, { type: 'COACH_LOCK_CLIMAX', now: NOW, slots: [], bpm: 96 }).coach
    ).toBeNull()
  })

  it('takes a climax that was built from confirmed roles, role and all', () => {
    // The auto-arranger's own lock-in. The role came off the dropdown the
    // user just confirmed, so it must survive verbatim rather than being
    // re-derived from the kinds, which is what COACH_LOCK_CLIMAX does.
    const locked = lockClimaxFromArrangeRoles(
      [
        {
          stem: {
            path: '/pad.wav',
            name: 'pad',
            author: 'e',
            type: 'notes',
            durationSec: 8,
            barLength: 4
          },
          role: 'textureFx',
          gain: 1
        }
      ],
      120,
      NOW
    )
    expect(locked).not.toBeNull()
    const next = reducer(
      { ...initialState, coach: startCoach(NOW) },
      { type: 'COACH_SET_CLIMAX', climax: locked! }
    )
    expect(next.coach?.lockedClimax?.stems[0].role).toBe('textureFx')
    expect(next.coach?.lockedClimax?.bpm).toBe(120)
  })

  it('ignores a climax when there is no flow to give it to', () => {
    const locked = lockClimaxFromArrangeRoles(
      [
        {
          stem: {
            path: '/pad.wav',
            name: 'pad',
            author: 'e',
            type: 'notes',
            durationSec: 8,
            barLength: 4
          },
          role: 'textureFx',
          gain: 1
        }
      ],
      120,
      NOW
    )
    expect(reducer(initialState, { type: 'COACH_SET_CLIMAX', climax: locked! }).coach).toBeNull()
  })
})

describe('the phrase actions', () => {
  const NOW = 1_700_000_000_000

  const climaxSlots: CoachSlotSnapshot[] = [
    {
      id: 's1',
      kinds: ['drums'],
      gain: 1,
      audible: true,
      rolling: false,
      stem: {
        path: '/kick.wav',
        name: 'kick',
        author: 'e',
        type: 'drums',
        durationSec: 4,
        barLength: 4
      }
    },
    {
      id: 's2',
      kinds: ['front', 'bright'],
      gain: 0.8,
      audible: true,
      rolling: false,
      stem: {
        path: '/hook.wav',
        name: 'hook',
        author: 'e',
        type: 'fx',
        durationSec: 4,
        barLength: 4
      }
    }
  ]

  function lockedCoach(): AppState {
    let state = reducer(initialState, { type: 'COACH_START', now: NOW })
    state = reducer(state, { type: 'COACH_LOCK_CLIMAX', now: NOW, slots: climaxSlots, bpm: 120 })
    return state
  }

  it('stores the ANSWER the user gave, measured or nominal', () => {
    const started = reducer(reducer(initialState, { type: 'COACH_START', now: NOW }), {
      type: 'COACH_SET_PHRASE',
      phrase: { bars: 4, source: 'measured' }
    })
    expect(started.coach?.phrase).toEqual({ bars: 4, source: 'measured' })
  })

  it('NEVER applies a measurement by itself -- recording a reading changes no sizing', () => {
    const state = reducer(reducer(initialState, { type: 'COACH_START', now: NOW }), {
      type: 'COACH_SET_PHRASE_READING',
      reading: { nominalBars: 8, phraseBars: 4, measuredStems: 2, inconclusiveStems: 0 }
    })
    expect(state.coach?.phraseReading?.phraseBars).toBe(4)
    expect(state.coach?.phrase).toBeNull()
  })

  it('records the two answers', () => {
    let state = reducer(initialState, { type: 'COACH_START', now: NOW })
    state = reducer(state, { type: 'COACH_SET_LOOP_ANSWER', loopIs: 'verse' })
    state = reducer(state, { type: 'COACH_SET_SHAPE', shape: 'long' })
    expect(state.coach?.loopIs).toBe('verse')
    expect(state.coach?.shape).toBe('long')
  })

  it('re-sizes the map when the answer changes, keeping names and cells', () => {
    const started = reducer(initialState, { type: 'COACH_START', now: NOW })
    const coach = {
      ...started.coach!,
      phrase: { bars: 8, source: 'nominal' as const },
      sections: [
        {
          id: 'a',
          type: 'verse' as const,
          name: 'my verse',
          passes: 2,
          cells: { '0|/kick.wav': false },
          startBar: 0,
          placedGroupIds: {}
        }
      ]
    }
    const next = reducer(
      { ...started, coach },
      { type: 'COACH_SET_PHRASE', phrase: { bars: 4, source: 'measured' } }
    )
    expect(next.coach?.sections[0].id).toBe('a')
    expect(next.coach?.sections[0].name).toBe('my verse')
    expect(next.coach?.sections[0].passes).toBe(4) // 16 bars, now at a 4-bar phrase
    expect(next.coach?.sections[0].cells['0|/kick.wav']).toBe(false)
  })

  it('re-sizes the sections exactly as the map re-lay builder does', () => {
    // The map's own phrase change dispatches COACH_SET_PHRASE beside
    // buildMapRebuildActions' clip actions, in one batch. If the reducer and
    // the builder disagreed about passes or startBar, every section's window
    // would point at bars its clips no longer occupy.
    const locked = lockedCoach()
    const coach = {
      ...locked.coach!,
      phrase: { bars: 8, source: 'nominal' as const },
      loopIs: 'drop' as const,
      shape: 'short' as const,
      sections: buildCoachMapSections({
        shape: 'short',
        loopIs: 'drop',
        phraseBars: 8,
        climax: locked.coach!.lockedClimax!,
        firstStartBar: 0
      })
    }
    const withMap: AppState = { ...locked, coach }
    const built = buildMapRebuildActions(withMap, coach, 4)
    const next = reducer(withMap, {
      type: 'COACH_SET_PHRASE',
      phrase: { bars: 4, source: 'measured' }
    })
    expect(next.coach?.sections.map((s) => s.passes)).toEqual(built.sections.map((s) => s.passes))
    expect(next.coach?.sections.map((s) => s.startBar)).toEqual(
      built.sections.map((s) => s.startBar)
    )
  })

  it('builds a pre-filled map from the two answers and the phrase', () => {
    const locked = lockedCoach()
    const coach = {
      ...locked.coach!,
      phrase: { bars: 4, source: 'measured' as const },
      loopIs: 'drop' as const,
      shape: 'short' as const
    }
    const next = reducer({ ...locked, coach }, { type: 'COACH_BUILD_MAP', firstStartBar: 0 })
    expect(next.coach?.sections.map((s) => s.type)).toEqual(['intro', 'verse', 'drop', 'outro'])
    for (const section of next.coach!.sections) expect(section.cells).toEqual({})
  })

  it('refuses to build a map without a locked climax, a phrase and both answers', () => {
    const started = reducer(initialState, { type: 'COACH_START', now: NOW })
    const coach = { ...started.coach!, phrase: { bars: 4, source: 'nominal' as const } }
    const next = reducer({ ...started, coach }, { type: 'COACH_BUILD_MAP', firstStartBar: 0 })
    expect(next.coach?.sections).toEqual([])
  })

  it('every phrase action is a no-op when no flow exists', () => {
    expect(
      reducer(initialState, { type: 'COACH_SET_PHRASE', phrase: { bars: 4, source: 'nominal' } })
        .coach
    ).toBeNull()
    expect(
      reducer(initialState, {
        type: 'COACH_SET_PHRASE_READING',
        reading: { nominalBars: 8, phraseBars: 4, measuredStems: 1, inconclusiveStems: 0 }
      }).coach
    ).toBeNull()
    expect(
      reducer(initialState, { type: 'COACH_SET_LOOP_ANSWER', loopIs: 'drop' }).coach
    ).toBeNull()
    expect(reducer(initialState, { type: 'COACH_SET_SHAPE', shape: 'short' }).coach).toBeNull()
    expect(reducer(initialState, { type: 'COACH_BUILD_MAP', firstStartBar: 0 }).coach).toBeNull()
  })
})

describe('the phase-three coach actions', () => {
  const section = {
    id: 's0',
    type: 'build' as const,
    name: 'build',
    passes: 4,
    cells: {},
    startBar: 0,
    placedGroupIds: {}
  }
  const drop = { ...section, id: 's1', type: 'drop' as const, name: 'drop', startBar: 16 }

  function withFlow(): AppState {
    const started = reducer(initialState, { type: 'COACH_START', now: 1000 })
    return {
      ...started,
      coach: { ...started.coach!, stepId: 'p3-tension', sections: [section, drop] }
    }
  }

  it('records a toggle being switched on', () => {
    const state = reducer(withFlow(), {
      type: 'COACH_APPLY_TENSION',
      sectionIndex: 0,
      kind: 'filter-sweep',
      riserId: null
    })
    expect(state.coach?.tension).toEqual([{ sectionIndex: 0, kind: 'filter-sweep', riserId: null }])
  })

  it('records a toggle being switched off again', () => {
    let state = reducer(withFlow(), {
      type: 'COACH_APPLY_TENSION',
      sectionIndex: 0,
      kind: 'riser',
      riserId: 'riser-a'
    })
    state = reducer(state, { type: 'COACH_CLEAR_TENSION', sectionIndex: 0, kind: 'riser' })
    expect(state.coach?.tension).toEqual([])
  })

  it('marks the project once, the first time a file comes out', () => {
    let state = reducer(withFlow(), { type: 'COACH_MARK_V1_EXPORTED', now: 5000 })
    state = reducer(state, { type: 'COACH_MARK_V1_EXPORTED', now: 9000 })
    expect(state.coach?.v1ExportedAt).toBe(5000)
  })

  it('is a no-op with no flow in progress, like every other coach action', () => {
    expect(reducer(initialState, { type: 'COACH_MARK_V1_EXPORTED', now: 5000 }).coach).toBeNull()
    expect(
      reducer(initialState, {
        type: 'COACH_APPLY_TENSION',
        sectionIndex: 0,
        kind: 'swell',
        riserId: null
      }).coach
    ).toBeNull()
  })
})

describe('a riser on its own row', () => {
  function withRiser(id: string, channelId: string): AppState {
    return reducer(initialState, {
      type: 'ADD_RISER',
      riser: createRiser({ id, channelId, startBar: 0 })
    })
  }

  it('numbers an unnamed riser as it lands', () => {
    const state = withRiser('r1', 'ch-r1')
    expect(state.risers['r1'].name).toBe('riser 1')
  })

  it('numbers a second one without repeating the first', () => {
    let state = withRiser('r1', 'ch-r1')
    state = reducer(state, {
      type: 'ADD_RISER',
      riser: createRiser({ id: 'r2', channelId: 'ch-r2', startBar: 8 })
    })
    expect([state.risers['r1'].name, state.risers['r2'].name]).toEqual(['riser 1', 'riser 2'])
  })

  it('keeps a name the caller asked for', () => {
    const state = reducer(initialState, {
      type: 'ADD_RISER',
      riser: createRiser({ id: 'r1', channelId: 'ch-r1', startBar: 0, name: 'the lift' })
    })
    expect(state.risers['r1'].name).toBe('the lift')
  })

  it('renames one, trimming what was typed', () => {
    const state = reducer(withRiser('r1', 'ch-r1'), {
      type: 'RENAME_RISER',
      id: 'r1',
      name: '  into the drop  '
    })
    expect(state.risers['r1'].name).toBe('into the drop')
  })

  it('ignores a rename to nothing rather than leaving a blank row', () => {
    const before = withRiser('r1', 'ch-r1')
    expect(reducer(before, { type: 'RENAME_RISER', id: 'r1', name: '   ' })).toBe(before)
  })

  it('mutes and unmutes one directly', () => {
    let state = reducer(withRiser('r1', 'ch-r1'), {
      type: 'SET_RISER_MUTE',
      id: 'r1',
      muted: true
    })
    expect(state.risers['r1'].muted).toBe(true)
    state = reducer(state, { type: 'SET_RISER_MUTE', id: 'r1', muted: false })
    expect(state.risers['r1'].muted).toBe(false)
  })

  it('mutes the risers on a row when the row is muted', () => {
    let state = withRiser('r1', 'ch-r1')
    state = reducer(state, {
      type: 'ADD_RISER',
      riser: createRiser({ id: 'r2', channelId: 'other', startBar: 0 })
    })
    state = reducer(state, { type: 'SET_CHANNEL_MUTE', channelId: 'ch-r1', muted: true })
    expect(state.mixerMute['r1']).toBe(true)
    expect(state.mixerMute['r2']).toBeUndefined()
    expect(state.risers['r1'].muted).toBe(false)
  })

  it("gives a riser muted under the old saved mute a way back through the row's m", () => {
    // Before the temporary mute layers, the row m wrote the riser's own saved `muted`. Nothing
    // dispatches SET_RISER_MUTE any more, so such a riser must show on the row's m and clear
    // with it, or it can never be heard again.
    let state = withRiser('r1', 'ch-r1')
    state = reducer(state, { type: 'SET_RISER_MUTE', id: 'r1', muted: true })
    const rowRisers = (): ReturnType<typeof risersForRowMute> =>
      risersForRowMute(risersOnChannel(state.risers, 'ch-r1'), state.mixerMute)
    const allMuted = channelAllMuted({ rifffs: [], channelRisers: rowRisers(), mute: {} })
    expect(allMuted).toBe(true)

    for (const action of rowMuteToggleActions(
      'ch-r1',
      allMuted,
      risersOnChannel(state.risers, 'ch-r1')
    ))
      state = historyReducer(createHistoryState(state), action).present
    expect(state.risers['r1'].muted).toBe(false)
    expect(state.mixerMute['r1']).toBe(false)
    expect(channelAllMuted({ rifffs: [], channelRisers: rowRisers(), mute: {} })).toBe(false)
  })

  it('unmuting a row with several old saved riser mutes is one undo step, and undo brings them all back', () => {
    let present = withRiser('r1', 'ch-r1')
    for (const [id, startBar] of [
      ['r2', 8],
      ['r3', 16]
    ] as const)
      present = reducer(present, {
        type: 'ADD_RISER',
        riser: createRiser({ id, channelId: 'ch-r1', startBar })
      })
    for (const id of ['r1', 'r2', 'r3'])
      present = reducer(present, { type: 'SET_RISER_MUTE', id, muted: true })
    expect(risersOnChannel(present.risers, 'ch-r1')).toHaveLength(3)

    let history = createHistoryState(present)
    for (const action of rowMuteToggleActions(
      'ch-r1',
      true,
      risersOnChannel(history.present.risers, 'ch-r1')
    ))
      history = historyReducer(history, action)
    expect(history.past).toHaveLength(1)
    expect(['r1', 'r2', 'r3'].map((id) => history.present.risers[id].muted)).toEqual([
      false,
      false,
      false
    ])

    history = historyReducer(history, { type: 'UNDO' })
    expect(['r1', 'r2', 'r3'].map((id) => history.present.risers[id].muted)).toEqual([
      true,
      true,
      true
    ])
  })

  it('unmuting a row with no old saved riser mute adds no undo step', () => {
    let history = createHistoryState(withRiser('r1', 'ch-r1'))
    for (const action of rowMuteToggleActions(
      'ch-r1',
      true,
      risersOnChannel(history.present.risers, 'ch-r1')
    ))
      history = historyReducer(history, action)
    expect(history.past).toHaveLength(0)
  })

  it('a new row mute stays temporary: it never writes the saved riser mute', () => {
    let state = withRiser('r1', 'ch-r1')
    for (const action of rowMuteToggleActions(
      'ch-r1',
      false,
      risersOnChannel(state.risers, 'ch-r1')
    ))
      state = historyReducer(createHistoryState(state), action).present
    expect(state.mixerMute['r1']).toBe(true)
    expect(state.risers['r1'].muted).toBe(false)
  })

  it('solos a riser row without rewriting riser Mute state', () => {
    let state = withRiser('r1', 'ch-r1')
    state = reducer(state, {
      type: 'ADD_RISER',
      riser: createRiser({ id: 'r2', channelId: 'other', startBar: 0 })
    })
    state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'ch-r1' })
    expect(state.mixerSolo).toEqual(['r1'])
    expect(state.mixerMute).toEqual({})
    expect(state.risers['r2'].muted).toBe(false)
  })

  it('un-solos back to everything audible on a second press', () => {
    let state = withRiser('r1', 'ch-r1')
    state = reducer(state, {
      type: 'ADD_RISER',
      riser: createRiser({ id: 'r2', channelId: 'other', startBar: 0 })
    })
    state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'ch-r1' })
    state = reducer(state, { type: 'SOLO_CHANNEL', channelId: 'ch-r1' })
    expect(state.mixerSolo).toBeNull()
  })

  it('leaves the risers record untouched when there are none to solo', () => {
    const before = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    const after = reducer(before, { type: 'SOLO_CHANNEL', channelId: 'nope' })
    expect(after.risers).toBe(before.risers)
  })
})

describe('stemPreviewOverrides', () => {
  /** One placed rifff (r1, two stems) plus a second placed one (r2), so a
   * solo has something to silence besides its own neighbour. */
  function placedProject(): AppState {
    let state = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: makeRifff() })
    state = reducer(state, {
      type: 'ADD_TO_SHELF',
      rifff: makeRifff({ groupId: 'r2', name: 'other rifff' })
    })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r1', startBar: 0 })
    state = reducer(state, { type: 'PLACE_ON_TIMELINE', groupId: 'r2', startBar: 8 })
    return state
  }

  const r1s1 = stemKey('r1', 1)
  const r1s6 = stemKey('r1', 6)
  const r2s1 = stemKey('r2', 1)

  it('solos exactly the audition target across every placed rifff', () => {
    const overrides = stemPreviewOverrides(placedProject(), [r1s1])
    expect(overrides.mute[r1s1]).toBe(false)
    expect(overrides.mute[r1s6]).toBe(true)
    expect(overrides.mute[r2s1]).toBe(true)
  })

  it('lifts each auditioned stem to its own preview gain, whatever it is mixed at', () => {
    let state = placedProject()
    state = reducer(state, { type: 'SET_VOLUME', stemKey: r1s1, volume: 0.02 })
    const one = stemPreviewOverrides(state, [r1s1])
    expect(one.vol[r1s1]).toBe(sqrtGain(1))
    const two = stemPreviewOverrides(state, [r1s1, r1s6])
    expect(two.vol[r1s1]).toBe(sqrtGain(2))
    expect(two.vol[r1s6]).toBe(sqrtGain(2))
  })

  it('leaves every other stem its real mixed gain', () => {
    let state = placedProject()
    state = reducer(state, { type: 'SET_VOLUME', stemKey: r2s1, volume: 0.31 })
    expect(stemPreviewOverrides(state, [r1s1]).vol[r2s1]).toBe(0.31)
  })

  it('drops the whole toolkit, so an audition is the raw file and not the arrangement', () => {
    let state = placedProject()
    state = reducer(state, {
      type: 'SET_STEM_AUTOMATION',
      stemKey: r1s1,
      param: 'filterCutoff',
      points: [
        { bar: 0, value: 0.1 },
        { bar: 4, value: 0.9 }
      ]
    })
    state = reducer(state, { type: 'SET_STEM_FILTER_RESONANCE', stemKey: r1s1, resonance: 0.8 })
    state = reducer(state, {
      type: 'ADD_MUTE_REGION',
      stemKeys: [r1s1],
      startBar: 1,
      endBar: 2
    })
    state = reducer(state, { type: 'SET_DRAG_PREVIEW', field: 'volume', key: r1s1, value: 0.04 })
    state = reducer(state, {
      type: 'ADD_RISER',
      riser: createRiser({ id: 'riser1', channelId: 'ch', startBar: 0 })
    })
    // stemSends has no reducer action of its own yet (the reverb send is
    // written as part of the toolkit's own curve set) -- set directly, so
    // this test still pins the field down rather than quietly skipping it.
    state = { ...state, stemSends: { [r1s1]: 0.7 } }

    const overrides = stemPreviewOverrides(state, [r1s1])
    expect(overrides.stemAutomation).toEqual({})
    expect(overrides.stemFilters).toEqual({})
    expect(overrides.stemSends).toEqual({})
    expect(overrides.muteRegions).toEqual({})
    expect(overrides.dragVol).toEqual({})
    expect(overrides.risers).toEqual({})
  })

  it("centres the audition and leaves it unpumped: the project's panning and pump are switched off, nothing else", () => {
    const state = placedProject()
    const sound = normalizeSoundSettings(undefined)
    const overrides = stemPreviewOverrides({ ...state, sound }, [r1s1])
    expect(overrides.sound?.panning.on).toBe(false)
    expect(overrides.sound?.pump.on).toBe(false)
    expect({ ...overrides.sound, panning: sound.panning, pump: sound.pump }).toEqual(sound)
    expect(sound.panning.on).toBe(true)
    expect(sound.pump.on).toBe(true)
    // No settings stay no settings.
    expect('sound' in stemPreviewOverrides({ ...state, sound: undefined }, [r1s1])).toBe(false)
  })

  it('does not touch the real project it was given', () => {
    const state = placedProject()
    const before = JSON.stringify(state)
    stemPreviewOverrides(state, [r1s1])
    expect(JSON.stringify(state)).toBe(before)
  })
})

describe('the map view', () => {
  it('is one of the three arranger views, not a flag beside them', () => {
    // It used to be AppState.mapView, a second boolean sitting next to
    // `mode` -- two places to ask "what am I looking at". One now.
    expect('mapView' in initialState).toBe(false)
    const on = reducer(initialState, { type: 'SET_ARRANGER_MODE', mode: 'map' })
    expect(on.mode).toBe('map')
    expect(reducer(on, { type: 'SET_ARRANGER_MODE', mode: 'normal' }).mode).toBe('normal')
  })
})

describe('the map placement record', () => {
  const T0 = 1_700_000_000_000

  it('writes each section own placed group ids by section id', () => {
    const coach = {
      ...startCoach(T0),
      sections: [
        {
          id: 's1',
          type: 'drop' as const,
          name: 'drop',
          passes: 1,
          cells: {},
          startBar: 0,
          placedGroupIds: {}
        }
      ]
    }
    const next = reducer(
      { ...initialState, coach },
      { type: 'COACH_RECORD_MAP_PLACEMENT', placedGroupIds: { s1: { '/kick.wav': 'g1' } } }
    )
    expect(next.coach?.sections[0].placedGroupIds).toEqual({ '/kick.wav': 'g1' })
  })

  it('ignores a section id the flow does not have', () => {
    const coach = { ...startCoach(T0), sections: [] }
    const next = reducer(
      { ...initialState, coach },
      { type: 'COACH_RECORD_MAP_PLACEMENT', placedGroupIds: { nope: { '/kick.wav': 'g1' } } }
    )
    expect(next.coach?.sections).toEqual([])
  })
})

describe('the walk actions', () => {
  const T0 = 1_700_000_000_000
  const withMap = {
    ...startCoach(T0),
    sections: [
      {
        id: 'a',
        type: 'intro' as const,
        name: 'intro',
        passes: 1,
        cells: {},
        startBar: 0,
        placedGroupIds: {}
      },
      {
        id: 'b',
        type: 'drop' as const,
        name: 'drop',
        passes: 1,
        cells: {},
        startBar: 4,
        placedGroupIds: {}
      }
    ]
  }

  it('starts him on the first column', () => {
    const next = reducer({ ...initialState, coach: withMap }, { type: 'COACH_START_WALK', now: T0 })
    expect(next.coach?.walkIndex).toBe(0)
  })

  it('steps along', () => {
    const started = reducer(
      { ...initialState, coach: withMap },
      { type: 'COACH_START_WALK', now: T0 }
    )
    expect(
      reducer(started, { type: 'COACH_WALK_TO', now: T0 + 1, index: 1 }).coach?.walkIndex
    ).toBe(1)
  })

  it('LEAVES THE MAP ALONE when he steps out', () => {
    const started = reducer(
      { ...initialState, coach: withMap },
      { type: 'COACH_START_WALK', now: T0 }
    )
    const left = reducer(started, { type: 'COACH_END_WALK', now: T0 + 1 })
    expect(left.coach?.walkIndex).toBeNull()
    expect(left.coach?.sections).toEqual(withMap.sections)
  })

  it('does nothing at all with no flow in progress', () => {
    expect(reducer(initialState, { type: 'COACH_START_WALK', now: T0 }).coach).toBeNull()
  })
})

describe('rifffs arriving with a crop (Discover row clips)', () => {
  it('ADD_TO_SHELF takes more rifffs in the one step, and their left crop and played length', () => {
    const one = makeRifff({ groupId: 'one' })
    const two = makeRifff({ groupId: 'two' })
    const state = reducer(initialState, {
      type: 'ADD_TO_SHELF',
      rifff: one,
      more: [two],
      leftCrop: { two: 2 },
      playedBars: { two: 6 }
    })
    expect(Object.keys(state.rifffs)).toEqual(['one', 'two'])
    expect(state.leftCrop).toEqual({ two: 2 })
    expect(state.playedBars).toEqual({ two: 6 })
    expect(state.vol[stemKey('two', two.stems[0].slot)]).toBeDefined()
    // without them, the state's crops are the same objects as before
    const plain = reducer(initialState, { type: 'ADD_TO_SHELF', rifff: one })
    expect(plain.leftCrop).toBe(initialState.leftCrop)
    expect(plain.playedBars).toBe(initialState.playedBars)
  })

  it('PLACE_LOOP_ON_TIMELINE takes their left crop and played length', () => {
    const state = reducer(initialState, {
      type: 'PLACE_LOOP_ON_TIMELINE',
      stems: [makeRifff({ groupId: 'one' }), makeRifff({ groupId: 'two' })],
      startBar: 4,
      leftCrop: { two: 2 },
      playedBars: { two: 6 }
    })
    expect(state.leftCrop).toEqual({ two: 2 })
    expect(state.playedBars).toEqual({ two: 6 })
    const plain = reducer(initialState, {
      type: 'PLACE_LOOP_ON_TIMELINE',
      stems: [makeRifff({ groupId: 'one' })],
      startBar: 4
    })
    expect(plain.leftCrop).toBe(initialState.leftCrop)
    expect(plain.playedBars).toBe(initialState.playedBars)
  })
})
