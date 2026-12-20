import { describe, expect, it } from 'vitest'
import { assertWriteAllowed, isLocalSupabaseUrl } from './guard'

describe('isLocalSupabaseUrl', () => {
  it('accepts localhost and loopback addresses', () => {
    expect(isLocalSupabaseUrl('http://127.0.0.1:54321')).toBe(true)
    expect(isLocalSupabaseUrl('http://localhost:54321')).toBe(true)
    expect(isLocalSupabaseUrl('http://[::1]:54321')).toBe(true)
  })

  it('rejects remote, missing, or malformed URLs', () => {
    expect(isLocalSupabaseUrl('https://abcdef.supabase.co')).toBe(false)
    expect(isLocalSupabaseUrl('https://127.0.0.1.evil.test')).toBe(false)
    expect(isLocalSupabaseUrl('')).toBe(false)
    expect(isLocalSupabaseUrl(undefined)).toBe(false)
    expect(isLocalSupabaseUrl('not-a-url')).toBe(false)
  })
})

describe('assertWriteAllowed', () => {
  it('allows localhost writes without --prod', () => {
    expect(() =>
      assertWriteAllowed('test', { url: 'http://127.0.0.1:54321', argv: [] })
    ).not.toThrow()
  })

  it('blocks non-local writes without --prod', () => {
    expect(() =>
      assertWriteAllowed('test', { url: 'https://proj.supabase.co', argv: ['--apply'] })
    ).toThrow(/refusing to write to non-local SUPABASE_URL/)
  })

  it('allows non-local writes when --prod is passed', () => {
    expect(() =>
      assertWriteAllowed('test', {
        url: 'https://proj.supabase.co',
        argv: ['--apply', '--prod'],
      })
    ).not.toThrow()
  })

  it('requires extra force flag for non-idempotent one-off scripts', () => {
    expect(() =>
      assertWriteAllowed('one-off', {
        url: 'http://127.0.0.1:54321',
        argv: ['--apply'],
        requireForceFlag: '--force-rerun',
      })
    ).toThrow(/--force-rerun/)

    expect(() =>
      assertWriteAllowed('one-off', {
        url: 'http://127.0.0.1:54321',
        argv: ['--apply', '--force-rerun'],
        requireForceFlag: '--force-rerun',
      })
    ).not.toThrow()
  })

  it('throws when SUPABASE_URL is missing', () => {
    expect(() => assertWriteAllowed('test', { url: '', argv: ['--prod'] })).toThrow(
      /SUPABASE_URL is not set/
    )
  })
})
