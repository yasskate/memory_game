import { css } from 'styled-components'
import { colors, focus, motion, opacity, radii, spacing, touchTarget, typography } from './tokens'

/** Shared look of every button; variants below add the colors. Interactive targets are at least 44px. */
const buttonBase = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: ${touchTarget};
  min-height: ${touchTarget};
  padding: 0 ${spacing[5]};
  border: 1px solid transparent;
  border-radius: ${radii.control};
  cursor: pointer;
  font-family: ${typography.body};
  font-size: ${typography.size.control};
  font-weight: ${typography.weight.semibold};
  line-height: ${typography.lineHeight.tight};
  transition:
    background-color ${motion.fast},
    border-color ${motion.fast},
    color ${motion.fast},
    transform ${motion.fast};

  &:active:not(:disabled) {
    transform: scale(${motion.pressScale});
  }

  &:focus-visible {
    outline: ${focus.width} solid ${focus.color};
    outline-offset: ${focus.offset};
  }

  &:disabled {
    cursor: default;
    opacity: ${opacity.disabled};
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;

    &:active:not(:disabled) {
      transform: none;
    }
  }
`

/** Gold call to action; one per screen. */
export const primaryButton = css`
  ${buttonBase}
  color: ${colors.onAccent};
  background: ${colors.accent};
  border-color: ${colors.accent};

  &:hover:not(:disabled) {
    background: ${colors.accentHover};
    border-color: ${colors.accentHover};
  }
`

/** Outlined button. */
export const secondaryButton = css`
  ${buttonBase}
  color: ${colors.text};
  background: transparent;
  border-color: ${colors.borderStrong};

  &:hover:not(:disabled) {
    background: ${colors.surfaceHover};
    border-color: ${colors.borderHover};
  }
`

/** Container of a segmented control (language, difficulty): `aria-pressed` buttons inside. */
export const segmentedControl = css`
  display: inline-flex;
  gap: ${spacing[1]};
  padding: ${spacing[1]};
  background: ${colors.inset};
  border: 1px solid ${colors.border};
  border-radius: ${radii.control};

  button {
    min-width: ${touchTarget};
    min-height: ${touchTarget};
    padding: 0 ${spacing[4]};
    color: ${colors.textMuted};
    background: transparent;
    border: 1px solid transparent;
    border-radius: 8px;
    cursor: pointer;
    font-family: ${typography.body};
    font-size: ${typography.size.control};
    font-weight: ${typography.weight.semibold};
    transition:
      background-color ${motion.fast},
      color ${motion.fast};

    &:hover {
      color: ${colors.text};
    }

    &:focus-visible {
      outline: ${focus.width} solid ${focus.color};
      outline-offset: ${focus.offset};
    }

    &[aria-pressed='true'] {
      color: ${colors.bg};
      background: ${colors.text};
    }
  }

  @media (prefers-reduced-motion: reduce) {
    button {
      transition: none;
    }
  }
`
