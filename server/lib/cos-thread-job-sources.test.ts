import { describe, expect, it } from 'vitest'
import type { JobTrailDraft } from './job-trail.js'
import { confirmedThreadSourceKinds } from './cos-thread-job-sources.js'

const step = (call: string, verb: 'read' | 'search' | 'bash'): JobTrailDraft => ({ kind: 'tool', verb, target: 'PRIVATE', detail: '', call })
const end = (call: string, ok: boolean): JobTrailDraft => ({ kind: 'status', state: 'working', tool_outcome: { call, ok, detail: 'PRIVATE' } })

describe('source categories for a single completed COS job', () => {
  it('pairs concurrent calls by ID and returns fixed categories without their targets', () => {
    expect(confirmedThreadSourceKinds([step('one', 'read'), step('two', 'search'), end('two', true), end('one', true),
      step('three', 'read'), end('three', true)])).toEqual(['file', 'search'])
  })
  it('omits missing, failed, ambiguous, out-of-order and unrelated calls', () => {
    expect(confirmedThreadSourceKinds([end('before', true), step('before', 'read'), step('missing', 'read'),
      step('failed', 'search'), end('failed', false), step('bash', 'bash'), end('bash', true),
      step('conflict', 'read'), end('conflict', true), end('conflict', false), step('repeat', 'read'), step('repeat', 'search'), end('repeat', true)])).toEqual([])
  })
})
