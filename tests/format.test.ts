import { describe, expect, test } from 'claude-code/testing'

import {
  bandLines,
  bar,
  callKey,
  compactLeft,
  countOccurrences,
  crossed,
  dirtyFiles,
  editedPath,
  exhaustIn,
  fit,
  fmtDelta,
  fmtDuration,
  fmtReset,
  fmtTokens,
  parseShortstat,
  shortModel,
  spinnerSuffix,
  toUsage,
} from '../hooks/format'
import type { BandView, Seg } from '../hooks/format'

const NOW = Date.parse('2026-10-06T12:00:00Z')

const VIEW: BandView = {
  usage: {
    startedAt: NOW - 72 * 60_000,
    ctxTokens: 45_000,
    ctxWindow: 200_000,
    ctxPercent: 23,
    usd: 1.234,
    limits: [
      { kind: 'five_hour', percentUsed: 34, resetsAt: '2026-10-06T14:10:00Z' },
      { kind: 'seven_day', percentUsed: 12 },
    ],
    cache: { expiresAt: NOW + 41 * 60_000, ttl: '1h', recacheTokens: 45_000 },
  },
  identity: { model: 'claude-opus-5-5', effort: 'xhigh', branch: 'main', ahead: 0, dirty: 6, added: 184, removed: 37 },
  turn: null,
  ctxDelta: 12_000,
  compactions: 0,
  warning: null,
  now: NOW,
  width: 200,
}

const text = (line: readonly Seg[] | undefined) => (line ?? []).map(s => s.text).join('')

describe('formatting', () => {
  test('tokens, deltas, durations and resets', () => {
    expect(fmtTokens(950)).toBe('950')
    expect(fmtTokens(45_000)).toBe('45k')
    expect(fmtTokens(1_000_000)).toBe('1m')
    expect(fmtTokens(1_200_000)).toBe('1.2m')
    expect(fmtDelta(12_400)).toBe('+12k')
    expect(fmtDelta(-150_000)).toBe('−150k')
    expect(fmtDelta(400)).toBeNull()
    expect(fmtDuration(40_000)).toBe('<1m')
    expect(fmtDuration(125_000)).toBe('2m')
    expect(fmtDuration(62 * 60_000)).toBe('1h02m')
    expect(fmtReset('2026-10-06T14:10:00Z', NOW)).toBe('2h10m')
    expect(fmtReset('2026-10-09T16:00:00Z', NOW)).toBe('3d4h')
  })

  test('model ids shorten, display names pass through', () => {
    expect(shortModel('claude-opus-5-5')).toBe('Opus5.5')
    expect(shortModel('claude-haiku-4-5-20251001')).toBe('Haiku4.5')
    expect(shortModel('claude-sonnet-5-5[1m]')).toBe('Sonnet5.5(1m)')
    expect(shortModel('Opus 5.5')).toBe('Opus 5.5')
  })

  test('bar, crossed and shortstat', () => {
    expect(bar(23)).toBe('▰▰▱▱▱▱▱▱▱▱')
    expect(crossed(60, 90, [70, 85])).toBe(85)
    expect(crossed(72, 80, [70, 85])).toBeNull()
    expect(parseShortstat(' 6 files changed, 184 insertions(+), 37 deletions(-)\n')).toEqual({ added: 184, removed: 37 })
    expect(parseShortstat(' 1 file changed, 1 insertion(+)\n')).toEqual({ added: 1, removed: 0 })
  })

  test('git status: one changed or untracked file a line', () => {
    expect(dirtyFiles(' M a.ts\n?? b.md\n')).toBe(2)
    expect(dirtyFiles('')).toBe(0)
  })

  test('calls are keyed for the stuck detector; edits name their file', () => {
    expect(callKey('Bash', { command: '  npm   test ' })).toEqual({ key: 'Bash npm test', label: 'npm test' })
    expect(callKey('mcp__x__y', { q: 1, tool_use_id: 'abc' }).key).toBe('mcp__x__y {"q":1}')
    expect(editedPath('NotebookEdit', { notebook_path: '/n.ipynb' })).toBe('/n.ipynb')
    expect(editedPath('Read', { file_path: '/a.ts' })).toBeNull()
  })

  test('occurrences are counted whole and apart', () => {
    expect(countOccurrences('a{"x":1}b{"x":1}{"x":1}', '{"x":1}')).toBe(3)
    expect(countOccurrences('{"x":', '{"x":1}')).toBe(0)
    expect(countOccurrences('', '{"x":1}')).toBe(0)
  })

  test('usage keeps the cost and marks a price Claude Code did not know', () => {
    const context = { window: 200_000, tokens: 45_000, percent: 23 }
    const usage = { startedAt: NOW, context, rateLimits: [] }
    expect(toUsage({ ...usage, cost: { usd: 1.5, hasUnknownPrice: true } }).hasUnknownPrice).toBe(true)
    expect(toUsage({ ...usage, cost: { usd: 1.5 } })).toEqual({ startedAt: NOW, ctxWindow: 200_000, ctxTokens: 45_000, ctxPercent: 22.5, usd: 1.5, limits: [] })
  })

  test('the context is measured against the auto-compact window, as /context measures it', () => {
    const measured = (breakdown: object, tokens?: number) => toUsage({
      startedAt: NOW,
      context: { window: 1_000_000, ...(tokens === undefined ? {} : { tokens, percent: 30 }), breakdown: breakdown as never },
      rateLimits: [],
    })
    const tuned = { isAutoCompactEnabled: true, rawMaxTokens: 400_000, autoCompactThreshold: 367_000, autocompactSource: 'experiment' }
    expect(measured(tuned, 300_000)).toEqual({ startedAt: NOW, ctxWindow: 400_000, ctxTokens: 300_000, ctxPercent: 75, compactAt: 367_000, limits: [] })
    // Just compacted: the window is known, its fill is not.
    expect(measured(tuned)).toEqual({ startedAt: NOW, ctxWindow: 400_000, compactAt: 367_000, limits: [] })
    // Off, nothing compacts at the window: the model's own is the limit.
    expect(measured({ isAutoCompactEnabled: false, rawMaxTokens: 400_000, autocompactSource: 'experiment' }, 300_000))
      .toEqual({ startedAt: NOW, ctxWindow: 1_000_000, ctxTokens: 300_000, ctxPercent: 30, limits: [] })
    // The model's own limit has no point to count down to.
    expect(measured({ isAutoCompactEnabled: true, rawMaxTokens: 1_000_000, autoCompactThreshold: 967_000, autocompactSource: 'auto' }, 300_000).compactAt).toBeUndefined()
  })

  test('the prompt cache is kept while it has an expiry, and left out when nothing is cached', () => {
    const usage = { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] }
    expect(toUsage({ ...usage, promptCache: { isWarm: true, expiresAt: NOW + 1, ttl: '5m', recacheTokens: 7 } }).cache).toEqual({ expiresAt: NOW + 1, ttl: '5m', recacheTokens: 7 })
    expect(toUsage({ ...usage, promptCache: { isWarm: true, expiresAt: NOW + 1, ttl: '1h' } }).cache).toEqual({ expiresAt: NOW + 1, ttl: '1h' })
    expect(toUsage({ ...usage, promptCache: { isWarm: false, ttl: '1h' } }).cache).toBeUndefined()
    expect(toUsage(usage).cache).toBeUndefined()
  })
})

describe('pace', () => {
  test('warns only when the window runs out before it resets', () => {
    const out = exhaustIn({ kind: 'five_hour', percentUsed: 70, resetsAt: '2026-10-06T14:00:00Z' }, NOW) ?? 0
    expect(out).toBeGreaterThan(77 * 60_000)
    expect(out).toBeLessThan(78 * 60_000)
    expect(exhaustIn({ kind: 'five_hour', percentUsed: 34, resetsAt: '2026-10-06T14:10:00Z' }, NOW)).toBeNull()
  })

  test('stays quiet early in a window, under 10% and for unknown windows', () => {
    expect(exhaustIn({ kind: 'five_hour', percentUsed: 15, resetsAt: '2026-10-06T16:50:00Z' }, NOW)).toBeNull()
    expect(exhaustIn({ kind: 'five_hour', percentUsed: 8, resetsAt: '2026-10-06T12:30:00Z' }, NOW)).toBeNull()
    expect(exhaustIn({ kind: 'spend_limit', percentUsed: 90, resetsAt: '2026-10-06T12:30:00Z' }, NOW)).toBeNull()
  })
})

describe('band', () => {
  test('idle: two lines, nothing about the loop', () => {
    const lines = bandLines(VIEW)
    expect(text(lines[0])).toBe('main +184 −37 (6) · Opus5.5 xhigh  │  ctx ▰▰▱▱▱▱▱▱▱▱ 45k/200k 23% +12k')
    expect(text(lines[1])).toBe('$1.23  │  5h 34% @2h10m · 7d 12%  │  cache 41m  │  ⏱ 1h12m')
    expect(lines).toHaveLength(2)
  })

  test('a compacted context says so and keeps it when the line is narrow', () => {
    expect(text(bandLines({ ...VIEW, compactions: 2 })[0])).toBe('main +184 −37 (6) · Opus5.5 xhigh  │  ctx ▰▰▱▱▱▱▱▱▱▱ 45k/200k 23% +12k · compacted ×2')
    expect(text(bandLines({ ...VIEW, compactions: 1, width: 50 })[0])).toBe('main +184 −37 · Opus5.5  │  ctx 23% · compacted ×1')
  })

  test('a window running out early replaces its reset with the pace', () => {
    const usage = { ...VIEW.usage!, limits: [{ kind: 'five_hour', percentUsed: 70, resetsAt: '2026-10-06T14:00:00Z' }] }
    expect(text(bandLines({ ...VIEW, usage })[1])).toBe('$1.23  │  5h 70% ⇡ out ~1h17m  │  cache 41m  │  ⏱ 1h12m')
  })

  test('the cache clock runs to its expiry, naming near it what a cold cache writes again', () => {
    const cache = (left: number, recacheTokens?: number, ttl: '5m' | '1h' = '1h') => {
      const cached = { expiresAt: NOW + left * 60_000, ttl, ...(recacheTokens === undefined ? {} : { recacheTokens }) }
      return text(bandLines({ ...VIEW, usage: { ...VIEW.usage!, limits: [], cache: cached } })[1])
    }
    expect(cache(41, 310_000)).toBe('$1.23  │  cache 41m  │  ⏱ 1h12m')
    expect(cache(12, 310_000)).toBe('$1.23  │  cache 12m  │  ⏱ 1h12m')
    expect(cache(11, 310_000)).toBe('$1.23  │  cache 11m ↻310k  │  ⏱ 1h12m')
    expect(cache(3, 310_000, '5m')).toBe('$1.23  │  cache 3m  │  ⏱ 1h12m')
    expect(cache(0.5, 310_000, '5m')).toBe('$1.23  │  cache 1m ↻310k  │  ⏱ 1h12m')
    expect(cache(0, 310_000)).toBe('$1.23  │  cache cold ↻310k  │  ⏱ 1h12m')
    // A compaction leaves the size unknown until the next response.
    expect(cache(3)).toBe('$1.23  │  cache 3m  │  ⏱ 1h12m')
    expect(cache(-15)).toBe('$1.23  │  cache cold  │  ⏱ 1h12m')
  })

  test('no cache figure, no cache element; none while working either', () => {
    const { cache: _cache, ...uncached } = VIEW.usage!
    expect(text(bandLines({ ...VIEW, usage: uncached })[1])).not.toContain('cache')
    const working = bandLines({ ...VIEW, turn: { id: 't', startedAt: NOW, tools: 0, edits: 0, files: 0 } })
    expect(text(working[1])).not.toContain('cache')
  })

  test('working: the band keeps a stuck call; the turn itself goes to the spinner', () => {
    const turn = { id: 't', startedAt: NOW - 134_000, tools: 23, edits: 5, files: 3 }
    const lines = bandLines({ ...VIEW, turn, warning: 'npm test failed 3× in a row' })
    expect(text(lines[2])).toBe('⚠ npm test failed 3× in a row')
    expect(bandLines({ ...VIEW, turn })).toHaveLength(2)
    expect(spinnerSuffix(turn)).toBe(' · 23 tools · 5 edits/3 files')
    expect(spinnerSuffix({ ...turn, edits: 0, files: 0, tools: 1 })).toBe(' · 1 tool')
    expect(spinnerSuffix({ ...turn, tools: 0 })).toBeNull()
    expect(spinnerSuffix(null)).toBeNull()
  })

  test('auto-compaction shows up only in its last fifth', () => {
    const near = (compactAt: number) => ({ ...VIEW.usage!, compactAt })
    expect(compactLeft(VIEW.usage)).toBeNull()
    expect(compactLeft(near(200_000))).toBeNull()
    expect(text(bandLines({ ...VIEW, usage: near(50_000) })[0])).toBe('main +184 −37 (6) · Opus5.5 xhigh  │  ctx ▰▰▱▱▱▱▱▱▱▱ 45k/200k 23% +12k · compact in 5k')
    expect(text(bandLines({ ...VIEW, usage: near(40_000), compactions: 1 })[0])).toContain('23% +12k · compact due · compacted ×1')
  })

  test('the cost is marked when a model in it has no known price', () => {
    const unknown = { ...VIEW.usage!, hasUnknownPrice: true as const }
    expect(text(bandLines({ ...VIEW, usage: unknown })[1])).toBe('$1.23?  │  5h 34% @2h10m · 7d 12%  │  cache 41m  │  ⏱ 1h12m')
  })

  test('commits no remote holds sit by the branch, uncoloured, and stay when the diff gives way', () => {
    const ahead = { ...VIEW, identity: { ...VIEW.identity, ahead: 3 } }
    expect(text(bandLines(ahead)[0])).toBe('main ↑3 +184 −37 (6) · Opus5.5 xhigh  │  ctx ▰▰▱▱▱▱▱▱▱▱ 45k/200k 23% +12k')
    expect(bandLines(ahead)[0]?.[1]).toEqual({ text: ' ↑3' })
    expect(text(bandLines({ ...ahead, width: 37 })[0])).toBe('main ↑3 · Opus5.5  │  ctx 23%')
  })

  test('narrow: optional runs go first, with their separators', () => {
    const [first, second] = bandLines({ ...VIEW, width: 40 })
    expect(text(first)).toBe('main +184 −37 (6) · Opus5.5  │  ctx 23%')
    expect(text(second)).toBe('$1.23  │  5h 34% · 7d 12%  │  cache 41m')
    expect(fit([{ text: 'abc' }, { text: 'def', optional: true }], 3)).toEqual([{ text: 'abc' }])
  })

  test('narrower still: the effort and the diff give way, the percentage stays', () => {
    expect(text(bandLines({ ...VIEW, width: 36 })[0])).toBe('main +184 −37 · Opus5.5  │  ctx 23%')
    expect(text(bandLines({ ...VIEW, width: 34 })[0])).toBe('main · Opus5.5  │  ctx 23%')
    const diff = [{ text: 'a' }, { text: ' +1', optional: true, group: 'g' }, { text: ' −1', optional: true, group: 'g' }, { text: ' z' }]
    expect(fit(diff, 4)).toEqual([{ text: 'a' }, { text: ' z' }])
  })

  test('a group dropped from the end takes its separator along', () => {
    expect(text(bandLines({ ...VIEW, width: 50 })[1])).toBe('$1.23  │  5h 34% @2h10m · 7d 12%  │  cache 41m')
  })
})
