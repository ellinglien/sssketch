import type { AppState } from '../renderer/src/state/store'
import { SNAP_DIVS } from '../renderer/src/state/store'
import { loopLengthBars, resolvePlayedBars } from '../renderer/src/state/selectors'
import { stemKey } from './types'
import type { PluginStatesMap } from './pluginStates'
import { stateForSlot } from './pluginStates'
import {
  DEFAULT_REVERB,
  defaultFilterSettings,
  isStemToolkitNeutral,
  masterFilterForWire,
  neutralCutoff,
  normaliseAutomationCurve,
  type AutomationPoint,
  type FilterMode,
  type ProjectReverbSettings,
  type StemAutomation,
  type StemFilterSettings
} from './toolkit'
import { RISER_DEFAULT_Q, audibleRisers, type RiserClip } from './riser'
import { stemPansForRifff } from './radioPan'
import { pumpRoleForSoundType, type PumpRole } from './radioPump'
import { stretchRatioForStem } from './stretchRatio'
import type { ThrowTiming } from './radioThrows'
import {
  DUB_MAX_FEEDBACK,
  FAUST_DEFAULTS,
  glueThresholdDb,
  normalizeSoundSettings,
  saturationDrive,
  toneShelvesDb,
  type ReverbRoom,
  type SoundSettings
} from './radioSound'

export { stretchRatioForStem, STRETCH_RATIO_EPSILON } from './stretchRatio'

export interface EngineStem {
  stemKey: string
  resolvedPath: string
  durationSec: number
  barLength: number
  playedBars: number
  leftCropBars: number
  offsetSteps: number
  startBarOverride: number // -1 means "use the rifff's own startBar"
  volume: number
  muted: boolean
  muteRegions: { startBar: number; endBar: number }[]
  oneShot: boolean
  trimStartSec: number
  trimEndSec: number // -1 means "play to the stem's own natural durationSec"
  /** The built-in sound toolkit on this one clip, or ABSENT when the clip's
   * toolkit is neutral. Absence is load-bearing, not an optimisation: a
   * project where nobody has drawn anything sends exactly the JSON it sent
   * before the toolkit existed, which is what keeps its render bit-identical
   * (see buildStemToolkit below and the engine's own regression test). */
  toolkit?: EngineStemToolkit
  /** This row's place in the stereo field, -1..1 (native radio sound plan, Task 4): the radio's
   * per-row panning, by Web Audio's StereoPannerNode law (native-engine/Source/StemPan.h).
   * ABSENT when the row is centred or the project's panning is off, and that absence is
   * load-bearing, the same rule as `toolkit`: such a stem sends the JSON it sent before panning
   * existed. Twin of EngineStem::pan in native-engine/Source/EngineProject.h. */
  pan?: number
  /** This row's part in the drum-keyed pump (native radio sound plan, Task 9; DrumPump.h): the
   * key (a drums row: the pump listens to it) or pumped (ducked a little on each kick). ABSENT
   * for a row left alone (bass, and any row the rule gives 'none'), for every row of a project
   * with no sound settings, and for an audition's (`pumpRelease: false`) -- absence is
   * load-bearing, the same rule as `pan`. Sent while the pump is OFF too: the engine routes an
   * off project's roles only to release a duck still in progress (DrumPump.h), so a fresh
   * render of it -- every export -- is exactly the render without roles. Twin of
   * EngineStem::pumpRole in native-engine/Source/EngineProject.h. */
  pumpRole?: 'key' | 'pumped'
  /** Radio fold mode (@shared/radioFold; native-engine/Source/CycleTable.h): the Discover row
   * this stem plays for, so the cycle the renderer stages for that row (engineStageCycles) can
   * fold it. ABSENT for every stem but a folding radio's, and that absence is load-bearing, the
   * same rule as `pan`: such a stem sends the JSON it sent before. Twin of EngineStem::cycleRow
   * in native-engine/Source/EngineProject.h. */
  cycleRow?: string
}

/** The built-in sound toolkit on the wire, per placed stem clip. Twin of
 * EngineStem::EngineStemToolkit (native-engine/Source/EngineProject.h) -- the
 * hand-synced pair CLAUDE.md warns about: change one side and you change the
 * other and every test that builds either.
 *
 * Unlike the renderer-side types in src/shared/toolkit.ts, every curve here
 * is a concrete array (never absent) and every static value is concrete,
 * because the engine's parser reads fixed keys. */
export interface EngineStemAutomation {
  filterCutoff: AutomationPoint[]
  /** ALWAYS EMPTY, and kept on the wire only because the engine's parser
   * reads four fixed keys (EngineProject.cpp) and this side is its
   * hand-synced twin. Resonance stopped being drawable and became a per-clip
   * dial (see AUTOMATION_PARAMS in toolkit.ts); its value now travels as the
   * STATIC EngineStemToolkit.filterResonance below, which the engine already
   * applies whenever this curve is empty. Nothing native needed changing for
   * that -- an empty curve was always a supported case. */
  filterResonance: AutomationPoint[]
  reverbSend: AutomationPoint[]
  volume: AutomationPoint[]
  /** The dub throws' send into the echo (native radio sound plan, Task 10; DubDelay.h): a linear
   * gain 0..1 on the stem's post-pan signal, the web's per-row delaySend. WIRE-ONLY, never a lane
   * (AUTOMATION_PARAMS has no `dubSend`): the throw planners draw it (Discover's radio, Task 11;
   * the timeline's seeded plan, Task 12), passed in as BuildEngineProjectOptions.dubThrows.
   * ABSENT unless this stem throws -- absence is load-bearing, so every other toolkit sends the
   * JSON it sent before. Twin of EngineStemAutomation::dubSend in EngineProject.h. */
  dubSend?: AutomationPoint[]
}

export interface EngineStemToolkit {
  filterMode: FilterMode
  filterCutoff: number
  filterResonance: number
  reverbSend: number
  /** The static level the `volume` curve sits under. Always 1.0 -- see
   * buildStemToolkit, which folds the clip's real gain into the CURVE's own
   * values instead.
   *
   * Why: the engine treats a non-empty volume curve as the clip's whole
   * level and ignores EngineStem.volume entirely (PlaybackEngine.cpp's
   * `volumeAutomated`), a rule written when the curve was meant to REPLACE
   * the old per-clip volume envelope. The gain dial makes that split
   * explicit instead -- the dial is the level, the curve is the shape, and
   * they multiply -- so this side sends a curve that already has the dial
   * multiplied through it. Leaving this at 1.0 is load-bearing: when the
   * curve is EMPTY the engine applies EngineStem.volume itself and then
   * multiplies by evaluate(curve, toolkit.volume), so anything but 1.0 here
   * would apply the gain twice. */
  volume: number
  /** The ABSOLUTE arrangement bar that clip-relative bar 0 sits on -- i.e.
   * this clip's own left edge, including its left crop and its re-one offset,
   * exactly as selectors.ts's clipGeometryFromFields draws it. Every point in
   * `automation` is measured from here, so the engine never needs to know how
   * a clip's on-screen extent is derived and the drawn lane can never
   * disagree with what is heard. See clipOriginBar below. */
  originBar: number
  automation: EngineStemAutomation
}

export interface EngineRifff {
  groupId: string
  channelId: string
  startBar: number
  barLength: number
  stems: EngineStem[]
}

/** One placed noise riser on the wire. Twin of EngineRiser
 * (native-engine/Source/EngineProject.h) -- the hand-synced pair CLAUDE.md
 * warns about: change one side and you change the other and every test that
 * builds either.
 *
 * Field-for-field identical to RiserClip (src/shared/riser.ts) rather than a
 * renamed projection of it, deliberately: a riser is already exactly the set
 * of numbers the engine's generator needs, so there is nothing to derive on
 * the way out and therefore nothing that can silently disagree. The one thing
 * that DOES happen here is normalisation (normaliseRiser), because this is the
 * last point before a hand-editable `.sssketchproj`'s numbers reach a
 * per-sample loop on a real-time callback.
 *
 * Two RiserClip fields are deliberately NOT here: `name` (a row label, which
 * the engine has no use for) and `muted` (expressed as absence -- see
 * buildEngineRisers). */
export interface EngineRiser {
  id: string
  channelId: string
  startBar: number
  lengthBars: number
  startCutoffValue: number
  endCutoffValue: number
  level: number
  /** CLIP-RELATIVE bars, values being normalised cutoffs. Empty means "the
   * plain startCutoffValue -> endCutoffValue ramp" -- the engine's
   * riserCutoffAt owns that rule, exactly as @shared/riser's own does. Note
   * that unlike a stem's automation, there is no originBar here: a riser has
   * no crop and no re-one offset, so its left edge IS startBar and the engine
   * subtracts that directly. */
  curve: AutomationPoint[]
  /** The riser's character (native radio sound plan, Task 6), each present only when it differs
   * from today's riser (absence is load-bearing: a riser without them is today's, to the bit).
   * Only radio's transition risers carry them; see RiserClip. The engine clamps q to 1..6 and
   * send to 0..1, and reads anything but 'pink' / 'mono' as white / wide. */
  q?: number
  colour?: 'pink'
  stereo?: 'mono'
  send?: number
}

/* NOTE, 2026-09-22: this interface used to carry fadeInBars/fadeOutBars,
 * the per-rifff edge fades the old envelope drag wrote. A clip's fades are
 * part of its own automation lane's `volume` curve now (applyEdgeFade in
 * src/shared/automationEdit.ts), so nothing produces those numbers any
 * more and they are gone from the wire. EngineRifff's twin in the engine
 * (native-engine/Source/EngineProject.h) still DECLARES them and still
 * parses them with a default of 0.0, which is exactly what an absent key
 * gives it -- so this is a compatible removal that needs no engine rebuild.
 * They can't simply be deleted over there: buildFadePoints is also what
 * applies the always-on ~3ms anti-click micro-fade at every clip edge (see
 * FadeGain.h), so removing the engine's fade path is a separate, careful
 * piece of work. */

export interface EngineProject {
  bpm: number
  snapDiv: number
  /** The whole arrangement's own loop length, in bars — lets the native
   * transport wrap `positionBars` back to 0 itself, sample-accurately and
   * in-thread, instead of relying on the renderer to notice (via the ~30Hz
   * position-update poll) and round-trip a correcting `set-position` over
   * IPC. That round trip let playback run up to one poll tick past the true
   * loop boundary before jumping back — a jump with no anti-click treatment
   * at all, since it isn't any individual clip's own start/end (see
   * FadeGain.cpp) and isn't a single stem's own tiling repeat (see
   * LoopSewing.cpp) either. See LoopBoundaryFade.h for the declick fade
   * applied right at this wrap point. */
  loopLengthBars: number
  /** The loop shrunk under the playhead keeps its place in the beat (bar 6 of 8 becomes bar 2 of
   * 4) instead of snapping to the top. Discover's previews set it; absent is the snap. */
  loopShrinkKeepsPhase?: true
  rifffs: EngineRifff[]
  /** Every placed riser, earliest first. Always sent (as an empty array when
   * there are none), the same way channelChains and reverb already are -- the
   * engine's neutral fast path keys off the array being EMPTY, not off the
   * key being absent, so there is nothing for an omitted key to buy. See
   * buildEngineRisers. */
  risers: EngineRiser[]
  /** pluginId "" (empty string) for an empty slot, matching the native
   * engine's own wire-format convention -- state.masterChain uses `null` on
   * the renderer side since that's this codebase's existing convention for
   * "unset" everywhere else (e.g. Rifff.startBar). path is only meaningful
   * when pluginId is non-empty -- the native engine has no access to
   * pluginCatalog.json itself (a main-process/renderer concept), so the
   * renderer resolves a scanned catalog id to its real file path here and
   * sends both. */
  masterChain: [
    EngineMasterChainSlot,
    EngineMasterChainSlot,
    EngineMasterChainSlot,
    EngineMasterChainSlot
  ]
  /** One entry per channel with at least one plugin loaded -- a channelId
   * absent from this array has no channel chain (pure passthrough), same
   * convention as channelPlugins itself on the renderer side. See
   * docs/superpowers/specs/2026-08-01-channel-plugin-inserts-design.md. */
  channelChains: EngineChannelChain[]
  /** The shared reverb's own settings. Always sent (it is three numbers, and
   * the engine defaults them anyway) -- only ever audible once some clip has
   * a non-zero send. Deliberately still project-level after the per-clip
   * rescope (spec section 2b): one room everything sends into. */
  reverb: ProjectReverbSettings
  /** ONE filter over the whole summed mix -- the master strip's swept filter
   * (docs/superpowers/specs/2026-09-28-performance-mode-design.md §4A.3),
   * and deliberately NOT N identical per-clip `filterCutoff` curves, which
   * that section rules out at length.
   *
   * OMITTED entirely when the filter is parked at its own mode's neutral
   * end, and that absence is load-bearing rather than an optimisation: it is
   * the same rule `toolkit` follows, and it is what makes a master strip
   * nobody has touched leave the mix bit-identical, sample for sample (there
   * is an engine-side test asserting exactly that). See masterFilterForWire.
   *
   * Values are normalised [0,1] like everything else here; the map onto Hz
   * and Q is the engine's, and is the SAME map the per-clip filter uses, so
   * a dial position means one frequency rather than two. Twin of
   * EngineProject::MasterFilterSettings in native-engine/Source/
   * EngineProject.h -- hand-synced, per this file's own header. */
  masterFilter?: StemFilterSettings
  /** The radio sound's project-level stages, resolved (see EngineSound). OMITTED when they would
   * change nothing, which is what keeps such a project's render bit-identical to today's. */
  sound?: EngineSound
}

/** The project's sound settings on the wire, RESOLVED to the engine's parameters (the amounts
 * and their UI scale never leave the renderer; radioSound.ts's maps do the resolving). Twin of
 * SoundSettings in native-engine/Source/SoundSettings.h -- the hand-synced pair CLAUDE.md warns
 * about.
 *
 * EVERY STAGE IS OPTIONAL, and an absent stage is off: that absence is load-bearing, the same rule
 * as `toolkit` and `masterFilter`. The whole block is omitted when it would say nothing but
 * "zita, at today's return" (buildEngineSound), so a project with every stage off sends the
 * exact JSON a project from before the radio sound sent. Panning, throws and riser variety ride
 * on the stems and risers (their own tasks), not here: panning is EngineStem.pan. */
export interface EngineSound {
  /** The headroom trim and the true-peak limiter (`sound.mastering.on`). */
  mastering?: { headroomDb: number; ceilingDb: number }
  /** Faust glue; only with mastering. */
  glue?: { thresholdDb: number; ratio: number; kneeDb: number }
  /** HP 25 Hz, width and the two shelves (toneShelvesDb); only with mastering. */
  tone?: { lowShelfDb: number; highShelfDb: number }
  /** Faust saturate's drive (saturationDrive); only with mastering. */
  saturation?: { drive: number }
  /** Which room the reverb bus runs. Always present in the block. */
  room: ReverbRoom
  /** The return's gain RELATIVE to the room's own trim at today's level: 2 x amount, so
   * absent (1) at the default amount 0.5. */
  reverbReturn?: number
  /** The drum-keyed pump's depth. */
  pump?: { depthDb: number }
  /** The dub echo the throws open into (Task 10): the echo time in beats (0.75 a dotted eighth,
   * 1 a quarter; the web's ThrowTiming) and its feedback, as the current throw sets them. Only
   * with throws on and a plan given (BuildEngineProjectOptions.dubThrows). The engine takes a
   * change at the next throw's start, never under a ringing tail with no throw. */
  dub?: { delayBeats: 0.75 | 1; feedback: number }
}

/** The echo's settings on the wire, for a throw's timing and feedback (the feedback clamped to
 * the web's DUB_MAX_FEEDBACK). */
export function engineDubFor(echo: {
  timing: ThrowTiming
  feedback: number
}): NonNullable<EngineSound['dub']> {
  const feedback = Number.isFinite(echo.feedback)
    ? Math.min(DUB_MAX_FEEDBACK, Math.max(0, echo.feedback))
    : 0
  return { delayBeats: echo.timing === 'quarter' ? 1 : 0.75, feedback }
}

/** The project's sound settings to the wire, or undefined when the block would carry nothing
 * but today's behaviour (zita at today's return, every stage off) -- see EngineSound. A missing
 * `sound` (the pre-project startup state, a throwaway preview that copied none) is undefined
 * too. Normalises first: a hand-edited project's junk never reaches the engine. */
export function buildEngineSound(
  sound: SoundSettings | undefined,
  /** The current throw's echo (BuildEngineProjectOptions.dubThrows), sent only while throws are on. */
  echo?: { timing: ThrowTiming; feedback: number }
): EngineSound | undefined {
  if (sound === undefined) return undefined
  const s = normalizeSoundSettings(sound)
  const wire: EngineSound = { room: s.reverb.room }
  if (s.mastering.on) {
    wire.mastering = { headroomDb: s.mastering.headroomDb, ceilingDb: s.mastering.ceilingDb }
    if (s.glue.on) {
      wire.glue = {
        thresholdDb: glueThresholdDb(s.glue.amount),
        ratio: FAUST_DEFAULTS.glue.ratio,
        kneeDb: FAUST_DEFAULTS.glue.kneeDb
      }
    }
    if (s.tone.on) {
      const { lowDb, highDb } = toneShelvesDb(s.tone.amount)
      wire.tone = { lowShelfDb: lowDb, highShelfDb: highDb }
    }
    if (s.saturation.on) wire.saturation = { drive: saturationDrive(s.saturation.amount) }
  }
  // reverbReturnGain(amount, room) / reverbReturnGain(0.5, room): the room's trim cancels
  const reverbReturn = 2 * s.reverb.amount
  if (reverbReturn !== 1) wire.reverbReturn = reverbReturn
  if (s.pump.on) wire.pump = { depthDb: s.pump.depthDb }
  if (echo && s.throws.on && s.throws.level > 0) wire.dub = engineDubFor(echo)
  return engineSoundSaysNothing(wire) ? undefined : wire
}

/** A `sound` block that carries nothing but today's behaviour: zita at today's return, every
 * stage off -- which buildEngineSound leaves off the wire. Shared with withoutDubThrows, so the
 * two cannot disagree on it. */
export function engineSoundSaysNothing(wire: EngineSound): boolean {
  return wire.room === 'zita' && Object.keys(wire).length === 1
}

export interface EngineMasterChainSlot {
  pluginId: string
  path: string
  stateBase64: string
}

export interface EngineChannelChain {
  channelId: string
  slots: [EngineMasterChainSlot, EngineMasterChainSlot]
}

/**
 * The ABSOLUTE arrangement bar a clip's own left edge sits on -- the origin
 * every clip-relative automation point is measured from.
 *
 * Deliberately the same three terms clipGeometryFromFields uses to place the
 * clip on screen (`(startBar + leftCropBars) * ppb + offsetSteps * ppb /
 * snapDiv`), divided back out of pixels: the lane IS the clip's waveform
 * rect, so "bar 0 of the curve" and "the left edge of the drawn clip" have to
 * be the same place or the line would not line up with what is heard. Kept
 * here rather than in the engine so the geometry formula exists once, on the
 * side that already owns it.
 */
export function clipOriginBar(fields: {
  startBar: number
  leftCropBars: number
  offsetSteps: number
  snapDiv: number
}): number {
  const { startBar, leftCropBars, offsetSteps, snapDiv } = fields
  const offsetBars = snapDiv > 0 ? offsetSteps / snapDiv : 0
  return startBar + leftCropBars + offsetBars
}

/**
 * Projects one clip's half of the toolkit down to the wire, or undefined when
 * the clip's toolkit does nothing.
 *
 * That `undefined` is the load-bearing part, not an optimisation: a stem with
 * no toolkit key on the wire is what makes the engine take its pre-toolkit
 * render path, which is what makes an old project sound bit-identical to how
 * it sounded before this feature existed (there is an engine-side test
 * asserting exactly that, sample for sample). isStemToolkitNeutral owns the
 * rule and is mirrored by stemToolkitIsNeutral() in PlaybackEngine.cpp.
 */
/**
 * Multiplies a drawn curve through by the clip's own static gain, so what
 * reaches the engine is "the dial times the shape" -- see
 * EngineStemToolkit.volume for why that has to happen HERE rather than on
 * the engine side. Values stay in [0,1] because both factors are (state.vol
 * is clamped into [0,1] by SET_VOLUME/SET_GROUP_VOLUME, curve values by
 * normaliseAutomationCurve), so nothing can be clipped by the clamp on the
 * other side of the wire.
 */
function scaleCurveByGain(points: AutomationPoint[], gain: number): AutomationPoint[] {
  if (points.length === 0) return points
  const safeGain = Number.isFinite(gain) ? Math.min(1, Math.max(0, gain)) : 1
  if (safeGain === 1) return points
  return points.map((point) => ({ bar: point.bar, value: point.value * safeGain }))
}

export function buildStemToolkit(
  filter: StemFilterSettings | undefined,
  reverbSend: number | undefined,
  automation: StemAutomation | undefined,
  originBar: number,
  /** This clip's static gain -- state.vol (or its in-progress drag
   * preview), the number the row's gain dial writes. Folded into the volume
   * curve rather than sent alongside it; see EngineStemToolkit.volume. */
  gain = 1
): EngineStemToolkit | undefined {
  if (isStemToolkitNeutral(filter, reverbSend, automation)) return undefined
  const mode = filter?.mode ?? 'lowpass'
  // Written out field by field rather than mapped over AUTOMATION_PARAMS:
  // the engine's parser reads these four fixed keys, so the wire type is
  // deliberately a closed shape, and spelling it out is what makes adding a
  // fifth parameter a compile error here rather than a silently missing key
  // at runtime.
  const curves: EngineStemAutomation = {
    filterCutoff: normaliseAutomationCurve(automation?.filterCutoff ?? []),
    // Never populated -- see EngineStemAutomation.filterResonance.
    filterResonance: [],
    reverbSend: normaliseAutomationCurve(automation?.reverbSend ?? []),
    volume: scaleCurveByGain(normaliseAutomationCurve(automation?.volume ?? []), gain)
  }
  return {
    filterMode: mode,
    // Falls back to THIS mode's own neutral end, not to a fixed 1 -- a clip
    // that only has a send set must not accidentally arrive with a highpass
    // parked at 20kHz (i.e. silence).
    filterCutoff: filter?.cutoff ?? neutralCutoff(mode),
    filterResonance: filter?.resonance ?? defaultFilterSettings(mode).resonance,
    reverbSend: reverbSend ?? 0,
    volume: 1, // see EngineStemToolkit.volume
    originBar,
    automation: curves
  }
}

/**
 * Projects the placed risers down to the wire, earliest first.
 *
 * A MUTED riser is simply not here. That absence is load-bearing, and it is
 * the whole reason muting a riser needs no native-engine change: a riser has
 * no stems, so there is no EngineStem.muted to set, and EngineRiser
 * deliberately has no `muted` field of its own (it is the hand-synced twin
 * of EngineRiser in native-engine/Source/EngineProject.h -- see CLAUDE.md --
 * and adding a field would mean a C++ change and a rebuild for something
 * "send one fewer array entry" already expresses). Same shape as a cleared
 * toolkit dropping its `toolkit` key (isStemToolkitNeutral): the engine's own
 * neutral path is already the one that runs when nothing is there.
 *
 * Ordering, normalisation and the mute rule all live in audibleRisers
 * (@shared/riser), so the wire and both DAW exports cannot disagree about
 * which risers exist -- see its own doc comment for why the order matters.
 */
export function buildEngineRisers(risers: Record<string, RiserClip>): EngineRiser[] {
  return audibleRisers(risers).map((riser) => ({
    id: riser.id,
    channelId: riser.channelId,
    startBar: riser.startBar,
    lengthBars: riser.lengthBars,
    startCutoffValue: riser.startCutoffValue,
    endCutoffValue: riser.endCutoffValue,
    level: riser.level,
    curve: riser.curve,
    ...(riser.q !== undefined && riser.q !== RISER_DEFAULT_Q ? { q: riser.q } : {}),
    ...(riser.colour === 'pink' ? { colour: 'pink' as const } : {}),
    ...(riser.stereo === 'mono' ? { stereo: 'mono' as const } : {}),
    ...(riser.send !== undefined && riser.send > 0 ? { send: riser.send } : {})
  }))
}

/** Minimal shape buildEngineProject needs from the plugin catalog -- callers
 * pass the real PluginCatalog (src/main/pluginCatalog.ts), this just avoids
 * a cross-layer import for a type this function barely touches. */
export interface PluginCatalogForEngineProject {
  plugins: { id: string; path: string }[]
}

export interface StretchedStem {
  path: string
  /** The ACTUAL real-world duration of the audio at `path`, in seconds — not
   * the original source stem's duration. When a stretch was applied, this
   * must be the resolved (stretched) file's own measured duration, not the
   * pre-stretch source's, or the native engine's per-bar timing math
   * (durationSec / barLength) silently desyncs from the project's own tempo
   * and produces trailing silence or overlap at the end of the loop. */
  durationSec: number
}

export type StretchResolver = (path: string, ratio: number) => Promise<StretchedStem>

/** The width the project's per-row panning runs at, or undefined when it is off (or the state has
 * no sound settings, which is today's sound). */
function panningWidth(state: Pick<AppState, 'sound'>): number | undefined {
  if (state.sound === undefined) return undefined
  const { panning } = normalizeSoundSettings(state.sound)
  return panning.on ? panning.width : undefined
}

/** The timeline's row pans, by stem key, for every NON-CENTRED stem of every placed rifff
 * (native radio sound plan, Task 4): stemPansForRifff per rifff, by slot and SoundType --
 * drums and bass centred, the rest alternating +width, -width in slot order, muted stems
 * included so a mute never moves a row. Empty while the project's panning is off.
 *
 * The one rule buildEngineProject sends and the DAW exports follow (exportToolkitAudio bakes a
 * panned clip; the automation mode writes it as the track's pan), so they cannot disagree. */
export function timelineStemPans(state: Pick<AppState, 'rifffs' | 'sound'>): Map<string, number> {
  const pans = new Map<string, number>()
  const width = panningWidth(state)
  if (width === undefined) return pans
  for (const rifff of Object.values(state.rifffs)) {
    if (rifff.startBar === undefined) continue // only what is placed sounds
    for (const [slot, pan] of stemPansForRifff(rifff.stems, width)) {
      // `pan !== 0` is false for -0 too (a width of 0 alternates 0 and -0).
      if (pan !== 0 && Number.isFinite(pan)) pans.set(stemKey(rifff.groupId, slot), pan)
    }
  }
  return pans
}

/** Whether the project's drum-keyed pump is on (false with no sound settings: today's sound). */
function pumpOn(state: Pick<AppState, 'sound'>): boolean {
  return state.sound !== undefined && normalizeSoundSettings(state.sound).pump.on
}

/** Whether the stems carry their pump roles: always while the pump is on; while it is off too
 * (unless the caller says `pumpRelease: false`), so that a pump switched off mid-duck releases
 * through pump.dsp's own 200 ms release in the engine instead of stepping (the engine only
 * routes an off project's roles while it is still ducking from the project before -- never in a
 * fresh render). Never with no sound settings, nor with every stage off (today's wire). */
function pumpRolesSent(
  state: Pick<AppState, 'sound'>,
  options: BuildEngineProjectOptions
): boolean {
  if (state.sound === undefined) return false
  if (pumpOn(state)) return true
  // Off: for the release -- but not when every stage is off, where the project sends no `sound`
  // block and its wire stays byte-identical to a pre-plan project's (Task 2's rule). Switching
  // the pump off as the last stage on therefore still steps out of a duck in progress.
  return (
    options.pumpRelease !== false &&
    buildEngineSound(normalizeSoundSettings(state.sound)) !== undefined
  )
}

/** The timeline's pump roles, by stem key, for every stem of every placed rifff that keys the
 * pump or is pumped (native radio sound plan, Task 9): pumpRoleForSoundType by the stem's
 * SoundType -- drums key it, bass is left alone, the rest are pumped. Muted stems are included
 * (a muted key keys nothing in the engine; a mute should not reroute a row). The key is
 * project-wide: a drums stem on any channel ducks the pumped stems on every channel. The roles
 * whether the pump is on or off (buildEngineProject sends them off too, for the engine's
 * release); empty only with no sound settings. */
export function timelineStemPumpRoles(
  state: Pick<AppState, 'rifffs' | 'sound'>
): Map<string, 'key' | 'pumped'> {
  const roles = new Map<string, 'key' | 'pumped'>()
  if (state.sound === undefined) return roles
  for (const rifff of Object.values(state.rifffs)) {
    if (rifff.startBar === undefined) continue // only what is placed sounds
    for (const stem of rifff.stems) {
      const role = pumpRoleForSoundType(stem.type)
      if (role !== 'none') roles.set(stemKey(rifff.groupId, stem.slot), role)
    }
  }
  return roles
}

/** One stem's own clip, in bars relative to its rifff's start: tiles are laid from `offsetBars`
 * (the engine wraps it into [0, the stem's length)) and heard inside [leftCropBars, playedBars)
 * relative to it. `playedBars` must not be negative (the engine reads that as unset).
 * `muteRegion` is silence on top, for a window the three cannot say. */
export interface EngineStemClip {
  offsetBars: number
  leftCropBars: number
  playedBars: number
  muteRegion?: { startBar: number; endBar: number }
}

/** What a caller can tell buildEngineProject beyond the state itself. */
export interface BuildEngineProjectOptions {
  /** Discover's row pans by stem key (discoverStemPans in @shared/radioPan), which REPLACE the
   * timeline's rule (stemPansForRifff, by SoundType) for every stem: a key not in the map is
   * centred. Discover's rows are slots with kinds, not stems with a SoundType, and a row keeps
   * its pan through a swap or a mute. Only applied while the state's panning is on. */
  stemPans?: ReadonlyMap<string, number>
  /** Discover's pump roles by stem key (discoverStemPumpRoles in @shared/radioPump, by each
   * row's slot kinds), which REPLACE the timeline's rule (by SoundType) for every stem: a key not
   * in the map, or mapped to 'none', has no part. Sent whenever roles are (pumpRelease). */
  stemPumpRoles?: ReadonlyMap<string, PumpRole>
  /** false: while the project's pump is off, send no pump roles at all, so the engine cannot
   * release a duck into this project -- for auditions (Tidy Up, Auto Arrange, the library),
   * which load into the live engine and must never be pumped. Default true: an off project
   * still carries its roles, so switching the pump off mid-duck glides out (the web's
   * setPump(0)) rather than stepping. Ignored while the pump is on. */
  pumpRelease?: boolean
  /** Radio fold mode: the Discover row (slot id) each stem plays for, by stem key, while the
   * mode is on (DiscoverPanel's syncPreviewToEngine). Each named stem carries it as
   * EngineStem.cycleRow; nothing else changes. */
  stemCycleRows?: ReadonlyMap<string, string>
  /** Discover's row clips (@shared/discoverRowClip's clipEngineFields), by stem key: each REPLACES
   * its rifff's own offset, left crop and played length for that one stem. A stem not in the map
   * is built exactly as without the option. The stem's toolkit origin is NOT moved: Discover's
   * curves are anchored at the loop top, whatever the row's clip. */
  stemClips?: ReadonlyMap<string, EngineStemClip>
  /** Dub throws planned for this project (native radio sound plan, Tasks 11/12; the engine half
   * is Task 10): the echo the current throw opens into, and each throwing stem's send curve by
   * stem key -- clip-relative bars (the lanes' convention: bar 0 is the clip's left edge), values
   * 0..1 at full level. buildEngineProject multiplies the curves by the project's throw level
   * (`sound.throws.level`, the web's Engine.setEcho) and sends them as the stems'
   * `toolkit.automation.dubSend`, with `sound.dub`, only while throws are on and the level is
   * above 0, and `sound.dub` only when some curve is sent (one that is 0 throughout is not);
   * otherwise neither is sent. */
  dubThrows?: {
    echo: { timing: ThrowTiming; feedback: number }
    sends: ReadonlyMap<string, readonly AutomationPoint[]>
  }
}

/** The dub send curves to put on the wire, by stem key: the plan's, scaled by the throw level,
 * when throws are on and the level is above 0; none otherwise. A curve that is empty, or 0
 * throughout, is left out. */
function dubSendsSent(
  state: AppState,
  options: BuildEngineProjectOptions
): ReadonlyMap<string, AutomationPoint[]> | undefined {
  if (!options.dubThrows || !state.sound) return undefined
  const s = normalizeSoundSettings(state.sound)
  if (!s.throws.on || !(s.throws.level > 0)) return undefined
  const out = new Map<string, AutomationPoint[]>()
  for (const [key, curve] of options.dubThrows.sends) {
    const points = scaleCurveByGain(normaliseAutomationCurve([...curve]), s.throws.level)
    if (points.some((p) => p.value > 0)) out.set(key, points)
  }
  return out
}

/** Whether a toolkit, its dub send aside, is dubOnlyToolkit: one built only to carry a throw.
 * Shared with withoutDubThrows, so taking a throw off cannot drift from putting it on. (An own
 * toolkit is never this: buildStemToolkit drops a neutral one.) */
export function isDubOnlyToolkit(toolkit: EngineStemToolkit): boolean {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { dubSend, ...automation } = toolkit.automation
  return (
    JSON.stringify({ ...toolkit, automation }) === JSON.stringify(dubOnlyToolkit(toolkit.originBar))
  )
}

/** A toolkit that does nothing but carry a dub send (the engine keeps such a stem off the
 * toolkit path: stemToolkitIsNeutral ignores dubSend), for a throwing stem with no toolkit of
 * its own. */
function dubOnlyToolkit(originBar: number): EngineStemToolkit {
  return {
    filterMode: 'lowpass',
    filterCutoff: neutralCutoff('lowpass'),
    filterResonance: defaultFilterSettings('lowpass').resonance,
    reverbSend: 0,
    volume: 1,
    originBar,
    automation: { filterCutoff: [], filterResonance: [], reverbSend: [], volume: [] }
  }
}

// Real perf bug, found live 2026-09-15 via a direct report ("it's all very
// sluggish, the interface takes a while for buttons to register") traced
// to a real 409-placed-stem project: buildEngineProject used to resolve
// every stem's own stretch SEQUENTIALLY, one `await resolveStretched(...)`
// at a time -- meaning this whole function's wall-clock cost scaled
// linearly with placed-stem count, and re-ran on EVERY tracked state field
// change (StoreContext.tsx's own engine-sync effect -- bpm, vol, mute,
// vol, playedBars, leftCrop, ...), not just an actual tempo change.
// Even a cache HIT still round-trips through IPC and re-reads the whole
// resolved file from disk just to measure its duration (rubberband.ts's
// own renderStretched) -- 409 sequential round trips for that alone is a
// real, measured multi-second cost on every single edit. A bounded worker
// pool lets many stems' own resolveStretched calls run concurrently
// instead of queued one after another -- capped (not unbounded
// Promise.all) so a genuinely large project doesn't spawn hundreds of
// rubberband subprocesses at once and thrash CPU/disk contention instead
// of actually finishing faster.
const STRETCH_RESOLUTION_CONCURRENCY = 8

/** Runs `fn` over every item in `items`, at most `limit` calls in flight at
 * once, preserving each result at its own input index regardless of which
 * worker actually processed it (a fixed-size pool of `limit` workers, each
 * pulling the next unclaimed index until none remain) -- see
 * STRETCH_RESOLUTION_CONCURRENCY's own doc comment for why buildEngineProject
 * needs this rather than a plain sequential loop or an unbounded
 * Promise.all. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let nextIndex = 0
  async function worker(): Promise<void> {
    for (;;) {
      const i = nextIndex
      nextIndex += 1
      if (i >= items.length) return
      results[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

/**
 * Projects AppState down to exactly what the native engine needs to schedule
 * and mix playback — resolving stretch (via the caller-supplied resolver, the
 * same IPC round-trip src/main/resolveStretchedForExport.ts and
 * src/renderer/src/audio/resolveStretchedForPlayback.ts already use) ahead of
 * time, so the engine itself never needs to know about stretch ratios at all.
 * EngineStem.startBarOverride stays -1 unconditionally now — it used to
 * carry an unlinked stem's own diverged start position, but a stem can no
 * longer diverge from its rifff (see store.ts's UNGROUP: it becomes a fully
 * independent rifff instead, with its own ordinary startBar). Left in the
 * wire format rather than removed, since the native engine's own parsing
 * doesn't need to change either way and -1 is already its "no override"
 * case.
 */
export async function buildEngineProject(
  state: AppState,
  resolveStretched: StretchResolver,
  pluginCatalog: PluginCatalogForEngineProject,
  pluginStates: PluginStatesMap = {},
  options: BuildEngineProjectOptions = {}
): Promise<EngineProject> {
  const placed = Object.values(state.rifffs).filter((r) => r.startBar !== undefined)
  // Per-row panning (native radio sound plan, Task 4): Discover's map or the timeline's rule
  // while the project's panning is on; undefined when it is off or the state has no sound
  // settings -- then no stem gets a `pan`, and the wire is what it was before panning existed.
  const pans =
    panningWidth(state) === undefined ? undefined : (options.stemPans ?? timelineStemPans(state))
  // The drum-keyed pump's roles (Task 9): Discover's map or the timeline's rule, while the pump
  // is on and, for the engine's release, while it is off (pumpRolesSent); undefined with no
  // sound settings or `pumpRelease: false` on an off pump -- then no stem gets a `pumpRole`.
  const pumpRoles: ReadonlyMap<string, PumpRole> | undefined = pumpRolesSent(state, options)
    ? (options.stemPumpRoles ?? timelineStemPumpRoles(state))
    : undefined
  // Dub throws (Task 10): the planned send curves, scaled by the throw level, while throws are on.
  const dubSends = dubSendsSent(state, options)

  // Per-stem stretch ratio, computed once and reused by BOTH the gathering
  // pass below and the assembly pass further down -- pure/cheap (no I/O),
  // so recomputing would be harmless, but sharing it keeps the two passes
  // from ever silently disagreeing on what ratio a given stem resolved
  // against.
  function stretchRatioFor(
    rifff: (typeof placed)[number],
    stem: (typeof rifff.stems)[number]
  ): number {
    // Per-stem, not state.bpm / rifff.bpm once for the whole rifff — a
    // rifff's own declared bpm is what MOST of its stems were recorded
    // at, but not always: LORE riffs can (and, in the wild, do) mix in a
    // stem that was originally captured at a different native tempo,
    // still perfectly loop-locked to the riff (same bar count, sample-
    // accurate), just at a different real-world seconds-per-bar. Deriving
    // the ratio from THIS stem's own measured durationSec/barLength
    // (rather than trusting rifff.bpm to apply uniformly) is exactly
    // "measured, not assumed" — same principle as durationSec itself
    // elsewhere in this file — and produces the identical ratio as the
    // old formula whenever a stem DOES share the riff's own tempo, so
    // this is a strict correctness fix, not a behavior change for the
    // common case. Real bug this fixes: specific stems in a riff audibly
    // playing at the wrong speed relative to the others, because they'd
    // been recorded at a different native tempo than the riff's own
    // declared bpm and were being stretched by the wrong ratio.
    const stretchOn = state.stretch[rifff.groupId] ?? true
    // A one-shot's own durationSec/barLength are cosmetic (see Stem's own
    // doc comment) -- computing a ratio from them here would be
    // meaningless and would wrongly trigger a real tempo-stretch resolve
    // call for every one-shot. Always ratio 1 (native path, no resolve)
    // regardless of stretchOn/project bpm.
    return stem.oneShot || !stretchOn
      ? 1
      : stretchRatioForStem(stem.durationSec, stem.barLength, state.bpm)
  }

  // Pass 1 (synchronous, no I/O): gather every stem that actually needs a
  // stretch resolved, across the WHOLE project -- not per-rifff -- so the
  // concurrency-limited resolution below (mapWithConcurrency) can keep
  // STRETCH_RESOLUTION_CONCURRENCY calls in flight across DIFFERENT
  // rifffs at once, not just within one.
  const tasks: { key: string; path: string; ratio: number }[] = []
  for (const rifff of placed) {
    for (const stem of rifff.stems) {
      const ratio = stretchRatioFor(rifff, stem)
      if (Math.abs(ratio - 1) >= 0.001) {
        tasks.push({ key: stemKey(rifff.groupId, stem.slot), path: stem.path, ratio })
      }
    }
  }

  // Pass 2: resolve every gathered task concurrently (bounded, see
  // STRETCH_RESOLUTION_CONCURRENCY's own doc comment), catching each
  // failure independently so one bad render still only falls back to
  // native-tempo playback for that ONE stem, exactly as the old sequential
  // version did -- never fails the whole build.
  const resolvedResults = await mapWithConcurrency(
    tasks,
    STRETCH_RESOLUTION_CONCURRENCY,
    async (task) => {
      try {
        return await resolveStretched(task.path, task.ratio)
      } catch (err) {
        // Missing rubberband or a bad render shouldn't fail the whole export
        // or playback session — fall back to native-tempo playback for just
        // this stem.
        console.error(
          `buildEngineProject: rubberband render failed for "${task.path}" at ratio ${task.ratio}, falling back to native tempo`,
          err
        )
        return null
      }
    }
  )
  const resolvedByKey = new Map<string, StretchedStem>()
  tasks.forEach((task, i) => {
    const result = resolvedResults[i]
    if (result) resolvedByKey.set(task.key, result)
  })

  // Pass 3 (synchronous, no I/O): assemble the final rifffs/stems in the
  // SAME order as the original single-pass loop, now just looking up each
  // stem's already-resolved stretch result instead of awaiting it inline.
  const rifffs: EngineRifff[] = []
  for (const rifff of placed) {
    const stems: EngineStem[] = []
    for (const stem of rifff.stems) {
      const key = stemKey(rifff.groupId, stem.slot)
      const pan = pans?.get(key) ?? 0
      const pumpRole = pumpRoles?.get(key) ?? 'none'
      const cycleRow = options.stemCycleRows?.get(key)
      const clip = options.stemClips?.get(key)
      const resolved: StretchedStem = resolvedByKey.get(key) ?? {
        path: stem.path,
        durationSec: stem.durationSec
      }
      const offsetSteps = state.off[rifff.groupId] ?? 0
      const leftCropBars = state.leftCrop[rifff.groupId] ?? 0
      // Same drag-preview-over-committed preference as EngineStem.volume
      // below, and the same number -- the clip's gain has to reach the
      // engine exactly once, either as EngineStem.volume (no curve) or
      // multiplied through the curve (see buildStemToolkit).
      const gain = state.dragVol[key] ?? state.vol[key] ?? 1
      // Built per stem, not per rifff: the toolkit is per CLIP now (spec
      // section 2b), and two stems of the same rifff can carry entirely
      // different curves. The origin they share is the rifff's own left edge,
      // which is exactly what the lane is drawn over.
      const originBar = clipOriginBar({
        startBar: rifff.startBar ?? 0,
        leftCropBars,
        offsetSteps,
        snapDiv: SNAP_DIVS[state.snapIdx]
      })
      const ownToolkit = buildStemToolkit(
        state.stemFilters?.[key],
        state.stemSends?.[key],
        state.stemAutomation?.[key],
        originBar,
        gain
      )
      // A throwing stem's dub send rides in its toolkit (a do-nothing one if it has none).
      const dubSend = dubSends?.get(key)
      const toolkit: EngineStemToolkit | undefined = dubSend
        ? (() => {
            const base = ownToolkit ?? dubOnlyToolkit(originBar)
            return { ...base, automation: { ...base.automation, dubSend } }
          })()
        : ownToolkit

      stems.push({
        stemKey: key,
        resolvedPath: resolved.path,
        // Must be the RESOLVED (possibly stretched) file's own real duration,
        // not stem.durationSec — the native engine derives its per-bar timing
        // as durationSec / barLength, and after a stretch that only stays
        // correct (matching the project's own tempo) if durationSec reflects
        // the stretched file's actual length. Using the pre-stretch duration
        // here previously left a trailing silence gap whenever a rifff was
        // slowed down relative to its own native bpm.
        durationSec: resolved.durationSec,
        barLength: stem.barLength,
        playedBars: clip ? clip.playedBars : resolvePlayedBars(state, rifff.groupId),
        leftCropBars: clip ? clip.leftCropBars : leftCropBars,
        offsetSteps: clip ? clip.offsetBars * SNAP_DIVS[state.snapIdx] : offsetSteps,
        startBarOverride: -1,
        // Prefers an in-progress drag preview over the committed value --
        // see docs/superpowers/specs/2026-08-04-live-drag-preview-design.md.
        // NOT what makes a volume drag audible live any more, though --
        // that's now a separate, much lighter path (liveParamSync.ts's
        // scheduleLiveParamSync, see docs/superpowers/specs/
        // 2026-08-04-live-param-fast-path-design.md) that bypasses this
        // function/a full reload entirely. StoreContext.tsx's engine-sync
        // effect deliberately no longer depends on dragVol, so THIS
        // preference only ever matters as a harmless fallback -- e.g. if a
        // full reload happens to fire for some unrelated reason (bpm
        // change, undo, ...) while a drag is still in progress, the
        // reload's own snapshot reflects the live value too, rather than
        // momentarily reverting to the stale committed one.
        volume: gain,
        muted: state.mute[key] ?? false,
        muteRegions: clip?.muteRegion
          ? [
              ...(state.muteRegions[key] ?? []),
              {
                startBar: (rifff.startBar ?? 0) + clip.muteRegion.startBar,
                endBar: (rifff.startBar ?? 0) + clip.muteRegion.endBar
              }
            ]
          : (state.muteRegions[key] ?? []),
        oneShot: stem.oneShot ?? false,
        trimStartSec: stem.trimStartSec ?? 0,
        trimEndSec: stem.trimEndSec ?? -1,
        // Spread rather than `toolkit` so a neutral clip's stem object has no
        // `toolkit` key AT ALL -- the wire payload for a project nobody has
        // drawn on stays byte-for-byte what it was before this feature.
        ...(toolkit ? { toolkit } : {}),
        // Spread for the same reason: a centred row (or panning off) has no `pan` key at all.
        // `pan !== 0` is false for -0 too (a width of 0 alternates 0 and -0).
        ...(pan !== 0 && Number.isFinite(pan) ? { pan } : {}),
        // And again: a row with no part in the pump (or the pump off) has no `pumpRole` key.
        ...(pumpRole !== 'none' ? { pumpRole } : {}),
        // And again: only a folding radio's stems name their row.
        ...(cycleRow ? { cycleRow } : {})
      })
    }

    rifffs.push({
      groupId: rifff.groupId,
      // Same fallback selectors.ts's own channelsInOrder already uses -- a
      // placed rifff with no explicit channelOf entry (e.g. an old save
      // from before DAW mode) implicitly owns its own solo channel, named
      // after its own groupId.
      channelId: state.channelOf[rifff.groupId] ?? rifff.groupId,
      startBar: rifff.startBar ?? 0,
      barLength: rifff.barLength,
      stems
    })
  }

  const masterChain = state.masterChain.map((id, slot) => {
    if (id === null) return { pluginId: '', path: '', stateBase64: '' }
    const entry = pluginCatalog.plugins.find((p) => p.id === id)
    return {
      pluginId: id,
      path: entry?.path ?? '', // empty path = engine treats as empty/unresolvable
      stateBase64: stateForSlot(pluginStates, `master:${slot}`, id) ?? ''
    }
  }) as EngineProject['masterChain']

  const channelChains: EngineChannelChain[] = Object.entries(state.channelPlugins)
    .filter(([, slots]) => slots.some((id) => id !== null))
    .map(([channelId, slots]) => ({
      channelId,
      slots: slots.map((id, slot) => {
        if (id === null) return { pluginId: '', path: '', stateBase64: '' }
        const entry = pluginCatalog.plugins.find((p) => p.id === id)
        return {
          pluginId: id,
          path: entry?.path ?? '',
          stateBase64: stateForSlot(pluginStates, `channel:${channelId}:${slot}`, id) ?? ''
        }
      }) as [EngineMasterChainSlot, EngineMasterChainSlot]
    }))

  // Spread rather than assigned, so a parked master filter leaves NO key at
  // all on the payload -- see masterFilterForWire on why the absence, not a
  // neutral value, is the thing that has to reach the engine.
  const masterFilter = masterFilterForWire(state.masterFilter)
  // The echo goes out only with a throw to open into it.
  const sound = buildEngineSound(
    state.sound,
    dubSends && dubSends.size > 0 ? options.dubThrows?.echo : undefined
  )

  return {
    bpm: state.bpm,
    snapDiv: SNAP_DIVS[state.snapIdx],
    loopLengthBars: loopLengthBars(state),
    masterChain,
    channelChains,
    reverb: state.reverb ?? DEFAULT_REVERB,
    ...(masterFilter ? { masterFilter } : {}),
    ...(sound ? { sound } : {}),
    risers: buildEngineRisers(state.risers ?? {}),
    rifffs
  }
}

/**
 * The project as it would have been built with no `dubThrows`: every stem's `dubSend` taken off
 * (and a toolkit that only carried one, dubOnlyToolkit, taken off with it), and `sound.dub` with
 * it (and the whole `sound` block, if the echo was all it said) -- through the builder's own
 * predicates, isDubOnlyToolkit and engineSoundSaysNothing. For Discover's phone loop
 * (native radio sound plan, Task 11): a live throw is a one-off, and the phone renders the loop
 * once and plays it on repeat -- with the throw baked in it would echo every lap there, and each
 * throw would re-render (and re-download) the loop twice. Equal, field for field and key order
 * included (phoneLoopFingerprint hashes the JSON), to a build without the option.
 */
export function withoutDubThrows(project: EngineProject): EngineProject {
  let touched = false
  const rifffs = project.rifffs.map((rifff) => {
    let stemsTouched = false
    const stems = rifff.stems.map((stem) => {
      const toolkit = stem.toolkit
      if (toolkit?.automation.dubSend === undefined) return stem
      stemsTouched = true
      if (isDubOnlyToolkit(toolkit)) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { toolkit: _dropped, ...bare } = stem
        return bare
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { dubSend, ...automation } = toolkit.automation
      return { ...stem, toolkit: { ...toolkit, automation } }
    })
    if (!stemsTouched) return rifff
    touched = true
    return { ...rifff, stems }
  })
  const out: EngineProject = touched ? { ...project, rifffs } : { ...project }
  if (project.sound?.dub !== undefined) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { dub, ...sound } = project.sound
    if (engineSoundSaysNothing(sound)) delete out.sound
    else out.sound = sound
  }
  return out
}
