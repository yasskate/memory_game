import { describe, expect, it } from 'vitest'
import {
  NICKNAME_ERROR_CODES,
  NICKNAME_MAX_LENGTH,
  NICKNAME_MIN_LENGTH,
  RESERVED_NICKNAMES,
  apiErrorSchema,
  nicknameKey,
  nicknameSchema,
  validateNickname,
} from './nickname'
import { PROTOCOL_VERSION } from './protocol'

const code = (input: unknown) => {
  const result = validateNickname(input)
  return result.ok ? null : result.error
}

describe('PROTOCOL_VERSION', () => {
  it('is 1', () => expect(PROTOCOL_VERSION).toBe(1))
})

describe('nickname length', () => {
  it('uses 3 and 20 as limits', () => {
    expect(NICKNAME_MIN_LENGTH).toBe(3)
    expect(NICKNAME_MAX_LENGTH).toBe(20)
  })

  it.each([
    [2, 'nickname-too-short'],
    [3, null],
    [20, null],
    [21, 'nickname-too-long'],
  ])('rejects or accepts %i characters', (length, expected) => {
    expect(code('a'.repeat(length))).toBe(expected)
  })

  it('counts after NFC, so a decomposed accent is one code point', () => {
    const decomposed = 'ña' // n + combining tilde + a = "ña" (2 after NFC)
    expect(decomposed.length).toBe(3)
    expect(code(decomposed)).toBe('nickname-too-short')
    const twentyDecomposed = 'a'.repeat(19) + 'é'
    expect(code(twentyDecomposed)).toBeNull()
  })

  it('counts code points, not UTF-16 units', () => {
    expect(code('a'.repeat(20))).toBeNull()
    // 19 letters + 1 emoji: 20 code points (21 UTF-16 units), so not a length error.
    expect(code('a'.repeat(19) + '\u{1F98A}')).toBe('nickname-invalid-characters')
    // 2 letters + 1 emoji is 3 code points (4 units): also judged as characters, not length.
    expect(code('ab\u{1F98A}')).toBe('nickname-invalid-characters')
    expect(code('a'.repeat(20) + '\u{1F98A}')).toBe('nickname-too-long')
  })

  it('rejects empty and whitespace-only input', () => {
    expect(code('')).toBe('nickname-too-short')
    expect(code('     ')).toBe('nickname-too-short')
  })

  it('rejects non-strings', () => {
    expect(code(42)).toBe('nickname-invalid-characters')
    expect(code(undefined)).toBe('nickname-invalid-characters')
  })
})

describe('nickname spaces and normalization', () => {
  it('trims outer spaces and returns the NFC form', () => {
    const result = validateNickname('  ZorroVeloz42 \t')
    expect(result).toEqual({ ok: true, nickname: 'ZorroVeloz42' })
    const decomposed = validateNickname(' Nin\u0303o ')
    expect(decomposed).toEqual({ ok: true, nickname: 'Niño' })
  })

  it('rejects inner spaces', () => {
    expect(code('Zorro Veloz')).toBe('nickname-has-spaces')
    expect(code('Zorro Veloz')).toBe('nickname-has-spaces')
    expect(code('Zorro\tVeloz')).toBe('nickname-has-spaces')
  })
})

describe('nickname characters', () => {
  it.each(['Abc', 'xyz', 'ÁÉÍÓÚ', 'áéíóú', 'Ññü', 'ÜBER', 'user_1', 'a-b-c', '123', '___', 'ZorroVeloz42'])(
    'accepts %s',
    (nick) => expect(code(nick)).toBeNull(),
  )

  it.each([
    ['Cyrillic ѕ', 'ѕcout'],
    ['Cyrillic а', 'аdmin1'],
    ['Greek ο', 'Pοlo'],
    ['Greek alpha', 'αβγ'],
    ['other accents', 'àèì'],
    ['ç', 'façade'],
    ['dot', 'a.b.c'],
    ['at', 'a@bcd'],
    ['emoji', 'fox🦊'],
    ['punctuation', 'hola!'],
    ['slash', 'a/b/c'],
    ['CJK', '你好你好'],
  ])('rejects %s', (_label, nick) => {
    expect(code(nick)).toBe('nickname-invalid-characters')
  })
})

describe('reserved nicknames', () => {
  it('lists the agreed words', () => {
    expect([...RESERVED_NICKNAMES].sort()).toEqual(
      [
        'admin', 'administrador', 'administrator', 'moderador', 'moderator', 'mod', 'staff',
        'soporte', 'support', 'sistema', 'system', 'root', 'guest', 'invitado', 'anonimo',
        'anónimo', 'anonymous', 'memoclash', 'memo-clash', 'memo_clash', 'null', 'undefined',
        'oficial', 'official',
      ].sort(),
    )
  })

  it.each([...['admin', 'administrador', 'administrator', 'moderador', 'moderator', 'mod', 'staff',
    'soporte', 'support', 'sistema', 'system', 'root', 'guest', 'invitado', 'anonimo',
    'anónimo', 'anonymous', 'memoclash', 'memo-clash', 'memo_clash', 'null', 'undefined',
    'oficial', 'official']])('rejects %s in any case', (word) => {
    const mixed = [...word].map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c)).join('')
    expect(code(word)).toBe('nickname-reserved')
    expect(code(word.toUpperCase())).toBe('nickname-reserved')
    expect(code(mixed)).toBe('nickname-reserved')
  })

  it('rejects a decomposed reserved word and padded input', () => {
    expect(code('ANÓNIMO')).toBe('nickname-reserved')
    expect(code('  Admin  ')).toBe('nickname-reserved')
  })

  it('accepts words that merely contain a reserved word', () => {
    expect(code('admin2')).toBeNull()
    expect(code('moderna')).toBeNull()
  })
})

describe('nicknameSchema', () => {
  it('parses to the normalized nickname', () => {
    expect(nicknameSchema.parse('  Nin\u0303o  ')).toBe('Niño')
  })

  it('reports the stable code as the issue message', () => {
    const result = nicknameSchema.safeParse('ab')
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('nickname-too-short')
    expect(nicknameSchema.safeParse('Admin').error?.issues[0]?.message).toBe('nickname-reserved')
    expect(nicknameSchema.safeParse(7).success).toBe(false)
  })

  it('exposes every error code', () => {
    expect([...NICKNAME_ERROR_CODES].sort()).toEqual(
      ['nickname-has-spaces', 'nickname-invalid-characters', 'nickname-reserved', 'nickname-too-long', 'nickname-too-short'],
    )
  })
})

describe('nicknameKey', () => {
  it('ignores case', () => {
    expect(nicknameKey('Álvaro')).toBe(nicknameKey('álvaro'))
    expect(nicknameKey('Ñandú')).toBe(nicknameKey('ñandú'))
    expect(nicknameKey('ÜBER')).toBe('über')
  })

  it('ignores decomposed vs composed forms', () => {
    expect(nicknameKey('Álvaro')).toBe(nicknameKey('álvaro'))
    expect(nicknameKey('Ñandú')).toBe('ñandú')
  })

  it('trims raw input before building the key', () => {
    expect(nicknameKey('  Ni\u00f1o  ')).toBe(nicknameKey('Ni\u00f1o'))
  })

  it('matches the key of a validated raw nickname', () => {
    const result = validateNickname(' Ni\u00f1o ')
    expect(result.ok && nicknameKey(result.nickname)).toBe(nicknameKey('ni\u00f1o'))
  })

  it('keeps different nicknames different', () => {
    expect(nicknameKey('nino')).not.toBe(nicknameKey('niño'))
    expect(nicknameKey('a_b')).not.toBe(nicknameKey('a-b'))
  })
})

describe('apiErrorSchema', () => {
  it('accepts every stable HTTP error body', () => {
    for (const body of [
      { error: 'invalid-request', details: [{ field: 'nickname', code: 'nickname-reserved' }] },
      { error: 'invalid-request' },
      { error: 'unauthorized' },
      { error: 'nickname-taken' },
      { error: 'forbidden-origin' },
      { error: 'version-unsupported', client: 'old' },
      { error: 'version-unsupported', client: 'new' },
    ]) {
      expect(apiErrorSchema.safeParse(body).success).toBe(true)
    }
  })

  it('rejects unknown errors and bad clients', () => {
    expect(apiErrorSchema.safeParse({ error: 'boom' }).success).toBe(false)
    expect(apiErrorSchema.safeParse({ error: 'version-unsupported' }).success).toBe(false)
    expect(apiErrorSchema.safeParse({ error: 'version-unsupported', client: 'x' }).success).toBe(false)
  })
})
