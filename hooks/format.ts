// Pure helpers: no `$` here, so tests reach them directly.

import type { SessionUsage } from 'claude-code'

import type { LooplineIdentity, LooplineLimit, LooplineTurn, LooplineUsage } from '../types'

/** One styled run of text; `optional` runs are dropped first when a line is too wide, a `group`'s together. */
export type Seg = {
  text: string
  color?: string
  dim?: boolean
  bold?: boolean
  optional?: boolean
  group?: string
}

export type BandView = {
  usage: LooplineUsage | null
  identity: LooplineIdentity
  turn: LooplineTurn | null
  ctxDelta: number | null
  compactions: number
  warning: string | null
  now: number
  width: number
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])
const WINDOW_MS: Readonly<Record<string, number>> = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000 }
const HOUR = 3_600_000
const CACHE_MS = { '5m': 5 * 60_000, '1h': HOUR } as const
const SEP: Seg = { text: '  │  ', dim: true }
const DOT: Seg = { text: ' · ', dim: true }

export function tone(pct: number): 'success' | 'warning' | 'error' {
  if (pct < 70) return 'success'
  return pct < 85 ? 'warning' : 'error'
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'm'
  return n >= 1000 ? Math.round(n / 1000) + 'k' : String(n)
}

/** +12k, −80k; null under a thousand either way. */
export function fmtDelta(n: number | null): string | null {
  if (n === null || Math.abs(n) < 1000) return null
  return (n > 0 ? '+' : '−') + fmtTokens(Math.abs(n))
}

/** <1m, 12m, 1h02m: a session's length at the grain the band redraws in. */
export function fmtDuration(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

export function fmtReset(iso: string | undefined, now: number): string | null {
  if (iso === undefined) return null
  const diff = Date.parse(iso) - now
  if (!Number.isFinite(diff)) return null
  return diff <= 0 ? 'now' : fmtSpan(diff)
}

function fmtSpan(ms: number): string {
  const d = Math.floor(ms / 86_400_000)
  const h = Math.floor((ms % 86_400_000) / HOUR)
  const m = Math.floor((ms % HOUR) / 60_000)
  if (d > 0) return `${d}d${h}h`
  return h > 0 ? `${h}h${m}m` : `${m}m`
}

export function fmtUsd(usd: number): string {
  return '$' + usd.toFixed(2)
}

export function bar(pct: number, cells = 10): string {
  const filled = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)))
  return '▰'.repeat(filled) + '▱'.repeat(cells - filled)
}

/** claude-opus-5-5[1m] -> Opus5.5(1m); claude-haiku-4-5-20251001 -> Haiku4.5; display names pass through. */
export function shortModel(id: string | null): string {
  if (id === null || id === '') return 'Claude'
  if (!id.startsWith('claude-')) return id
  const isWide = /\[1m\]/.test(id)
  const parts = id.replace(/\[[^\]]*\]$/, '').replace(/^claude-/, '').replace(/-\d{8}$/, '').split('-').filter(Boolean)
  const [family = 'Claude', ...version] = parts
  return family.charAt(0).toUpperCase() + family.slice(1) + version.join('.') + (isWide ? '(1m)' : '')
}

export function limitLabel(kind: string): string {
  if (kind === 'five_hour') return '5h'
  if (kind === 'seven_day') return '7d'
  if (kind === 'spend_limit') return 'spend'
  return kind
}

/**
 * How long until the window runs out at the pace it has been used so far, or null when
 * it lasts to its reset. Quiet early in a window and under 10% used, where one burst
 * would extrapolate wildly.
 */
export function exhaustIn(limit: LooplineLimit, now: number): number | null {
  const span = WINDOW_MS[limit.kind]
  if (span === undefined || limit.resetsAt === undefined) return null
  const resetAt = Date.parse(limit.resetsAt)
  const elapsed = span - (resetAt - now)
  if (!Number.isFinite(resetAt) || elapsed < span * 0.05 || limit.percentUsed < 10 || limit.percentUsed >= 100) return null
  const left = ((100 - limit.percentUsed) * elapsed) / limit.percentUsed
  return now + left < resetAt - 60_000 ? left : null
}

/** The highest mark the value climbed past since the previous reading, or null. */
export function crossed(prev: number, next: number, marks: readonly number[]): number | null {
  let hit: number | null = null
  for (const mark of marks) if (prev < mark && next >= mark) hit = mark
  return hit
}

/** `git status --porcelain` -> changed and untracked files, one line each. */
export function dirtyFiles(text: string): number {
  return text.split('\n').filter(Boolean).length
}

/** How many times `needle` occurs in `text`, none overlapping. */
export function countOccurrences(text: string, needle: string): number {
  let count = 0
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++
  return count
}

/** `git diff --shortstat` -> lines added and removed. */
export function parseShortstat(text: string): { added: number; removed: number } {
  const added = /(\d+) insertions?\(\+\)/.exec(text)?.[1]
  const removed = /(\d+) deletions?\(-\)/.exec(text)?.[1]
  return { added: Number(added ?? 0), removed: Number(removed ?? 0) }
}

/**
 * The status line's figures, the context measured the way /context measures it: against the auto-compact
 * window, which can be far smaller than the model's. On the model's own limit (`auto`) the engine compacts
 * once a request no longer fits, so there is no point to count down to.
 */
export function toUsage({ startedAt, context, rateLimits, cost, promptCache }: SessionUsage): LooplineUsage {
  const compaction = context.breakdown?.isAutoCompactEnabled === true ? context.breakdown : undefined
  const window = compaction?.rawMaxTokens ?? context.window
  const usage: LooplineUsage = {
    startedAt,
    ctxWindow: window,
    limits: rateLimits.map(l => (l.resetsAt === undefined
      ? { kind: l.kind, percentUsed: l.percentUsed }
      : { kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
  }
  if (context.tokens !== undefined) {
    usage.ctxTokens = context.tokens
    usage.ctxPercent = (context.tokens / window) * 100
  }
  if (compaction?.autoCompactThreshold !== undefined && compaction.autocompactSource !== 'auto') {
    usage.compactAt = compaction.autoCompactThreshold
  }
  if (cost !== undefined) usage.usd = cost.usd
  if (cost?.hasUnknownPrice === true) usage.hasUnknownPrice = true
  if (promptCache?.expiresAt !== undefined) {
    const { expiresAt, ttl, recacheTokens } = promptCache
    usage.cache = { expiresAt, ttl, ...(recacheTokens === undefined ? {} : { recacheTokens }) }
  }
  return usage
}

/** The file a successful edit touched, or null for any other tool. */
export function editedPath(tool: string, input: Readonly<Record<string, unknown>>): string | null {
  if (!EDIT_TOOLS.has(tool)) return null
  const path = input.file_path ?? input.notebook_path
  return typeof path === 'string' ? path : null
}

/** Identity of a call for the stuck detector, and a short label to show for it. */
export function callKey(tool: string, input: Readonly<Record<string, unknown>>): { key: string; label: string } {
  if (typeof input.command === 'string') {
    const command = input.command.trim().replace(/\s+/g, ' ')
    return { key: `${tool} ${command}`, label: clip(command, 48) }
  }
  const target = input.file_path ?? input.notebook_path ?? input.path ?? input.url ?? input.pattern
  if (typeof target === 'string') return { key: `${tool} ${target}`, label: clip(`${tool} ${target}`, 48) }
  const { tool_use_id: _id, agentId: _agent, tool: _tool, ...rest } = input
  return { key: `${tool} ${clip(JSON.stringify(rest), 400)}`, label: tool }
}

export function clip(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : chars.slice(0, max - 1).join('') + '…'
}

function width(segs: readonly Seg[]): number {
  return segs.reduce((sum, s) => sum + [...s.text].length, 0)
}

/** Drops optional runs from the end until the line fits; the surface truncates whatever is still too wide. */
export function fit(segs: readonly Seg[], columns: number): Seg[] {
  let out = [...segs]
  for (let i = out.length - 1; i >= 0 && width(out) > columns; i--) {
    const seg = out[i]
    if (seg?.optional !== true) continue
    if (seg.group === undefined) {
      out.splice(i, 1)
    } else {
      i = out.findIndex(s => s.group === seg.group)
      out = out.filter(s => s.group !== seg.group)
    }
  }
  // A group dropped from the end leaves the separator before it.
  while (out.length > 0 && isSeparator(out[out.length - 1])) out.pop()
  return out
}

function isSeparator(seg: Seg | undefined): boolean {
  return seg?.text === SEP.text || seg?.text === DOT.text
}

/** Joins the non-empty groups; a wholly optional group takes its separator with it when dropped. */
function joinGroups(groups: readonly (readonly Seg[])[], sep: Seg): Seg[] {
  const out: Seg[] = []
  for (const group of groups) {
    if (group.length === 0) continue
    if (out.length > 0) out.push(group.every(s => s.optional === true) ? { ...sep, optional: true } : sep)
    out.push(...group)
  }
  return out
}

function identityLine(v: BandView): Seg[] {
  const { identity, usage } = v
  const who: Seg[][] = []
  if (identity.branch !== null) {
    const diff: Seg[] = []
    // On a narrow line the diff and the effort give way after the context's details, before its percentage.
    if (identity.dirty > 0) {
      if (identity.added > 0) diff.push({ text: ` +${identity.added}`, color: 'success', optional: true, group: 'diff' })
      if (identity.removed > 0) diff.push({ text: ` −${identity.removed}`, color: 'error', optional: true, group: 'diff' })
      diff.push({ text: ` (${identity.dirty})`, dim: true, optional: true })
    }
    // What waits to be pushed stays when the diff gives way.
    const ahead: Seg[] = identity.ahead > 0 ? [{ text: ` ↑${identity.ahead}` }] : []
    who.push([{ text: identity.branch, color: 'merged' }, ...ahead, ...diff])
  }
  who.push([
    { text: shortModel(identity.model), color: 'suggestion', bold: true },
    ...(identity.effort !== null ? [{ text: ` ${identity.effort}`, dim: true, optional: true }] : []),
  ])

  const ctx: Seg[] = [{ text: 'ctx ', dim: true }]
  if (usage === null) {
    ctx.push({ text: '—', dim: true })
  } else {
    const pct = usage.ctxPercent ?? 0
    const color = tone(pct)
    const delta = fmtDelta(v.ctxDelta)
    ctx.push(
      { text: bar(pct) + ' ', color, optional: true },
      { text: `${usage.ctxTokens === undefined ? '—' : fmtTokens(usage.ctxTokens)}/${fmtTokens(usage.ctxWindow)} `, color, optional: true },
      { text: `${usage.ctxPercent === undefined ? '—' : Math.round(pct)}%`, color, bold: true },
      ...(delta !== null ? [{ text: ` ${delta}`, dim: true, optional: true }] : []),
    )
  }
  const left = compactLeft(usage)
  if (left !== null) {
    ctx.push({ text: left > 0 ? ` · compact in ${fmtTokens(left)}` : ' · compact due', color: 'warning' })
  }
  // What a compaction dropped is gone for good: the cue to start afresh with /clear and a plan.
  if (v.compactions > 0) {
    ctx.push({ text: ` · compacted ×${v.compactions}`, color: 'warning' })
  }
  return [...joinGroups(who, DOT), SEP, ...ctx]
}

/** Tokens left before auto-compaction runs, once fewer than a fifth of them are; null otherwise. */
export function compactLeft(usage: LooplineUsage | null): number | null {
  if (usage?.ctxTokens === undefined || usage.compactAt === undefined) return null
  const left = usage.compactAt - usage.ctxTokens
  return left <= usage.compactAt * 0.2 ? left : null
}

/** The spinner's suffix while the main loop works: what it has done so far this turn. */
export function spinnerSuffix(turn: LooplineTurn | null): string | null {
  if (turn === null || turn.tools === 0) return null
  const edits = turn.edits > 0 ? ` · ${plural(turn.edits, 'edit')}/${plural(turn.files, 'file')}` : ''
  return ` · ${plural(turn.tools, 'tool')}${edits}`
}

function limitSegs(limit: LooplineLimit, now: number): Seg[] {
  const segs: Seg[] = [
    { text: `${limitLabel(limit.kind)} ` },
    { text: `${Math.round(limit.percentUsed)}%`, color: tone(limit.percentUsed) },
  ]
  const out = exhaustIn(limit, now)
  if (out !== null) {
    segs.push({ text: ` ⇡ out ~${fmtSpan(out)}`, color: out < 30 * 60_000 ? 'error' : 'warning' })
  } else {
    const reset = fmtReset(limit.resetsAt, now)
    if (reset !== null) segs.push({ text: ` @${reset}`, dim: true, optional: true })
  }
  return segs
}

/** The cache clock between turns; in its last fifth and once cold, also what the next request writes again. */
function cacheSegs(v: BandView): Seg[] {
  const cache = v.usage?.cache
  if (cache === undefined || v.turn !== null) return []
  const left = cache.expiresAt - v.now
  const text = left > 0 ? `cache ${Math.ceil(left / 60_000)}m` : 'cache cold'
  if (left >= CACHE_MS[cache.ttl] * 0.2) return [{ text, dim: true }]
  const again = cache.recacheTokens
  return [
    { text, color: 'warning' },
    ...(again === undefined ? [] : [{ text: ` ↻${fmtTokens(again)}`, color: 'warning', optional: true }]),
  ]
}

function spendLine(v: BandView): Seg[] {
  const { usage, now } = v
  if (usage === null) return []
  const usd = usage.usd ?? 0
  // An estimate either way; `?` where a model without a known price went at another's rates.
  const cost = fmtUsd(usd) + (usage.hasUnknownPrice === true ? '?' : '')
  return joinGroups([
    [{ text: cost, ...(usd > 0 ? { color: 'warning' } : { dim: true }) }],
    joinGroups(usage.limits.map(l => limitSegs(l, now)), DOT),
    cacheSegs(v),
    [{ text: `⏱ ${fmtDuration(now - usage.startedAt)}`, optional: true }],
  ], SEP)
}

function warningLine(v: BandView): Seg[] {
  return v.warning === null ? [] : [{ text: `⚠ ${v.warning}`, color: 'warning' }]
}

/** The band's lines, each fitted to the band's width; an empty line is left out. */
export function bandLines(v: BandView): Seg[][] {
  return [identityLine(v), spendLine(v), warningLine(v)]
    .filter(line => line.length > 0)
    .map(line => fit(line, v.width))
}
