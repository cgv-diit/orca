import { describe, expect, it } from 'vitest'
import {
  renderSkillShareLandingPage,
  skillShareLandingContentSecurityPolicy
} from './skill-share-landing-page.js'

describe('skill share landing page', () => {
  it('renders a branded metadata-free Orca handoff', () => {
    const page = renderSkillShareLandingPage('share_1')

    expect(page).toContain('aria-label="Orca"')
    expect(page).toContain('Open this skill bundle in Orca')
    expect(page).toContain('orca://skills/share/share_1')
    expect(page).toContain('https://onorca.dev/download')
    expect(page).not.toContain('<script')
  })

  it('encodes identifiers before placing them in the deep link', () => {
    expect(renderSkillShareLandingPage('share/unsafe')).toContain(
      'orca://skills/share/share%2Funsafe'
    )
  })

  it('keeps the page isolated from external content', () => {
    const policy = skillShareLandingContentSecurityPolicy()

    expect(policy).toContain("default-src 'none'")
    expect(policy).toContain("form-action 'none'")
    expect(policy).toContain("frame-ancestors 'none'")
  })
})
