import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit, ToolCallInput, ToolCallResult } from 'claude-code'

import {
  bandLines,
  callKey,
  countOccurrences,
  crossed,
  dirtyFiles,
  editedPath,
  fmtReset,
  limitLabel,
  parseShortstat,
  pinnedCacheTtl,
  spinnerSuffix,
  toUsage,
} from './format'
import type { Seg } from './format'

const CONTEXT_MARKS = [70, 85]
const LIMIT_MARKS = [80, 95]
const POLL_MS = 5_000
const GIT_STALE_MS = 15_000
const GIT_MIN_GAP_MS = 3_000
// The transcript's row for each compaction of the main conversation; a subagent's go to its own file.
const COMPACT_ROW = '"subtype":"compact_boundary"'
// The most one $.fs.read answers.
const READ_MAX = 4 * 1024 * 1024

const usageAtom = atom({ plugin: 'loopline', key: 'usage' } as const, null)
const identityAtom = atom({ plugin: 'loopline', key: 'identity' } as const, {
  model: null,
  effort: null,
  branch: null,
  ahead: 0,
  dirty: 0,
  added: 0,
  removed: 0,
})
const turnAtom = atom({ plugin: 'loopline', key: 'turn' } as const, null)
const warningAtom = atom({ plugin: 'loopline', key: 'warning' } as const, null)
const ctxDeltaAtom = atom({ plugin: 'loopline', key: 'ctxDelta' } as const, null)
const cacheAtom = atom({ plugin: 'loopline', key: 'cacheAt' } as const, null)
const cacheTtlAtom = atom({ plugin: 'loopline', key: 'cacheTtl' } as const, null)
const compactionsAtom = atom({ plugin: 'loopline', key: 'compactions' } as const, 0)
const compactAtAtom = atom({ plugin: 'loopline', key: 'compactAt' } as const, null)

// Bookkeeping a reload starts over, which costs at most a repeated alert. Drawing reads only
// `subagents`, which the subagents' next requests fill again.
let turnFiles = new Set<string>()
const failStreaks = new Map<string, number>()
const warnedKeys = new Set<string>()
// Rate limits are the account's, not the session's: another session in place keeps them.
const limitSeen = new Map<string, number>()
let ctxSeen: number | undefined
let gitCheckedAt = 0
let modelSeen = ''
let sessionSeen = ''
let isShown = false
let isPolling = false
let transcript: Transcript | null = null
const subagents = new Set<string>()

type Settings = { stuckThreshold: number }
/** The byte the transcript has been read up to, the compaction rows before it, and the tail a row may continue from. */
type Transcript = { path: string; offset: number; compactions: number; carry: string }

export const register: Register = (on, options) => {
  const settings: Settings = {
    stuckThreshold: Math.max(2, Number(options.stuckThreshold ?? 3)),
  }

  // A -p run, or the SDK until a client attaches, draws nowhere: nothing to poll for there.
  on('session.start', async ($, e, next) => {
    sessionSeen = await $.session.id()
    if (e.surface !== null) await show($)
    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    await show($)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      subagents.add(e.agentId)
      return next(e)
    }
    const now = await $.clock.now()
    const { context } = await $.session.usage()
    turnFiles = new Set()
    failStreaks.clear()
    warnedKeys.clear()
    await update($, turnAtom, () => ({
      id: e.turnId,
      startedAt: now,
      tools: 0,
      edits: 0,
      files: 0,
      ...(context.tokens !== undefined ? { ctxAtStart: context.tokens } : {}),
    }))
    await update($, warningAtom, () => null)
    return next(e)
  })

  // Each model request names its model and effort, a fallback's included; before the first there
  // is no effort to show. A response that reports cache tokens restarts the prompt cache's clock,
  // and one without (caching off, or cut by a gateway) stops it.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) {
      subagents.add(e.agentId)
      return yield* next(e)
    }
    const effort = e.effort === undefined ? null : String(e.effort)
    const seen = `${e.model}|${effort}`
    if (seen !== modelSeen) {
      modelSeen = seen
      await update($, identityAtom, id => ({ ...id, model: e.model, effort }))
    }
    const result = yield* next(e)
    if (result.usage !== null) {
      const isCached = result.usage.cache_read_input_tokens + result.usage.cache_creation_input_tokens > 0
      const now = await $.clock.now()
      await update($, cacheAtom, () => (isCached ? now : null))
    }
    return result
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    await recordCall($, e, ran, settings)
    return ran
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) await finishTurn($)
    return done
  })

  on('session.measure', async ($, e, next) => {
    const prev = await read($, usageAtom)
    const startedAt = prev?.startedAt ?? (await $.session.usage()).startedAt
    await update($, usageAtom, () => toUsage(startedAt, e.context, e.rateLimits, e.cost))
    await alertThresholds($, e.context.percent, e.rateLimits)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const lines = bandLines({
      usage: await read($, usageAtom),
      identity: await read($, identityAtom),
      turn: await read($, turnAtom),
      ctxDelta: await read($, ctxDeltaAtom),
      cacheAt: await read($, cacheAtom),
      cacheTtl: await read($, cacheTtlAtom),
      compactions: await read($, compactionsAtom),
      compactAt: await read($, compactAtAtom),
      warning: await read($, warningAtom),
      now: await $.clock.now(),
      width: e.props.bodyColumns,
    })
    // The band is asked once per plugin (`e.plugin`), so `next(e)` holds no other mod's rows to keep.
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {lines.map(line => (
          <Text wrap="truncate-end" tabular>
            {line.map(seg => <Text {...segProps(seg)}>{seg.text}</Text>)}
          </Text>
        ))}
      </Box>
    )
  })

  // The spinner already shows the turn's time and tokens; it gains what the turn did.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    const suffix = spinnerSuffix(await read($, turnAtom))
    if (suffix === null || subagents.has(e.requestId)) return next(e)
    return next({ ...e, props: { ...e.props, suffix: suffix + e.props.suffix } })
  })
}

function segProps(seg: Seg): { color?: string; dimColor?: true; weight?: 'semibold' } {
  return {
    ...(seg.color !== undefined ? { color: seg.color } : {}),
    ...(seg.dim === true ? { dimColor: true as const } : {}),
    ...(seg.bold === true ? { weight: 'semibold' as const } : {}),
  }
}

function resetBookkeeping(): void {
  turnFiles = new Set()
  failStreaks.clear()
  warnedKeys.clear()
  ctxSeen = undefined
  modelSeen = ''
  transcript = null
  subagents.clear()
}

/** The first surface: fill the band and keep it current from now on. */
async function show($: EngineInterface): Promise<void> {
  if (isShown) return
  isShown = true
  await refreshAll($)
  $.clock.every(POLL_MS, () => void poll($))
}

async function refreshAll($: EngineInterface): Promise<void> {
  await refreshUsage($)
  const model = await $.session.model()
  await update($, identityAtom, id => ({ ...id, model: id.model ?? model }))
  const env = {
    force5m: await $.env.get('FORCE_PROMPT_CACHING_5M'),
    ttl: await $.env.get('CLAUDE_CODE_PROMPT_CACHE_TTL'),
    enable1h: await $.env.get('ENABLE_PROMPT_CACHING_1H'),
  }
  // One key alone: the merged settings also carry `env`, which can hold secrets.
  const ttl = pinnedCacheTtl(env, await $.settings.read({ key: 'promptCacheTtl' }))
  await update($, cacheTtlAtom, () => ttl)
  await refreshCompactAt($)
  await refreshCompactions($)
  await refreshGit($, await $.clock.now())
}

/**
 * The status line's figures, read afresh (the call is free). session.measure brings them only after a
 * turn, so this keeps the band right after a /compact between turns and live through a long turn.
 */
async function refreshUsage($: EngineInterface): Promise<void> {
  const usage = await $.session.usage()
  await update($, usageAtom, () => toUsage(usage.startedAt, usage.context, usage.rateLimits, usage.cost))
  await alertThresholds($, usage.context.percent, usage.rateLimits)
}

/**
 * Where auto-compaction runs: from the local /context estimate, which sends no request. Only a session
 * with a compaction window compacts there; on the model's own limit (`auto`) the engine compacts once a
 * request no longer fits, so the band has no point to count down to.
 */
async function refreshCompactAt($: EngineInterface): Promise<void> {
  const { breakdown } = (await $.session.usage({ breakdown: 'summary' })).context
  const hasWindow = breakdown?.isAutoCompactEnabled === true && breakdown.autocompactSource !== 'auto'
  const at = hasWindow ? breakdown.autoCompactThreshold ?? null : null
  await update($, compactAtAtom, () => at)
}

/**
 * Compactions of the main conversation, counted in the session's transcript: one boundary row each,
 * none for a vetoed one, a precompute or a subagent's. No event tells it: where managed settings exist
 * or the login is a Team or Enterprise one, the built-in guard passes session.compact, and the rows it
 * appends, over every mod a person installs. The rows' format is internal to Claude Code and may change
 * in any release, and then the count stays at zero and the band shows none.
 *
 * The transcript only grows, so each pass reads the bytes added since the last one. Another session in
 * place, or /cd moving the file, gives another path, read from its start; a file that got shorter is too.
 */
async function refreshCompactions($: EngineInterface): Promise<void> {
  const { transcriptPath: path } = await $.session.info()
  // A session that keeps no transcript on this machine.
  if (path === '') return
  const stat = await $.fs.stat(path).catch(() => null)
  if (stat === null) return
  if (transcript?.path !== path || stat.size < transcript.offset) transcript = { path, offset: 0, compactions: 0, carry: '' }
  const t = transcript
  while (t.offset < stat.size) {
    const length = Math.min(READ_MAX, stat.size - t.offset)
    const added = await $.fs.read(path, { as: 'text', offset: t.offset, length }).catch(() => null)
    if (added === null) return
    // A row cut by the previous read's end continues here.
    const text = t.carry + added
    t.compactions += countOccurrences(text, COMPACT_ROW)
    t.carry = text.slice(-(COMPACT_ROW.length - 1))
    t.offset += length
  }
  const prev = await read($, compactionsAtom)
  if (t.compactions === prev) return
  await update($, compactionsAtom, () => t.compactions)
  // The last turn's growth no longer describes a context a compaction rewrote.
  if (t.compactions > prev) await update($, ctxDeltaAtom, () => null)
}

async function poll($: EngineInterface): Promise<void> {
  // A slow git or transcript read can outlast the interval: one pass at a time.
  if (isPolling) return
  isPolling = true
  try {
    // /clear, /resume and /branch put another session in place with no session.start, and $.state
    // starts over. The new session's id says so here, and the band fills under it; session.end
    // fires for all three, but its budget is short and the new session is not in place yet.
    const id = await $.session.id()
    if (id !== sessionSeen) {
      sessionSeen = id
      resetBookkeeping()
      await refreshAll($)
    }
    await refreshCompactions($)
    await refreshUsage($)
    const now = await $.clock.now()
    if (now - gitCheckedAt >= GIT_STALE_MS) await refreshGit($, now)
    // Nothing else redraws on time alone: keep the cache countdown and the session clock current.
    $.ui.invalidate('ui.render')
  } finally {
    isPolling = false
  }
}

async function refreshGit($: EngineInterface, now: number): Promise<void> {
  // Nothing draws the branch yet: no processes for it.
  if (!isShown) return
  gitCheckedAt = now
  // A command's output when it succeeded, else null.
  const git = async (...args: string[]) => {
    const ran = await $.process.run(['git', ...args], { timeoutMs: 5_000 }).catch(() => null)
    return ran !== null && ran.exitCode === 0 ? ran.stdout : null
  }
  const current = await git('branch', '--show-current')
  if (current === null) {
    await update($, identityAtom, id => ({ ...id, branch: null, ahead: 0, dirty: 0, added: 0, removed: 0 }))
    return
  }
  const branch = current.trim() || (await git('rev-parse', '--short', 'HEAD'))?.trim() || 'HEAD'
  const dirty = dirtyFiles((await git('status', '--porcelain')) ?? '')
  const { added, removed } = parseShortstat((dirty === 0 ? null : await git('diff', 'HEAD', '--shortstat')) ?? '')
  // Work no remote holds lives on this machine alone, on any branch or a detached HEAD. The remotes are
  // known from local refs: no fetch. Without a remote there is nowhere to push, so nothing to show.
  const remotes = (await git('remote'))?.trim() ?? ''
  const unpushed = remotes === '' ? null : await git('rev-list', '--count', 'HEAD', '--not', '--remotes')
  const ahead = unpushed === null ? 0 : Number.parseInt(unpushed, 10) || 0
  await update($, identityAtom, id => ({ ...id, branch, ahead, dirty, added, removed }))
}

async function recordCall($: EngineInterface, e: ToolCallInput, ran: ToolCallResult, settings: Settings): Promise<void> {
  if (ran.deny !== undefined) return
  const input = e as unknown as Readonly<Record<string, unknown>>
  const isFailed = ran.isError === true
  const path = isFailed ? null : editedPath(e.tool, input)

  // Any loop's edit or shell command may move the working tree.
  if (path !== null || e.tool === 'Bash') {
    const now = await $.clock.now()
    if (now - gitCheckedAt >= GIT_MIN_GAP_MS) await refreshGit($, now)
  }
  if (e.agentId !== undefined) return

  if ((await read($, turnAtom)) !== null) {
    if (path !== null) turnFiles.add(path)
    const files = turnFiles.size
    await update($, turnAtom, t => (t === null ? t : {
      ...t,
      tools: t.tools + 1,
      edits: t.edits + (path !== null ? 1 : 0),
      files,
    }))
  }

  const { key, label } = callKey(e.tool, input)
  if (!isFailed) {
    failStreaks.delete(key)
  } else {
    const streak = (failStreaks.get(key) ?? 0) + 1
    failStreaks.set(key, streak)
    if (streak >= settings.stuckThreshold && !warnedKeys.has(key)) {
      warnedKeys.add(key)
      const text = `${label} failed ${streak}× in a row`
      await update($, warningAtom, () => text)
      $.ui.toast(`${text}. Is the agent stuck?`, { timeoutMs: 8_000 })
    }
  }
}

async function finishTurn($: EngineInterface): Promise<void> {
  const turn = await read($, turnAtom)
  const usage = await $.session.usage()
  const tokens = usage.context.tokens
  const start = turn?.ctxAtStart
  await update($, ctxDeltaAtom, () => (start !== undefined && tokens !== undefined ? tokens - start : null))
  await update($, turnAtom, () => null)
  await update($, usageAtom, () => toUsage(usage.startedAt, usage.context, usage.rateLimits, usage.cost))
  const now = await $.clock.now()
  await refreshCompactAt($)
  await refreshGit($, now)
}

/**
 * One toast for every mark one reading crossed: a newer toast can take the place of one still showing,
 * so two at once would leave only the last.
 */
async function alertThresholds(
  $: EngineInterface,
  ctxPercent: number | undefined,
  limits: readonly SessionRateLimit[],
): Promise<void> {
  const notes: string[] = []
  if (ctxPercent !== undefined) {
    const mark = crossed(ctxSeen ?? 0, ctxPercent, CONTEXT_MARKS)
    ctxSeen = ctxPercent
    if (mark !== null) notes.push(`Context is ${Math.round(ctxPercent)}% full. Consider /compact.`)
  }
  for (const limit of limits) {
    const mark = crossed(limitSeen.get(limit.kind) ?? 0, limit.percentUsed, LIMIT_MARKS)
    limitSeen.set(limit.kind, limit.percentUsed)
    if (mark === null) continue
    const reset = fmtReset(limit.resetsAt, await $.clock.now())
    notes.push(`${limitLabel(limit.kind)} limit at ${Math.round(limit.percentUsed)}%${reset === null ? '' : `, resets in ${reset}`}.`)
  }
  if (notes.length > 0) $.ui.toast(notes.join(' '), { timeoutMs: 8_000 })
}
