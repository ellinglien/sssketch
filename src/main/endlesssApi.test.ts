import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { RiffLibraryResolvedRiff } from '@shared/riffLibraryTypes'

vi.mock('electron', () => ({
  app: {
    getPath: () => globalThis.__testUserDataDir,
    getVersion: () => '0.0.0-test'
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s), // no real encryption needed for tests
    decryptString: (b: Buffer) => b.toString()
  }
}))

// File-level default so every test has a valid userData dir for
// safeStorage/persistSession to write into, even tests that don't care
// about persistence themselves (the login describe below).
let defaultUserDataDir: string

beforeEach(() => {
  defaultUserDataDir = mkdtempSync(join(tmpdir(), 'sssketch-endlesss-test-'))
  ;(globalThis as unknown as { __testUserDataDir: string }).__testUserDataDir = defaultUserDataDir
})

afterEach(() => {
  rmSync(defaultUserDataDir, { recursive: true, force: true })
})

describe('endlesssApi login', () => {
  beforeEach(() => {
    // Same rationale as the persistence describe below: the module caches
    // currentSession/sessionLoadAttempted at module scope, shared across
    // every test in this file by default. None of these tests currently
    // assert on session state, but resetting keeps that true rather than
    // relying on it by accident for whoever adds the next test here.
    vi.resetModules()
  })

  it('loginWithCredentials returns a session on a valid response', async () => {
    const { loginWithCredentials } = await import('./endlesssApi')
    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://api.endlesss.fm/auth/login')
      expect(init?.method).toBe('POST')
      expect(JSON.parse(init!.body as string)).toEqual({
        username: 'elling',
        password: 'hunter2'
      })
      return new Response(
        JSON.stringify({
          token: 'tok_abc',
          password: 'sess_pw_xyz',
          user_id: 'user_123',
          expires: 1999999999000
        }),
        { status: 200 }
      )
    })
    const result = await loginWithCredentials('elling', 'hunter2', fakeFetch as typeof fetch)
    expect(result).toEqual({
      ok: true,
      session: {
        token: 'tok_abc',
        password: 'sess_pw_xyz',
        userId: 'user_123',
        username: 'elling',
        expires: 1999999999000
      }
    })
  })

  it('loginWithCredentials surfaces the backend error message on bad credentials', async () => {
    const { loginWithCredentials } = await import('./endlesssApi')
    const fakeFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: 'invalid username or password' }), { status: 401 })
    )
    const result = await loginWithCredentials('elling', 'wrong', fakeFetch as typeof fetch)
    expect(result).toEqual({ ok: false, error: 'invalid username or password' })
  })

  it('loginWithCredentials falls back to a generic message when the backend gives none', async () => {
    const { loginWithCredentials } = await import('./endlesssApi')
    const fakeFetch = vi.fn(async () => new Response('not json', { status: 401 }))
    const result = await loginWithCredentials('elling', 'wrong', fakeFetch as typeof fetch)
    expect(result).toEqual({
      ok: false,
      error: "couldn't log in — check your username and password"
    })
  })

  it('loginWithCredentials reports a network failure distinctly', async () => {
    const { loginWithCredentials } = await import('./endlesssApi')
    const fakeFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    const result = await loginWithCredentials('elling', 'hunter2', fakeFetch as typeof fetch)
    expect(result).toEqual({ ok: false, error: "couldn't reach Endlesss — check your connection" })
  })
})

describe('endlesssApi session persistence', () => {
  let userDataDir: string

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'sssketch-endlesss-test-'))
    ;(globalThis as unknown as { __testUserDataDir: string }).__testUserDataDir = userDataDir
    // The module caches currentSession/sessionLoadAttempted at module scope,
    // and vitest's default module cache is shared across every test in this
    // file (including the login describe above) -- without this, a session
    // from an earlier test leaks into later tests via that cache.
    vi.resetModules()
  })

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true })
  })

  it('getAuthStatus reports logged-out when no session has ever been saved', async () => {
    const { getAuthStatus } = await import('./endlesssApi')
    expect(getAuthStatus()).toEqual({ loggedIn: false })
  })

  it('a successful login persists a session that getAuthStatus picks up', async () => {
    const { loginWithCredentials, getAuthStatus } = await import('./endlesssApi')
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            token: 't',
            password: 'p',
            user_id: 'u1',
            expires: Date.now() + 1000 * 60 * 60 * 24
          }),
          { status: 200 }
        )
    )
    await loginWithCredentials('elling', 'hunter2', fakeFetch as typeof fetch)
    const status = getAuthStatus()
    expect(status.loggedIn).toBe(true)
    if (status.loggedIn) {
      expect(status.userId).toBe('u1')
    }
  })

  it('getAuthStatus reports logged-out once expires is in the past', async () => {
    const { loginWithCredentials, getAuthStatus } = await import('./endlesssApi')
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ token: 't', password: 'p', user_id: 'u1', expires: Date.now() - 1000 }),
          { status: 200 }
        )
    )
    await loginWithCredentials('elling', 'hunter2', fakeFetch as typeof fetch)
    expect(getAuthStatus()).toEqual({ loggedIn: false })
  })

  it('logout clears both the in-memory and persisted session', async () => {
    const { loginWithCredentials, getAuthStatus, logout } = await import('./endlesssApi')
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            token: 't',
            password: 'p',
            user_id: 'u1',
            expires: Date.now() + 1000 * 60 * 60 * 24
          }),
          { status: 200 }
        )
    )
    await loginWithCredentials('elling', 'hunter2', fakeFetch as typeof fetch)
    expect(getAuthStatus().loggedIn).toBe(true)
    logout()
    expect(getAuthStatus()).toEqual({ loggedIn: false })
  })

  it('session persists across a fresh module load (proves the file round-trip, not just in-memory state)', async () => {
    const { loginWithCredentials } = await import('./endlesssApi')
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            token: 't',
            password: 'p',
            user_id: 'u1',
            expires: Date.now() + 1000 * 60 * 60 * 24
          }),
          { status: 200 }
        )
    )
    await loginWithCredentials('elling', 'hunter2', fakeFetch as typeof fetch)

    vi.resetModules()
    ;(globalThis as unknown as { __testUserDataDir: string }).__testUserDataDir = userDataDir
    const { getAuthStatus } = await import('./endlesssApi')
    const status = getAuthStatus()
    expect(status.loggedIn).toBe(true)
    if (status.loggedIn) {
      expect(status.userId).toBe('u1')
    }
  })
})

function rawStemDoc(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    _id: 'stem_1',
    cdn_attachments: {
      oggAudio: {
        endpoint: 'ndls-att0.fra1.digitaloceanspaces.com',
        key: 'attachments/oggAudio/1/abc',
        url: 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc',
        mime: 'audio/ogg',
        length: 12345
      }
    },
    bps: 2.0,
    length16ths: 64,
    originalPitch: 0,
    barLength: 4,
    presetName: '808 Kick',
    creatorUserName: 'elling',
    primaryColour: 'ff0000',
    sampleRate: 44100,
    created: 1700000000000,
    isDrum: true,
    isNote: false,
    isBass: false,
    isMic: false,
    ...overrides
  }
}

function rawRiffDoc(
  stemId: string,
  overrides: Partial<Record<string, unknown>> = {}
): Record<string, unknown> {
  return {
    _id: 'riff_1',
    state: {
      bps: 2.0,
      barLength: 4,
      playback: [
        { slot: { current: { on: true, currentLoop: stemId, gain: 0.8 } } },
        ...Array.from({ length: 7 }, () => ({ slot: {} }))
      ]
    },
    userName: 'elling',
    created: 1700000000000,
    root: 0,
    scale: 5,
    ...overrides
  }
}

describe('endlesssApi shared feed', () => {
  it('listSharedFeed parses a real-shaped response into riff summaries', async () => {
    const { listSharedFeed } = await import('./endlesssApi')
    const fakeFetch = vi.fn(async (url: string) => {
      expect(url).toBe('https://api.endlesss.fm/api/v3/feed/shared_by/elling?size=20&from=0')
      return new Response(
        JSON.stringify({
          data: [
            {
              _id: 'shared_1',
              doc_id: 'riff_1',
              action_timestamp: 1700000000000,
              title: 'a cool riff',
              rifff: rawRiffDoc('stem_1'),
              loops: [rawStemDoc(), null, null, null, null, null, null, null],
              image: false,
              private: false
            }
          ]
        }),
        { status: 200 }
      )
    })
    const page = await listSharedFeed('elling', 0, 20, fakeFetch as typeof fetch)
    expect(page.riffs).toHaveLength(1)
    expect(page.riffs[0]).toMatchObject({
      riffCID: 'riff_1',
      userName: 'elling',
      stemCount: 1,
      cachedStemCount: 0
    })
  })

  it("listSharedFeed tolerates null entries in a riff's own loops array", async () => {
    const { listSharedFeed } = await import('./endlesssApi')
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                _id: 'shared_1',
                doc_id: 'riff_1',
                action_timestamp: 1700000000000,
                title: 'x',
                rifff: rawRiffDoc('stem_1'),
                loops: [null, null, rawStemDoc(), null, null, null, null, null],
                image: false
              }
            ]
          }),
          { status: 200 }
        )
    )
    const page = await listSharedFeed('elling', 0, 20, fakeFetch as typeof fetch)
    expect(page.riffs[0].stemCount).toBe(1)
  })

  // An empty page from a request that failed is not the feed's end: marked,
  // so riffLibrarySync.ts doesn't mark the feed fully synced on it.
  it('listSharedFeed marks a page whose request failed, and not a real empty one', async () => {
    const { listSharedFeed } = await import('./endlesssApi')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      for (const fail of [
        async () => new Response('busy', { status: 503 }),
        async () => Promise.reject(new TypeError('fetch failed')),
        async () => Promise.reject(new DOMException('aborted', 'AbortError')),
        async () => new Response('<html>', { status: 200 })
      ]) {
        const page = await listSharedFeed('elling', 100, 20, vi.fn(fail) as typeof fetch)
        expect(page).toEqual({
          riffs: [],
          hasMore: false,
          nextOffset: 100,
          failed: { reason: 'error' }
        })
      }
    } finally {
      errors.mockRestore()
    }
    const end = await listSharedFeed(
      'elling',
      100,
      20,
      vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as typeof fetch
    )
    expect(end).toEqual({ riffs: [], hasMore: false, nextOffset: 100 })
  })
})

describe('endlesssApi jam listing', () => {
  async function loggedInFetch(loginResponse: Record<string, unknown> = {}): Promise<typeof fetch> {
    const { loginWithCredentials } = await import('./endlesssApi')
    const fakeLoginFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            token: 't',
            password: 'p',
            user_id: 'u1',
            expires: Date.now() + 1000 * 60 * 60 * 24,
            ...loginResponse
          }),
          { status: 200 }
        )
    )
    await loginWithCredentials('elling', 'hunter2', fakeLoginFetch as typeof fetch)
    return fakeLoginFetch as typeof fetch
  }

  it('listJams returns an empty list when not logged in', async () => {
    const { listJams, logout } = await import('./endlesssApi')
    logout()
    const jams = await listJams(vi.fn() as unknown as typeof fetch)
    expect(jams).toEqual([])
  })

  it('listJams fetches membership then a display name per jam', async () => {
    await loggedInFetch()
    const { listJams } = await import('./endlesssApi')
    const calls: string[] = []
    const fakeFetch = vi.fn(async (url: string) => {
      calls.push(url)
      if (url.includes('_design/membership')) {
        return new Response(
          JSON.stringify({
            total_rows: 1,
            rows: [{ id: 'jam_abc', key: '2020-09-23T13:04:02.375Z' }]
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('/Profile')) {
        return new Response(JSON.stringify({ displayName: 'My Cool Jam' }), { status: 200 })
      }
      throw new Error(`unexpected URL: ${url}`)
    })
    const jams = await listJams(fakeFetch as typeof fetch)
    expect(jams).toEqual([
      { jamCID: 'elling', name: 'elling', lastRiffTime: 0 },
      { jamCID: 'jam_abc', name: 'My Cool Jam', lastRiffTime: 0 }
    ])
    expect(calls[0]).toBe(
      'https://data.endlesss.fm/user_appdata$elling/_design/membership/_view/getMembership'
    )
    expect(calls[1]).toBe('https://data.endlesss.fm/user_appdata$jam_abc/Profile')
  })

  it('listJams falls back to the raw jam ID as the name if the profile fetch fails', async () => {
    await loggedInFetch()
    const { listJams } = await import('./endlesssApi')
    const fakeFetch = vi.fn(async (url: string) => {
      if (url.includes('_design/membership')) {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'jam_abc', key: 'x' }] }),
          { status: 200 }
        )
      }
      return new Response('not found', { status: 404 })
    })
    const jams = await listJams(fakeFetch as typeof fetch)
    expect(jams).toEqual([
      { jamCID: 'elling', name: 'elling', lastRiffTime: 0 },
      { jamCID: 'jam_abc', name: 'jam_abc', lastRiffTime: 0 }
    ])
  })

  // The solo jam is the account's own db; Endlesss's membership view doesn't list it.
  it("listJams adds the account's solo jam, once, even when membership lists it", async () => {
    await loggedInFetch()
    const { listJams } = await import('./endlesssApi')
    const membership = (rows: { id: string }[]): typeof fetch =>
      vi.fn(async (url: string) =>
        url.includes('_design/membership')
          ? new Response(JSON.stringify({ total_rows: rows.length, rows }), { status: 200 })
          : new Response(JSON.stringify({ displayName: 'Shown Name' }), { status: 200 })
      ) as unknown as typeof fetch
    expect(await listJams(membership([]))).toEqual([
      { jamCID: 'elling', name: 'elling', lastRiffTime: 0 }
    ])
    expect(await listJams(membership([{ id: 'elling' }, { id: 'jam_abc' }]))).toEqual([
      { jamCID: 'elling', name: 'Shown Name', lastRiffTime: 0 },
      { jamCID: 'jam_abc', name: 'Shown Name', lastRiffTime: 0 }
    ])
  })
})

describe('endlesssApi riff listing in a jam', () => {
  it('listRiffsInJam returns a failed empty page when not logged in', async () => {
    const { listRiffsInJam, logout } = await import('./endlesssApi')
    logout()
    const page = await listRiffsInJam('jam_abc', {}, vi.fn() as unknown as typeof fetch)
    // Not the jam's end: a sync must not mark it complete on this.
    expect(page).toEqual({
      riffs: [],
      hasMore: false,
      nextOffset: 0,
      failed: { reason: 'logged-out' }
    })
  })

  // Why a page failed, so a sync can say "log in to sync" or back off from a
  // 429 instead of going on asking.
  it('listRiffsInJam says why a page failed: a 429 (with its retry-after), a 401, a cancel', async () => {
    const { loginWithCredentials, listRiffsInJam } = await import('./endlesssApi')
    await loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ token: 't', password: 'p', user_id: 'u1', expires: Date.now() + 1e6 }),
            { status: 200 }
          )
      ) as unknown as typeof fetch
    )
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const limited = await listRiffsInJam(
        'jam_abc',
        { offset: 200 },
        vi.fn(
          async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '120' } })
        ) as unknown as typeof fetch
      )
      expect(limited.failed).toEqual({ reason: 'rate-limited', retryAfterMs: 120_000 })
      const noHeader = await listRiffsInJam(
        'jam_abc',
        {},
        vi.fn(async () => new Response('slow down', { status: 429 })) as unknown as typeof fetch
      )
      expect(noHeader.failed).toEqual({ reason: 'rate-limited' })
      const controller = new AbortController()
      const cancelled = await listRiffsInJam(
        'jam_abc',
        {},
        vi.fn(async () => {
          controller.abort()
          throw new DOMException('aborted', 'AbortError')
        }) as unknown as typeof fetch,
        controller.signal
      )
      expect(cancelled.failed).toEqual({ reason: 'cancelled' })
      // Last: a 401 the account's own view also gets ends the session.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const unauthorised = await listRiffsInJam(
        'jam_abc',
        {},
        vi.fn(async () => new Response('no', { status: 401 })) as unknown as typeof fetch
      )
      warn.mockRestore()
      expect(unauthorised.failed).toEqual({ reason: 'logged-out' })
    } finally {
      errors.mockRestore()
    }
  })

  it('listRiffsInJam parses the rifffLoopsByCreateTime view response', async () => {
    const { loginWithCredentials, listRiffsInJam } = await import('./endlesssApi')
    await loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              token: 't',
              password: 'p',
              user_id: 'u1',
              expires: Date.now() + 1000 * 60 * 60 * 24
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch
    )
    const fakeFetch = vi.fn(async (url: string) => {
      expect(url).toBe(
        'https://data.endlesss.fm/user_appdata$jam_abc/_design/types/_view/rifffLoopsByCreateTime?descending=true&limit=50&skip=0'
      )
      return new Response(
        JSON.stringify({
          total_rows: 1,
          rows: [{ id: 'riff_1', key: 1700000000000, value: ['stem_1', 'stem_2'] }]
        }),
        { status: 200 }
      )
    })
    const page = await listRiffsInJam('jam_abc', { limit: 50 }, fakeFetch as typeof fetch)
    expect(page.riffs).toEqual([
      {
        riffCID: 'riff_1',
        creationTime: 1700000000,
        bpm: 0,
        barLength: 0,
        userName: '',
        stemCount: 2,
        cachedStemCount: 0,
        ownerFraction: 0
      }
    ])
    expect(page.hasMore).toBe(false)
    expect(page.nextOffset).toBe(1)
    expect(page.totalCount).toBe(1)
  })

  it("jamRiffCount returns the view's total_rows without paging through any riffs", async () => {
    const { loginWithCredentials, jamRiffCount } = await import('./endlesssApi')
    await loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              token: 't',
              password: 'p',
              user_id: 'u1',
              expires: Date.now() + 1000 * 60 * 60 * 24
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch
    )
    const fakeFetch = vi.fn(async (url: string) => {
      expect(url).toContain('limit=1')
      return new Response(
        JSON.stringify({
          total_rows: 842,
          rows: [{ id: 'riff_1', key: 1700000000000, value: [] }]
        }),
        { status: 200 }
      )
    })
    const count = await jamRiffCount('jam_abc', fakeFetch as typeof fetch)
    expect(count).toBe(842)
  })

  it('jamRiffCount returns null when not logged in', async () => {
    const { jamRiffCount, logout } = await import('./endlesssApi')
    logout()
    const count = await jamRiffCount('jam_abc', vi.fn() as unknown as typeof fetch)
    expect(count).toBeNull()
  })
})

describe('endlesssApi jam riff resolution', () => {
  async function loggedIn(): Promise<void> {
    const { loginWithCredentials } = await import('./endlesssApi')
    await loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              token: 't',
              password: 'p',
              user_id: 'u1',
              expires: Date.now() + 1000 * 60 * 60 * 24
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch
    )
  }

  it('resolveJamRiff returns null when not logged in', async () => {
    const { resolveJamRiff, logout } = await import('./endlesssApi')
    logout()
    const resolved = await resolveJamRiff('jam_abc', 'riff_1', vi.fn() as unknown as typeof fetch)
    expect(resolved).toBeNull()
  })

  /** A riff doc for riff_1 whose slots hold `slots` (null: an empty slot,
   * `{ id, on }`: a stem, on or muted). */
  function riffDocWithSlots(
    slots: ({ id: string; on: boolean } | null)[]
  ): Record<string, unknown> {
    return rawRiffDoc('unused', {
      state: {
        bps: 2.0,
        barLength: 4,
        playback: slots.map((slot) =>
          slot
            ? { slot: { current: { on: slot.on, currentLoop: slot.id, gain: 1 } } }
            : { slot: {} }
        )
      }
    })
  }

  /** Serves riff_1's doc, then answers the stem lookup with `stems`. */
  function docsFetch(
    riffDoc: Record<string, unknown>,
    stems: (keys: string[], init: RequestInit) => Promise<Response>
  ): typeof fetch & { stemLookups: () => number } {
    let stemLookups = 0
    const fn = vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.includes('_all_docs')) throw new Error(`unexpected URL: ${url}`)
      const { keys } = JSON.parse(init!.body as string) as { keys: string[] }
      if (keys[0] === 'riff_1') {
        return new Response(JSON.stringify({ rows: [{ id: 'riff_1', doc: riffDoc }] }), {
          status: 200
        })
      }
      stemLookups++
      return stems(keys, init!)
    })
    return Object.assign(fn as unknown as typeof fetch, { stemLookups: () => stemLookups })
  }

  // The stem lookup used to come back as an empty map on any failure, and
  // the riff was built -- and saved by the sync, for good -- with no stems
  // (160 riffs across 19 jams in Elling's own library).
  it.each([
    ['a 429', async () => new Response('slow down', { status: 429 })],
    ['a 503', async () => new Response('busy', { status: 503 })],
    ['a network error', async () => Promise.reject(new TypeError('fetch failed'))],
    [
      'a timeout',
      async () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))
    ],
    ['a malformed body', async () => new Response('<html>', { status: 200 })]
  ])(
    'resolveJamRiff returns null, not a riff with no stems, when the stem lookup fails with %s',
    async (_name, fail) => {
      await loggedIn()
      const { resolveJamRiff } = await import('./endlesssApi')
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const fakeFetch = docsFetch(rawRiffDoc('stem_1'), fail)
        expect(await resolveJamRiff('jam_abc', 'riff_1', fakeFetch)).toBeNull()
      } finally {
        errors.mockRestore()
      }
    }
  )

  it('resolveJamRiff returns null when a cancel cuts off the stem lookup', async () => {
    await loggedIn()
    const { resolveJamRiff } = await import('./endlesssApi')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const controller = new AbortController()
    try {
      const fakeFetch = docsFetch(rawRiffDoc('stem_1'), async () => {
        controller.abort()
        throw new DOMException('aborted', 'AbortError')
      })
      expect(await resolveJamRiff('jam_abc', 'riff_1', fakeFetch, controller.signal)).toBeNull()
    } finally {
      errors.mockRestore()
    }
  })

  it('resolveJamRiff returns null when fewer stem records come back than the riff has active slots', async () => {
    await loggedIn()
    const { resolveJamRiff } = await import('./endlesssApi')
    const fakeFetch = docsFetch(
      riffDocWithSlots([{ id: 'stem_1', on: true }, { id: 'stem_2', on: true }, null]),
      async () =>
        new Response(
          JSON.stringify({
            rows: [
              { id: 'stem_1', doc: rawStemDoc({ _id: 'stem_1' }) },
              { key: 'stem_2', error: 'not_found' }
            ]
          }),
          { status: 200 }
        )
    )
    expect(await resolveJamRiff('jam_abc', 'riff_1', fakeFetch)).toBeNull()
  })

  // A muted or empty slot is not an active one: a riff with none is a real
  // empty riff, resolved with no stems and no stem lookup at all.
  it('resolveJamRiff resolves a riff with no active slots, with no stems and no stem lookup', async () => {
    await loggedIn()
    const { resolveJamRiff } = await import('./endlesssApi')
    const fakeFetch = docsFetch(riffDocWithSlots([{ id: 'stem_1', on: false }, null]), async () => {
      throw new Error('no stem lookup expected')
    })
    const resolved = await resolveJamRiff('jam_abc', 'riff_1', fakeFetch)
    expect(resolved).not.toBeNull()
    expect(resolved!.stems).toEqual([])
    expect(fakeFetch.stemLookups()).toBe(0)
  })

  it('resolveJamRiffOrFailure says why a riff failed: a 429 with its retry-after, a cancel, no session', async () => {
    await loggedIn()
    const { resolveJamRiffOrFailure, logout } = await import('./endlesssApi')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const limited = await resolveJamRiffOrFailure(
        'jam_abc',
        'riff_1',
        docsFetch(
          rawRiffDoc('stem_1'),
          async () => new Response('', { status: 429, headers: { 'Retry-After': '30' } })
        )
      )
      expect(limited).toEqual({ failure: { reason: 'rate-limited', retryAfterMs: 30_000 } })

      const short = await resolveJamRiffOrFailure(
        'jam_abc',
        'riff_1',
        docsFetch(rawRiffDoc('stem_1'), async () => new Response(JSON.stringify({ rows: [] })))
      )
      expect(short).toEqual({ failure: { reason: 'error' } })

      const controller = new AbortController()
      const cancelled = await resolveJamRiffOrFailure(
        'jam_abc',
        'riff_1',
        docsFetch(rawRiffDoc('stem_1'), async () => {
          controller.abort()
          throw new DOMException('aborted', 'AbortError')
        }),
        controller.signal
      )
      expect(cancelled).toEqual({ failure: { reason: 'cancelled' } })

      logout()
      const loggedOut = await resolveJamRiffOrFailure('jam_abc', 'riff_1', vi.fn() as typeof fetch)
      expect(loggedOut).toEqual({ failure: { reason: 'logged-out' } })
    } finally {
      errors.mockRestore()
    }
  })

  it('resolveJamRiff batch-fetches the riff doc then its stem docs', async () => {
    await loggedIn()
    const { resolveJamRiff } = await import('./endlesssApi')
    const calls: { url: string; body?: string }[] = []
    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined })
      if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
        return new Response(
          JSON.stringify({
            total_rows: 1,
            rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }]
          }),
          { status: 200 }
        )
      }
      if (url.includes('_all_docs')) {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: rawStemDoc() }] }),
          { status: 200 }
        )
      }
      throw new Error(`unexpected URL: ${url}`)
    })
    const resolved = await resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
    expect(resolved).not.toBeNull()
    expect(resolved!.stems).toHaveLength(1)
    expect(resolved!.stems[0].stemCID).toBe('stem_1')
    expect(calls[0].url).toBe(
      'https://data.endlesss.fm/user_appdata$jam_abc/_all_docs?include_docs=true'
    )
    expect(JSON.parse(calls[0].body!)).toEqual({ keys: ['riff_1'] })
    expect(JSON.parse(calls[1].body!)).toEqual({ keys: ['stem_1'] })
  })

  it('prefers flacAudio over oggAudio when a stem has both', async () => {
    await loggedIn()
    const { resolveJamRiff } = await import('./endlesssApi')
    const stemWithBoth = rawStemDoc({
      cdn_attachments: {
        oggAudio: {
          endpoint: 'ndls-att0.fra1.digitaloceanspaces.com',
          key: 'attachments/oggAudio/1/abc',
          url: 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc',
          length: 12345
        },
        flacAudio: {
          endpoint: 'ndls-att0.fra1.digitaloceanspaces.com',
          key: 'attachments/flacAudio/1/xyz',
          url: 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/flacAudio/1/xyz',
          length: 54321
        }
      }
    })
    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }] }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: stemWithBoth }] }),
        { status: 200 }
      )
    })
    const resolved = await resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
    expect(resolved!.stems[0].downloadUrl).toBe(
      'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/flacAudio/1/xyz'
    )
  })

  it('downloads a FLAC-only stem (no oggAudio attachment at all)', async () => {
    await loggedIn()
    const { resolveJamRiff } = await import('./endlesssApi')
    const flacOnlyStem = rawStemDoc({
      cdn_attachments: {
        flacAudio: {
          endpoint: 'ndls-att0.fra1.digitaloceanspaces.com',
          key: 'attachments/flacAudio/1/xyz',
          url: 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/flacAudio/1/xyz',
          length: 54321
        }
      }
    })
    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }] }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: flacOnlyStem }] }),
        { status: 200 }
      )
    })
    const resolved = await resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
    expect(resolved!.stems[0].downloadUrl).toBe(
      'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/flacAudio/1/xyz'
    )
  })
})

describe('endlesssApi stem downloading', () => {
  let userDataDir: string

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'sssketch-endlesss-test-'))
    ;(globalThis as unknown as { __testUserDataDir: string }).__testUserDataDir = userDataDir
    vi.resetModules()
  })

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true })
  })

  it('resolveJamRiff downloads a stem to the endlesss-cache dir and sets its path', async () => {
    const { loginWithCredentials, resolveJamRiff } = await import('./endlesssApi')
    await loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              token: 't',
              password: 'p',
              user_id: 'u1',
              expires: Date.now() + 1000 * 60 * 60 * 24
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch
    )
    const audioBytes = new TextEncoder().encode('fake ogg bytes')
    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }] }),
          { status: 200 }
        )
      }
      if (url.includes('_all_docs')) {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: rawStemDoc() }] }),
          { status: 200 }
        )
      }
      if (url === 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc') {
        return new Response(audioBytes, { status: 200 })
      }
      throw new Error(`unexpected URL: ${url}`)
    })
    const resolved = await resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
    expect(resolved!.stems[0].path).not.toBeNull()
    const { readFileSync: readFileSyncCheck } = await import('node:fs')
    expect(readFileSyncCheck(resolved!.stems[0].path!).toString()).toBe('fake ogg bytes')
  })

  it('sends Host/User-Agent/Accept/Accept-Encoding headers on the stem CDN GET, with no auth header', async () => {
    const { loginWithCredentials, resolveJamRiff } = await import('./endlesssApi')
    await loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              token: 't',
              password: 'p',
              user_id: 'u1',
              expires: Date.now() + 1000 * 60 * 60 * 24
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch
    )
    const audioBytes = new TextEncoder().encode('fake ogg bytes')
    let cdnHeaders: Headers | undefined
    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }] }),
          { status: 200 }
        )
      }
      if (url.includes('_all_docs')) {
        return new Response(
          JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: rawStemDoc() }] }),
          { status: 200 }
        )
      }
      if (url === 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc') {
        cdnHeaders = new Headers(init?.headers)
        return new Response(audioBytes, { status: 200 })
      }
      throw new Error(`unexpected URL: ${url}`)
    })
    await resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
    // Traced from OUROVEON's own CDN fetch (Stem::attemptRemoteFetch,
    // live.stem.cpp) -- no Authorization header, since the stem CDN URLs
    // are unauthenticated regardless of Endlesss login state.
    expect(cdnHeaders!.get('accept')).toBe('audio/ogg')
    expect(cdnHeaders!.get('accept-encoding')).toBe('gzip, deflate, br')
    expect(cdnHeaders!.get('user-agent')).toMatch(/sssketch/)
    expect(cdnHeaders!.get('authorization')).toBeNull()
  })

  it('retries a failed stem download up to the retry limit before giving up', async () => {
    vi.useFakeTimers()
    try {
      const { loginWithCredentials, resolveJamRiff } = await import('./endlesssApi')
      await loginWithCredentials(
        'elling',
        'hunter2',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                token: 't',
                password: 'p',
                user_id: 'u1',
                expires: Date.now() + 1000 * 60 * 60 * 24
              }),
              { status: 200 }
            )
        ) as unknown as typeof fetch
      )
      let cdnAttempts = 0
      const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
          return new Response(
            JSON.stringify({ total_rows: 1, rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }] }),
            { status: 200 }
          )
        }
        if (url.includes('_all_docs')) {
          return new Response(
            JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: rawStemDoc() }] }),
            { status: 200 }
          )
        }
        if (url === 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc') {
          cdnAttempts++
          return new Response(null, { status: 503 })
        }
        throw new Error(`unexpected URL: ${url}`)
      })
      const resolvePromise = resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
      await vi.runAllTimersAsync()
      const resolved = await resolvePromise
      expect(resolved!.stems[0].path).toBeNull()
      // Matches OUROVEON's own stable-connection retry count
      // (NetConfiguration::getRequestRetries, api.h) -- 3 total attempts.
      expect(cdnAttempts).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stem download that never resolves is bounded by a timeout, not hung forever', async () => {
    // Regression test for a real bug: an earlier version of this fetch had
    // no timeout at all, so a genuinely stalled CDN connection (TCP opens,
    // response never arrives -- a real, if uncommon, failure mode) hung the
    // whole sync forever with no error and no way to recover short of
    // relaunching the app. The mock below never resolves on its own, only
    // reacting to the AbortSignal firing -- matching real fetch's own
    // contract when its controller aborts -- so this test fails (times out)
    // if the timeout is ever removed again.
    vi.useFakeTimers()
    try {
      const { loginWithCredentials, resolveJamRiff } = await import('./endlesssApi')
      await loginWithCredentials(
        'elling',
        'hunter2',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                token: 't',
                password: 'p',
                user_id: 'u1',
                expires: Date.now() + 1000 * 60 * 60 * 24
              }),
              { status: 200 }
            )
        ) as unknown as typeof fetch
      )
      let cdnAttempts = 0
      const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
          return new Response(
            JSON.stringify({ total_rows: 1, rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }] }),
            { status: 200 }
          )
        }
        if (url.includes('_all_docs')) {
          return new Response(
            JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: rawStemDoc() }] }),
            { status: 200 }
          )
        }
        if (url === 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc') {
          cdnAttempts++
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            })
          })
        }
        throw new Error(`unexpected URL: ${url}`)
      })
      const resolvePromise = resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
      await vi.runAllTimersAsync()
      const resolved = await resolvePromise
      expect(resolved!.stems[0].path).toBeNull()
      expect(cdnAttempts).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('succeeds on a later retry attempt after earlier ones fail', async () => {
    vi.useFakeTimers()
    try {
      const { loginWithCredentials, resolveJamRiff } = await import('./endlesssApi')
      await loginWithCredentials(
        'elling',
        'hunter2',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                token: 't',
                password: 'p',
                user_id: 'u1',
                expires: Date.now() + 1000 * 60 * 60 * 24
              }),
              { status: 200 }
            )
        ) as unknown as typeof fetch
      )
      const audioBytes = new TextEncoder().encode('fake ogg bytes')
      let cdnAttempts = 0
      const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('_all_docs') && JSON.parse(init!.body as string).keys[0] === 'riff_1') {
          return new Response(
            JSON.stringify({ total_rows: 1, rows: [{ id: 'riff_1', doc: rawRiffDoc('stem_1') }] }),
            { status: 200 }
          )
        }
        if (url.includes('_all_docs')) {
          return new Response(
            JSON.stringify({ total_rows: 1, rows: [{ id: 'stem_1', doc: rawStemDoc() }] }),
            { status: 200 }
          )
        }
        if (url === 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc') {
          cdnAttempts++
          if (cdnAttempts < 2) return new Response(null, { status: 503 })
          return new Response(audioBytes, { status: 200 })
        }
        throw new Error(`unexpected URL: ${url}`)
      })
      const resolvePromise = resolveJamRiff('jam_abc', 'riff_1', fakeFetch as typeof fetch)
      await vi.runAllTimersAsync()
      const resolved = await resolvePromise
      expect(resolved!.stems[0].path).not.toBeNull()
      expect(cdnAttempts).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

// Real data, 2026-10-01: an unfinished download can leave a 0-byte file at
// a stem's cache path. Existing is not downloaded -- it has to go through
// the download, which then replaces it in place.
describe('downloadMissingStemsFor and 0-byte cache files', () => {
  let userDataDir: string

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'sssketch-endlesss-test-'))
    ;(globalThis as unknown as { __testUserDataDir: string }).__testUserDataDir = userDataDir
    vi.resetModules()
  })

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true })
  })

  const URL = 'https://ndls-att0.fra1.digitaloceanspaces.com/attachments/oggAudio/1/abc'

  function riffWithOneStem(stemCID: string): RiffLibraryResolvedRiff {
    return {
      riffCID: 'riff_1',
      bpm: 120,
      barLength: 4,
      stems: [
        {
          stemCID,
          slot: 1,
          path: null,
          gain: 1,
          creatorUserName: 'someone',
          presetName: 'p',
          instrumentMask: 0,
          durationSec: 2,
          barLength: 1,
          downloadUrl: URL
        }
      ]
    } as RiffLibraryResolvedRiff
  }

  function cachePath(stemCID: string): string {
    return join(userDataDir, 'endlesss-cache', 'stems', stemCID.slice(0, 1), stemCID)
  }

  it('downloads over a 0-byte cached file and overwrites it in place', async () => {
    const { downloadMissingStemsFor } = await import('./endlesssApi')
    const path = cachePath('e22be9a0')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '')
    const fakeFetch = vi.fn(async () => new Response('real ogg bytes', { status: 200 }))
    const onDownloaded = vi.fn()

    const result = await downloadMissingStemsFor(
      riffWithOneStem('e22be9a0'),
      fakeFetch as unknown as typeof fetch,
      undefined,
      onDownloaded
    )
    expect(fakeFetch).toHaveBeenCalledTimes(1)
    expect(result.stems[0].path).toBe(path)
    expect(readFileSync(path, 'utf-8')).toBe('real ogg bytes')
    expect(onDownloaded).toHaveBeenCalledWith('real ogg bytes'.length)
    expect(existsSync(`${path}.downloading`)).toBe(false)
  })

  it('leaves a normal cached file alone, with no request', async () => {
    const { downloadMissingStemsFor } = await import('./endlesssApi')
    const path = cachePath('a1b2c3')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'cached audio')
    const fakeFetch = vi.fn(async () => new Response('other bytes', { status: 200 }))

    const result = await downloadMissingStemsFor(
      riffWithOneStem('a1b2c3'),
      fakeFetch as unknown as typeof fetch
    )
    expect(fakeFetch).not.toHaveBeenCalled()
    expect(result.stems[0].path).toBe(path)
    expect(readFileSync(path, 'utf-8')).toBe('cached audio')
  })

  it('an empty 200 body is a failed download, never a fresh placeholder', async () => {
    vi.useFakeTimers()
    try {
      const { downloadMissingStemsFor } = await import('./endlesssApi')
      const fakeFetch = vi.fn(async () => new Response(new Uint8Array(0), { status: 200 }))
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const pending = downloadMissingStemsFor(
        riffWithOneStem('f00d'),
        fakeFetch as unknown as typeof fetch
      )
      await vi.runAllTimersAsync()
      const result = await pending
      errSpy.mockRestore()
      expect(result.stems[0].path).toBeNull()
      expect(existsSync(cachePath('f00d'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the canonical username behind a login (an email login, 2026-10-07)', () => {
  const DAY = 1000 * 60 * 60 * 24

  beforeEach(() => {
    vi.resetModules()
  })

  /** A fake Endlesss: the login answers with `userId`; the membership view
   * answers 200 only in `ownDb`'s user_appdata db. */
  function fakeEndlesss(userId: string, ownDb: string | null, offline = false): typeof fetch {
    return vi.fn(async (url: string) => {
      if (url.endsWith('/auth/login')) {
        return new Response(
          JSON.stringify({ token: 't', password: 'p', user_id: userId, expires: Date.now() + DAY }),
          { status: 200 }
        )
      }
      if (offline) throw new TypeError('fetch failed')
      if (url.includes('/_design/membership/_view/getMembership')) {
        const ok = ownDb !== null && url.includes(`/user_appdata$${ownDb}/`)
        return new Response(JSON.stringify({ total_rows: 0, rows: [] }), {
          status: ok ? 200 : 404
        })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch
  }

  it('an email login resolves to the account username, and shows what was typed too', async () => {
    const api = await import('./endlesssApi')
    const fetchImpl = fakeEndlesss('elling', 'elling')
    await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    await api.ensureCanonicalUsername(fetchImpl)
    expect(api.getAuthStatus()).toMatchObject({
      loggedIn: true,
      username: 'elling',
      loginName: 'someone@example.org'
    })
  })

  it('an email login that cannot be resolved is nobody, never the email', async () => {
    const api = await import('./endlesssApi')
    const fetchImpl = fakeEndlesss('opaque-id', null)
    await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    await api.ensureCanonicalUsername(fetchImpl)
    expect(api.getAuthStatus()).toMatchObject({
      loggedIn: true,
      username: '',
      loginName: 'someone@example.org'
    })
  })

  it('an opaque user_id falls through to the typed name, checked and lowercased', async () => {
    const api = await import('./endlesssApi')
    const fetchImpl = fakeEndlesss('u1', 'elling')
    await api.loginWithCredentials('Elling', 'pw', fetchImpl)
    await api.ensureCanonicalUsername(fetchImpl)
    expect(api.getAuthStatus()).toMatchObject({ username: 'elling', loginName: 'Elling' })
  })

  it('offline: a typed username still counts (lowercased); an email does not', async () => {
    const api = await import('./endlesssApi')
    const fetchImpl = fakeEndlesss('u1', null, true)
    await api.loginWithCredentials('elling', 'pw', fetchImpl)
    await api.ensureCanonicalUsername(fetchImpl)
    expect(api.getAuthStatus()).toMatchObject({ username: 'elling' })

    vi.resetModules()
    const api2 = await import('./endlesssApi')
    await api2.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    await api2.ensureCanonicalUsername(fetchImpl)
    expect(api2.getAuthStatus()).toMatchObject({ username: '' })
  })

  it('an existing email session is resolved without logging in again, and the answer persists', async () => {
    const api = await import('./endlesssApi')
    // logged in before this fix: nothing resolved yet
    await api.loginWithCredentials('someone@example.org', 'pw', fakeEndlesss('elling', null, true))
    expect(api.getAuthStatus()).toMatchObject({ username: '' })

    vi.resetModules()
    const relaunched = await import('./endlesssApi')
    const online = fakeEndlesss('elling', 'elling')
    await relaunched.ensureCanonicalUsername(online)
    expect(relaunched.getAuthStatus()).toMatchObject({ username: 'elling' })

    // the next launch knows it with no network at all
    vi.resetModules()
    const again = await import('./endlesssApi')
    const noNetwork = vi.fn(async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    await again.ensureCanonicalUsername(noNetwork)
    expect(noNetwork).not.toHaveBeenCalled()
    expect(again.getAuthStatus()).toMatchObject({ username: 'elling' })
  })

  it("listJams asks the account's own membership view, not the email's", async () => {
    const api = await import('./endlesssApi')
    const fetchImpl = fakeEndlesss('elling', 'elling')
    await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    await api.ensureCanonicalUsername(fetchImpl)
    await api.listJams(fetchImpl)
    const urls = vi.mocked(fetchImpl).mock.calls.map((c) => String(c[0]))
    expect(urls.some((u) => u.includes('user_appdata$elling/_design/membership'))).toBe(true)
    // no request names the email, raw or escaped
    for (const url of urls) {
      expect(url).not.toContain('@')
      expect(url).not.toContain('example.org')
    }
  })

  it('listJams with no known username asks nothing', async () => {
    const api = await import('./endlesssApi')
    const fetchImpl = fakeEndlesss('opaque-id', null)
    await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    await api.ensureCanonicalUsername(fetchImpl)
    vi.mocked(fetchImpl).mockClear()
    expect(await api.listJams(fetchImpl)).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('auth status and the username check behind it (2026-10-07 review)', () => {
  const DAY = 1000 * 60 * 60 * 24

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function loginResponse(userId: string): Response {
    return new Response(
      JSON.stringify({ token: 't', password: 'p', user_id: userId, expires: Date.now() + DAY }),
      { status: 200 }
    )
  }

  /** A fake Endlesss whose membership answers wait until released: `release`
   * answers every waiting one, 200 for `ownDb`'s view and 404 otherwise. */
  function heldEndlesss(
    userId: string,
    ownDb: string
  ): { fetchImpl: typeof fetch; release: () => Promise<void>; membershipCalls: () => number } {
    const waiting: { url: string; resolve: (r: Response) => void }[] = []
    let membership = 0
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/login')) return loginResponse(userId)
      membership++
      return new Promise<Response>((resolve) => waiting.push({ url, resolve }))
    }) as unknown as typeof fetch
    const release = async (): Promise<void> => {
      // answer each in turn: the check asks its candidates one at a time
      for (let i = 0; i < 10; i++) {
        const next = waiting.shift()
        if (next) {
          const ok = next.url.includes(`/user_appdata$${ownDb}/`)
          next.resolve(new Response('{"rows":[]}', { status: ok ? 200 : 404 }))
        }
        await new Promise((r) => setTimeout(r, 0))
      }
    }
    return { fetchImpl, release, membershipCalls: () => membership }
  }

  async function settledWithin<T>(promise: Promise<T>, ms: number): Promise<T | 'still waiting'> {
    return Promise.race([
      promise,
      new Promise<'still waiting'>((r) => setTimeout(() => r('still waiting'), ms))
    ])
  }

  it('a typed username answers at once; the check runs behind it and announces a change', async () => {
    const api = await import('./endlesssApi')
    const changed = vi.fn()
    api.setUsernameChangedListener(changed)
    // typed one name; the account's own db is the user_id's
    const endlesss = heldEndlesss('elling', 'elling')
    await api.loginWithCredentials('oldname', 'pw', endlesss.fetchImpl)

    const status = await settledWithin(api.authStatusWithUsername(endlesss.fetchImpl), 50)
    expect(status).toMatchObject({ loggedIn: true, username: 'oldname' })
    expect(endlesss.membershipCalls()).toBe(1)
    expect(changed).not.toHaveBeenCalled()

    await endlesss.release()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(api.getAuthStatus()).toMatchObject({ username: 'elling' })
  })

  it('a check that confirms the name already shown announces nothing', async () => {
    const api = await import('./endlesssApi')
    const changed = vi.fn()
    api.setUsernameChangedListener(changed)
    const endlesss = heldEndlesss('u1', 'elling')
    await api.loginWithCredentials('elling', 'pw', endlesss.fetchImpl)
    await settledWithin(api.authStatusWithUsername(endlesss.fetchImpl), 50)
    await endlesss.release()
    expect(api.getAuthStatus()).toMatchObject({ username: 'elling' })
    expect(changed).not.toHaveBeenCalled()
  })

  it('an email login (no usable name yet) waits for the check, and announces the name', async () => {
    const api = await import('./endlesssApi')
    const changed = vi.fn()
    api.setUsernameChangedListener(changed)
    const endlesss = heldEndlesss('elling', 'elling')
    await api.loginWithCredentials('someone@example.org', 'pw', endlesss.fetchImpl)

    const pending = api.authStatusWithUsername(endlesss.fetchImpl)
    expect(await settledWithin(pending, 50)).toBe('still waiting')
    await endlesss.release()
    expect(await pending).toMatchObject({ loggedIn: true, username: 'elling' })
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('a check where every candidate failed is not asked again this session', async () => {
    const api = await import('./endlesssApi')
    const fetchImpl = vi.fn(async (url: string) =>
      url.endsWith('/auth/login') ? loginResponse('opaque-id') : new Response('{}', { status: 404 })
    ) as unknown as typeof fetch
    await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    expect(await api.authStatusWithUsername(fetchImpl)).toMatchObject({ username: '' })
    vi.mocked(fetchImpl).mockClear()

    const later = Date.now() + 10 * 60_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    expect(await api.authStatusWithUsername(fetchImpl)).toMatchObject({ username: '' })
    expect(fetchImpl).not.toHaveBeenCalled()

    // a new login is a new session: checked afresh
    vi.mocked(fetchImpl).mockClear()
    await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    await api.authStatusWithUsername(fetchImpl)
    expect(
      vi.mocked(fetchImpl).mock.calls.filter((c) => String(c[0]).includes('/membership/'))
    ).toHaveLength(1)
  })

  // Review of 8d003738: only 401/403/404 are Endlesss saying no. A 5xx or a
  // 429 is Endlesss being unwell, retried after 60 s like an unreachable one.
  for (const status of [500, 503, 429]) {
    it(`a ${status} is not a refusal: tried again after 60 s, not given up on`, async () => {
      const api = await import('./endlesssApi')
      let membership = 0
      const fetchImpl = vi.fn(async (url: string) => {
        if (url.endsWith('/auth/login')) return loginResponse('elling')
        membership++
        return new Response('{}', { status })
      }) as unknown as typeof fetch
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
      const start = Date.now()
      const now = vi.spyOn(Date, 'now').mockReturnValue(start)

      await api.authStatusWithUsername(fetchImpl)
      // the first candidate's error stops the check: the next is not asked
      expect(membership).toBe(1)
      now.mockReturnValue(start + 59_000)
      await api.authStatusWithUsername(fetchImpl)
      expect(membership).toBe(1)
      now.mockReturnValue(start + 61_000)
      await api.authStatusWithUsername(fetchImpl)
      expect(membership).toBe(2)
    })
  }

  it('a check that could not reach Endlesss is tried again only after 60 s', async () => {
    const api = await import('./endlesssApi')
    let membership = 0
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/login')) return loginResponse('elling')
      membership++
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await api.loginWithCredentials('someone@example.org', 'pw', fetchImpl)
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)

    await api.authStatusWithUsername(fetchImpl)
    expect(membership).toBe(1)
    now.mockReturnValue(start + 59_000)
    await api.authStatusWithUsername(fetchImpl)
    expect(membership).toBe(1)
    now.mockReturnValue(start + 61_000)
    await api.authStatusWithUsername(fetchImpl)
    expect(membership).toBe(2)
  })

  it('a logout while the check is out: the late answer is dropped, nothing saved or announced', async () => {
    const api = await import('./endlesssApi')
    const changed = vi.fn()
    api.setUsernameChangedListener(changed)
    const endlesss = heldEndlesss('elling', 'elling')
    await api.loginWithCredentials('someone@example.org', 'pw', endlesss.fetchImpl)
    const sessionFile = join(defaultUserDataDir, 'endlesss-session.enc')
    expect(existsSync(sessionFile)).toBe(true)

    const pending = api.authStatusWithUsername(endlesss.fetchImpl)
    api.logout()
    await endlesss.release()

    expect(await pending).toEqual({ loggedIn: false })
    expect(existsSync(sessionFile)).toBe(false)
    expect(changed).not.toHaveBeenCalled()
  })
})

// Review of ca1f7306 / a00e7aab: a 401, or a session past its expiry, said
// "log in to sync" and left the session in place -- so the renderer still
// read as logged in, and the login form never showed. Either now ends the
// session as a logout does (memory and the saved file), and says so.
describe('a session Endlesss no longer takes ends, and is announced', () => {
  const DAY = 1000 * 60 * 60 * 24

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function loggedInApi(expires = Date.now() + DAY): Promise<typeof import('./endlesssApi')> {
    const api = await import('./endlesssApi')
    await api.loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ token: 't', password: 'p', user_id: 'u1', expires }), {
            status: 200
          })
      ) as unknown as typeof fetch
    )
    return api
  }

  const sessionFile = (): string => join(defaultUserDataDir, 'endlesss-session.enc')

  /** Every request answered with `jam`, except the account's own membership
   * view, answered with `own`. */
  function endlesss(jam: number, own: number): typeof fetch & { urls: string[] } {
    const urls: string[] = []
    const fn = vi.fn(async (url: string) => {
      urls.push(url)
      const status = url.includes('/user_appdata$elling/_design/membership') ? own : jam
      return new Response(status === 200 ? '{"rows":[]}' : 'no', { status })
    })
    return Object.assign(fn as unknown as typeof fetch, { urls })
  }

  it('a 401 on a jam listing that the account itself also gets ends the session like a logout', async () => {
    const api = await loggedInApi()
    const ended = vi.fn()
    api.setSessionEndedListener(ended)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(existsSync(sessionFile())).toBe(true)

    const page = await api.listRiffsInJam('jam_abc', {}, endlesss(401, 401))

    expect(page.failed).toEqual({ reason: 'logged-out' })
    expect(api.getAuthStatus()).toEqual({ loggedIn: false })
    expect(existsSync(sessionFile())).toBe(false)
    expect(ended).toHaveBeenCalledTimes(1)
  })

  // CouchDB answers 401 for a db the account can't read, too (the username
  // check counts it as "not this account"): the account's own view says
  // which it was.
  it('a 401 on one jam that the account itself does not get is an error, and the session stays', async () => {
    const api = await loggedInApi()
    const ended = vi.fn()
    api.setSessionEndedListener(ended)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const fetchImpl = endlesss(401, 200)
    const page = await api.listRiffsInJam('jam_abc', {}, fetchImpl)

    expect(page.failed).toEqual({ reason: 'error' })
    expect(api.getAuthStatus().loggedIn).toBe(true)
    expect(existsSync(sessionFile())).toBe(true)
    expect(ended).not.toHaveBeenCalled()
    expect(fetchImpl.urls.filter((u) => u.includes('membership'))).toHaveLength(1)
  })

  it('a 401 on the riff lookup ends the session too, once for lanes failing together', async () => {
    const api = await loggedInApi()
    const ended = vi.fn()
    api.setSessionEndedListener(ended)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetchImpl = endlesss(401, 401)

    const results = await Promise.all(
      ['r1', 'r2', 'r3'].map((riff) => api.resolveJamRiffOrFailure('jam_abc', riff, fetchImpl))
    )

    expect(results).toEqual(Array(3).fill({ failure: { reason: 'logged-out' } }))
    expect(api.getAuthStatus()).toEqual({ loggedIn: false })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(fetchImpl.urls.filter((u) => u.includes('membership'))).toHaveLength(1)
  })

  it("a 401 on the account's own jam list ends the session", async () => {
    const api = await loggedInApi()
    const ended = vi.fn()
    api.setSessionEndedListener(ended)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(await api.listJams(endlesss(401, 401))).toEqual([])
    expect(api.getAuthStatus()).toEqual({ loggedIn: false })
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('a session found past its expiry is removed like a logout, and announced once', async () => {
    const api = await loggedInApi(Date.now() - 1000)
    const ended = vi.fn()
    api.setSessionEndedListener(ended)

    expect(api.getAuthStatus()).toEqual({ loggedIn: false })
    expect(api.getAuthStatus()).toEqual({ loggedIn: false })
    expect(existsSync(sessionFile())).toBe(false)
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('a logout is not announced as a session ending (the renderer did it)', async () => {
    const api = await loggedInApi()
    const ended = vi.fn()
    api.setSessionEndedListener(ended)
    api.logout()
    expect(ended).not.toHaveBeenCalled()
  })
})

// Review of 97eb9189: a riff whose stem record Endlesss says is gone can never
// resolve; the sync gives it up at once rather than retrying it forever.
describe('a record Endlesss reports gone is missing, not an error', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function loggedInApi(): Promise<typeof import('./endlesssApi')> {
    const api = await import('./endlesssApi')
    await api.loginWithCredentials(
      'elling',
      'hunter2',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ token: 't', password: 'p', user_id: 'u1', expires: Date.now() + 1e6 }),
            { status: 200 }
          )
      ) as unknown as typeof fetch
    )
    return api
  }

  /** riff_1 holds stem_1 and stem_2; the stem lookup answers `stemRows`. */
  function lookup(riffRows: unknown[] | null, stemRows: unknown[]): typeof fetch {
    return vi.fn(async (_url: string, init?: RequestInit) => {
      const { keys } = JSON.parse(init!.body as string) as { keys: string[] }
      if (keys[0] === 'riff_1') {
        const riffDoc = rawRiffDoc('stem_1', {
          state: {
            bps: 2,
            barLength: 4,
            playback: [
              { slot: { current: { on: true, currentLoop: 'stem_1', gain: 1 } } },
              { slot: { current: { on: true, currentLoop: 'stem_2', gain: 1 } } }
            ]
          }
        })
        return new Response(JSON.stringify({ rows: riffRows ?? [{ id: 'riff_1', doc: riffDoc }] }))
      }
      return new Response(JSON.stringify({ rows: stemRows }))
    }) as unknown as typeof fetch
  }

  const stem1 = { id: 'stem_1', key: 'stem_1', doc: rawStemDoc({ _id: 'stem_1' }) }

  it.each([
    ['not_found', { key: 'stem_2', error: 'not_found' }],
    ['deleted', { id: 'stem_2', key: 'stem_2', value: { rev: '2-x', deleted: true }, doc: null }]
  ])('a stem record reported %s fails the riff as missing', async (_name, row) => {
    const api = await loggedInApi()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(
      await api.resolveJamRiffOrFailure('jam_abc', 'riff_1', lookup(null, [stem1, row]))
    ).toEqual({ failure: { reason: 'missing' } })
  })

  it('a riff record reported deleted is missing too', async () => {
    const api = await loggedInApi()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const gone = [{ id: 'riff_1', key: 'riff_1', value: { rev: '3-x', deleted: true }, doc: null }]
    expect(await api.resolveJamRiffOrFailure('jam_abc', 'riff_1', lookup(gone, []))).toEqual({
      failure: { reason: 'missing' }
    })
  })

  it('a stem row simply absent from the answer is still an error (worth asking again)', async () => {
    const api = await loggedInApi()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await api.resolveJamRiffOrFailure('jam_abc', 'riff_1', lookup(null, [stem1]))).toEqual({
      failure: { reason: 'error' }
    })
  })
})
