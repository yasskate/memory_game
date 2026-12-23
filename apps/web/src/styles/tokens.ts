/**
 * Single source of the "Noche ártica" design system (docs/design/design-system.md).
 * Components import these values; they never write a literal that exists here.
 */

export const colors = {
  bg: '#0F1724',
  surface: '#141E33',
  surfaceHover: '#1A2640',
  inset: '#121B2E',
  border: '#26344F',
  borderStrong: '#33425F',
  borderHover: '#4A5B7E',
  text: '#F3EAD8',
  textMuted: '#B7C2D8',
  textSubtle: '#8E9BB5',
  accent: '#E6B85C',
  accentHover: '#F2CB78',
  onAccent: '#1A1408',
  success: '#5EE0B5',
  successBg: '#173A33',
  danger: '#FF8A80',
  dangerBg: '#3A1F22',
  /** Local player in 1 vs 1 (phase 5). */
  player1: '#6CB6FF',
  /** Opponent in 1 vs 1 (phase 5). */
  player2: '#FF9A57',
  scrim: 'rgba(6, 10, 18, 0.72)',
} as const

const fallback = 'system-ui, sans-serif'

export const typography = {
  display: `'Bricolage Grotesque', ${fallback}`,
  body: `'Inter', ${fallback}`,
  size: {
    display: 'clamp(44px, 7vw, 72px)',
    title: '32px',
    subtitle: '24px',
    figure: '26px',
    intro: '18px',
    body: '16px',
    control: '15px',
    label: '12px',
    /** Result score ("8 – 5"), weight 800, tabular numbers. */
    score: 'clamp(40px, 9vw, 56px)',
  },
  weight: { regular: 400, medium: 500, semibold: 600, extrabold: 800 },
  lineHeight: { text: 1.5, display: 1.05, tight: 1 },
  labelSpacing: '0.08em',
} as const

/** 4px scale: 4, 8, 12, 16, 24, 32, 48. */
export const spacing = {
  1: '4px',
  2: '8px',
  3: '12px',
  4: '16px',
  5: '24px',
  6: '32px',
  7: '48px',
} as const

export const radii = {
  /** Cards are tighter on phones. */
  card: 'clamp(4px, 1.6vw, 10px)',
  control: '12px',
  panel: '20px',
  dialog: '24px',
  pill: '999px',
} as const

export const shadows = {
  card: '0 6px 18px rgba(0,0,0,.4)',
  dialog: '0 24px 60px rgba(0,0,0,.5)',
} as const

export const motion = {
  fast: '150ms',
  flip: '450ms',
  flipEasing: 'cubic-bezier(.4, 0, .2, 1)',
  shake: '320ms',
  pressScale: 0.97,
  /** Entrance of any dialog (duration and easing). */
  dialog: '220ms ease-out',
  /** Time the brief toast stays visible. */
  toast: '3000ms',
  /** Wait between the last pair and the result dialog. */
  resultDelay: '800ms',
  /** Duration of the "rematch started" notice. */
  rematchIntro: '3000ms',
} as const

export const opacity = {
  /** Board when it is not your turn. */
  dimmed: 0.6,
  disabled: 0.45,
} as const

/** Countdown ring of the pause dialog. */
export const ring = {
  size: '96px',
  stroke: '6px',
} as const

export const focus = {
  width: '3px',
  offset: '3px',
  color: colors.text,
} as const

/** Minimum touch target. */
export const touchTarget = '44px'
