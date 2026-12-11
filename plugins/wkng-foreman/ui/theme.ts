// The Paper "wkng — Foreman UI" tokens (--color-*, --radius-*), laid over bb's semantic
// colour variables in dark mode only; light mode keeps bb's own colours.
// Variable names are bb's (bb-cli skill, references/theming.md). bb derives its neutral ramp
// from --canvas/--ink at :root, so each variable is set outright rather than via the anchors.

const paper = {
  bg: "#121212",
  sidebar: "#151515",
  card: "#171717",
  raised: "#1B1B1B",
  control: "#1E1E1E",
  selected: "#1F1F1F",
  controlActive: "#2A2A2A",
  divider: "#202020",
  border: "#232323",
  borderStrong: "#2C2C2C",
  text: "#EDEDED",
  textMuted: "#7A7A7A",
  textFaint: "#5E5E5E",
  primary: "#EDEDED",
  onPrimary: "#141414",
  accent: "#AB9FF2",
  accentSurface: "#191622",
  accentBorder: "#2A2540",
  accentDivider: "#25213A",
  accentStrong: "#3C315B",
  onAccent: "#E2DFFE",
  success: "#4CC38A",
  warning: "#F59A4D",
  danger: "#F0706A",
};

const dark: Record<string, string> = {
  "--background": paper.bg,
  "--foreground": paper.text,
  "--card": paper.card,
  "--card-foreground": paper.text,
  "--popover": paper.raised,
  "--popover-foreground": paper.text,
  "--sidebar": paper.sidebar,
  "--sidebar-foreground": paper.text,
  "--sidebar-accent": paper.selected,
  "--sidebar-border": paper.border,
  "--secondary": paper.control,
  "--secondary-foreground": paper.text,
  "--accent": paper.selected,
  "--accent-foreground": paper.text,
  "--muted": paper.border,
  "--muted-foreground": paper.textMuted,
  "--subtle-foreground": paper.textFaint,
  "--border": paper.border,
  "--border-hairline": paper.divider,
  "--input": paper.borderStrong,
  "--primary": paper.primary,
  "--primary-foreground": paper.onPrimary,
  "--success": paper.success,
  "--warning": paper.warning,
  "--warning-text": paper.warning,
  "--destructive": paper.danger,
  "--destructive-text": paper.danger,
  // bb's rounded-md / rounded-sm are --radius less 2px / 4px: Paper's 10px buttons and 8px row buttons.
  "--radius": "12px",
  "--radius-xs": "2px",
  // Foreman's own: card and control fills, and the purple of running work. Unset in light mode,
  // where ui.tsx falls back to bb's neutrals.
  "--foreman-card": paper.card,
  "--foreman-control": paper.control,
  "--foreman-control-border": paper.borderStrong,
  "--foreman-control-active": paper.controlActive,
  "--foreman-accent": paper.accent,
  "--foreman-accent-surface": paper.accentSurface,
  "--foreman-accent-border": paper.accentBorder,
  "--foreman-accent-divider": paper.accentDivider,
  "--foreman-accent-strong": paper.accentStrong,
  "--foreman-on-accent": paper.onAccent,
  // The designs' shadows are tuned for the dark surfaces; light mode keeps bb's flat look.
  "--foreman-primary-shadow": "inset 0 1px 0 #ffffffb3, 0 1px 2px #00000080",
  "--foreman-control-shadow": "inset 0 1px 0 #ffffff0a",
  "--foreman-card-shadow": "inset 0 1px 0 #ffffff08, 0 1px 2px #00000066",
  "--foreman-accent-card-shadow": "inset 0 1px 0 #ab9ff20f, 0 1px 2px #00000066",
  // A sunken text field (B5 retry notes), and the same with its purple focus ring.
  "--foreman-field-shadow": "inset 0 1px 2px #00000066",
  "--foreman-field-focus-shadow": "inset 0 1px 2px #00000066, 0 0 0 3px #ab9ff214",
  // The stage row sits on Paper's on-primary black (B9).
  "--foreman-stage-row": paper.onPrimary,
};

export function foremanThemeVars(mode: "dark" | "light"): Record<string, string> | undefined {
  return mode === "dark" ? dark : undefined;
}
