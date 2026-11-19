/** Display metadata from a completed tool action in a session's transcript. */
export interface SessionSource {
  kind: 'file' | 'web' | 'search' | 'meeting'
  label: string
}

/** A confirmed file write. The label is a basename. It carries no preview or download reference. */
export interface SessionResultCard {
  kind: 'file'
  title: string
  label: string
}
