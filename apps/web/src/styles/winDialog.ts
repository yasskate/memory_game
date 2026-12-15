import styled from 'styled-components'
import { primaryButton, secondaryButton } from './controls'
import { colors, radii, shadows, spacing, typography } from './tokens'

export const WinDialogContainer = styled.dialog`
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
    animation: win-dialog-in 220ms ease-out;
  }

  @keyframes win-dialog-in {
    from {
      opacity: 0;
      transform: translateY(0.75rem) scale(0.97);
    }
  }

  .win-icon {
    width: 4rem;
    height: 4rem;
    margin-bottom: ${spacing[3]};
  }

  .win-difficulty {
    color: ${colors.accent};
    font-size: ${typography.size.label};
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }

  h2 {
    margin: ${spacing[1]} 0 ${spacing[3]};
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.title};
    font-weight: ${typography.weight.extrabold};
    line-height: ${typography.lineHeight.display};
  }

  .win-moves {
    color: ${colors.text};
    font-size: 1.1rem;
    font-weight: 700;
  }

  .win-time {
    margin-top: ${spacing[1]};
    color: ${colors.text};
    font-variant-numeric: tabular-nums;
  }

  .win-record {
    display: inline-block;
    margin-top: ${spacing[3]};
    padding: ${spacing[1]} ${spacing[3]};
    color: ${colors.success};
    background: ${colors.successBg};
    border-radius: ${radii.pill};
    font-size: 0.85rem;
    font-weight: 800;
  }

  .win-best {
    margin-top: ${spacing[3]};
    color: ${colors.textMuted};
  }

  .win-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    justify-content: center;
    margin-top: ${spacing[5]};

    button {
      flex: 1 1 8rem;
      white-space: nowrap;
    }
  }

  .win-primary {
    ${primaryButton}
  }

  .win-secondary {
    ${secondaryButton}
  }

  @media (prefers-reduced-motion: reduce) {
    &[open] {
      animation: none;
    }
  }
`
