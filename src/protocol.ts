import type { RawStep } from './adapters/common.ts'

export type AgentSource = 'codex' | 'kimi' | 'dsh' | 'pi'
export interface SessionMetrics {
  source: AgentSource
  sessionId: string
  key: string
  cwd?: string
  branch?: string
  updatedAt: number
  model?: string
  running?: boolean
  title: string
  turnCount: number
  steps: RawStep[]
}
