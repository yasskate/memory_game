import styled from 'styled-components'
import { colors, focus, motion, radii, spacing, touchTarget, typography } from './tokens'

/** Layout of the 1 vs 1 room, inside the shared `ScreenContainer` (which owns panels, banners and buttons). */
export const RoomLayout = styled.div`
  display: grid;
  gap: ${spacing[4]};
  min-width: 0;

  /* Read by screen readers through the live region; never shown. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .countdown {
    margin-left: ${spacing[2]};
    color: ${colors.text};
    font-family: ${typography.display};
    font-weight: ${typography.weight.extrabold};
    font-variant-numeric: tabular-nums;
  }

  .scoreboard {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: ${spacing[3]};
  }

  .score-panel {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: ${spacing[1]} ${spacing[3]};
    align-items: center;
    min-width: 0;
    padding: ${spacing[3]};
    background: ${colors.surface};
    border: 2px solid ${colors.border};
    border-radius: ${radii.panel};
    transition: border-color ${motion.fast} ease;

    &[data-active='true'][data-player='you'] {
      border-color: ${colors.player1};
    }

    &[data-active='true'][data-player='rival'] {
      border-color: ${colors.player2};
    }

    .initial {
      display: grid;
      grid-row: span 2;
      place-items: center;
      width: ${touchTarget};
      height: ${touchTarget};
      color: ${colors.bg};
      border-radius: ${radii.pill};
      font-family: ${typography.display};
      font-weight: ${typography.weight.extrabold};
    }

    &[data-player='you'] .initial {
      background: ${colors.player1};
    }

    &[data-player='rival'] .initial {
      background: ${colors.player2};
    }

    .name {
      overflow: hidden;
      color: ${colors.text};
      font-weight: ${typography.weight.semibold};
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .turn {
      color: ${colors.textMuted};
      font-size: ${typography.size.label};
      font-weight: ${typography.weight.semibold};
      letter-spacing: ${typography.labelSpacing};
      text-transform: uppercase;
    }

    .figures {
      display: flex;
      flex-wrap: wrap;
      gap: 0 ${spacing[3]};
      grid-column: 1 / -1;
      color: ${colors.textSubtle};
      font-variant-numeric: tabular-nums;
    }
  }

  .result {
    h3 {
      color: ${colors.text};
      font-family: ${typography.display};
      font-size: ${typography.size.title};
      font-weight: ${typography.weight.extrabold};
      line-height: ${typography.lineHeight.display};

      &:focus-visible {
        outline: ${focus.width} solid ${focus.color};
        outline-offset: ${focus.offset};
      }
    }

    .stats {
      color: ${colors.text};
      font-variant-numeric: tabular-nums;
    }
  }
`
