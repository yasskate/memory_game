import styled from 'styled-components'
import { primaryButton, segmentedControl } from './controls'
import { colors, radii, spacing, typography } from './tokens'

export const BoardContainer = styled.section`
  width: 100%;
  display: flex;
  justify-content: center;

  .deck-wrapper {
    display: grid;
    gap: clamp(0.4rem, 1.4vw, 0.9rem);
    /* Phones and tablets use four columns at every difficulty; cards scale with the viewport.
       On a 375px phone each card is about 73 x 97px, above the 44px touch target minimum. */
    grid-template-columns: repeat(4, minmax(0, 1fr));
    max-width: 48rem;
    width: 100%;
    margin: clamp(1.5rem, 4vw, 2.5rem) 0;
    padding: clamp(0.65rem, 2vw, 1.1rem);
    background: ${colors.surface};
    border: 1px solid ${colors.border};
    border-radius: ${radii.panel};
  }

  /* Wider screens: easy and medium use six columns (6 x 3 and 6 x 4), hard uses eight (8 x 4). */
  @media (min-width: 48rem) {
    .deck-wrapper[data-difficulty='easy'],
    .deck-wrapper[data-difficulty='medium'] {
      grid-template-columns: repeat(6, minmax(0, 1fr));
      max-width: 66rem;
    }
  }

  @media (min-width: 64rem) {
    .deck-wrapper[data-difficulty='hard'] {
      grid-template-columns: repeat(8, minmax(0, 1fr));
      max-width: 66rem;
    }
  }
`

export const BoardControllersContainer = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: ${spacing[3]} ${spacing[4]};
  justify-content: space-between;
  max-width: 48rem;
  margin: ${spacing[5]} auto 0;
  padding: ${spacing[4]};
  background: ${colors.surface};
  border: 1px solid ${colors.border};
  border-radius: ${radii.panel};

  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: ${spacing[1]} ${spacing[4]};
  }

  p {
    color: ${colors.textMuted};
    font-weight: ${typography.weight.semibold};
  }

  .difficulty-switch {
    ${segmentedControl}
  }

  .reset-board-button {
    ${primaryButton}
  }

  /* Phones: stats, then the difficulty switch and the new game button each on a full-width row. */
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
