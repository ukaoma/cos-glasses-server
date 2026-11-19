// A checklist is a view of an assistant's own Markdown. Ticks are COS session state;
// no transcript, file named by an item, or agent turn is ever edited by this store.
import { createHash } from 'node:crypto'
import type { AgentProvider } from './agent-session-store.js'
import type { SessionTurn } from './agent-session-turns.js'

export interface SessionChecklist {
  id: string
  revision: number
  startLine: number
  endLine: number
  items: Array<{ id: string; label: string; checked: boolean }>
}
export const CHECKLIST_ID = /^cl_[0-9a-f]{64}$/
export const CHECKLIST_ITEM_ID = /^i_[0-9a-f]{16}$/
const ITEM = /^ {0,3}[-*+] +\[([ xX])\] +(.+)$/
const MAX_ITEMS = 24
const MAX_LABEL = 240

function taskBlock(text: string) {
  const lines = text.split('\n')
  const items: { label: string; checked: boolean }[] = []
  let startLine = 0
  for (let i = 0; i < lines.length; i++) {
    const match = ITEM.exec(lines[i]!)
    if (!match) continue
    const leading = lines[i]!.length - lines[i]!.trimStart().length
    if (!items.length) startLine = i
    // A partial selection is ambiguous if the reply contains multiple lists or nested content.
    if (leading !== 0 || startLine + items.length !== i || items.length >= MAX_ITEMS) return null
    const label = match[2]!.trim()
    if (!label || label.length > MAX_LABEL || /[\u0000-\u001f\u007f]|\]\s*[(\[]/.test(label)) return null
    items.push({ checked: match[1]!.toLowerCase() === 'x', label })
  }
  const endLine = startLine + items.length
  if (!items.length || (lines[endLine] && /^\s|^>/.test(lines[endLine]!))) return null
  return { startLine, endLine, items }
}

function assistantProse(provider: AgentProvider, row: Record<string, unknown>): string | null {
  if (row.isSidechain || row.isMeta || row.isCompactSummary || row.toolUseResult) return null
  const message = (provider === 'codex' ? row.payload : row.message) as Record<string, unknown> | undefined
  if (!message || (message.role !== undefined && message.role !== 'assistant') || message.phase === 'commentary') return null
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return null
  const texts: string[] = []
  for (const block of message.content) {
    if (block?.type === 'thinking' || block?.type === 'redacted_thinking') continue
    if ((block?.type !== 'text' && block?.type !== 'output_text') || typeof block.text !== 'string') return null
    texts.push(block.text)
  }
  return texts.join('\n\n')
}

const digest = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

export function deriveChecklist(provider: AgentProvider, scope: string, offset: number, row: Record<string, unknown>, turn: SessionTurn): SessionChecklist | null {
  if (turn.role !== 'assistant' || !/\[[ xX]\]/.test(turn.text)) return null
  const raw = assistantProse(provider, row)
  // Check the original before the reader strips fences, collapses indentation or clips a reply.
  // For mixed code examples, nested/quoted lists and continued items the ordinary reply stays intact.
  if (!raw || raw.length > 4000 || /(^|\n)\s*(?:`{3,}|~{3,}|>|<)|<!--|(^|\n)(?: {4,}|\t)[-*+]\s+\[/.test(raw)) return null
  const source = taskBlock(raw.replace(/\r\n/g, '\n'))
  const shown = taskBlock(turn.text)
  if (!source || !shown || source.items.length !== shown.items.length
    || source.items.some((item, index) => item.label !== shown.items[index]?.label || item.checked !== shown.items[index]?.checked)) return null
  // Exact transcript path/offset separate identical undated Cursor replies. The content hash
  // prevents replacement text at the same offset inheriting the prior reply's saved ticks.
  const id = 'cl_' + digest([provider, scope, offset, raw])
  return { id, revision: 0, ...shown, items: shown.items.map((item, i) => ({
    ...item, id: 'i_' + digest([id, i]).slice(0, 16),
  })) }
}
