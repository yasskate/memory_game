import { describe, expect, it } from 'vitest'
import indexHtml from '../../index.html?raw'
import main from '../main.tsx?raw'
import { colors, focus, motion, radii, shadows, spacing, typography } from './tokens'

describe('design tokens (docs/design/design-system.md)', () => {
  it('defines the approved palette, including the phase 5 player colors', () => {
    expect(colors).toMatchObject({
      bg: '#0F1724',
      surface: '#141E33',
      text: '#F3EAD8',
      textSubtle: '#8E9BB5',
      accent: '#E6B85C',
      onAccent: '#1A1408',
      success: '#5EE0B5',
      danger: '#FF8A80',
      player1: '#6CB6FF',
      player2: '#FF9A57',
      scrim: 'rgba(6, 10, 18, 0.72)',
    })
  })

  it('defines typography, spacing, radii, shadows, motion and focus', () => {
    expect(typography.display).toContain('Bricolage Grotesque')
    expect(typography.body).toContain('Inter')
    expect(typography.body).toContain('system-ui')
    expect(spacing).toEqual({ 1: '4px', 2: '8px', 3: '12px', 4: '16px', 5: '24px', 6: '32px', 7: '48px' })
    expect(radii).toMatchObject({ control: '12px', panel: '20px', dialog: '24px', pill: '999px' })
    expect(shadows.dialog).toBe('0 24px 60px rgba(0,0,0,.5)')
    expect(motion).toMatchObject({ fast: '150ms', flip: '450ms', shake: '320ms' })
    expect(focus).toMatchObject({ width: '3px', offset: '3px', color: colors.text })
  })
})

describe('fonts', () => {
  it('imports only the self-hosted latin files of the approved weights', () => {
    const imports = [...main.matchAll(/import '(@fontsource\/[^']+)'/g)].map(match => match[1]).sort()

    expect(imports).toEqual([
      '@fontsource/bricolage-grotesque/latin-600.css',
      '@fontsource/bricolage-grotesque/latin-800.css',
      '@fontsource/inter/latin-400.css',
      '@fontsource/inter/latin-500.css',
      '@fontsource/inter/latin-600.css',
    ])
  })

  it('does not request fonts from third parties', () => {
    expect(indexHtml).not.toMatch(/fonts\.(googleapis|gstatic)\.com/)
  })
})
