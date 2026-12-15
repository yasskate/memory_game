import styled from 'styled-components'
import { secondaryButton, segmentedControl } from './controls'
import { colors, focus, radii, spacing, typography } from './tokens'

export const AppContainer = styled.main`
  width: min(100%, 72rem);
  margin: 0 auto;
  padding: clamp(${spacing[4]}, 4vw, ${spacing[6]});

  .app-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: ${spacing[3]} ${spacing[4]};
    margin-bottom: ${spacing[5]};
  }

  .brand {
    display: flex;
    align-items: center;
    gap: ${spacing[3]};
  }

  .brand-logo {
    flex: none;
    width: 40px;
    height: 40px;
  }

  h1 {
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.subtitle};
    font-weight: ${typography.weight.extrabold};
    line-height: ${typography.lineHeight.display};
  }

  h1 span {
    color: ${colors.accent};
  }

  .header-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${spacing[3]};
  }

  .nickname-chip {
    ${secondaryButton}
    gap: ${spacing[2]};
    padding: 0 ${spacing[4]} 0 ${spacing[2]};
    border-radius: ${radii.pill};
  }

  .nickname-chip .initial {
    display: inline-grid;
    place-items: center;
    width: 28px;
    height: 28px;
    color: ${colors.bg};
    background: ${colors.player1};
    border-radius: ${radii.pill};
    font-weight: ${typography.weight.extrabold};
  }

  .nickname-chip .name {
    max-width: 10rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .back-home {
    ${secondaryButton}
  }

  .solo-nav h2 {
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.subtitle};
    font-weight: ${typography.weight.extrabold};

    &:focus-visible {
      outline: ${focus.width} solid ${focus.color};
      outline-offset: ${focus.offset};
    }
  }

  .solo-nav,
  .nickname-screen {
    display: grid;
    justify-items: start;
    gap: ${spacing[4]};
    margin-bottom: ${spacing[4]};
  }

  .language-switch {
    ${segmentedControl}
  }
`
