import styled from 'styled-components'
import { colors, motion, radii, shadows } from './tokens'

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

  @media (prefers-reduced-motion: reduce) {
    &[open] {
      animation: none;
    }
  }
`
