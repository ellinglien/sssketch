/** What the welcome screen says is new, the first time a version starts (App.tsx's
 * WHATS_NEW_SEEN_STORAGE_KEY). Rewrite both fields with each release: `version` is the key, so a
 * list left as it is never shows twice. Lowercase, no emoji, as all UI copy. */
export const WHATS_NEW: { version: string; items: string[] } = {
  version: '1.8.0',
  items: [
    'discover rows work like clips: hold shift over a waveform. click to start the stem there, drag an edge to crop or extend it, drag the middle to move it, double-click to reset',
    'shift + left or right moves a row by a beat (alt: half a beat), and , and . nudge it by 1 ms',
    'clipped rows go to the timeline and the shelf as you heard them',
    'the metronome is in discover too',
    'deleting a row in discover no longer restarts the loop'
  ]
}
