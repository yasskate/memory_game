import styled from 'styled-components'
import { colors, motion, radii, shadows } from './tokens'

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

    &:hover:not(:disabled) {
      transform: translateY(-0.15rem);
    }

    &:hover:not(:disabled) .card-face {
      border-color: ${colors.accent};
    }

    &:disabled {
      cursor: default;
    }

    &:disabled .card-image {
      opacity: 0.85;
    }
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

  @media (prefers-reduced-motion: reduce) {
    .card-button,
    .card-inner {
      transition: none;
    }
  }
`
