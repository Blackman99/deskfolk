/**
 * The keys of the `settings-prompts` story's probes (`probe-<what>` → the key that runs it), for
 * `.ui/settings-prompts.test.tsx` to read through while the prompt editor's dialog covers the
 * story's buttons: since NSH 0.9 a test's press on a covered view fails (#5072). Plain data, so the
 * test imports it without the story's UI.
 */
export const PROBE_KEYS: Record<string, string> = {
  "probe-prompts": "mod+alt+shift+p",
  "probe-text": "mod+alt+shift+t",
  "probe-policy": "mod+alt+shift+o",
  "probe-device": "mod+alt+shift+d",
};
