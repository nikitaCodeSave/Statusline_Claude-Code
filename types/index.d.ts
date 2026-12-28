// loopline's $.state contract: every value the band draws from.

export type LooplineLimit = {
  kind: string
  percentUsed: number
  resetsAt?: string
}

export type LooplineUsage = {
  startedAt: number
  ctxTokens?: number
  /** The auto-compact window, as /context measures it; the model's own when auto-compaction is off. */
  ctxWindow: number
  /** `ctxTokens` over `ctxWindow`. */
  ctxPercent?: number
  /** The context tokens at which auto-compaction runs; absent when it is off or on the model's own limit. */
  compactAt?: number
  usd?: number
  /** `usd` includes a model with no known price, priced at another model's rates. */
  hasUnknownPrice?: true
  limits: LooplineLimit[]
  /** The main conversation's prompt cache; absent while nothing is cached. */
  cache?: LooplineCache
}

export type LooplineCache = {
  /** When it goes cold, in `$.clock.now()`'s milliseconds. */
  expiresAt: number
  ttl: '5m' | '1h'
  /** Tokens the next request writes again once it is cold; absent from a compaction to the next response. */
  recacheTokens?: number
}

export type LooplineIdentity = {
  model: string | null
  effort: string | null
  branch: string | null
  /** Commits HEAD has that no remote-tracking ref holds; 0 in a repository without a remote. */
  ahead: number
  /** Changed and untracked files in the working tree. */
  dirty: number
  /** Lines added and removed against HEAD. */
  added: number
  removed: number
}

/** The main loop's turn while it runs. */
export type LooplineTurn = {
  id: string
  startedAt: number
  tools: number
  edits: number
  files: number
  ctxAtStart?: number
}

declare module 'claude-code' {
  interface PluginState {
    loopline: {
      usage: LooplineUsage | null
      identity: LooplineIdentity
      turn: LooplineTurn | null
      warning: string | null
      /** Context tokens the last main-loop turn added (negative after a compaction). */
      ctxDelta: number | null
      /** Compactions of the main conversation the session's transcript records (a /clear starts a new one). */
      compactions: number
    }
  }
}
