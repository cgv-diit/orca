import { describe, expect, it } from 'vitest'
import { authorizeRequestSource } from './authorize-request-source.js'

describe('authorize request source', () => {
  it('uses the client hop appended by Google Front End', () => {
    expect(
      authorizeRequestSource('spoofed, 198.51.100.9, 35.191.0.1', '10.0.0.1')
    ).toBe('198.51.100.9')
    expect(
      authorizeRequestSource(
        'spoofed-one, spoofed-two, 203.0.113.8, 130.211.0.1',
        '10.0.0.1'
      )
    ).toBe('203.0.113.8')
  })

  it('does not trust a caller-supplied single-hop header outside Google Front End', () => {
    expect(authorizeRequestSource('spoofed', '127.0.0.1')).toBe('127.0.0.1')
    expect(authorizeRequestSource(undefined, '127.0.0.1')).toBe('127.0.0.1')
  })
})
