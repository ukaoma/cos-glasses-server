/** Display metadata from a completed tool action in a session's transcript. */
export type SessionSource =
  | { kind: 'file'; label: string; imageIds?: string[]; preview?: SessionOutputLink & { state: 'available' } }
  | { kind: 'web' | 'search' | 'meeting'; label: string }

export type PreviewKind = 'image' | 'pdf' | 'html' | 'markdown' | 'text' | 'code' | 'table' | 'document' | 'slides' | 'sheet'
  | 'audio' | 'video' | 'archive' | 'folder' | 'file'
export type LinkReason = 'outside_workspace' | 'missing' | 'unavailable' | 'secret_file'

/** A reader link. Only the display name, label and opaque id travel. */
export interface SessionOutputLink {
  id: string
  label: string
  name: string
  kind: PreviewKind
  type: string
  size?: number
  line?: number
  state: 'available' | 'unavailable'
  reason?: LinkReason
  notice?: string
}

/** A confirmed file write. The label is a basename. It carries no preview or download reference. */
export interface SessionResultCard {
  kind: 'file'
  title: string
  label: string
}
