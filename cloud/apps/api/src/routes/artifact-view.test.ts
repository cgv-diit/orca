import { describe, expect, it } from 'vitest'
import { formatRelativeExpiry, renderViewerPage, renderViewerStatusPage } from './artifact-view.js'

describe('artifact viewer rendering', () => {
  it('formats expiry with the largest two units', () => {
    const now = new Date('2026-06-19T00:00:00.000Z')

    expect(formatRelativeExpiry('2026-07-18T15:32:00.000Z', now)).toBe('in 29d 15h')
    expect(formatRelativeExpiry('2026-06-19T08:23:00.000Z', now)).toBe('in 8h 23min')
    expect(formatRelativeExpiry('2026-06-19T00:05:00.000Z', now)).toBe('in 5min')
  })

  it('renders a human-readable expiry label', () => {
    const html = renderViewerPage(
      {
        version: 1,
        slug: 'abc123',
        title: 'Demo',
        originalFileName: null,
        sourceContentType: 'text/html',
        renderedContentType: 'text/html',
        createdAt: '2026-06-19T00:00:00.000Z',
        updatedAt: '2026-06-19T00:00:00.000Z',
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        byteSize: 123,
        deletedAt: null
      },
      'https://usercontent.test'
    )

    expect(html).toContain('Expires in ')
    expect(html).not.toContain('Expires 2026-')
  })

  it('hides public viewer chrome when embedded in Orca', () => {
    const html = renderViewerPage(
      {
        version: 1,
        slug: 'abc123',
        title: 'Demo',
        originalFileName: null,
        sourceContentType: 'text/html',
        renderedContentType: 'text/html',
        createdAt: '2026-06-19T00:00:00.000Z',
        updatedAt: '2026-06-19T00:00:00.000Z',
        expiresAt: '2026-07-19T00:00:00.000Z',
        byteSize: 123,
        deletedAt: null
      },
      'https://usercontent.test',
      { embedded: true }
    )

    expect(html).toContain('<div class="shell embedded">')
    expect(html).toContain('.shell.embedded .topbar{display:none}')
  })

  it('renders a quiet deleted status page', () => {
    const html = renderViewerStatusPage('deleted', { ttlHours: 720 })
    expect(html).toContain('This artifact share link was deleted')
    expect(html).toContain('Back to Orca Artifacts Share')
    expect(html).toContain('FAQ')
    expect(html).toContain('after 30 days')
    expect(html).not.toContain('artifact_deleted')
  })
})
