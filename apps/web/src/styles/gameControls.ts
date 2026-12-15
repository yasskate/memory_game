import styled from 'styled-components'
import { secondaryButton, segmentedControl } from './controls'
import { colors, radii, spacing, typography } from './tokens'

/** Difficulty switch and "new game" button. */
export const BoardControllersContainer = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: ${spacing[3]} ${spacing[4]};
  justify-content: space-between;
  max-width: 48rem;
  margin: 0 auto ${spacing[4]};

  .difficulty-switch {
    ${segmentedControl}
  }

  .reset-board-button {
    ${secondaryButton}
  }

  /* Phones: the difficulty switch and the new game button each take a full-width row. */
  @media (max-width: 30rem) {
    .difficulty-switch {
      display: flex;
      width: 100%;

      button {
        flex: 1;
        padding: 0 ${spacing[2]};
      }
    }

    .reset-board-button {
      width: 100%;
    }
  }
`

/** Row of stat tiles: two columns on narrow phones, four from 30rem. */
export const GameStatsContainer = styled.dl`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: ${spacing[3]};
  max-width: 48rem;
  margin: 0 auto;

  @media (min-width: 30rem) {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .stat {
    min-width: 0;
    padding: ${spacing[3]} ${spacing[4]};
    background: ${colors.surface};
    border: 1px solid ${colors.border};
    border-radius: ${radii.panel};
  }

  dt {
    color: ${colors.textSubtle};
    font-size: ${typography.size.label};
    font-weight: ${typography.weight.semibold};
    letter-spacing: ${typography.labelSpacing};
    text-transform: uppercase;
  }

  dd {
    margin: ${spacing[1]} 0 0;
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.figure};
    font-weight: ${typography.weight.extrabold};
    line-height: ${typography.lineHeight.display};
    font-variant-numeric: tabular-nums;
  }
`

/** Status message under the stats. It reserves two lines at every width (the Spanish hint wraps to two on a 320px phone) so the board never moves when the message changes. */
export const StatusLine = styled.p<{ $tone: 'hint' | 'success' | 'danger' }>`
  max-width: 48rem;
  display: flex;
  align-items: center;
  min-height: calc(2 * ${typography.size.body} * ${typography.lineHeight.text});
  margin: ${spacing[3]} auto 0;
  font-size: ${typography.size.body};
  font-weight: ${typography.weight.semibold};
  line-height: ${typography.lineHeight.text};
  color: ${({ $tone }) =>
    $tone === 'success' ? colors.success : $tone === 'danger' ? colors.danger : colors.textMuted};
`
