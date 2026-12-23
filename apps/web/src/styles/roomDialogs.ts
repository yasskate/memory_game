import styled, { css } from 'styled-components'
import { dialogActions } from './gameDialog'
import { primaryButton, secondaryButton } from './controls'
import { colors, focus, motion, opacity, radii, ring, spacing, touchTarget, typography } from './tokens'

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

  /* Text button: the quietest action of the dialog. */
  .tertiary {
    ${secondaryButton}
    margin-top: ${spacing[2]};
    background: none;
    border-color: transparent;
    color: ${colors.textMuted};
  }

  .score {
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.score};
    font-weight: ${typography.weight.extrabold};
    font-variant-numeric: tabular-nums;
    line-height: ${typography.lineHeight.tight};

    [data-player='you'] {
      color: ${colors.player1};
    }

    [data-player='rival'] {
      color: ${colors.player2};
    }
  }

  .players {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: ${spacing[3]};
    margin: ${spacing[3]} 0;

    > div {
      display: grid;
      justify-items: center;
      gap: ${spacing[1]};
      min-width: 0;
      font-size: ${typography.size.label};
    }

    .initial {
      display: grid;
      place-items: center;
      width: ${touchTarget};
      height: ${touchTarget};
      color: ${colors.bg};
      border-radius: ${radii.pill};
      font-family: ${typography.display};
      font-weight: ${typography.weight.extrabold};
    }

    [data-player='you'] .initial {
      background: ${colors.player1};
    }

    [data-player='rival'] .initial {
      background: ${colors.player2};
    }

    .name {
      max-width: 100%;
      overflow: hidden;
      color: ${colors.text};
      font-size: ${typography.size.control};
      font-weight: ${typography.weight.semibold};
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  .offer-bar {
    height: 4px;
    margin-top: ${spacing[3]};
    background: ${colors.border};
    border-radius: ${radii.pill};

    span {
      display: block;
      height: 100%;
      background: ${colors.accent};
      border-radius: ${radii.pill};
      transition: width 1s linear;
    }

    @media (prefers-reduced-motion: reduce) {
      span {
        transition: none;
      }
    }
  }
`

/** Strip above the board once the result dialog is closed. */
export const ResultBarContainer = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${spacing[2]} ${spacing[4]};
  align-items: center;
  justify-content: space-between;
  padding: ${spacing[3]} ${spacing[4]};
  color: ${colors.text};
  background: ${colors.surface};
  border: 1px solid ${colors.border};
  border-radius: ${radii.panel};

  &:focus-visible {
    outline: ${focus.width} solid ${focus.color};
    outline-offset: ${focus.offset};
  }

  .headline {
    font-weight: ${typography.weight.semibold};
  }

  .bar-score {
    font-family: ${typography.display};
    font-weight: ${typography.weight.extrabold};
    font-variant-numeric: tabular-nums;
  }

  .bar-status {
    color: ${colors.textMuted};
  }

  .bar-error {
    flex-basis: 100%;
    color: ${colors.danger};
  }

  .bar-actions {
    display: flex;
    flex-wrap: wrap;
    gap: ${spacing[2]};
  }

  .primary {
    ${primaryButton}
  }

  .secondary {
    ${secondaryButton}
  }
`

/** The room title with the sound button beside it. */
export const RoomTitleRow = styled.div`
  display: flex;
  gap: ${spacing[3]};
  align-items: center;
  justify-content: space-between;

  .sound-toggle {
    ${secondaryButton}
    flex: none;
    width: ${touchTarget};
    min-width: ${touchTarget};
    padding: 0;

    svg {
      width: 1.25rem;
      height: 1.25rem;
    }
  }
`

/** Wraps the board so the reconnection veil can cover exactly it. */
export const BoardArea = styled.div`
  position: relative;
  display: grid;
  gap: ${spacing[3]};
  min-width: 0;

  .board-wrap {
    position: relative;
    min-width: 0;
    transition: opacity ${motion.fast} ease;
  }

  &[data-dimmed='true'] .board-wrap > :first-child {
    opacity: ${opacity.dimmed};
  }

  /* Cards focused by keyboard scroll clear of the sticky inactivity banner. */
  .board-wrap button {
    scroll-margin-top: calc(var(--inactivity-height, 0px) + ${spacing[3]});
  }

  .inactivity {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    gap: ${spacing[1]} ${spacing[3]};
    align-items: center;
    justify-content: space-between;
    padding: ${spacing[3]} ${spacing[4]};
    color: ${colors.text};
    background: ${colors.dangerBg};
    border: 1px solid ${colors.danger};
    border-radius: ${radii.control};
  }

  .turn-pill,
  .intro-pill {
    display: inline-flex;
    gap: ${spacing[2]};
    align-items: center;
    justify-self: center;
    padding: ${spacing[1]} ${spacing[4]};
    color: ${colors.text};
    background: ${colors.surface};
    border: 1px solid ${colors.border};
    border-radius: ${radii.pill};
    font-weight: ${typography.weight.semibold};
  }

  .intro-pill {
    animation: intro-in ${motion.fast} ease-out;
  }

  @keyframes intro-in {
    from {
      opacity: 0;
    }
  }

  .dot {
    width: ${spacing[2]};
    height: ${spacing[2]};
    border-radius: ${radii.pill};

    &[data-player='you'] {
      background: ${colors.player1};
    }

    &[data-player='rival'] {
      background: ${colors.player2};
    }
  }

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
    .dots span,
    .intro-pill {
      animation: none;
    }

    .board-wrap {
      transition: none;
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
