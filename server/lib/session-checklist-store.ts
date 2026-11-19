import { dirname, join } from 'node:path'
import { lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { durableAtomicWriteFileSync } from './atomic-fs.js'
import { dataPath } from './data-dir.js'
import { CHECKLIST_ID, type SessionChecklist } from './session-checklist.js'
import type { SessionTurn } from './agent-session-turns.js'

const MAX_SAVED = 4096
interface Saved { revision: number; checked: string[] }
export class ChecklistStore {
  constructor(private readonly directory: () => string = () => dataPath('session-checklists')) {}

  read(base: SessionChecklist): SessionChecklist {
    if (!CHECKLIST_ID.test(base.id)) throw Error('invalid checklist id')
    const path = join(this.directory(), base.id + '.json')
    try {
      const st = lstatSync(path)
      if (!st.isFile() || st.size > 2048) throw Error('invalid checklist state')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return base
      throw error
    }
    const state = JSON.parse(readFileSync(path, 'utf8')) as Saved
    if (!state || !Number.isSafeInteger(state.revision) || state.revision < 1
      || !Array.isArray(state.checked) || state.checked.length > base.items.length
      || new Set(state.checked).size !== state.checked.length
      || state.checked.some(id => !base.items.some(item => item.id === id))) throw Error('invalid checklist state')
    const checked = new Set(state.checked)
    return { ...base, revision: state.revision, items: base.items.map(item => ({ ...item, checked: checked.has(item.id) })) }
  }

  // The managed server has a single instance owner. Between read/compare/fsync/rename there
  // is no await: two concurrent HTTP requests cannot interleave and drop one another's writes.
  set(base: SessionChecklist, itemId: string, checked: boolean, expectedRevision: number) {
    const current = this.read(base)
    const item = current.items.find(item => item.id === itemId)
    if (!item) return { status: 404, body: { reason: 'checklist_unavailable' } }
    if (expectedRevision <= current.revision && item.checked === checked) return { status: 200, body: { checklist: current } }
    if (current.revision !== expectedRevision) return { status: 409, body: { reason: 'checklist_changed', checklist: current } }
    if (current.revision === Number.MAX_SAFE_INTEGER) throw Error('checklist revision exhausted')
    const path = join(this.directory(), base.id + '.json')
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    if (current.revision === 0 && readdirSync(dirname(path)).length >= MAX_SAVED) return { status: 507, body: { reason: 'checklist_storage_full' } }
    const updated = { ...current, revision: current.revision + 1, items: current.items.map(old => old.id === itemId ? { ...old, checked } : old) }
    durableAtomicWriteFileSync(path, JSON.stringify({ revision: updated.revision, checked: updated.items.filter(item => item.checked).map(item => item.id) }))
    return { status: 200, body: { checklist: updated } }
  }
}

export const sessionChecklists = new ChecklistStore()

export function withSavedChecklists(turns: SessionTurn[]): SessionTurn[] {
  return turns.map(turn => {
    if (!turn.checklist) return turn
    try { return { ...turn, checklist: sessionChecklists.read(turn.checklist) } } catch {
      // Corrupt or unavailable storage must never display a misleading default or erase the reply.
      const { checklist: unused, ...ordinary } = turn
      return ordinary
    }
  })
}
