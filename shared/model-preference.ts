export type ClaudeModelPreference = 'opus' | 'fable' | 'sonnet' | 'haiku'

// Stable app-level slots. Concrete GPT model ids resolve at runtime from the
// local Codex CLI catalog, so a shipped glasses app keeps tracking new releases.
export type CodexModelPreference = 'codex-frontier' | 'codex-balanced'
// Cursor Agent CLI slots. Concrete ids (composer-2.5 / cursor-grok-4.5-high)
// resolve from `agent models` at runtime. Slots stay recognized in normalize
// even when features.cursor is false so version skew fail-closes instead of
// silently remapping to Claude.
export type CursorModelPreference = 'cursor-grok' | 'cursor-composer'
/** Local Ollama chat slot. Hidden unless the daemon answers on loopback. */
export type OllamaModelPreference = 'ollama'
/** Cursor Agent CLI execution posture for glasses queries. */
export type CursorExecutionMode = 'ask' | 'agent'
export type ModelPreference = ClaudeModelPreference | CodexModelPreference | CursorModelPreference | OllamaModelPreference

/** Invalid/omitted → ask (safe for old clients that don't send a mode). */
export function normalizeCursorExecutionMode(value: unknown): CursorExecutionMode {
  return value === 'agent' ? 'agent' : 'ask'
}

// Preserve the public server's established fast, broadly available default.
export const DEFAULT_MODEL = 'sonnet' as const
export const CODEX_FRONTIER_MODEL: CodexModelPreference = 'codex-frontier'
export const CODEX_BALANCED_MODEL: CodexModelPreference = 'codex-balanced'
// Backward-compatible export for callers that predate the two-slot catalog.
export const CODEX_HIGH_MODEL: CodexModelPreference = CODEX_FRONTIER_MODEL
export const CURSOR_GROK_MODEL: CursorModelPreference = 'cursor-grok'
export const CURSOR_COMPOSER_MODEL: CursorModelPreference = 'cursor-composer'
export const OLLAMA_MODEL: OllamaModelPreference = 'ollama'
// Existing 6.1–6.3 installs may pin the legacy codex-high slot. Frontier is its
// migration target; Balanced remains auto-catalog even when this override is set.
export const CODEX_MODEL_ID = process.env.COS_CODEX_MODEL?.trim() ?? ''

export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
const CODEX_REASONING_EFFORT_SET = new Set<CodexReasoningEffort>(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

export function resolveConfiguredCodexReasoningEffort(): CodexReasoningEffort {
  const raw = process.env.COS_CODEX_REASONING_EFFORT?.trim().toLowerCase()
  return raw && CODEX_REASONING_EFFORT_SET.has(raw as CodexReasoningEffort)
    ? raw as CodexReasoningEffort
    : 'high'
}

export const CODEX_HIGH_REASONING_EFFORT: CodexReasoningEffort = resolveConfiguredCodexReasoningEffort()

export const MODEL_OPTIONS: ModelPreference[] = [
  'opus',
  'fable',
  'sonnet',
  CODEX_FRONTIER_MODEL,
  CODEX_BALANCED_MODEL,
  CURSOR_GROK_MODEL,
  CURSOR_COMPOSER_MODEL,
  OLLAMA_MODEL,
]

const MODEL_SET = new Set<ModelPreference>([
  'opus',
  'fable',
  'sonnet',
  'haiku',
  CODEX_FRONTIER_MODEL,
  CODEX_BALANCED_MODEL,
  CURSOR_GROK_MODEL,
  CURSOR_COMPOSER_MODEL,
  OLLAMA_MODEL,
])

// Bare Claude tier aliases resolve to the newest model in that tier at spawn.
// The [1m] suffix keeps the large-context contract without pinning a version.
export const CLAUDE_CLI_MODEL_ID: Record<ClaudeModelPreference, string> = {
  opus: 'opus[1m]',
  fable: 'fable[1m]',
  sonnet: 'sonnet[1m]',
  haiku: 'haiku',
}

export function resolveClaudeCliModelId(model: ClaudeModelPreference): string {
  return CLAUDE_CLI_MODEL_ID[model] ?? CLAUDE_CLI_MODEL_ID[DEFAULT_MODEL]
}

/** Format a concrete Claude CLI model id for diagnostics. */
export function formatResolvedModelDisplay(cliModelId: string | undefined): string {
  if (!cliModelId) return ''
  const oneM = cliModelId.includes('[1m]')
  const bare = cliModelId.replace('[1m]', '')
  const match = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(bare)
  if (!match) return cliModelId
  const family = match[1].charAt(0).toUpperCase() + match[1].slice(1)
  const version = match[2].split('-').join('.')
  return `${family} ${version}${oneM ? ' (1M)' : ''}`
}

/**
 * `medium` is a session-start effort (Sessions' Start, through POST /api/query-jobs). Every bridge maps it to its
 * own medium (or, for Ollama, to the same no-think run as High); it is never raised to High. The older surfaces
 * (glasses cycle, /api/query, routines, morning brief) keep the four-value list below unchanged.
 */
export type EffortPreference = 'medium' | 'high' | 'xhigh' | 'max' | 'ultracode'
export const DEFAULT_EFFORT: EffortPreference = 'high'
/** The four client effort values every pre-Start surface cycles through and accepts. Unchanged by `medium`. */
export const EFFORT_OPTIONS: EffortPreference[] = ['high', 'xhigh', 'max', 'ultracode']
/** What a new session's first turn may ask for: Medium, then the four above. */
export const SESSION_EFFORT_OPTIONS: EffortPreference[] = ['medium', ...EFFORT_OPTIONS]
const EFFORT_SET = new Set<EffortPreference>(EFFORT_OPTIONS)
const SESSION_EFFORT_SET = new Set<EffortPreference>(SESSION_EFFORT_OPTIONS)
export const ULTRACODE_KEYWORD = 'ultracode'

/** One of the four legacy client values (`medium` is not one). */
export function isEffortPreference(value: unknown): value is EffortPreference {
  return typeof value === 'string' && EFFORT_SET.has(value as EffortPreference)
}

/** The legacy surfaces' normalizer: anything outside EFFORT_OPTIONS, `medium` included, is dropped as before. */
export function normalizeEffortPreference(value: unknown): EffortPreference | undefined {
  return isEffortPreference(value) ? value : undefined
}

/** The durable query-job normalizer (Sessions' Start): EFFORT_OPTIONS plus `medium`, passed through as is. */
export function normalizeSessionEffortPreference(value: unknown): EffortPreference | undefined {
  return typeof value === 'string' && SESSION_EFFORT_SET.has(value as EffortPreference)
    ? value as EffortPreference
    : undefined
}

/** Map the UI-only ultracode choice to a Claude CLI effort flag. Medium runs `--effort medium`. */
export function resolveCliEffortFlag(effort: EffortPreference): 'medium' | 'high' | 'xhigh' | 'max' {
  return effort === 'ultracode' ? 'xhigh' : effort
}

// Codex Fast mode is emitted only when the selected live model advertises it.
export const CODEX_SERVICE_TIER = 'priority'

export function resolveCodexReasoningEffort(effort: EffortPreference | undefined): CodexReasoningEffort {
  if (effort === 'ultracode') return 'ultra'
  if (effort === 'max') return 'max'
  if (effort === 'xhigh') return 'xhigh'
  if (effort === 'medium') return 'medium'
  return 'high'
}

export function effortLabel(effort: EffortPreference): string {
  switch (effort) {
    case 'medium': return 'Medium'
    case 'xhigh': return 'Extra High'
    case 'max': return 'Max'
    case 'ultracode': return 'Ultracode'
    case 'high':
    default:
      return 'High'
  }
}

export function isModelPreference(value: unknown): value is ModelPreference {
  return typeof value === 'string' && MODEL_SET.has(value as ModelPreference)
}

export function normalizeModelPreference(value: unknown): ModelPreference | undefined {
  // Existing installs persist codex-high. Migrate it to the live frontier slot.
  if (value === 'codex-high') return CODEX_FRONTIER_MODEL
  return isModelPreference(value) ? value : undefined
}

export function isClaudeModel(model: ModelPreference): model is ClaudeModelPreference {
  return model === 'opus' || model === 'fable' || model === 'sonnet' || model === 'haiku'
}

export function isCodexModel(model: ModelPreference): model is CodexModelPreference {
  return model === CODEX_FRONTIER_MODEL || model === CODEX_BALANCED_MODEL
}

export function isCursorModel(model: ModelPreference): model is CursorModelPreference {
  return model === CURSOR_GROK_MODEL || model === CURSOR_COMPOSER_MODEL
}

export function isOllamaModel(model: ModelPreference): model is OllamaModelPreference {
  return model === OLLAMA_MODEL
}

/** Picker families. Cursor and Ollama stay hidden until their local probe is ready. */
export function visibleModelOptions(
  cursorAvailable: boolean,
  ollamaAvailable: boolean,
): ModelPreference[] {
  return MODEL_OPTIONS.filter(model =>
    (!isCursorModel(model) || cursorAvailable) &&
    (!isOllamaModel(model) || ollamaAvailable),
  )
}

export interface RuntimeCodexModelLabel {
  preference: CodexModelPreference
  displayName: string
}

export interface RuntimeCursorModelLabel {
  preference: CursorModelPreference
  displayName: string
}

const runtimeCodexLabels: Partial<Record<CodexModelPreference, string>> = {}
const runtimeCursorLabels: Partial<Record<CursorModelPreference, string>> = {}

export function setRuntimeCodexModelLabels(options: RuntimeCodexModelLabel[]): void {
  for (const option of options) {
    if (!isCodexModel(option.preference)) continue
    const label = typeof option.displayName === 'string' ? option.displayName.trim() : ''
    if (label) runtimeCodexLabels[option.preference] = label
  }
}

export function resetRuntimeCodexModelLabels(): void {
  delete runtimeCodexLabels[CODEX_FRONTIER_MODEL]
  delete runtimeCodexLabels[CODEX_BALANCED_MODEL]
}

export function setRuntimeCursorModelLabels(options: RuntimeCursorModelLabel[]): void {
  for (const option of options) {
    if (!isCursorModel(option.preference)) continue
    const label = typeof option.displayName === 'string' ? option.displayName.trim() : ''
    if (label) runtimeCursorLabels[option.preference] = label
  }
}

export function resetRuntimeCursorModelLabels(): void {
  delete runtimeCursorLabels[CURSOR_GROK_MODEL]
  delete runtimeCursorLabels[CURSOR_COMPOSER_MODEL]
}

/**
 * Key lanes K1 (plan 5.2 labels): a caller that renders a key-profile turn passes the profile
 * record, and its label wins. With no profile passed every label below is the 6.79.0 one,
 * including the `'Opus'` default. `isModelPreference` stays closed: a profile is never a slot.
 */
export interface ModelLabelProfile {
  label: string
}

function profileLabel(profile: ModelLabelProfile | undefined, max: number): string | undefined {
  const label = typeof profile?.label === 'string' ? profile.label.trim() : ''
  return label ? Array.from(label).slice(0, max).join('') : undefined
}

export function modelLabel(model: ModelPreference, profile?: ModelLabelProfile): string {
  const fromProfile = profileLabel(profile, 40)
  if (fromProfile) return fromProfile
  switch (model) {
    case 'fable': return 'Fable'
    case 'sonnet': return 'Sonnet'
    case 'haiku': return 'Haiku'
    case 'codex-frontier': return runtimeCodexLabels[model] ?? 'GPT Frontier'
    case 'codex-balanced': return runtimeCodexLabels[model] ?? 'GPT Balanced'
    case 'cursor-grok': return runtimeCursorLabels[model] ?? 'Grok Fast'
    case 'cursor-composer': return runtimeCursorLabels[model] ?? 'Composer 2.5 Fast'
    case 'ollama': return 'Ollama'
    case 'opus':
    default:
      return 'Opus'
  }
}

export function modelShortLabel(model: ModelPreference, profile?: ModelLabelProfile): string {
  const fromProfile = profileLabel(profile, 12)
  if (fromProfile) return fromProfile
  switch (model) {
    case 'fable': return 'Fable'
    case 'sonnet': return 'Sonnet'
    case 'haiku': return 'Haiku'
    case 'codex-frontier': return 'GPT Max'
    case 'codex-balanced': return 'GPT Bal'
    case 'cursor-grok': return 'Grok'
    case 'cursor-composer': return 'Composer'
    case 'ollama': return 'Ollama'
    case 'opus':
    default:
      return 'Opus'
  }
}

export function modelButtonLabel(model: ModelPreference): string {
  switch (model) {
    case 'fable': return 'FABLE'
    case 'sonnet': return 'SNNT'
    case 'haiku': return 'HAIKU'
    case 'codex-frontier': return 'GPT MAX'
    case 'codex-balanced': return 'GPT BAL'
    case 'cursor-grok': return 'GROK'
    case 'cursor-composer': return 'CMP'
    case 'ollama': return 'OLLAMA'
    case 'opus':
    default:
      return 'OPUS'
  }
}

export function modelTag(model: ModelPreference): string {
  switch (model) {
    case 'fable': return 'F'
    case 'sonnet': return 'S'
    case 'haiku': return 'H'
    case 'codex-frontier': return 'GF'
    case 'codex-balanced': return 'GB'
    case 'cursor-grok': return 'GK'
    case 'cursor-composer': return 'C2'
    case 'ollama': return 'OL'
    case 'opus':
    default:
      return 'O'
  }
}
export function modelBracketTag(model: ModelPreference): string {
  return ` [${modelTag(model)}]`
}
