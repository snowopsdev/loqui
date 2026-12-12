/**
 * Margin's floating voice surfaces are dark ink in every app theme: the pill,
 * its cancel bud, captions and tooltips, the command menu, and the expanded
 * panels float over arbitrary desktops, so one ink look reads everywhere.
 *
 * `dark` reuses Plum Night's complete, contrast-tested token set (and every
 * `dark:` variant) for whatever the surface contains; `voice-ink` then refines
 * the surface, text and divider tokens to Margin ink in dictation-panel.css
 * (`.voice-ink.dark`, which outranks `.dark`). Only custom properties change,
 * so every footprint, clip, hit area and measurement stays as it was.
 */
export const VOICE_INK = "voice-ink dark";
