// src/renderer/src/audio/discoverRifffAssembly.ts
import { stemKey, type Rifff, type Stem } from '@shared/types'
import { MAX_RIFFF_STEM_SLOTS } from '@shared/riffStemSlots'
import { disabledOnAdd } from '@shared/heard'

/** One stem to include in an assembled Discover rifff, paired with its own
 * committed gain (0-1) -- gain lives OUTSIDE the Stem/Rifff shape itself
 * (there's no such field on either), carried the same way every other
 * placed stem's own gain already is: a separate vol map keyed by
 * stemKey(groupId, slot), built alongside the rifff by this same function
 * (see DiscoverRifffAssembly.vol below). `stem` omits `slot` deliberately
 * -- assembleDiscoverRifff always assigns slots itself, 1-indexed in the
 * given member order, so a caller's own placeholder value (if any) would
 * just be silently overwritten; omitting the field entirely avoids that
 * footgun. */
export interface DiscoverRifffMember {
  stem: Omit<Stem, 'slot'>
  gain: number
  /** Not heard in Discover when it was added (muted, or left out by a solo): the member arrives
   * Disabled (`mute` below), at its own `gain`. */
  disabled?: boolean
}

export interface DiscoverRifffAssembly {
  rifff: Rifff
  /** stemKey(rifff.groupId, slot) -> that member's own gain, for every
   * member included in `rifff.stems` -- ready to merge directly into
   * whatever AppState.vol the caller is building (PLACE_LOOP_ON_TIMELINE's
   * own vol param, or a throwaway preview AppState). */
  vol: Record<string, number>
  /** stemKey -> true for every `disabled` member: the saved Disable layer (state.mute), for
   * ADD_TO_SHELF / PLACE_LOOP_ON_TIMELINE's own `mute`. Empty when every member is heard. */
  mute: Record<string, boolean>
}

/** Whether a Discover row arrives Disabled when the loop is added to the shelf or timeline.
 * Elling's rule (the 2026-10-08 call, F6): what you hear is what you get. A soloed row is the
 * only one heard, even if it was muted underneath; without a solo, the muted rows (out of
 * `previewing`) are the ones not heard. Disable is the saved layer, so they stay silent in the
 * arrangement after a save, rather than the temporary mixer Mute, which a save drops. */
export function discoverRowDisabledOnAdd(
  id: string,
  previewing: ReadonlySet<string>,
  soloed: string | null
): boolean {
  return disabledOnAdd(id, !previewing.has(id), soloed)
}

/** One member of a kept group, as saveDiscoveredRifff writes it to the library. */
export interface DiscoverKeepMember {
  path: string
  gain: number
  name: string
  author: string
  barLength: number
  durationSec: number
}

/** The members keep saves, from the same assembly add-to-shelf and add-to-timeline use. Keep
 * follows their rule too (Elling, 2026-10-09: what you hear is what you get): a row that isn't
 * heard (muted, or left out by a solo; `mute`) is saved at gain 0, as a muted row always was.
 * The library has no Disable, so silence is the nearest thing, and the stem is still there to
 * bring back up. */
export function discoverKeepMembers(assembly: DiscoverRifffAssembly): DiscoverKeepMember[] {
  const { rifff, vol, mute } = assembly
  return rifff.stems.map((stem) => {
    const key = stemKey(rifff.groupId, stem.slot)
    return {
      path: stem.path,
      gain: mute[key] ? 0 : (vol[key] ?? 1),
      name: stem.name,
      author: stem.author,
      barLength: stem.barLength,
      durationSec: stem.durationSec
    }
  })
}

// The persisted ceiling on one rifff: 20. Riffs.StemCID_1..8 addresses the
// first eight and the RiffStemsExtra side table addresses slots 9-20 (see
// src/main/riffStemsExtra.ts) -- so this caps at the most a Rifff could
// actually be written to the library as, rather than silently producing
// one no part of this codebase's own storage could represent.
//
// This was 8 until 2026-09-27, and its being 8 is what silently dropped
// stems 9+ from everything that took this default -- add to timeline, add
// to shelf and keep all shared resolveDiscoverRifff, which omitted
// maxMembers (commit e761d57 gave that call an explicit placed.length;
// this default is what it used to inherit). The number lives in
// @shared/riffStemSlots now precisely so there is one place to change and
// one place to read -- do not reintroduce a local literal. Originally
// plunkInArranger's own MAX_STEMS_PER_RIFFF constant, moved here now that
// this is the one place that actually builds a Discover rifff.

/** Assembles one throwaway `Rifff` from a list of already-resolved Discover
 * slot members -- one stem per member, 1-indexed slots in the given order,
 * capped at MAX_RIFFF_STEM_SLOTS. The rifff's own `barLength` is set to the LONGEST included
 * member's own `stem.barLength`, while each STEM keeps its own real,
 * unstretched barLength unchanged -- exactly the shape a normal multi-bar-
 * length rifff already has, so the SAME tiling machinery every other
 * placed rifff already uses (StemWaveformRow.tsx/CollapsedRifffRow.tsx's
 * tileOffsetsPx on the display side, LoopSewing.cpp on the native engine
 * side) tiles the shorter stems to fill the group for free -- no new
 * looping logic needed here, just correct grouping. `name`/`bpm` are
 * passed through verbatim -- this function has no opinion on what a
 * caller wants either to be.
 *
 * Used by BOTH plunkInArranger (the real, committed placement -- see
 * DiscoverPanel.tsx) and the engine-preview sync (an ephemeral, never-
 * persisted throwaway project) -- extracted here specifically so there's
 * one tested implementation instead of two untested inline copies, per
 * design spec docs/superpowers/specs/2026-09-15-discover-native-engine-
 * preview-design.md.
 *
 * Returns null for an empty `members` list (nothing to assemble) --
 * callers are expected to have already filtered down to placeable/
 * resolved members before calling this; this null case exists so a caller
 * doesn't need to duplicate that same empty-check itself.
 *
 * `maxMembers` defaults to MAX_RIFFF_STEM_SLOTS (20) -- the right default for
 * plunkInArranger's own call, whose output becomes a REAL, persisted
 * `Rifff` genuinely bound to Riffs.StemCID_1..8's own schema. Real bug,
 * live-reported 2026-09-16: the engine-preview sync call (syncPreviewToEngine,
 * DiscoverPanel.tsx) used to share that SAME default, even though its own
 * output is a throwaway, never-persisted preview project with no such
 * schema constraint -- a 9th+ Discover slot toggled into the preview mix
 * was silently dropped from the actual audio sent to the engine while
 * still showing as resolved/toggled-on in the UI ("i can only hear the
 * last stem if i solo it"). That call site now passes an explicit, much
 * higher `maxMembers` -- see its own call site for the reasoning.
 *
 * `barLengthOverride`, when given, replaces the normal max-of-included-
 * members computation entirely. Real bug, live-reported 2026-09-16:
 * "sometimes soloing or muting causes the discover loop to restart from
 * the beginning." Root cause: `members` here is always just the
 * CURRENTLY toggled-on (previewingSlotIds) slots, so the default
 * Math.max(...) barLength shrinks or grows every time a slot is
 * muted/soloed -- and that barLength is sent straight to the native
 * engine's `setLoopLengthBars` on every resulting `load-project` call,
 * which wraps/resets playback position when the loop length changes out
 * from under it. plunkInArranger's own call (a real, persisted
 * placement, where the clip's length SHOULD reflect exactly what's in
 * it) intentionally leaves this unset; syncPreviewToEngine passes a
 * stable override computed from every resolved slot regardless of
 * mute/solo state, so the loop length the engine sees never moves just
 * because a toggle changed which slots are currently included. */
export function assembleDiscoverRifff(
  name: string,
  members: DiscoverRifffMember[],
  bpm: number,
  maxMembers: number = MAX_RIFFF_STEM_SLOTS,
  barLengthOverride?: number
): DiscoverRifffAssembly | null {
  if (members.length === 0) return null

  const capped = members.slice(0, maxMembers)
  const groupId = crypto.randomUUID()
  const barLength = barLengthOverride ?? Math.max(...capped.map((m) => m.stem.barLength))

  const rifff: Rifff = {
    groupId,
    name,
    bpm,
    barLength,
    folderPath: '',
    stems: capped.map(({ stem }, i) => ({ ...stem, slot: i + 1 }))
  }

  // Each member's own gain, passed straight through -- NOT scaled by
  // sqrtGain(capped.length) or anything else. A brief 2026-09-16 revision
  // added that scaling (matching Browse's own auto-preview, which
  // compensates for combined loudness as more stems join a mix) to fix a
  // real "discover audio is louder than the browse preview" report --
  // but it meant the visible per-slot gain control (drag-on-waveform in
  // DiscoverSlotRow) no longer directly determined what you actually
  // heard: the SAME displayed gain produced different real loudness
  // depending on how many other slots happened to be toggled on, an
  // invisible second multiplier layered underneath the one real control.
  // Reverted same day, direct follow-up: "the volumes of the loaded
  // stems as they are played should be adjusted using that volume adjust
  // instead of a secret hidden one." What you see on the waveform is
  // what you hear, full stop -- the earlier loudness-matching goal was
  // real but secondary to that.
  const vol: Record<string, number> = {}
  const mute: Record<string, boolean> = {}
  capped.forEach(({ gain, disabled }, i) => {
    vol[stemKey(groupId, i + 1)] = gain
    if (disabled) mute[stemKey(groupId, i + 1)] = true
  })

  return { rifff, vol, mute }
}

/** A Discover row on its way to a project, with the window its clip leaves it heard in
 * (@shared/discoverRowClip's clipCarry, in loop bars). null or absent: the whole loop. */
export type DiscoverAddMember = DiscoverRifffMember & {
  window?: { inBars: number; outBars: number } | null
}

/** What add-to-shelf and add-to-timeline dispatch. */
export interface DiscoverAddAssembly {
  /** The rows heard over the whole loop as one rifff, first; then one rifff per window. */
  rifffs: Rifff[]
  vol: Record<string, number>
  mute: Record<string, boolean>
  /** By groupId, for the windowed rifffs only: Arrange's left crop and played length. */
  leftCrop: Record<string, number>
  playedBars: Record<string, number>
}

/** The rows of a Discover loop as rifffs for a project. Arrange's left crop and played length
 * are per RIFFF, so rows that are heard in different windows cannot share one: the rows with no
 * window stay one rifff, and each distinct window gets a rifff of its own, cropped to it. With no
 * window on any row this is assembleDiscoverRifff's one rifff, unchanged. Once there is a window,
 * every rifff is the loop long (the longest stem's length), wherever that stem went. */
export function assembleDiscoverAdd(
  name: string,
  members: DiscoverAddMember[],
  bpm: number,
  maxMembers: number = MAX_RIFFF_STEM_SLOTS
): DiscoverAddAssembly | null {
  const capped = members.slice(0, maxMembers)
  if (capped.length === 0) return null
  const out: DiscoverAddAssembly = { rifffs: [], vol: {}, mute: {}, leftCrop: {}, playedBars: {} }
  const take = (assembly: DiscoverRifffAssembly | null): Rifff | null => {
    if (!assembly) return null
    out.rifffs.push(assembly.rifff)
    Object.assign(out.vol, assembly.vol)
    Object.assign(out.mute, assembly.mute)
    return assembly.rifff
  }
  if (!capped.some((m) => m.window)) {
    take(assembleDiscoverRifff(name, capped, bpm, capped.length))
    return out
  }
  const loopBars = Math.max(...capped.map((m) => m.stem.barLength))
  const whole = capped.filter((m) => !m.window)
  take(assembleDiscoverRifff(name, whole, bpm, whole.length, loopBars))
  const windows = new Map<string, DiscoverAddMember[]>()
  for (const m of capped) {
    if (!m.window) continue
    const key = `${m.window.inBars}:${m.window.outBars}`
    windows.set(key, [...(windows.get(key) ?? []), m])
  }
  for (const group of windows.values()) {
    const rifff = take(assembleDiscoverRifff(name, group, bpm, group.length, loopBars))
    const window = group[0].window
    if (!rifff || !window) continue
    out.leftCrop[rifff.groupId] = window.inBars
    out.playedBars[rifff.groupId] = window.outBars
  }
  return out
}
