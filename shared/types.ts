// Reconstructed shared type definitions matching imports from client/src.
// The original shared/ directory was absent from the imported repository.

export const SEARCH_PLATFORMS = [
  'tavily',
  'exa',
  'firecrawl',
  'linkup',
  'parallel',
  'serpsearch',
  'keenable',
  'brave',
  'outcrawl',
  'tinyfish',
] as const

export type SearchPlatform = (typeof SEARCH_PLATFORMS)[number]

export type Platform =
  | 'aclide'
  | 'speka'
  | 'kenari'
  | 'kiosapi'
  | 'beatapi'
  | 'halx'
  | 'aisense'
  | 'classifierdev'
  | 'tanod'
  | 'nutrient'
  | 'apinex'
  | 'onomeo'
  | 'iteracompute'
  | 'typhoon'
  | 'plugsky'
  | 'inferbase'
  | 'simplellm'
  | 'llmtr'
  | 'gizmo'
  | 'blockrun'
  | 'moondream'
  | 'jamai'
  | 'nabh'
  | 'zro'
  | 'novai'
  | 'apify'
  | 'varosity'
  | 'cloudinary'
  | 'nyckel'
  | 'speechflow'
  | 'sttai'
  | '60db'
  | 'meldport'
  | 'rime'
  | 'typecast'
  | 'cartesia'
  | 'silvr'
  | 'replicavox'
  | 'freetts'
  | 'voidai'
  | 'meganova'
  | 'kado'
  | 'munito'
  | 'freeinference'
  | 'freemodel'
  | 'google'
  | 'groq'
  | 'cerebras'
  | 'sail'
  | 'electronhub'
  | 'experiential'
  | 'router9'
  | 'septor'
  | 'clod'
  | 'speechify'
  | 'freeai'
  | 'roboflow'
  | 'blaze'
  | 'lucidity'
  | 'airforce'
  | 'dreamprompting'
  | 'waterfall'
  | 'logfare'
  | 'bai'
  | 'radeon'
  | 'nvidia'
  | 'mistral'
  | 'openrouter'
  | 'cohere'
  | 'cloudflare'
  | 'zhipu'
  | 'ollama'
  | 'kilo'
  | 'pollinations'
  | 'ovh'
  | 'llm7'
  | 'huggingface'
  | 'hfspaces'
  | 'opencode'
  | 'agnes'
  | 'reka'
  | 'siliconflow'
  | 'routeway'
  | 'bazaarlink'
  | 'ainative'
  | 'aion'
  | 'requesty'
  | 'navy'
  | 'nara'
  | 'sealion'
  | 'orcarouter'
  | 'unorouter'
  | 'xkiro'
  | 'anyapi'
  | 'powertokens'
  | 'puter'
  | 'cheapllm'
  | 'llmkiwi'
  | 'tokenreply'
  | 'modelscope'
  | 'aihorde'
  | 'qianfan'
  | 'volcengine'
  | 'longcat'
  | 'xfyun'
  | 'custom'
  | SearchPlatform

export type ProxyMode = 'forward' | 'fetch-relay'

export type KeyCheckUnavailableReason = 'quota' | 'forbidden' | 'no_endpoint' | 'unsupported'

export interface ApiKeyCooldown {
  modelId?: string
  source?: string
  reason?: string
  expiresAtMs?: number
  remainingMs?: number
}

export interface ApiKeyModel {
  id: number
  kind: 'chat' | 'embedding' | 'image' | 'audio' | 'transcription' | 'search' | 'decision'
  modelId: string
  displayName?: string
  family?: string | null
  enabled?: boolean
}

export interface ApiKeyMonthlyUsage {
  requests: number
  tokens: number
  resetsAt?: string | null
}

export interface ApiKey {
  id: number
  platform: Platform
  label: string
  maskedKey: string
  status: 'healthy' | 'rate_limited' | 'invalid' | 'error' | 'unknown' | string
  enabled: boolean
  exportable?: boolean
  keyOptional?: boolean
  lastCheckedAt?: string | null
  lastHealthyAt?: string | null
  lastHealthError?: string | null
  autoHealthCheck?: boolean
  keyCheckUnavailable?: KeyCheckUnavailableReason
  baseUrl?: string | null
  apiUrl?: string | null
  groupLabel?: string | null
  maskedProxyUrl?: string | null
  keyless?: boolean
  modelDiscovery?: boolean
  modelsAvailable?: number
  models?: ApiKeyModel[]
  modelScope?: string[] | null
  monthlyRequestCap?: number
  monthlyTokenCap?: number
  monthlyUsage?: ApiKeyMonthlyUsage
  cooldowns?: ApiKeyCooldown[]
  pausedUntil?: string | null
  pausedUntilMs?: number | null
  pauseReason?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface Model {
  id: number
  platform: Platform | string
  modelId: string
  displayName: string
  enabled: boolean
  intelligenceRank: number
  speedRank?: number
  sizeLabel?: string
  rpmLimit?: number | null
  rpdLimit?: number | null
  tpmLimit?: number | null
  tpdLimit?: number | null
  monthlyTokenBudget?: string
  keyId?: number | null
  contextWindow?: number | null
  maxOutputTokens?: number | null
  supportsVision?: boolean
  supportsTools?: boolean
  supportsReasoning?: boolean
  isCustom?: boolean
}

export interface ProviderQuotaState {
  platform: string
  keyId: number
  keyLabel?: string | null
  quotaPoolKey: string
  metric: 'requests' | 'tokens' | 'credits' | 'neurons'
  limit: number | null
  remaining: number | null
  resetAt: string | null
  resetStrategy?: 'fixed_window' | 'sliding_window' | 'token_bucket' | string | null
  observedAt: string
  updatedAt?: string
  source: string
  confidence: number
  notes?: string | null
}

export interface QuotaOutlookPool {
  platform: string
  pool: string
  status: 'healthy' | 'within_quota' | 'exhausting_soon' | 'exhausted' | 'resets_first' | 'stale' | 'unknown' | 'unavailable' | 'insufficient_data' | string
  warning?: 'low_balance' | 'exhausting_soon' | null
  unavailableReason?: 'quota_not_reported' | 'reset_not_reported' | 'low_confidence' | 'stale' | string | null
  remaining: number | null
  limit: number | null
  remainingPct: number | null
  ratePerMin: number
  estimatedExhaustionAt: string | null
  resetAt: string | null
  recentRequestCount: number
  observedAt?: string | null
}

export interface QuotaOutlookResponse {
  generatedAt: string
  windowMinutes?: number
  observationWindowMinutes: number
  minimumRequests: number
  pools: QuotaOutlookPool[]
}

export interface PreviewKey {
  keyName: string
  keyValue: string
  detectedPlatform?: string
  baseUrl?: string
  models?: string[]
  isDuplicate?: boolean
}

export interface PreviewResponse {
  keys: PreviewKey[]
  skipped: string[]
}

export interface ImportKey {
  keyName: string
  keyValue: string
  platform: Platform | ''
  baseUrl?: string
  models?: string[]
}

export interface ImportSelectedResponse {
  imported: number
  modelsRegistered: number
  errors: string[]
}
