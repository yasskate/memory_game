import styled from 'styled-components'
import { primaryButton, secondaryButton } from './controls'
import { colors, radii, shadows, typography } from './tokens'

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

  .win-difficulty {
    color: ${colors.accent};
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }

  h2 {
    margin: 0.25rem 0 0.75rem;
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

  .win-record {
    display: inline-block;
    margin-top: 0.75rem;
    padding: 0.25rem 0.75rem;
    color: ${colors.onAccent};
    background: ${colors.accent};
    border-radius: ${radii.pill};
    font-size: 0.85rem;
    font-weight: 800;
  }

  .win-best {
    margin-top: 0.75rem;
    color: ${colors.textMuted};
  }

  .win-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    justify-content: center;
    margin-top: 1.5rem;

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
