// Reconstructed shared agent-setup helpers & types for client compilation.

export type SetupError = 'gateway' | 'catalog' | 'config' | 'permission' | 'missing' | 'terminal'

export interface SetupFile {
  path: string
  backupPath?: string
}

export interface AgentSetupResult {
  ok: boolean
  files?: SetupFile[]
  error?: SetupError
}

export interface AgentSetupBridge {
  details: (id: string) => Promise<AgentSetupResult>
  connect: (id: string) => Promise<AgentSetupResult>
  launch: (id: string) => Promise<AgentSetupResult>
}

const TERMINAL_AGENTS = new Set(['claude', 'codex', 'aider', 'opencode', 'goose', 'reasonix'])

export function isTerminalAgent(id: string): boolean {
  return TERMINAL_AGENTS.has(id)
}
