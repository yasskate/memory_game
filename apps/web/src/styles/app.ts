import styled from 'styled-components'
import { segmentedControl } from './controls'
import { colors, spacing, typography } from './tokens'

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

  .language-switch {
    ${segmentedControl}
  }
`
