import styled from 'styled-components'
import { primaryButton, secondaryButton } from './controls'
import { colors, radii, spacing, typography } from './tokens'

/** Content styles of the solo win dialog; the shell lives in GameDialog. */
export const WinDialogContent = styled.div`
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
    flex-direction: column;
    gap: 0.6rem;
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
  }

  .win-primary {
    ${primaryButton}
  }

  .win-secondary {
    ${secondaryButton}
  }
`
