import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { ContextWindowSource, On, ProcessRunResult, RenderSurface, SessionUsage } from 'claude-code'

const NOW = Date.parse('2026-10-06T12:00:00Z')
const SURFACES = ['terminal', 'desktop'] as const
// The transcript's row for one compaction of the main conversation.
const ROW = '{"type":"system","subtype":"compact_boundary"}\n'
const LINE = '{"type":"user","message":"go"}\n'

const BAND = {
  plugin: 'loopline',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: true, maxRows: 12, bodyColumns: 160, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const

function ran(stdout: string, exitCode = 0): ProcessRunResult {
  return { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
}

/** Answers every host call the mod makes; `npm test` fails as a tool call. */
function host(on: On) {
  // Session s1's transcript: its path, as `$.session.info()` names it, and its text (ASCII, so a byte a character).
  const transcript = { id: 's1', path: '/home/u/.claude/projects/-home-u-shop/s1.jsonl', text: LINE }
  on('session.id', () => ({ value: transcript.id }))
  on('session.info', () => ({ value: { transcriptPath: transcript.path } as never }))
  on('fs.stat', ($, e) => (e.path === transcript.path
    ? { value: { kind: 'file' as const, size: transcript.text.length, mtimeMs: NOW, isLink: false } }
    : { deny: 'ENOENT' }))
  const reads: { offset: number; length: number }[] = []
  on('fs.read', ($, e) => {
    if (e.path !== transcript.path) return { deny: 'ENOENT' }
    const offset = e.offset ?? 0
    const length = e.length ?? transcript.text.length - offset
    reads.push({ offset, length })
    return { value: transcript.text.slice(offset, offset + length) }
  })
  const usage: { value: SessionUsage } = {
    value: {
      startedAt: NOW - 10 * 60_000,
      context: { window: 200_000, tokens: 50_000, percent: 25 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 3, resetsAt: '2026-10-06T15:00:00Z' }],
      cost: { usd: 0.25 },
      promptCache: { isWarm: true, expiresAt: NOW + 60 * 60_000, ttl: '1h', recacheTokens: 50_000 },
    },
  }
  const seen = { toasts: [] as string[], commands: [] as string[], runs: 0 }
  // The repository: the branch (empty when detached), its remotes, and how many commits no remote holds.
  const git = { branch: 'feature/loop', remotes: 'origin\n', unpushed: 0 }
  // Every command the mod may run, exactly; any other lands in `seen.commands`. None of them asks git
  // for an upstream, so a branch has the same `↑N` with one or without.
  const answers: Readonly<Record<string, () => ProcessRunResult>> = {
    'git branch --show-current': () => ran(`${git.branch}\n`),
    'git rev-parse --short HEAD': () => ran('abc1234\n'),
    'git status --porcelain': () => ran(' M hooks/a.ts\n?? notes.md\n'),
    'git diff HEAD --shortstat': () => ran(' 1 file changed, 12 insertions(+), 3 deletions(-)\n'),
    'git remote': () => ran(git.remotes),
    'git rev-list --count HEAD --not --remotes': () => ran(`${git.unpushed}\n`),
  }
  on('process.run', ($, e) => {
    seen.runs++
    const command = e.argv.join(' ')
    const answer = answers[command]
    if (answer !== undefined) return { value: answer() }
    seen.commands.push(command)
    return { value: ran('', 1) }
  })
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  // Auto-compaction as the breakdown tells it; without a window of its own, the model's.
  const compact: { at: number; source: ContextWindowSource; window?: number } = { at: 167_000, source: 'auto' }
  // The breakdown is the engine's long /context shape; the mod reads its four auto-compact fields.
  on('session.usage', ($, e) => ({
    value: e.breakdown === undefined
      ? usage.value
      : {
          ...usage.value,
          context: {
            ...usage.value.context,
            breakdown: {
              isAutoCompactEnabled: true,
              rawMaxTokens: compact.window ?? usage.value.context.window,
              autoCompactThreshold: compact.at,
              autocompactSource: compact.source,
            } as never,
          },
        },
  }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  // Beneath the mod, the model: each request is answered at once.
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })
  on('tool.call', ($, e) => (e.tool === 'Bash' && e.command === 'npm test'
    ? { isError: true, result: 'exit 1', text: 'Exit code 1' }
    : { result: 'ok' as never }))
  // Beneath the mod, the engine's spinner: it draws the word and the suffix it is handed.
  on('ui.render', { component: 'Spinner' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return Text({ children: [e.props.word + e.props.suffix] })
  })
  return { usage, seen, compact, transcript, reads, git }
}

const SPINNER = { plugin: 'loopline', component: 'Spinner', props: { word: 'Thinking', message: null, suffix: '…', mode: 'tool-use' } } as const

async function start($: Engine) {
  await $.session.start({ cwd: '/home/u/shop', surface: 'terminal', isInteractive: true })
}

/** One model request of the main loop's turn t1, drained. */
async function request($: Engine, model = 'claude-opus-5-5', effort: 'high' | 'xhigh' = 'xhigh') {
  const step = $.turn.step({ turnId: 't1', index: 0, model, effort, messageCount: 1 })
  for await (const _chunk of step) { /* drain */ }
  await step.result
}

async function edit($: Engine, file: string) {
  await $.tool.call({ tool: 'Edit', file_path: `/home/u/shop/${file}`, old_string: 'a', new_string: 'b', replace_all: false })
}

async function bandHas($: Engine, pattern: RegExp, surface: RenderSurface = 'terminal') {
  const band = await $.ui.mount({ ...BAND, surface })
  const found = await band.find({ text: pattern })
  await band.unmount()
  return found
}

describe('a turn in the agent loop', () => {
  test('counts the turn live, then leaves the growth and the cache clock to see', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { usage, seen } = host(on)
    await start($)

    await $.turn.start({ text: 'make the tests pass', turnId: 't1' })
    await edit($, 'a.ts')
    await edit($, 'a.ts')
    for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await clock.advance(75_000)

    expect(seen.toasts).toContain('npm test failed 3× in a row. Is the agent stuck?')
    for (const surface of SURFACES) {
      const spinner = await $.ui.mount({ ...SPINNER, surface, requestId: 'main' })
      expect(await spinner.find({ text: 'Thinking · 5 tools · 2 edits/1 file…' })).toBeDefined()
      await spinner.unmount()
      const band = await $.ui.mount({ ...BAND, surface })
      expect(await band.find({ text: /⟳/ })).toBeUndefined()
      expect(await band.find({ text: /⚠ npm test failed 3× in a row/ })).toBeDefined()
      // Before the first request there is no effort to show.
      expect(await band.find({ text: /feature\/loop \+12 −3 \(2\) · Opus5\.5  │/ })).toBeDefined()
      expect(await band.find({ text: /cache/ })).toBeUndefined()
      await band.unmount()
    }

    usage.value = {
      ...usage.value,
      context: { window: 200_000, tokens: 62_000, percent: 31 },
      promptCache: { isWarm: true, expiresAt: NOW + 75_000 + 60 * 60_000, ttl: '1h', recacheTokens: 62_000 },
    }
    await request($)
    await $.turn.complete({ answer: 'done', durationMs: 80_000, isAborted: false, turnId: 't1', reason: 'answer' })

    const idle = await $.ui.mount({ ...SPINNER, surface: 'terminal', requestId: 'main' })
    expect(await idle.find({ text: 'Thinking…' })).toBeDefined()
    await idle.unmount()
    expect(await bandHas($, /ctx .*31% \+12k/)).toBeDefined()
    expect(await bandHas($, /cache 60m/)).toBeDefined()

    await clock.advance(61 * 60_000)
    expect(await bandHas($, /cache cold ↻62k/)).toBeDefined()
    expect(await bandHas($, /⏱ 1h12m/)).toBeDefined()
    expect(seen.commands).toEqual([])
  })

  test('the stuck warning fires once per call and clears with the next turn', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { seen } = host(on)
    await start($)
    await $.turn.start({ text: 'long one', turnId: 't1' })
    for (let i = 0; i < 5; i++) await $.tool.call({ tool: 'Bash', command: 'npm test' })
    expect(seen.toasts.filter(t => t.includes('npm test failed'))).toHaveLength(1)
    await $.turn.complete({ answer: 'done', durationMs: 600_000, isAborted: false, turnId: 't1', reason: 'answer' })
    await $.turn.start({ text: 'next', turnId: 't2' })
    expect(await bandHas($, /⚠ npm test failed/)).toBeUndefined()
  })

  test("a subagent's turn starting mid-turn leaves the main turn's counts, growth and streaks alone", async ($, on) => {
    mock.clock(on, { now: NOW })
    const { usage, seen } = host(on)
    await start($)
    await $.turn.start({ text: 'make the tests pass', turnId: 't1' })
    await edit($, 'a.ts')
    for (let i = 0; i < 2; i++) await $.tool.call({ tool: 'Bash', command: 'npm test' })

    usage.value = { ...usage.value, context: { window: 200_000, tokens: 56_000, percent: 28 } }
    await $.turn.start({ text: 'explore the repo', turnId: 'a1-t1', agentId: 'a1' })
    await $.tool.call({ tool: 'Bash', command: 'npm test' })

    expect(seen.toasts).toContain('npm test failed 3× in a row. Is the agent stuck?')
    const spinner = await $.ui.mount({ ...SPINNER, surface: 'terminal', requestId: 'main' })
    expect(await spinner.find({ text: 'Thinking · 4 tools · 1 edit/1 file…' })).toBeDefined()
    await spinner.unmount()

    usage.value = { ...usage.value, context: { window: 200_000, tokens: 62_000, percent: 31 } }
    await $.turn.complete({ answer: 'done', durationMs: 80_000, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(await bandHas($, /ctx .*31% \+12k/)).toBeDefined()
  })

  test('the model and effort come from the last request', async ($, on) => {
    mock.clock(on, { now: NOW })
    host(on)
    await start($)
    await request($, 'claude-sonnet-5-5', 'high')
    expect(await bandHas($, /Sonnet5\.5 high/)).toBeDefined()
  })

  test("the cache clock is the engine's: it moves at the next poll, and is gone when nothing is cached", async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { usage } = host(on)
    await start($)
    expect(await bandHas($, /cache 60m/)).toBeDefined()
    usage.value = { ...usage.value, promptCache: { isWarm: true, expiresAt: NOW + 5_000 + 30_000, ttl: '5m', recacheTokens: 50_000 } }
    await clock.advance(5_000)
    expect(await bandHas($, /cache 1m ↻50k/)).toBeDefined()
    usage.value = { ...usage.value, promptCache: { isWarm: false, ttl: '5m' } }
    await clock.advance(5_000)
    expect(await bandHas($, /cache/)).toBeUndefined()
  })

  test('the band holds no background agents: Claude Code shows them itself', async ($, on) => {
    mock.clock(on, { now: NOW })
    host(on)
    await start($)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.turn.start({ text: 'explore', turnId: 'a1-t1', agentId: 'a1' })
    expect(await bandHas($, /⧉|agent/)).toBeUndefined()
  })
})

describe('the spinner', () => {
  test("a subagent's spinner keeps its own suffix", async ($, on) => {
    mock.clock(on, { now: NOW })
    host(on)
    await start($)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await edit($, 'a.ts')
    await $.turn.start({ text: 'explore', turnId: 'a1-t1', agentId: 'a1' })
    const sub = await $.ui.mount({ ...SPINNER, surface: 'terminal', requestId: 'a1' })
    expect(await sub.find({ text: 'Thinking…' })).toBeDefined()
    await sub.unmount()
    const main = await $.ui.mount({ ...SPINNER, surface: 'terminal', requestId: 'main' })
    expect(await main.find({ text: 'Thinking · 1 tool · 1 edit/1 file…' })).toBeDefined()
  })
})

describe('the branch', () => {
  test('commits no remote holds show by it until a push, whatever its upstream', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { git, seen } = host(on)
    git.unpushed = 2
    await start($)
    expect(await bandHas($, /feature\/loop ↑2 \+12 −3 \(2\) · Opus5\.5/)).toBeDefined()

    git.unpushed = 0
    await clock.advance(3_000)
    await $.tool.call({ tool: 'Bash', command: 'git push' })
    expect(await bandHas($, /feature\/loop \+12 −3 \(2\) · Opus5\.5/)).toBeDefined()
    // No command named the branch's upstream: the host answers only the ones above.
    expect(seen.commands).toEqual([])
  })

  test('a detached HEAD shows them by its commit', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { git } = host(on)
    git.branch = ''
    git.unpushed = 1
    await start($)
    expect(await bandHas($, /abc1234 ↑1 \+12 −3/)).toBeDefined()
  })

  test('a repository without a remote has nowhere to push, so shows none', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { git, seen } = host(on)
    git.remotes = ''
    git.unpushed = 5
    await start($)
    expect(await bandHas($, /↑/)).toBeUndefined()
    expect(await bandHas($, /feature\/loop \+12 −3 \(2\)/)).toBeDefined()
    expect(seen.commands).toEqual([])
  })
})

describe('compaction', () => {
  test('the headroom to auto-compaction shows once it is close', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { usage, compact } = host(on)
    compact.at = 60_000
    compact.source = 'settings'
    usage.value = { ...usage.value, context: { window: 200_000, tokens: 52_000, percent: 26 } }
    await start($)
    expect(await bandHas($, /26% · compact in 8k/)).toBeDefined()
  })

  test("the context is measured against the auto-compact window, not the model's, and follows a new one", async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { usage, compact, seen } = host(on)
    Object.assign(compact, { at: 367_000, source: 'experiment', window: 400_000 })
    usage.value = { ...usage.value, context: { window: 1_000_000, tokens: 300_000, percent: 30 } }
    await start($)
    expect(await bandHas($, /300k\/400k 75%/)).toBeDefined()
    expect(seen.toasts).toEqual(['Context is 75% full. Consider /compact.'])

    // /autocompact 1m between turns: no event says so.
    Object.assign(compact, { at: 967_000, source: 'settings', window: 1_000_000 })
    await clock.advance(5_000)
    expect(await bandHas($, /300k\/1m 30%/)).toBeDefined()
  })

  test("on the model's own limit there is no countdown: the engine compacts only once a request no longer fits", async ($, on) => {
    mock.clock(on, { now: NOW })
    const { usage, compact } = host(on)
    compact.at = 60_000
    usage.value = { ...usage.value, context: { window: 200_000, tokens: 52_000, percent: 26 } }
    await start($)
    expect(await bandHas($, /compact (in|due)/)).toBeUndefined()
  })

  test("the compactions the session's transcript records are counted at the next poll, reading only what was added", async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { transcript, reads } = host(on)
    await start($)
    expect(await bandHas($, /compacted/)).toBeUndefined()
    const before = transcript.text.length
    transcript.text += ROW + LINE + ROW
    await clock.advance(5_000)
    expect(await bandHas($, /compacted ×2/)).toBeDefined()
    expect(reads.at(-1)).toEqual({ offset: before, length: transcript.text.length - before })
  })

  test('a row the previous read cut in two is counted once', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { transcript } = host(on)
    const cut = ROW.indexOf('compact_') + 4
    transcript.text += ROW + ROW.slice(0, cut)
    await start($)
    expect(await bandHas($, /compacted ×1/)).toBeDefined()
    transcript.text += ROW.slice(cut) + LINE
    await clock.advance(5_000)
    expect(await bandHas($, /compacted ×2/)).toBeDefined()
  })

  test('a transcript past one read is read in ranges, a row across their border counted once', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { transcript, reads } = host(on)
    const border = 4 * 1024 * 1024
    transcript.text = 'x'.repeat(border - 20) + '\n' + ROW + LINE
    await start($)
    expect(await bandHas($, /compacted ×1/)).toBeDefined()
    expect(reads).toEqual([{ offset: 0, length: border }, { offset: border, length: transcript.text.length - border }])
  })

  test('a transcript at another path, as after /cd, is read from its start', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { transcript } = host(on)
    transcript.text += ROW
    await start($)
    transcript.path = '/home/u/.claude/projects/-home-u-next/s1.jsonl'
    transcript.text = LINE + ROW + ROW + ROW
    await clock.advance(5_000)
    expect(await bandHas($, /compacted ×3/)).toBeDefined()
  })

  test('a transcript that got shorter is read again from its start', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { transcript } = host(on)
    transcript.text += ROW + LINE + ROW + LINE
    await start($)
    expect(await bandHas($, /compacted ×2/)).toBeDefined()
    transcript.text = LINE + ROW
    await clock.advance(5_000)
    expect(await bandHas($, /compacted ×1/)).toBeDefined()
  })

  test('after a /compact between turns the band shows the context unknown, not the old fill', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { usage, transcript } = host(on)
    await start($)
    await $.turn.start({ text: 'grow', turnId: 't1' })
    usage.value = { ...usage.value, context: { window: 200_000, tokens: 62_000, percent: 31 } }
    await $.turn.complete({ answer: 'done', durationMs: 1_000, isAborted: false, turnId: 't1', reason: 'answer' })
    usage.value = { ...usage.value, context: { window: 200_000 } }
    transcript.text += ROW
    await clock.advance(5_000)
    expect(await bandHas($, /—\/200k —% · compacted ×1/)).toBeDefined()
    expect(await bandHas($, /\+12k/)).toBeUndefined()
  })
})

describe('another session in place', () => {
  test('after /clear, /resume or /branch the band is refilled at the next poll', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { usage, transcript } = host(on)
    await start($)
    transcript.id = 's2'
    usage.value = { ...usage.value, context: { window: 200_000, tokens: 8_000, percent: 4 } }
    await clock.advance(5_000)
    expect(await bandHas($, /4%/)).toBeDefined()
    expect(await bandHas($, /Opus5\.5/)).toBeDefined()
  })

  test("a limit already past a mark is not announced again: it is the account's, not the session's", async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { usage, transcript, seen } = host(on)
    usage.value = { ...usage.value, rateLimits: [{ kind: 'five_hour', percentUsed: 85, resetsAt: '2026-10-06T15:00:00Z' }] }
    await start($)
    transcript.id = 's2'
    await clock.advance(5_000)
    expect(seen.toasts.filter(t => t.includes('5h limit at 85%'))).toHaveLength(1)
  })
})

describe('a session with nowhere to draw', () => {
  test('a -p run starts no polling and no processes until a client attaches', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const { seen, reads } = host(on)
    await $.session.start({ cwd: '/home/u/shop', surface: null, isInteractive: false })
    await $.turn.start({ text: 'go', turnId: 't1' })
    await edit($, 'a.ts')
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await $.turn.complete({ answer: 'done', durationMs: 1_000, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.advance(30_000)
    expect(seen.runs).toBe(0)
    // No poll ran either: it would have read the transcript.
    expect(reads).toHaveLength(0)

    await $.session.attach({ surface: 'vscode', clientId: 'vscode:default' })
    expect(await bandHas($, /feature\/loop \+12 −3 \(2\)/, 'vscode')).toBeDefined()
    expect(seen.runs).toBeGreaterThan(0)
  })
})

describe('measurements', () => {
  test('alerts once past a mark, every mark a reading crossed in one toast, and the band shows the pace', async ($, on) => {
    mock.clock(on, { now: NOW })
    const { usage, seen } = host(on)
    await start($)
    const context = { window: 200_000, tokens: 172_000, percent: 86 }
    const rateLimits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: '2026-10-06T14:00:00Z' }]
    usage.value = { startedAt: usage.value.startedAt, context, rateLimits, cost: { usd: 2 } }
    await $.session.measure({ context, rateLimits, cost: { usd: 2 }, changed: ['context', 'rateLimits', 'cost'] })
    await $.session.measure({ context, rateLimits, cost: { usd: 2 }, changed: ['cost'] })

    expect(seen.toasts).toEqual(['Context is 86% full. Consider /compact. 5h limit at 96%, resets in 2h0m.'])
    expect(await bandHas($, /ctx ▰▰▰▰▰▰▰▰▰▱ 172k\/200k 86%/)).toBeDefined()
    expect(await bandHas($, /\$2\.00  │  5h 96% ⇡ out ~7m  │  ⏱ 10m/)).toBeDefined()
  })
})
