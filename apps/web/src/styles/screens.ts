import styled from 'styled-components'
import { primaryButton, secondaryButton, segmentedControl } from './controls'
import { colors, focus, radii, spacing, touchTarget, typography } from './tokens'

/** Shared layout of the home, challenge and room screens: one column, mobile first. */
export const ScreenContainer = styled.section.attrs<{ 'data-screen'?: string }>({ 'data-screen': '' })`
  display: grid;
  gap: ${spacing[4]};
  width: min(100%, 48rem);
  margin: 0 auto;
  color: ${colors.textMuted};

  h2 {
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.subtitle};
    font-weight: ${typography.weight.extrabold};
    line-height: ${typography.lineHeight.display};

    &:focus-visible {
      outline: ${focus.width} solid ${focus.color};
      outline-offset: ${focus.offset};
    }
  }

  .difficulty-switch {
    ${segmentedControl}
    justify-self: start;
  }

  .mode-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: ${spacing[3]};

    @media (min-width: 48rem) {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  .mode-card,
  .panel {
    display: flex;
    flex-direction: column;
    gap: ${spacing[3]};
    padding: ${spacing[4]};
    background: ${colors.surface};
    border: 1px solid ${colors.border};
    border-radius: ${radii.panel};
  }

  .mode-card h3 {
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.subtitle};
    font-weight: ${typography.weight.extrabold};
  }

  .mode-card p {
    flex: 1;
  }

  .badge {
    align-self: flex-start;
    padding: ${spacing[1]} ${spacing[3]};
    color: ${colors.textSubtle};
    border: 1px solid ${colors.border};
    border-radius: ${radii.pill};
    font-size: ${typography.size.label};
    font-weight: ${typography.weight.semibold};
    letter-spacing: ${typography.labelSpacing};
    text-transform: uppercase;
  }

  .primary {
    ${primaryButton}
  }

  .secondary {
    ${secondaryButton}
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: ${spacing[3]};
  }

  a.secondary {
    text-decoration: none;
  }

  .link-field {
    width: 100%;
    min-height: ${touchTarget};
    padding: 0 ${spacing[3]};
    color: ${colors.text};
    font: inherit;
    background: ${colors.bg};
    border: 1px solid ${colors.borderStrong};
    border-radius: ${radii.control};

    &:focus-visible {
      outline: ${focus.width} solid ${focus.color};
      outline-offset: ${focus.offset};
      border-color: ${colors.accent};
    }
  }

  label {
    color: ${colors.textSubtle};
    font-size: ${typography.size.label};
    font-weight: ${typography.weight.semibold};
    letter-spacing: ${typography.labelSpacing};
    text-transform: uppercase;
  }

  .banner {
    padding: ${spacing[3]} ${spacing[4]};
    color: ${colors.text};
    border-radius: ${radii.control};
  }

  .banner[data-tone='success'] {
    background: ${colors.successBg};
    border: 1px solid ${colors.success};
  }

  .banner[data-tone='danger'] {
    background: ${colors.dangerBg};
    border: 1px solid ${colors.danger};
  }

  .banner:empty {
    display: none;
  }

  @media (max-width: 30rem) {
    .actions > * {
      flex: 1 1 100%;
    }
  }
`
