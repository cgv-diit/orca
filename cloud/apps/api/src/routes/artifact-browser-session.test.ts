import { webcrypto } from 'node:crypto'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config.js'
import { renderArtifactBrowserAuthScript } from './artifact-browser-auth.js'
import { renderArtifactUploadPage } from './artifact-upload-page.js'

const SESSION_KEY = 'orca-share-auth-session'

describe('artifact browser session', () => {
  afterEach(() => vi.useRealTimers())

  it('single-flights concurrent refreshes for one rotating token', async () => {
    let resolveRefresh!: (response: Response) => void
    const fetchMock = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveRefresh = resolve
      })
    )
    const harness = authHarness(fetchMock)

    const first = harness.auth.accessToken()
    const second = harness.auth.accessToken()
    expect(fetchMock).toHaveBeenCalledOnce()

    const refreshed = refreshedSession()
    resolveRefresh(Response.json(refreshed))
    await expect(Promise.all([first, second])).resolves.toEqual(['access-new', 'access-new'])
    expect(harness.session()).toEqual(refreshed)
  })

  it('retains the session on transient refresh failures and clears an explicit invalid token', async () => {
    const unavailable = authHarness(
      vi.fn().mockResolvedValue(Response.json({ error: 'temporary_failure' }, { status: 503 }))
    )
    await expect(unavailable.auth.initialize()).resolves.toMatchObject({
      refreshToken: 'refresh-old'
    })
    await expect(unavailable.auth.accessToken()).rejects.toThrow('Orca authentication failed.')
    expect(unavailable.session()?.refreshToken).toBe('refresh-old')

    const invalid = authHarness(
      vi.fn().mockResolvedValue(Response.json({ error: 'invalid_refresh_token' }, { status: 401 }))
    )
    await expect(invalid.auth.accessToken()).resolves.toBeNull()
    expect(invalid.session()).toBeNull()
  })

  it('aborts a stalled refresh without discarding the session', async () => {
    vi.useFakeTimers()
    let requestSignal: AbortSignal | undefined
    const fetchMock = vi.fn().mockImplementation((_url, init: RequestInit) => {
      requestSignal = init.signal as AbortSignal
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason))
      })
    })
    const harness = authHarness(fetchMock)
    const access = harness.auth.accessToken()
    const rejected = expect(access).rejects.toThrow('Orca authentication timed out.')

    await vi.advanceTimersByTimeAsync(15_000)
    await rejected
    expect(requestSignal?.aborted).toBe(true)
    expect(harness.session()?.refreshToken).toBe('refresh-old')
  })

  it('latches create synchronously across click, Enter, and form submit', async () => {
    let resolveAccess!: (token: string) => void
    const accessToken = vi.fn().mockReturnValue(
      new Promise<string>((resolve) => {
        resolveAccess = resolve
      })
    )
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        artifact: { expiresAt: new Date(Date.now() + 60_000).toISOString(), slug: 'artifact-1' },
        editToken: 'ocet_test',
        shareUrl: 'https://share.test/a/artifact-1'
      })
    )
    const page = uploadHarness(accessToken, fetchMock)
    page.fileInput.files = [artifactFile()]
    page.fileInput.dispatch('change', {})

    page.modalCreate.dispatch('click', {})
    page.titleInput.dispatch('keydown', { key: 'Enter', preventDefault() {} })
    page.uploadForm.dispatch('submit', { preventDefault() {} })
    expect(accessToken).toHaveBeenCalledOnce()

    resolveAccess('access-token')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
  })

  it('aborts a stalled artifact create and releases the create latch', async () => {
    vi.useFakeTimers()
    let requestSignal: AbortSignal | undefined
    const fetchMock = vi.fn().mockImplementation((_url, init: RequestInit) => {
      requestSignal = init.signal as AbortSignal
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason))
      })
    })
    const page = uploadHarness(vi.fn().mockResolvedValue('access-token'), fetchMock)
    page.fileInput.files = [artifactFile()]
    page.fileInput.dispatch('change', {})
    page.modalCreate.dispatch('click', {})

    await vi.advanceTimersByTimeAsync(20_000)
    expect(requestSignal?.aborted).toBe(true)
    expect(page.modalStatus.textContent).toBe('Request timed out. Try again.')
    expect(page.modalCreate.disabled).toBe(false)
  })

  it('reuses an artifact create key for retries and rotates it when the request changes', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockImplementation(async () => artifactCreateResponse())
    const page = uploadHarness(vi.fn().mockResolvedValue('access-token'), fetchMock)
    page.fileInput.files = [artifactFile()]
    page.fileInput.dispatch('change', {})

    page.modalCreate.dispatch('click', {})
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(page.modalCreate.disabled).toBe(false))
    page.modalCreate.dispatch('click', {})
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    const firstKey = requestIdempotencyKey(fetchMock, 0)
    expect(firstKey).not.toBe('')
    expect(firstKey).toBe(requestIdempotencyKey(fetchMock, 1))
    await vi.waitFor(() => expect(page.modalCreate.disabled).toBe(false))

    page.titleInput.value = 'Updated title'
    page.titleInput.dispatch('input', {})
    page.modalCreate.dispatch('click', {})
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    const changedRequestKey = requestIdempotencyKey(fetchMock, 2)
    expect(changedRequestKey).not.toBe(firstKey)

    await vi.waitFor(() => expect(page.modalCreate.disabled).toBe(false))
    page.modalCreate.dispatch('click', {})
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4))
    expect(requestIdempotencyKey(fetchMock, 3)).not.toBe(changedRequestKey)
  })
})

function authHarness(fetchMock: ReturnType<typeof vi.fn>) {
  const storage = new MemoryStorage()
  storage.setItem(SESSION_KEY, JSON.stringify(expiredSession()))
  const location = { hash: '', origin: 'https://share.test', pathname: '/', search: '' }
  const window = { location } as unknown as {
    location: typeof location
    orcaShareAuth: {
      accessToken(): Promise<string | null>
      initialize(): Promise<Record<string, unknown> | null>
    }
  }
  vm.runInNewContext(scriptBody(renderArtifactBrowserAuthScript(config())), {
    AbortController,
    TextEncoder,
    URL,
    URLSearchParams,
    btoa,
    clearTimeout,
    crypto: webcrypto,
    fetch: fetchMock,
    history: { replaceState() {} },
    location,
    sessionStorage: storage,
    setTimeout,
    window
  })
  return {
    auth: window.orcaShareAuth,
    session: () => JSON.parse(storage.getItem(SESSION_KEY) ?? 'null') as Record<string, unknown> | null
  }
}

function uploadHarness(
  accessToken: ReturnType<typeof vi.fn>,
  fetchMock: ReturnType<typeof vi.fn>
) {
  const elements = new Map<string, FakeElement>()
  const element = (id: string): FakeElement => {
    const existing = elements.get(id)
    if (existing) return existing
    const created = new FakeElement()
    elements.set(id, created)
    return created
  }
  const document = {
    addEventListener() {},
    body: { append() {} },
    createElement: () => new FakeElement(),
    execCommand: () => true,
    querySelector: (selector: string) => element(selector.slice(1)),
    querySelectorAll: () => []
  }
  const window = {
    orcaShareAuth: {
      accessToken,
      beginSignIn: async () => {},
      initialize: async () => ({ cloud: { email: 'test@example.com' } }),
      signOut: async () => {}
    }
  }
  const scripts = [...renderArtifactUploadPage(config()).matchAll(/<script>([\s\S]*?)<\/script>/g)]
  vm.runInNewContext(scripts.at(-1)?.[1] ?? '', {
    AbortController,
    URL,
    clearTimeout,
    confirm: () => true,
    crypto: webcrypto,
    document,
    encodeURIComponent,
    fetch: fetchMock,
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout,
    window
  })
  return {
    fileInput: element('fileInput'),
    modalCreate: element('modalCreate'),
    modalStatus: element('modalStatus'),
    titleInput: element('titleInput'),
    uploadForm: element('uploadForm')
  }
}

function requestIdempotencyKey(fetchMock: ReturnType<typeof vi.fn>, call: number): string {
  const init = fetchMock.mock.calls[call]?.[1] as RequestInit | undefined
  const headers = init?.headers as Record<string, string> | undefined
  return headers?.['idempotency-key'] ?? ''
}

function artifactCreateResponse(): Response {
  return Response.json({
    artifact: { expiresAt: new Date(Date.now() + 60_000).toISOString(), slug: 'artifact-1' },
    editToken: 'ocet_test',
    shareUrl: 'https://share.test/a/artifact-1'
  })
}

class MemoryStorage {
  private readonly values = new Map<string, string>()
  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }
  removeItem(key: string): void {
    this.values.delete(key)
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

class FakeElement {
  readonly classList = new FakeClassList()
  readonly dataset: Record<string, string> = {}
  readonly listeners = new Map<string, Array<(event: any) => unknown>>()
  readonly style: Record<string, string> = {}
  disabled = false
  files: unknown[] | null = null
  href = ''
  innerHTML = ''
  textContent = ''
  value = ''
  addEventListener(type: string, listener: (event: any) => unknown): void {
    const listeners = this.listeners.get(type) ?? []
    listeners.push(listener)
    this.listeners.set(type, listeners)
  }
  dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
  click(): void {}
  focus(): void {}
  remove(): void {}
  removeAttribute(): void {}
  select(): void {}
  setAttribute(): void {}
}

class FakeClassList {
  private readonly values = new Set<string>()
  add(value: string): void {
    this.values.add(value)
  }
  contains(value: string): boolean {
    return this.values.has(value)
  }
  remove(value: string): void {
    this.values.delete(value)
  }
  toggle(value: string): boolean {
    if (this.values.has(value)) {
      this.values.delete(value)
      return false
    }
    this.values.add(value)
    return true
  }
}

function artifactFile() {
  return { name: 'artifact.html', size: 20, text: async () => '<h1>Artifact</h1>' }
}

function expiredSession() {
  return { accessToken: 'access-old', expiresAt: 0, refreshToken: 'refresh-old' }
}

function refreshedSession() {
  return { accessToken: 'access-new', expiresAt: Date.now() + 600_000, refreshToken: 'refresh-new' }
}

function config() {
  return loadConfig({
    ORCA_CLOUD_AUTH_BASE_URL: 'https://auth.test',
    ORCA_SHARE_BASE_URL: 'https://share.test'
  })
}

function scriptBody(markup: string): string {
  return markup.replace(/^<script>/, '').replace(/<\/script>$/, '')
}
