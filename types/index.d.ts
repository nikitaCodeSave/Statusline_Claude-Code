// loopline's $.state contract: every value the band draws from.

export type LooplineLimit = {
  kind: string
  percentUsed: number
  resetsAt?: string
}

export type LooplineUsage = {
  startedAt: number
  ctxTokens?: number
  ctxWindow: number
  ctxPercent?: number
  usd?: number
  /** `usd` includes a model with no known price, priced at another model's rates. */
  hasUnknownPrice?: true
  limits: LooplineLimit[]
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

/** A prompt-cache TTL as Claude Code's settings spell it. */
export type LooplineCacheTtl = '5m' | '1h'

declare module 'claude-code' {
  interface PluginState {
    loopline: {
      usage: LooplineUsage | null
      identity: LooplineIdentity
      turn: LooplineTurn | null
      warning: string | null
      /** Context tokens the last main-loop turn added (negative after a compaction). */
      ctxDelta: number | null
      /** When the main loop last got a response that reported cache tokens: the prompt cache's clock. */
      cacheAt: number | null
      /** The cache TTL the environment or the settings pin for the main conversation; null leaves it to the plan. */
      cacheTtl: LooplineCacheTtl | null
      /** Compactions of the main conversation the session's transcript records (a /clear starts a new one). */
      compactions: number
      /** The context tokens at which auto-compaction runs; null when it is off or no compaction window is set. */
      compactAt: number | null
    }
  }
}
