import { createGlobalStyle } from 'styled-components'
import { colors, focus, typography } from './tokens'

const GlobalStyle = createGlobalStyle`
  * {
    margin: 0;
    padding: 0;
    box-sizing: border-box;
  }

  :root {
    background: ${colors.bg};
    color: ${colors.text};
    font-family: ${typography.body};
    font-size: ${typography.size.body};
    line-height: ${typography.lineHeight.text};
  }

  body {
    min-width: 20rem;
    min-height: 100dvh;
    background: ${colors.bg};
  }

  button {
    font: inherit;
  }

  button:focus-visible {
    outline: ${focus.width} solid ${focus.color};
    outline-offset: ${focus.offset};
  }

  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }
`

export default GlobalStyle
