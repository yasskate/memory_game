import styled, { css } from 'styled-components'
import { dialogActions } from './gameDialog'
import { primaryButton, secondaryButton } from './controls'
import { colors, focus, motion, radii, ring, spacing, typography } from './tokens'

const dialogTitle = css`
  margin: ${spacing[3]} 0;
  color: ${colors.text};
  font-family: ${typography.display};
  font-size: ${typography.size.subtitle};
  font-weight: ${typography.weight.extrabold};
  line-height: ${typography.lineHeight.display};

  &:focus-visible {
    outline: ${focus.width} solid ${focus.color};
    outline-offset: ${focus.offset};
  }
`

/** Content of the pause, leave-confirmation and closure dialogs (the shell is `GameDialog`). */
export const RoomDialogContent = styled.div`
  h2 {
    ${dialogTitle}
  }

  .dialog-icon {
    width: 3rem;
    height: 3rem;
  }

  .ring {
    position: relative;
    display: grid;
    place-items: center;
    width: ${ring.size};
    height: ${ring.size};
    margin: ${spacing[4]} auto 0;

    svg {
      position: absolute;
      inset: 0;
      transform: rotate(-90deg);
    }

    .ring-progress {
      transition: stroke-dashoffset 1s linear;
    }

    .ring-number {
      color: ${colors.text};
      font-family: ${typography.display};
      font-size: ${typography.size.figure};
      font-weight: ${typography.weight.extrabold};
      font-variant-numeric: tabular-nums;
    }

    @media (prefers-reduced-motion: reduce) {
      .ring-progress {
        transition: none;
      }
    }
  }

  .warning {
    color: ${colors.text};
    font-weight: ${typography.weight.semibold};
  }

  .dialog-actions {
    ${dialogActions}
  }

  .primary {
    ${primaryButton}
  }

  .secondary {
    ${secondaryButton}
  }
`

/** Wraps the board so the reconnection veil can cover exactly it. */
export const BoardArea = styled.div`
  position: relative;
  min-width: 0;

  .veil {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: grid;
    place-content: center;
    gap: ${spacing[3]};
    justify-items: center;
    color: ${colors.text};
    background: ${colors.scrim};
    border-radius: ${radii.panel};
    font-weight: ${typography.weight.semibold};
  }

  .dots {
    display: flex;
    gap: ${spacing[2]};

    span {
      width: ${spacing[2]};
      height: ${spacing[2]};
      background: ${colors.text};
      border-radius: ${radii.pill};
      animation: veil-pulse 1.2s ease-in-out infinite;

      &:nth-child(2) {
        animation-delay: 0.2s;
      }

      &:nth-child(3) {
        animation-delay: 0.4s;
      }
    }
  }

  @keyframes veil-pulse {
    50% {
      opacity: 0.25;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dots span {
      animation: none;
    }
  }
`

/** Brief notice at the top center of the screen; informs only, never takes focus. */
export const Toast = styled.div`
  position: fixed;
  top: ${spacing[4]};
  left: 50%;
  z-index: 10;
  max-width: calc(100% - 2rem);
  padding: ${spacing[2]} ${spacing[4]};
  color: ${colors.text};
  background: ${colors.surface};
  border: 1px solid ${colors.border};
  border-radius: ${radii.pill};
  font-weight: ${typography.weight.semibold};
  transform: translateX(-50%);
  animation: toast-in ${motion.fast} ease-out;

  @keyframes toast-in {
    from {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`
