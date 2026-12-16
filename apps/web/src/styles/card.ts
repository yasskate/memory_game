import styled from 'styled-components'
import { colors, motion, radii, shadows, typography } from './tokens'

// Small cards on phones get a tighter radius so they don't look bulky (see radii.card).
const CARD_RADIUS = radii.card

export const CardContainer = styled.div`
  width: 100%;

  .card-button {
    position: relative;
    display: block;
    width: 100%;
    aspect-ratio: 3 / 4;
    padding: 0;
    cursor: pointer;
    background: transparent;
    border: none;
    border-radius: ${CARD_RADIUS};
    perspective: 60rem;
    transition: transform ${motion.fast} ease;

    /* Only hidden, enabled cards invite a click: a face-up card does not lift. */
    &[data-state='hidden']:hover:not(:disabled):not([aria-disabled='true']) {
      transform: translateY(-0.15rem);
    }

    /* Gold accent on the cover for hover and keyboard focus; the global 3px text-color
       outline from global.ts stays on top, so focus remains distinguishable from the border. */
    &[data-state='hidden']:hover:not(:disabled):not([aria-disabled='true']) .card-face--back,
    &:focus-visible .card-face--back {
      border-color: ${colors.accent};
    }

    &:disabled,
    &[aria-disabled='true'] {
      cursor: default;
    }

    /* Plain disabled cards (board resolving) dim slightly; matched and mismatch keep full contrast
       so their state border stays readable. */
    &:disabled:not([data-state='matched']):not([data-state='mismatch']) .card-image {
      opacity: 0.85;
    }

    /* The state ring sits on a layer that does not rotate, so it shows from the first frame of the
       flip (a ring on the front face would be hidden during the first half of the rotation). */
    &[data-state='matched']::after,
    &[data-state='mismatch']::after {
      content: '';
      position: absolute;
      inset: 0;
      z-index: 1;
      pointer-events: none;
      border: 3px solid transparent;
      border-radius: ${CARD_RADIUS};
    }

    &[data-state='matched']::after {
      border-color: ${colors.success};
    }

    /* 1 vs 1: the ring takes the color of whoever found the pair; the badge repeats it with a letter. */
    &[data-owner='you']::after {
      border-color: ${colors.player1};
    }

    &[data-owner='rival']::after {
      border-color: ${colors.player2};
    }

    &[data-state='mismatch']::after {
      border-color: ${colors.danger};
    }

    &[data-state='mismatch'] {
      animation: card-shake ${motion.shake} ease-in-out;
    }
  }

  .owner-badge {
    position: absolute;
    right: 4px;
    bottom: 4px;
    z-index: 2;
    display: grid;
    place-items: center;
    width: 1.25rem;
    height: 1.25rem;
    color: ${colors.bg};
    border-radius: ${radii.pill};
    font-size: ${typography.size.label};
    font-weight: ${typography.weight.extrabold};
    line-height: ${typography.lineHeight.tight};
    pointer-events: none;
  }

  .card-button[data-owner='you'] .owner-badge {
    background: ${colors.player1};
  }

  .card-button[data-owner='rival'] .owner-badge {
    background: ${colors.player2};
  }

  .card-inner {
    position: absolute;
    inset: 0;
    display: block;
    transform-style: preserve-3d;
    transition: transform ${motion.flip} ${motion.flipEasing};

    &[data-face-up='true'] {
      transform: rotateY(180deg);
    }
  }

  .card-face {
    position: absolute;
    inset: 0;
    display: block;
    overflow: hidden;
    background: ${colors.bg};
    border: 2px solid transparent;
    border-radius: ${CARD_RADIUS};
    box-shadow: ${shadows.card};
    backface-visibility: hidden;
    -webkit-backface-visibility: hidden;
    transition: border-color ${motion.fast} ease;
  }

  .card-face--front {
    transform: rotateY(180deg);
  }

  .card-image {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transition: opacity ${motion.fast} ease;
  }

  @keyframes card-shake {
    0%,
    100% {
      transform: translateX(0);
    }
    20% {
      transform: translateX(-4px);
    }
    40% {
      transform: translateX(4px);
    }
    60% {
      transform: translateX(-3px);
    }
    80% {
      transform: translateX(3px);
    }
  }

  /* Final states stay visible (borders are static); only motion is removed. */
  @media (prefers-reduced-motion: reduce) {
    .card-button,
    .card-inner,
    .card-face,
    .card-image {
      transition: none;
    }

    .card-button[data-state='mismatch'] {
      animation: none;
    }
  }
`
