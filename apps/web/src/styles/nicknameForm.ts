import styled from 'styled-components'

export const NicknameFormContainer = styled.form`
  display: grid;
  gap: 0.75rem;
  width: min(100%, 26rem);
  padding: 1.25rem;
  color: #e7e2d9;
  background: #24262a;
  border: 1px solid #3b3d42;
  border-radius: 1.25rem;

  h2 {
    color: #fff7e7;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 1.5rem;
    letter-spacing: -0.03em;
  }

  label {
    font-weight: 700;
  }

  input {
    width: 100%;
    min-height: 2.75rem;
    padding: 0.6rem 0.8rem;
    color: #fff7e7;
    font: inherit;
    background: #161719;
    border: 1px solid #55565a;
    border-radius: 0.65rem;

    &:focus-visible {
      outline: 3px solid #fff7e7;
      outline-offset: 2px;
      border-color: #f9ce73;
    }

    &[aria-invalid='true'] {
      border-color: #ff9d8f;
    }
  }

  .nickname-rules,
  .nickname-status {
    color: #c6c0b8;
    font-size: 0.9rem;
  }

  .nickname-status:empty,
  .nickname-error:empty {
    display: none;
  }

  .nickname-error {
    color: #ffb4a8;
    font-weight: 700;
  }

  .nickname-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;

    button {
      flex: 1 1 8rem;
      min-height: 2.75rem;
      padding: 0.7rem 0.9rem;
      border-radius: 0.65rem;
      cursor: pointer;
      font-weight: 800;

      &:disabled {
        cursor: not-allowed;
        opacity: 0.6;
      }
    }
  }

  .nickname-primary {
    color: #1d1c1a;
    background: #f9ce73;
    border: 1px solid #f9ce73;

    &:hover:not(:disabled) {
      background: #ffe3a5;
    }
  }

  .nickname-secondary {
    color: #e7e2d9;
    background: transparent;
    border: 1px solid #55565a;

    &:hover:not(:disabled) {
      border-color: #f9ce73;
    }
  }
`
