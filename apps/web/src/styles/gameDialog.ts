import styled, { css } from 'styled-components'
import { colors, motion, radii, shadows, spacing } from './tokens'

/** Shared shell of every game dialog (solo win, and the 1 vs 1 dialogs). */
export const GameDialogContainer = styled.dialog`
  width: min(calc(100% - 2rem), 26rem);
  margin: auto;
  padding: clamp(1.5rem, 5vw, 2rem);
  color: ${colors.textMuted};
  text-align: center;
  background: ${colors.surface};
  border: 1px solid ${colors.border};
  border-radius: ${radii.dialog};
  box-shadow: ${shadows.dialog};

  &::backdrop {
    background: ${colors.scrim};
  }

  &[open] {
    animation: game-dialog-in ${motion.dialog};
  }

  @keyframes game-dialog-in {
    from {
      opacity: 0;
      transform: translateY(0.75rem) scale(0.97);
    }
  }

  /* Read by screen readers through the live region; never shown. */
  .dialog-live {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  @media (prefers-reduced-motion: reduce) {
    &[open] {
      animation: none;
    }
  }
`

/** Actions of a dialog: stacked at 320px, in a row from 30rem. */
export const dialogActions = css`
  display: flex;
  flex-direction: column;
  gap: ${spacing[2]};
  margin-top: ${spacing[5]};

  button {
    white-space: nowrap;
  }

  @media (min-width: 30rem) {
    flex-direction: row;
    justify-content: center;

    button {
      flex: 1 1 8rem;
    }
  }
`
