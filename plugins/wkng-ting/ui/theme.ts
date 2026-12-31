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
  textStrong: "#F4F4F4",
  textBody: "#D4D4D4",
  textSecondary: "#A8A8A8",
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
  onSuccess: "#0F1F17",
  todo: "#9A9A9A",
  segment: "#4A4A4A",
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
  // Ting's own: card and control fills, and the purple of running work. Unset in light mode,
  // where ui.tsx falls back to bb's neutrals.
  "--ting-card": paper.card,
  "--ting-control": paper.control,
  "--ting-control-border": paper.borderStrong,
  "--ting-control-active": paper.controlActive,
  "--ting-accent": paper.accent,
  "--ting-accent-surface": paper.accentSurface,
  "--ting-accent-border": paper.accentBorder,
  "--ting-accent-divider": paper.accentDivider,
  "--ting-accent-strong": paper.accentStrong,
  "--ting-on-accent": paper.onAccent,
  // The list and board of all specs, and the pages of a spec and a ticket.
  "--ting-text-strong": paper.textStrong,
  "--ting-text-body": paper.textBody,
  "--ting-text-secondary": paper.textSecondary,
  "--ting-on-success": paper.onSuccess,
  "--ting-todo": paper.todo,
  "--ting-segment": paper.segment,
  // The designs' shadows are tuned for the dark surfaces; light mode keeps bb's flat look.
  "--ting-primary-shadow": "inset 0 1px 0 #ffffffb3, 0 1px 2px #00000080",
  "--ting-control-shadow": "inset 0 1px 0 #ffffff0a",
  "--ting-card-shadow": "inset 0 1px 0 #ffffff08, 0 1px 2px #00000066",
  "--ting-accent-card-shadow": "inset 0 1px 0 #ab9ff20f, 0 1px 2px #00000066",
  // A sunken text field (B5 retry notes), and the same with its purple focus ring.
  "--ting-field-shadow": "inset 0 1px 2px #00000066",
  "--ting-field-focus-shadow": "inset 0 1px 2px #00000066, 0 0 0 3px #ab9ff214",
  // The stage row sits on Paper's on-primary black (B9).
  "--ting-stage-row": paper.onPrimary,
};

export function tingThemeVars(mode: "dark" | "light"): Record<string, string> | undefined {
  return mode === "dark" ? dark : undefined;
}
