import styled from 'styled-components'
import { primaryButton, secondaryButton } from './controls'
import { colors, focus, radii, spacing, touchTarget, typography } from './tokens'

export const NicknameFormContainer = styled.form`
  display: grid;
  gap: ${spacing[3]};
  width: min(100%, 26rem);
  padding: 1.25rem;
  color: ${colors.textMuted};
  background: ${colors.surface};
  border: 1px solid ${colors.border};
  border-radius: ${radii.panel};

  h2 {
    color: ${colors.text};
    font-family: ${typography.display};
    font-size: ${typography.size.subtitle};
    font-weight: ${typography.weight.extrabold};
  }

  label {
    font-weight: 700;
  }

  input {
    width: 100%;
    min-height: ${touchTarget};
    padding: 0.6rem 0.8rem;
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

    &[data-field-state='checking'] {
      border-color: ${colors.accent};
    }

    &[data-field-state='available'] {
      border-color: ${colors.success};
    }

    &[data-field-state='taken'],
    &[data-field-state='error'] {
      border-color: ${colors.danger};
    }
  }

  .nickname-rules,
  .nickname-status {
    color: ${colors.textMuted};
    font-size: 0.9rem;
  }

  .nickname-status:empty,
  .nickname-error:empty {
    display: none;
  }

  .nickname-error {
    color: ${colors.danger};
    font-weight: 700;
  }

  .nickname-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;

    button {
      flex: 1 1 8rem;

      &:disabled {
        cursor: not-allowed;
      }
    }
  }

  .nickname-primary {
    ${primaryButton}
  }

  .nickname-secondary {
    ${secondaryButton}
  }
`
