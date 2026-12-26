import express from 'express'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 3000)
const HOST = '0.0.0.0'
const isProd = process.env.NODE_ENV === 'production'

const app = express()
app.use(express.json({ limit: '5mb' }))

// ─── Local State (metadata only — raw API keys are never written to disk) ────
const STATE_FILE = path.join(__dirname, '.openllm-local-state.json')
function loadLocalState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return null
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  } catch {
    return null
  }
}
const savedState = loadLocalState()

let nextId = savedState?.nextId ?? 1
const apiKeys = Array.isArray(savedState?.apiKeys) ? savedState.apiKeys : []
const profiles = Array.isArray(savedState?.profiles) && savedState.profiles.length > 0
  ? savedState.profiles
  : [{ id: 1, name: 'Default', isDefault: true }]
let activeProfileId = savedState?.activeProfileId ?? 1
const conversations = Array.isArray(savedState?.conversations) ? savedState.conversations : []
const clientProfiles = Array.isArray(savedState?.clientProfiles) ? savedState.clientProfiles : []
const urlTokens = Array.isArray(savedState?.urlTokens) ? savedState.urlTokens : []
function generateUnifiedKey() {
  return 'sk-openllm-' + crypto.randomBytes(20).toString('hex')
}
function generateClientProfileKey() {
  return 'sk-cp-' + crypto.randomBytes(20).toString('hex')
}
function maskApiKey(raw) {
  const s = String(raw || '')
  return s.length > 14 ? `${s.slice(0, 10)}••••${s.slice(-4)}` : '••••'
}
function hashApiKey(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex')
}
function safeEqualString(a, b) {
  const ab = Buffer.from(String(a || ''))
  const bb = Buffer.from(String(b || ''))
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb)
}
let unifiedApiKey = savedState?.unifiedApiKey || generateUnifiedKey()
const modelOverrides = (savedState?.modelOverrides && typeof savedState.modelOverrides === 'object')
  ? savedState.modelOverrides
  : {}
let keylessDismissed = Boolean(savedState?.keylessDismissed)

// In-memory only: raw API keys submitted during the current server session
const sessionKeys = new Map()

// Live request logs & analytics (in-memory)
const requestLogs = []
let nextLogId = 1
const analyticsEvents = []

function logEntry(level, source, message, extra = {}) {
  const entry = {
    id: nextLogId++,
    ts: Date.now(),
    level,
    source,
    message,
    ...extra,
  }
  requestLogs.push(entry)
  if (requestLogs.length > 300) requestLogs.shift()
  return entry
}

function persistLocalState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify({
      nextId,
      apiKeys: apiKeys.map(k => ({
        ...k,
        models: [],
        modelsAvailable: k.modelsAvailable ?? 0,
      })),
      profiles,
      activeProfileId,
      conversations,
      clientProfiles,
      urlTokens,
      unifiedApiKey,
      modelOverrides,
      keylessDismissed,
    }, null, 2))
  } catch {
    // ignore read-only filesystem errors
  }
}

function maskKeyValue(raw) {
  const value = String(raw || '').trim()
  if (!value) return 'keyless'
  if (value.length <= 8) return '••••' + value.slice(-2)
  return value.slice(0, 4) + '••••' + value.slice(-4)
}

// ─── Real Provider Adapters (verified keyless + OpenAI-compatible) ───────────
const PROVIDER_CONFIGS = {
  kilo: {
    name: 'Kilo Gateway',
    keyless: true,
    modelsUrl: 'https://api.kilo.ai/api/gateway/models',
    chatUrl: 'https://api.kilo.ai/api/gateway/chat/completions',
    healthUrl: 'https://api.kilo.ai/api/gateway/models',
    filterModel: (m) => {
      const id = String(m?.id || '')
      return id === 'kilo-auto/free' || id.endsWith(':free') || id.endsWith('-free')
    },
    fallbackModels: [
      { id: 'kilo-auto/free', name: 'Auto Free', context_length: 256000 },
      { id: 'upstage/solar-mini-4-5-free', name: 'Upstage: Solar Mini 4.5 (free)', context_length: 524288 },
      { id: 'nvidia/nemotron-3.5-lightning:free', name: 'NVIDIA: Nemotron 3.5 Lightning (free)', context_length: 1000000 },
    ],
  },
  ovh: {
    name: 'OVH AI Endpoints',
    keyless: true,
    modelsUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models',
    chatUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions',
    healthUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models',
    filterModel: (m) => {
      const id = String(m?.id || '')
      return /llama|gemma|deepseek|gpt-oss|mistral|qwen/i.test(id) && !/embed|bge|whisper|flux|sdxl|ocr/i.test(id)
    },
    fallbackModels: [
      { id: 'Meta-Llama-3_3-70B-Instruct', name: 'Meta Llama 3.3 70B Instruct', context_length: 131072 },
      { id: 'gemma-4-26b-a4b', name: 'Gemma 4 26B A4B', context_length: 131072 },
      { id: 'DeepSeek-V4.1-Flash-1017', name: 'DeepSeek V4.1 Flash', context_length: 131072 },
    ],
  },
  openrouter: {
    name: 'OpenRouter',
    keyless: false,
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    chatUrl: 'https://openrouter.ai/api/v1/chat/completions',
    healthUrl: 'https://openrouter.ai/api/v1/auth/key',
    filterModel: (m) => String(m?.id || '').endsWith(':free') || m?.pricing?.prompt === '0',
    fallbackModels: [],
  },
}

const SEARCH_PLATFORMS = new Set([
  'parallel', 'keenable', 'tavily', 'exa', 'serper', 'brave', 'firecrawl', 'jina', 'searxng', 'duckduckgo', 'perplexity',
])

const KEYLESS_CHAT_PLATFORMS = ['kilo', 'ovh']

// Live cached models per platform: Map<platform, { fetchedAt: number, models: Array }>
const providerModelsCache = new Map()
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000

function modelOverrideKey(platform, modelId) {
  return `${platform}:${modelId}`
}

function ensureModelOverride(platform, modelId) {
  const key = modelOverrideKey(platform, modelId)
  if (!modelOverrides[key]) {
    modelOverrides[key] = {
      modelDbId: nextId++,
      enabled: true,
      priority: Object.keys(modelOverrides).length + 1,
    }
    persistLocalState()
  }
  return modelOverrides[key]
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 12_000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

const inFlightSyncs = new Map()

function buildFallbackSeedModels(platform) {
  const cfg = PROVIDER_CONFIGS[platform]
  if (!cfg || !Array.isArray(cfg.fallbackModels) || cfg.fallbackModels.length === 0) return []
  return cfg.fallbackModels.map((m, idx) => {
    const meta = ensureModelOverride(platform, m.id)
    return {
      modelDbId: meta.modelDbId,
      platform,
      modelId: m.id,
      displayName: m.name,
      contextWindow: m.context_length || null,
      supportsVision: false,
      supportsTools: true,
      intelligenceRank: idx + 1,
      speedRank: 1,
      sizeLabel: 'Medium',
    }
  })
}

async function syncProviderModels(platform, force = false) {
  const cfg = PROVIDER_CONFIGS[platform]
  if (!cfg) return []
  const cached = providerModelsCache.get(platform)
  if (!force && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS && cached.models.length > 0) {
    return cached.models
  }
  if (!force && inFlightSyncs.has(platform)) {
    return inFlightSyncs.get(platform)
  }

  const job = (async () => {
    let models = []
    try {
      const res = await fetchWithTimeout(cfg.modelsUrl, {
        headers: { Accept: 'application/json' },
      }, 6_000)
    if (res.ok) {
      const json = await res.json()
      const list = Array.isArray(json?.data) ? json.data : []
      models = list
        .filter(cfg.filterModel)
        .slice(0, 20)
        .map((m, idx) => {
          const id = String(m.id)
          const meta = ensureModelOverride(platform, id)
          const name = String(m.name || id)
          const ctx = Number(m.context_length || m.contextWindow || 0) || null
          return {
            modelDbId: meta.modelDbId,
            platform,
            modelId: id,
            displayName: name,
            contextWindow: ctx,
            supportsVision: Array.isArray(m?.architecture?.input_modalities)
              ? m.architecture.input_modalities.includes('image')
              : /vl|vision|omni|gemma-4/i.test(id),
            supportsTools: /tool|llama|deepseek|nemotron|gpt-oss/i.test(id),
            intelligenceRank: id === 'kilo-auto/free' ? 1 : (id.includes('70B') || id.includes('550b') || id.includes('ultra') ? 2 : idx + 3),
            speedRank: id.includes('lightning') || id.includes('mini') || id.includes('flash') ? 1 : 2,
            sizeLabel: id.includes('550b') || id.includes('120b') || id.includes('70B') ? 'Large' : (id.includes('1.7b') ? 'Small' : 'Medium'),
          }
        })
    }
  } catch (err) {
    logEntry('warn', 'catalog', `Failed to fetch models for ${platform}: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (models.length === 0 && cfg.fallbackModels.length > 0) {
    models = buildFallbackSeedModels(platform)
  }

  providerModelsCache.set(platform, { fetchedAt: Date.now(), models })

  // Sync counts onto stored apiKeys
  let changed = false
  for (const k of apiKeys) {
    if (k.platform === platform) {
      if (k.modelsAvailable !== models.length) {
        k.modelsAvailable = models.length
        changed = true
      }
    }
  }
  if (changed) persistLocalState()

  return models
  })()

  inFlightSyncs.set(platform, job)
  try {
    return await job
  } finally {
    inFlightSyncs.delete(platform)
  }
}

function getAllCustomKeyModels() {
  const rows = []
  for (const k of apiKeys) {
    if (k.platform !== 'custom' || !Array.isArray(k.models)) continue
    for (const m of k.models) {
      const id = m.modelId || m.id
      const meta = ensureModelOverride(`custom:${k.id}`, String(id))
      rows.push({
        modelDbId: meta.modelDbId,
        platform: 'custom',
        modelId: String(id),
        displayName: m.displayName || String(id),
        contextWindow: null,
        supportsVision: false,
        supportsTools: false,
        intelligenceRank: 5,
        speedRank: 2,
        sizeLabel: 'Custom',
        keyId: k.id,
        keyLabel: k.label,
        baseUrl: k.baseUrl || null,
        source: 'custom',
      })
    }
  }
  return rows
}

function getKeyModelsForApi(k) {
  if (k.platform === 'custom' && Array.isArray(k.models)) return k.models
  const cached = providerModelsCache.get(k.platform)
  if (!cached) return []
  return cached.models.map((m) => {
    const ov = modelOverrides[modelOverrideKey(k.platform, m.modelId)]
    return {
      id: m.modelDbId,
      kind: 'chat',
      modelId: m.modelId,
      displayName: m.displayName,
      enabled: ov ? ov.enabled !== false : true,
    }
  })
}

function buildFallbackEntries() {
  const platformsWithAnyKey = new Set(apiKeys.map(k => k.platform))
  const entries = []
  for (const platform of platformsWithAnyKey) {
    const cached = providerModelsCache.get(platform)
    if (!cached) continue
    const enabledKeyCount = apiKeys.filter(k => k.platform === platform && k.enabled).length
    for (const m of cached.models) {
      const meta = ensureModelOverride(platform, m.modelId)
      entries.push({
        modelDbId: meta.modelDbId,
        priority: meta.priority,
        effectivePriority: meta.priority,
        penalty: 0,
        rateLimitHits: 0,
        enabled: meta.enabled !== false,
        platform: m.platform,
        modelId: m.modelId,
        displayName: m.displayName,
        intelligenceRank: m.intelligenceRank,
        speedRank: m.speedRank,
        sizeLabel: m.sizeLabel,
        rpmLimit: null,
        rpdLimit: null,
        tpmLimit: null,
        tpdLimit: null,
        monthlyTokenBudget: 'Free tier',
        contextWindow: m.contextWindow,
        supportsVision: m.supportsVision,
        supportsTools: m.supportsTools,
        source: 'catalog',
        keyCount: enabledKeyCount,
      })
    }
  }
  for (const cm of getAllCustomKeyModels()) {
    const meta = ensureModelOverride(`custom:${cm.keyId}`, cm.modelId)
    const keyObj = apiKeys.find(k => k.id === cm.keyId)
    entries.push({
      modelDbId: meta.modelDbId,
      priority: meta.priority,
      effectivePriority: meta.priority,
      penalty: 0,
      rateLimitHits: 0,
      enabled: meta.enabled !== false,
      platform: 'custom',
      modelId: cm.modelId,
      displayName: cm.displayName,
      intelligenceRank: cm.intelligenceRank,
      speedRank: cm.speedRank,
      sizeLabel: cm.sizeLabel,
      rpmLimit: null,
      rpdLimit: null,
      monthlyTokenBudget: 'Custom',
      contextWindow: null,
      supportsVision: false,
      supportsTools: false,
      source: 'custom',
      keyId: cm.keyId,
      keyLabel: cm.keyLabel,
      keyCount: keyObj?.enabled ? 1 : 0,
    })
  }
  entries.sort((a, b) => a.priority - b.priority || a.modelDbId - b.modelDbId)
  return entries
}

async function ensureAllConfiguredModelsSynced() {
  const configured = [...new Set(apiKeys.map(k => k.platform).filter(p => PROVIDER_CONFIGS[p]))]
  for (const p of configured) {
    const cached = providerModelsCache.get(p)
    if (!cached) {
      const seed = buildFallbackSeedModels(p)
      if (seed.length > 0) {
        providerModelsCache.set(p, { fetchedAt: 0, models: seed })
      }
      // Refresh live catalog in the background so API responses return instantly
      syncProviderModels(p).catch(() => {})
    } else if (Date.now() - cached.fetchedAt >= MODEL_CACHE_TTL_MS) {
      syncProviderModels(p).catch(() => {})
    }
  }
}

async function checkSingleKeyHealth(k) {
  const now = new Date().toISOString()
  k.lastCheckedAt = now

  if (SEARCH_PLATFORMS.has(k.platform)) {
    k.status = k.enabled ? 'healthy' : 'unknown'
    k.lastHealthyAt = k.enabled ? now : k.lastHealthyAt || null
    k.lastHealthError = 'Search provider (use in Web Search; not a chat model provider).'
    k.updatedAt = now
    persistLocalState()
    return { status: k.status, error: k.lastHealthError }
  }

  const cfg = PROVIDER_CONFIGS[k.platform]
  if (cfg?.keyless) {
    try {
      const res = await fetchWithTimeout(cfg.healthUrl, { headers: { Accept: 'application/json' } }, 10_000)
      if (res.ok) {
        const models = await syncProviderModels(k.platform, true)
        k.status = 'healthy'
        k.lastHealthyAt = now
        k.lastHealthError = null
        k.modelsAvailable = models.length
        k.updatedAt = now
        persistLocalState()
        logEntry('info', 'health', `${cfg.name} is healthy (${models.length} free models ready)`)
        return { status: 'healthy', error: null, modelsAvailable: models.length }
      }
      k.status = 'error'
      k.lastHealthError = `HTTP ${res.status}`
    } catch (err) {
      k.status = 'error'
      k.lastHealthError = err instanceof Error ? err.message : String(err)
    }
    k.updatedAt = now
    persistLocalState()
    return { status: k.status, error: k.lastHealthError }
  }

  if (cfg && !cfg.keyless) {
    const rawKey = sessionKeys.get(k.id)
    if (!rawKey) {
      k.status = 'unknown'
      k.lastHealthError = 'Re-enter API key in Edit to verify live (raw keys are not saved on disk).'
      k.updatedAt = now
      persistLocalState()
      return { status: k.status, error: k.lastHealthError }
    }
    try {
      const res = await fetchWithTimeout(cfg.healthUrl, {
        headers: { Authorization: `Bearer ${rawKey}`, Accept: 'application/json' },
      }, 10_000)
      if (res.ok) {
        const models = await syncProviderModels(k.platform, true)
        k.status = 'healthy'
        k.lastHealthyAt = now
        k.lastHealthError = null
        k.modelsAvailable = models.length
      } else if (res.status === 401 || res.status === 403) {
        k.status = 'invalid'
        k.lastHealthError = `Invalid API key (HTTP ${res.status})`
      } else {
        k.status = 'error'
        k.lastHealthError = `HTTP ${res.status}`
      }
    } catch (err) {
      k.status = 'error'
      k.lastHealthError = err instanceof Error ? err.message : String(err)
    }
    k.updatedAt = now
    persistLocalState()
    return { status: k.status, error: k.lastHealthError }
  }

  if (k.platform === 'custom' && k.baseUrl) {
    try {
      const base = k.baseUrl.replace(/\/+$/, '')
      const headers = { Accept: 'application/json' }
      const rawKey = sessionKeys.get(k.id)
      if (rawKey) headers.Authorization = `Bearer ${rawKey}`
      const res = await fetchWithTimeout(`${base}/models`, { headers }, 10_000)
      if (res.ok) {
        k.status = 'healthy'
        k.lastHealthyAt = now
        k.lastHealthError = null
      } else {
        k.status = res.status === 401 || res.status === 403 ? 'invalid' : 'error'
        k.lastHealthError = `HTTP ${res.status}`
      }
    } catch (err) {
      k.status = 'error'
      k.lastHealthError = err instanceof Error ? err.message : String(err)
    }
    k.updatedAt = now
    persistLocalState()
    return { status: k.status, error: k.lastHealthError }
  }

  k.status = 'unknown'
  k.lastHealthError = `Live health checks are supported for Kilo, OVH, OpenRouter, and custom OpenAI endpoints.`
  k.updatedAt = now
  persistLocalState()
  return { status: k.status, error: k.lastHealthError }
}

const settings = {
  agentCompatibility: {
    claudeToolChoice: true,
    codexReasoning: true,
    streamingUsage: true,
  },
  anthropicMap: {},
  geminiMap: {},
  compression: { enabled: false },
  enableMcp: false,
  fusion: {
    config: {
      mode: 'auto',
      models: [],
      judge: null,
      k: 4,
      strategy: 'synthesize',
      expose_panel: false,
    },
    maxK: 5,
  },
  minReliabilityFloor: 0,
  modelsReadyOnly: false,
  providerMomentAttribution: false,
  proxy: {
    proxyUrl: '',
    storedProxyUrl: '',
    proxySource: 'none',
    proxyMode: 'forward',
    fetchRelayTokenConfigured: false,
    enabled: false,
    bypassPlatforms: [],
    active: false,
  },
  systemDate: false,
  unify: { enabled: false },
  updateCheck: { enabled: false },
}

const routingState = {
  strategy: 'balanced',
  weights: null,
  customWeights: { intelligence: 0.4, speed: 0.3, reliability: 0.3 },
  peakHours: { enabled: false, startHour: 9, endHour: 17 },
  peakAdjusted: false,
  decision: {
    model: 'auto',
    minProbability: 0.6,
    ready: false,
    hasModels: false,
    keyPlatforms: [],
    counts: { smartest: 0, fastest: 0, balanced: 0, reliable: 0 },
    fallbacks: {},
  },
  cooldownCeilingMs: null,
  penalties: [],
}

// ─── Health & Auth ───────────────────────────────────────────────────────────
app.get('/api/ping', (_req, res) => res.json({ ok: true }))

app.get('/api/auth/status', (_req, res) => {
  res.json({
    needsSetup: false,
    authenticated: true,
    email: 'local@openllm.dev',
    desktop: false,
    authSource: 'password',
    hasLocalPassword: false,
    reauthenticatedUntilMs: null,
    oidc: {
      enabled: false,
      providerName: '',
      passwordLoginDisabled: false,
      autoRedirect: false,
      canAutoProvision: false,
    },
  })
})

app.post('/api/auth/login', (_req, res) => res.json({ token: 'local-stub-session' }))
app.post('/api/auth/setup', (_req, res) => res.json({ token: 'local-stub-session' }))
app.post('/api/auth/desktop-session', (_req, res) => res.json({ token: 'local-stub-session' }))
app.post('/api/auth/logout', (_req, res) => res.json({ success: true }))
app.post('/api/auth/change-email', (_req, res) => res.json({ success: true }))
app.post('/api/auth/change-password', (_req, res) => res.json({ success: true }))
app.post('/api/auth/forgot-password', (_req, res) => res.json({ success: true }))
app.post('/api/auth/reset-password', (_req, res) => res.json({ token: 'local-stub-session' }))

// ─── Keys CRUD ───────────────────────────────────────────────────────────────
function addKeyRecord({ platform, rawKey, label, baseUrl = null, groupLabel = null, models = [] }) {
  const value = String(rawKey || '').trim()
  const now = new Date().toISOString()
  const cfg = PROVIDER_CONFIGS[platform]
  const isKeyless = Boolean(!value || (cfg?.keyless && !value))

  // Avoid duplicate anonymous row on a key-optional provider
  if (cfg?.keyless && !value) {
    const existingAnon = apiKeys.find(k => k.platform === platform && k.keyless)
    if (existingAnon) {
      existingAnon.enabled = true
      existingAnon.updatedAt = now
      persistLocalState()
      return existingAnon
    }
  }

  const normalizedModels = Array.isArray(models)
    ? models.map((m) => (typeof m === 'string'
      ? { id: nextId++, kind: 'chat', modelId: m, displayName: m, enabled: true }
      : { id: nextId++, kind: m.kind || 'chat', modelId: m.modelId || m.id, displayName: m.displayName || m.modelId || m.id, enabled: m.enabled !== false }))
    : []
  const key = {
    id: nextId++,
    platform: platform || 'openrouter',
    label: (label && String(label).trim()) || cfg?.name || (platform === 'custom' ? 'Custom endpoint' : platform || 'API Key'),
    maskedKey: maskKeyValue(value),
    status: cfg?.keyless ? 'unknown' : 'unknown',
    enabled: true,
    exportable: false,
    keyless: isKeyless,
    baseUrl: baseUrl || null,
    groupLabel: groupLabel || null,
    models: normalizedModels,
    modelsAvailable: normalizedModels.length,
    cooldowns: [],
    createdAt: now,
    updatedAt: now,
  }
  if (value) sessionKeys.set(key.id, value)
  apiKeys.push(key)
  persistLocalState()
  return key
}

app.get('/api/keys', async (_req, res) => {
  await ensureAllConfiguredModelsSynced()
  res.json(apiKeys.map(k => ({
    ...k,
    models: getKeyModelsForApi(k),
    modelsAvailable: k.platform === 'custom'
      ? (k.models?.length ?? 0)
      : (providerModelsCache.get(k.platform)?.models.length ?? k.modelsAvailable ?? 0),
  })))
})

app.get('/api/keys/providers', (_req, res) => {
  const catalog = [
    { platform: 'kilo', name: 'Kilo Gateway', keyless: true },
    { platform: 'ovh', name: 'OVH AI Endpoints', keyless: true },
    { platform: 'openrouter', name: 'OpenRouter', keyless: false },
  ]
  const providers = catalog.map((p) => {
    const matching = apiKeys.filter(k => k.platform === p.platform)
    return {
      ...p,
      configured: matching.length > 0,
      keyCount: matching.length,
      enabledKeyCount: matching.filter(k => k.enabled).length,
    }
  })
  const configured = providers.filter(p => p.configured).length
  res.json({
    providers,
    summary: {
      total: providers.length,
      configured,
      unconfigured: providers.length - configured,
    },
  })
})

app.get('/api/keys/keyless-available', (_req, res) => {
  if (keylessDismissed) return res.json({ providers: [], dismissed: true })
  const providers = KEYLESS_CHAT_PLATFORMS
    .filter(p => !apiKeys.some(k => k.platform === p && k.enabled))
    .map(p => ({ platform: p, name: PROVIDER_CONFIGS[p].name }))
  res.json({ providers, dismissed: false })
})

app.post('/api/keys/keyless-available/dismiss', (_req, res) => {
  keylessDismissed = true
  persistLocalState()
  res.json({ ok: true })
})

app.post('/api/keys/keyless-available/enable', async (_req, res) => {
  let enabled = 0
  for (const p of KEYLESS_CHAT_PLATFORMS) {
    const existing = apiKeys.find(k => k.platform === p)
    if (existing) {
      if (!existing.enabled) {
        existing.enabled = true
        existing.updatedAt = new Date().toISOString()
        enabled += 1
      }
      await checkSingleKeyHealth(existing)
    } else {
      const created = addKeyRecord({ platform: p, rawKey: '', label: PROVIDER_CONFIGS[p].name })
      await checkSingleKeyHealth(created)
      enabled += 1
    }
  }
  keylessDismissed = false
  persistLocalState()
  res.json({ enabled })
})

app.post('/api/keys/preview', (_req, res) => res.json({ keys: [], skipped: [] }))
app.post('/api/keys/import-selected', async (req, res) => {
  const items = Array.isArray(req.body?.keys) ? req.body.keys : []
  const errors = []
  let imported = 0
  let modelsRegistered = 0
  for (const item of items) {
    try {
      const platform = item?.platform
      const keyValue = item?.keyValue ?? item?.key ?? item?.apiKey ?? ''
      const cfg = PROVIDER_CONFIGS[platform]
      if (!platform || (!cfg?.keyless && !String(keyValue).trim())) {
        errors.push({ key: item?.keyName || String(platform || 'unknown'), error: 'Missing platform or API key' })
        continue
      }
      const created = addKeyRecord({
        platform,
        rawKey: keyValue,
        label: item?.keyName || item?.label,
        baseUrl: item?.baseUrl || null,
        groupLabel: item?.groupLabel || null,
        models: item?.models || [],
      })
      if (PROVIDER_CONFIGS[platform]) {
        await checkSingleKeyHealth(created)
      }
      imported += 1
      modelsRegistered += created.modelsAvailable || created.models.length
    } catch (err) {
      errors.push({ key: item?.keyName || 'unknown', error: err instanceof Error ? err.message : String(err) })
    }
  }
  res.json({ imported, total: items.length, modelsRegistered, errors })
})

app.get('/api/keys/export', (req, res) => {
  const format = String(req.query?.format || 'json')
  if (format === 'csv') {
    const header = 'platform,label,maskedKey,enabled,status\n'
    const rows = apiKeys.map(k => [k.platform, k.label, k.maskedKey, k.enabled, k.status].map(v => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\n')
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    return res.send(header + rows)
  }
  if (format === 'env') {
    const lines = apiKeys.map(k => `${String(k.platform).toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY=${k.maskedKey}`)
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    return res.send(lines.join('\n'))
  }
  res.json({ keys: apiKeys })
})

app.post('/api/keys/custom/discover-models', async (req, res) => {
  const baseUrl = String(req.body?.baseUrl || '').replace(/\/+$/, '')
  const rawKey = String(req.body?.apiKey || req.body?.key || '').trim()
  if (!baseUrl) return res.json({ models: [] })
  try {
    const headers = { Accept: 'application/json' }
    if (rawKey) headers.Authorization = `Bearer ${rawKey}`
    const r = await fetchWithTimeout(`${baseUrl}/models`, { headers }, 10_000)
    if (!r.ok) return res.json({ models: [] })
    const data = await r.json()
    const list = Array.isArray(data?.data) ? data.data : []
    res.json({ models: list.map(m => ({ id: m.id, name: m.name || m.id })) })
  } catch {
    res.json({ models: [] })
  }
})

app.post('/api/keys/custom/probe', async (req, res) => {
  const baseUrl = String(req.body?.baseUrl || '').replace(/\/+$/, '')
  const modelId = String(req.body?.modelId || '').trim()
  const rawKey = String(req.body?.apiKey || req.body?.key || '').trim()
  if (!baseUrl || !modelId) {
    return res.status(400).json({ error: { message: 'Missing baseUrl or modelId' } })
  }
  const start = Date.now()
  try {
    const headers = { 'Content-Type': 'application/json' }
    if (rawKey) headers.Authorization = `Bearer ${rawKey}`
    const r = await fetchWithTimeout(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelId, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 }),
    }, 12_000)
    if (!r.ok) return res.status(r.status).json({ error: { message: `HTTP ${r.status}` } })
    res.json({ ok: true, modelId, latencyMs: Date.now() - start, capabilities: ['chat'] })
  } catch (err) {
    res.status(502).json({ error: { message: err instanceof Error ? err.message : String(err) } })
  }
})

app.post('/api/keys/discovered-models', (_req, res) => res.json({ ok: true, added: 0 }))

app.post('/api/keys/custom', (req, res) => {
  const rawKey = req.body?.apiKey ?? req.body?.key ?? ''
  const models = Array.isArray(req.body?.models)
    ? req.body.models
    : (req.body?.model ? [req.body.model] : [])
  if (typeof req.body?.keyId === 'number') {
    const existing = apiKeys.find(k => k.id === req.body.keyId)
    if (existing) {
      const added = models.map((m) => ({
        id: nextId++,
        kind: 'chat',
        modelId: typeof m === 'string' ? m : m.modelId,
        displayName: typeof m === 'string' ? m : (m.displayName || m.modelId),
        enabled: true,
      }))
      existing.models = [...(existing.models || []), ...added]
      existing.modelsAvailable = existing.models.length
      existing.updatedAt = new Date().toISOString()
      persistLocalState()
      return res.json(existing)
    }
  }
  const key = addKeyRecord({
    platform: 'custom',
    rawKey,
    label: req.body?.label || req.body?.displayName || 'Custom endpoint',
    baseUrl: req.body?.baseUrl || '',
    groupLabel: req.body?.groupLabel || null,
    models,
  })
  res.status(201).json(key)
})

app.post('/api/keys', async (req, res) => {
  const platform = req.body?.platform || 'openrouter'
  const rawKey = req.body?.key ?? req.body?.apiKey ?? ''
  const key = addKeyRecord({
    platform,
    rawKey,
    label: req.body?.label,
    baseUrl: req.body?.baseUrl || null,
    groupLabel: req.body?.groupLabel || null,
  })

  let notice = null
  if (PROVIDER_CONFIGS[platform]) {
    const check = await checkSingleKeyHealth(key)
    if (check.status === 'healthy') {
      notice = `${PROVIDER_CONFIGS[platform].name} connected — ${key.modelsAvailable} free models are now active.`
    } else if (check.error) {
      notice = check.error
    }
  } else if (SEARCH_PLATFORMS.has(platform)) {
    notice = 'Search provider saved. For live AI chat replies, add a no-key chat provider like Kilo Gateway or OVH AI Endpoints.'
  }

  res.status(201).json({
    ...key,
    models: getKeyModelsForApi(key),
    notice,
  })
})

app.patch('/api/keys/platform/:platform', (req, res) => {
  const { platform } = req.params
  const { enabled, group } = req.body || {}
  let updated = 0
  for (const k of apiKeys) {
    if (k.platform !== platform) continue
    if (group !== undefined && (k.groupLabel || null) !== (group || null)) continue
    if (typeof enabled === 'boolean') k.enabled = enabled
    k.updatedAt = new Date().toISOString()
    updated += 1
  }
  persistLocalState()
  res.json({ ok: true, updated })
})

app.patch('/api/keys/:id', async (req, res) => {
  const idx = apiKeys.findIndex(k => k.id === Number(req.params.id))
  if (idx === -1) return res.status(404).json({ error: { message: 'Key not found' } })
  const patch = { ...(req.body || {}) }
  if (patch.key !== undefined || patch.apiKey !== undefined) {
    const nextRaw = String(patch.key ?? patch.apiKey ?? '').trim()
    patch.maskedKey = maskKeyValue(nextRaw)
    patch.keyless = !nextRaw
    if (nextRaw) sessionKeys.set(apiKeys[idx].id, nextRaw)
    else sessionKeys.delete(apiKeys[idx].id)
    delete patch.key
    delete patch.apiKey
  }
  apiKeys[idx] = { ...apiKeys[idx], ...patch, updatedAt: new Date().toISOString() }
  if (PROVIDER_CONFIGS[apiKeys[idx].platform] && apiKeys[idx].enabled && (req.body?.key !== undefined || req.body?.apiKey !== undefined)) {
    await checkSingleKeyHealth(apiKeys[idx])
  }
  persistLocalState()
  res.json({
    ...apiKeys[idx],
    models: getKeyModelsForApi(apiKeys[idx]),
  })
})

app.delete('/api/keys/:id/cooldowns', (_req, res) => res.json({ ok: true }))
app.delete('/api/keys/:id', (req, res) => {
  const id = Number(req.params.id)
  const idx = apiKeys.findIndex(k => k.id === id)
  if (idx !== -1) {
    apiKeys.splice(idx, 1)
    sessionKeys.delete(id)
    persistLocalState()
  }
  res.status(204).end()
})
app.post('/api/keys/platform/:platform', (_req, res) => res.json({ ok: true }))
app.delete('/api/keys/platform/:platform', (req, res) => {
  for (let i = apiKeys.length - 1; i >= 0; i--) {
    if (apiKeys[i].platform === req.params.platform) {
      sessionKeys.delete(apiKeys[i].id)
      apiKeys.splice(i, 1)
    }
  }
  persistLocalState()
  res.status(204).end()
})

// ─── Health ──────────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  const byPlatform = new Map()
  for (const k of apiKeys) {
    const entry = byPlatform.get(k.platform) || {
      platform: k.platform,
      totalKeys: 0,
      healthyKeys: 0,
      rateLimitedKeys: 0,
      invalidKeys: 0,
      errorKeys: 0,
      unknownKeys: 0,
    }
    entry.totalKeys += 1
    if (k.status === 'healthy') entry.healthyKeys += 1
    else if (k.status === 'rate_limited') entry.rateLimitedKeys += 1
    else if (k.status === 'invalid') entry.invalidKeys += 1
    else if (k.status === 'error') entry.errorKeys += 1
    else entry.unknownKeys += 1
    byPlatform.set(k.platform, entry)
  }
  res.json({
    platforms: [...byPlatform.values()],
    keys: apiKeys.map(k => ({
      id: k.id,
      platform: k.platform,
      status: k.status,
      lastCheckedAt: k.lastCheckedAt || null,
      lastHealthyAt: k.lastHealthyAt || null,
      lastHealthError: k.lastHealthError || null,
    })),
    quotaStates: [],
  })
})

app.post('/api/health/check-all', async (_req, res) => {
  const results = await Promise.all(apiKeys.map(async (k) => ({
    id: k.id,
    platform: k.platform,
    ...(await checkSingleKeyHealth(k)),
  })))
  res.json({ checked: results.length, results })
})

app.post('/api/health/check/:id', async (req, res) => {
  const k = apiKeys.find(x => x.id === Number(req.params.id))
  if (!k) return res.status(404).json({ error: { message: 'Key not found' } })
  const result = await checkSingleKeyHealth(k)
  res.json(result)
})

// ─── Models / Fallback / Profiles ────────────────────────────────────────────
app.get('/api/models', async (_req, res) => {
  await ensureAllConfiguredModelsSynced()
  res.json(buildFallbackEntries())
})

app.patch('/api/models/:id', (req, res) => {
  const targetId = Number(req.params.id)
  for (const [k, meta] of Object.entries(modelOverrides)) {
    if (meta.modelDbId === targetId) {
      if (typeof req.body?.enabled === 'boolean') meta.enabled = req.body.enabled
      if (typeof req.body?.priority === 'number') meta.priority = req.body.priority
      persistLocalState()
      return res.json({ id: targetId, modelDbId: targetId, key: k, ...meta })
    }
  }
  res.json({ id: targetId, ...req.body })
})

app.delete('/api/models/custom/:id', (_req, res) => res.status(204).end())

app.get('/api/fallback', async (_req, res) => {
  await ensureAllConfiguredModelsSynced()
  res.json(buildFallbackEntries())
})

app.put('/api/fallback', (req, res) => {
  const items = Array.isArray(req.body) ? req.body : []
  const byDbId = new Map()
  for (const meta of Object.values(modelOverrides)) {
    byDbId.set(meta.modelDbId, meta)
  }
  for (const item of items) {
    const meta = byDbId.get(Number(item?.modelDbId))
    if (!meta) continue
    if (typeof item.enabled === 'boolean') meta.enabled = item.enabled
    if (typeof item.priority === 'number') meta.priority = item.priority
  }
  persistLocalState()
  res.json({ ok: true, updated: items.length })
})

app.get('/api/fallback/token-usage', (_req, res) => res.json({ totalBudget: 0, usedTokens: 0, rows: [], total: 0 }))
app.get('/api/fallback/rate-limit-usage', (_req, res) => res.json({ rows: [] }))
app.get('/api/fallback/routing', (_req, res) => res.json(routingState))
app.put('/api/fallback/routing', (req, res) => {
  Object.assign(routingState, req.body || {})
  res.json(routingState)
})
app.get('/api/fallback/penalty-inspector', (_req, res) => res.json({ rows: [] }))
app.delete('/api/fallback/penalty-inspector', (_req, res) => res.json({ ok: true }))
app.get('/api/fallback/quota-forecast', (_req, res) => res.json({
  generatedAt: new Date().toISOString(),
  windowMinutes: 60,
  observationWindowMinutes: 60,
  minimumRequests: 5,
  pools: [],
}))

app.get('/api/profiles', (_req, res) => res.json(profiles))
app.get('/api/profiles/active', (_req, res) => res.json({ activeProfileId }))
app.post('/api/profiles', (req, res) => {
  const profile = { id: nextId++, name: req.body?.name || 'Chain', isDefault: false }
  profiles.push(profile)
  persistLocalState()
  res.status(201).json(profile)
})
app.post('/api/profiles/active', (req, res) => {
  activeProfileId = req.body?.profileId ?? null
  persistLocalState()
  res.json({ activeProfileId })
})
app.put('/api/profiles/:id', (req, res) => {
  const p = profiles.find(x => x.id === Number(req.params.id))
  if (p && req.body?.name) p.name = req.body.name
  persistLocalState()
  res.json(p ?? { ok: true })
})
app.patch('/api/profiles/:id', (req, res) => {
  const p = profiles.find(x => x.id === Number(req.params.id))
  if (p) Object.assign(p, req.body)
  persistLocalState()
  res.json(p ?? { ok: true })
})
app.delete('/api/profiles/:id', (req, res) => {
  const idx = profiles.findIndex(x => x.id === Number(req.params.id))
  if (idx !== -1) profiles.splice(idx, 1)
  persistLocalState()
  res.status(204).end()
})

// ─── Live OpenAI-compatible Chat Proxy (/v1/chat/completions) ────────────────
function getCandidateTargets(requestedModel) {
  const entries = buildFallbackEntries().filter(e => e.enabled && e.keyCount > 0)
  const reqModel = String(requestedModel || '').trim()

  const toTarget = (entry) => {
    if (entry.platform === 'custom') {
      const k = apiKeys.find(x => x.id === entry.keyId && x.enabled)
      if (!k?.baseUrl) return null
      return {
        platform: 'custom',
        modelId: entry.modelId,
        chatUrl: `${k.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        apiKey: sessionKeys.get(k.id) || '',
      }
    }
    const cfg = PROVIDER_CONFIGS[entry.platform]
    if (!cfg) return null
    const k = apiKeys.find(x => x.platform === entry.platform && x.enabled)
    if (!k) return null
    const rawKey = sessionKeys.get(k.id) || ''
    if (!cfg.keyless && !rawKey) return null
    return {
      platform: entry.platform,
      modelId: entry.modelId,
      chatUrl: cfg.chatUrl,
      apiKey: rawKey,
    }
  }

  let ordered = entries
  if (reqModel && reqModel !== 'auto' && reqModel !== 'fusion' && !reqModel.startsWith('auto:')) {
    const exact = entries.filter(e => e.modelId === reqModel || `${e.platform}/${e.modelId}` === reqModel)
    const rest = entries.filter(e => !(e.modelId === reqModel || `${e.platform}/${e.modelId}` === reqModel))
    ordered = [...exact, ...rest]
  }
  return ordered.map(toTarget).filter(Boolean)
}

app.post('/v1/chat/completions', async (req, res) => {
  await ensureAllConfiguredModelsSynced()
  const authHeader = String(req.headers.authorization || '')
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : ''
  const xApiKey = String(req.headers['x-api-key'] || '').trim()
  const suppliedKey = bearerToken || xApiKey
  let matchedProfile = null
  if (suppliedKey) {
    const isUnified = safeEqualString(suppliedKey, unifiedApiKey)
    if (!isUnified) {
      const suppliedHash = hashApiKey(suppliedKey)
      matchedProfile = clientProfiles.find(p => p.enabled !== false && p.keyHash && safeEqualString(p.keyHash, suppliedHash)) || null
      if (!matchedProfile) {
        return res.status(401).json({
          error: {
            message: 'Invalid or revoked API key.',
            type: 'invalid_api_key',
          },
        })
      }
    }
  }
  const { messages: rawMessages = [], model = 'auto', stream = false, temperature, top_p, max_tokens } = req.body || {}
  const messages = (matchedProfile?.systemPrompt)
    ? [{ role: 'system', content: matchedProfile.systemPrompt }, ...rawMessages]
    : rawMessages
  const targets = getCandidateTargets(model)

  if (targets.length === 0) {
    return res.status(400).json({
      error: {
        message: 'No active chat provider configured. Add Kilo Gateway (no key needed) or OVH AI Endpoints (no key needed) in Keys, or re-enter your OpenRouter API key.',
        type: 'no_active_provider',
      },
    })
  }

  let attempts = 0
  let lastError = 'All providers failed to respond.'
  const startAll = Date.now()

  for (const target of targets.slice(0, 6)) {
    attempts += 1
    const start = Date.now()
    const payload = {
      model: target.modelId,
      messages,
      stream: Boolean(stream),
    }
    if (temperature !== undefined) payload.temperature = temperature
    if (top_p !== undefined) payload.top_p = top_p
    if (max_tokens !== undefined) payload.max_tokens = max_tokens

    const headers = { 'Content-Type': 'application/json' }
    if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`

    try {
      const upstream = await fetchWithTimeout(target.chatUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      }, 30_000)

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '')
        lastError = `${target.platform}/${target.modelId}: HTTP ${upstream.status}${errText ? ' — ' + errText.slice(0, 180) : ''}`
        logEntry('warn', 'proxy', lastError)
        analyticsEvents.push({
          ts: Date.now(),
          platform: target.platform,
          model: target.modelId,
          ok: false,
          latencyMs: Date.now() - start,
          inputTokens: 0,
          outputTokens: 0,
          error: `HTTP ${upstream.status}`,
        })
        continue
      }

      res.setHeader('X-Routed-Via', `${target.platform}/${target.modelId}`)
      res.setHeader('X-Fallback-Attempts', String(attempts))

      if (stream && upstream.body && (upstream.headers.get('content-type') || '').includes('text/event-stream')) {
        res.status(200)
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache, no-transform')
        res.setHeader('Connection', 'keep-alive')
        const reader = upstream.body.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            res.write(Buffer.from(value))
          }
        } finally {
          res.end()
        }
        const latencyMs = Date.now() - start
        logEntry('info', 'proxy', `Streamed reply via ${target.platform}/${target.modelId} (${latencyMs}ms)`)
        analyticsEvents.push({
          ts: Date.now(),
          platform: target.platform,
          model: target.modelId,
          ok: true,
          latencyMs,
          inputTokens: 0,
          outputTokens: 0,
        })
        return
      }

      const data = await upstream.json()
      const latencyMs = Date.now() - start
      logEntry('info', 'proxy', `Replied via ${target.platform}/${target.modelId} (${latencyMs}ms)`)
      analyticsEvents.push({
        ts: Date.now(),
        platform: target.platform,
        model: target.modelId,
        ok: true,
        latencyMs,
        inputTokens: Number(data?.usage?.prompt_tokens || 0),
        outputTokens: Number(data?.usage?.completion_tokens || 0),
      })
      return res.json({
        ...data,
        _routed_via: { platform: target.platform, model: target.modelId },
      })
    } catch (err) {
      lastError = `${target.platform}/${target.modelId}: ${err instanceof Error ? err.message : String(err)}`
      logEntry('warn', 'proxy', lastError)
      analyticsEvents.push({
        ts: Date.now(),
        platform: target.platform,
        model: target.modelId,
        ok: false,
        latencyMs: Date.now() - startAll,
        inputTokens: 0,
        outputTokens: 0,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return res.status(502).json({
    error: { message: lastError, type: 'upstream_error' },
  })
})

app.get('/v1/models', async (_req, res) => {
  await ensureAllConfiguredModelsSynced()
  const data = buildFallbackEntries()
    .filter(e => e.enabled && e.keyCount > 0)
    .map(e => ({
      id: e.modelId,
      object: 'model',
      owned_by: e.platform,
    }))
  res.json({ object: 'list', data })
})

// ─── Other Catalog Modalities ────────────────────────────────────────────────
app.get('/api/embeddings', (_req, res) => res.json([]))
app.get('/api/embeddings/usage', (_req, res) => res.json({ models: [], total: 0 }))
app.delete('/api/embeddings/custom/:id', (_req, res) => res.status(204).end())

app.get('/api/media', (_req, res) => res.json([]))
app.get('/api/media/usage', (req, res) => res.json({ modality: String(req.query?.modality || 'image'), models: [] }))
app.put('/api/media/:id', (req, res) => res.json({ id: Number(req.params.id), ...req.body }))
app.delete('/api/media/custom/:id', (_req, res) => res.status(204).end())

app.get('/api/decisions/models', (_req, res) => res.json([]))
app.patch('/api/decisions/models/:id', (req, res) => res.json({ id: Number(req.params.id), ...req.body }))
app.post('/api/decisions/try', (_req, res) => res.status(501).json({ error: { message: 'Decision endpoint not configured.' } }))

app.get('/api/search/engines', (_req, res) => res.json([]))
app.patch('/api/search/engines/:id', (req, res) => res.json({ id: Number(req.params.id), ...req.body }))
app.post('/api/search/engines/:id/test', (_req, res) => res.json({ success: false, latencyMs: 0, error: 'Search backend not configured.' }))
app.get('/api/search/status', (_req, res) => res.json({
  status: 'needs_configuration',
  engines: [],
  missing_from_catalog: [],
  catalog: { appliedVersion: null, appliedTier: null, lastSyncMs: null, lastError: null },
}))

// ─── Analytics & Logs ────────────────────────────────────────────────────────
app.get('/api/analytics/summary', (_req, res) => {
  const total = analyticsEvents.length
  const okEvents = analyticsEvents.filter(e => e.ok)
  const avgLatency = total > 0 ? Math.round(analyticsEvents.reduce((n, e) => n + e.latencyMs, 0) / total) : 0
  const sortedLat = okEvents.map(e => e.latencyMs).sort((a, b) => a - b)
  const pct = (p) => (sortedLat.length ? sortedLat[Math.min(sortedLat.length - 1, Math.floor(sortedLat.length * p))] : null)
  res.json({
    totalRequests: total,
    successRate: total > 0 ? okEvents.length / total : 1,
    totalInputTokens: analyticsEvents.reduce((n, e) => n + e.inputTokens, 0),
    totalOutputTokens: analyticsEvents.reduce((n, e) => n + e.outputTokens, 0),
    avgLatencyMs: avgLatency,
    p50LatencyMs: pct(0.5),
    p95LatencyMs: pct(0.95),
    avgTtfbMs: null,
    requestTypeCounts: { chat: total, embedding: 0 },
    estimatedCostSavings: 0,
    pinnedRequests: 0,
    pinHonoredRequests: 0,
    spanDays: 1,
  })
})
app.get('/api/analytics/timeline', (_req, res) => res.json([]))
app.get('/api/analytics/by-model', (_req, res) => {
  const map = new Map()
  for (const e of analyticsEvents) {
    const key = `${e.platform}/${e.model}`
    const row = map.get(key) || {
      platform: e.platform,
      providerId: e.platform,
      modelId: e.model,
      displayName: e.model,
      requests: 0,
      successCount: 0,
      avgLatencyMs: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      pinnedRequests: 0,
      estimatedCost: 0,
    }
    row.requests += 1
    if (e.ok) row.successCount += 1
    row.avgLatencyMs += e.latencyMs
    row.totalInputTokens += e.inputTokens
    row.totalOutputTokens += e.outputTokens
    map.set(key, row)
  }
  res.json([...map.values()].map(({ successCount, ...r }) => ({
    ...r,
    avgLatencyMs: Math.round(r.avgLatencyMs / r.requests),
    successRate: successCount / r.requests,
  })))
})
app.get('/api/analytics/by-platform', (_req, res) => {
  const map = new Map()
  for (const e of analyticsEvents) {
    const row = map.get(e.platform) || {
      platform: e.platform,
      providerId: e.platform,
      requests: 0,
      successCount: 0,
      errorCount: 0,
      avgLatencyMs: 0,
      p95LatencyMs: null,
      avgTtfbMs: null,
      avgTokensPerSecond: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    }
    row.requests += 1
    if (e.ok) row.successCount += 1
    else row.errorCount += 1
    row.avgLatencyMs += e.latencyMs
    row.totalInputTokens += e.inputTokens
    row.totalOutputTokens += e.outputTokens
    map.set(e.platform, row)
  }
  res.json([...map.values()].map(({ successCount, ...r }) => ({
    ...r,
    avgLatencyMs: Math.round(r.avgLatencyMs / r.requests),
    successRate: successCount / r.requests,
  })))
})
app.get('/api/analytics/by-key', (_req, res) => res.json([]))
app.get('/api/analytics/by-client', (_req, res) => res.json([]))
app.get('/api/analytics/errors', (_req, res) => res.json([]))
app.get('/api/analytics/error-distribution', (_req, res) => res.json({
  byCategory: [],
  byPlatform: [],
  detailed: [],
}))
app.get('/api/analytics/requests', (_req, res) => res.json({ rows: [], total: 0 }))
app.get('/api/analytics/search', (_req, res) => res.json({
  total: 0, today: 0, successRate: 1, avgLatencyMs: 0, byEngine: [], series: [],
}))
app.get('/api/analytics/wrapped/status', (_req, res) => res.json({ active: false }))
app.get('/api/analytics/wrapped/video/status', (_req, res) => res.json({ status: 'idle' }))
app.get('/api/cache/stats', (_req, res) => res.json({
  enabled: false,
  entries: 0,
  totalHits: 0,
  estimatedRequestsSaved: 0,
  savedTokens: 0,
  lookupHits: 0,
  lookupMisses: 0,
}))
app.get('/api/compression/stats', (_req, res) => res.json({ savedTokens: 0, ratio: 0, requests: 0 }))

app.get('/api/logs', (_req, res) => {
  const counts = { debug: 0, info: 0, warn: 0, error: 0 }
  for (const e of requestLogs) {
    if (e.level in counts) counts[e.level] += 1
  }
  res.json({ entries: requestLogs, nextId: nextLogId, counts })
})
app.post('/api/logs/clear', (_req, res) => {
  requestLogs.length = 0
  res.json({ ok: true })
})

// ─── Conversations ───────────────────────────────────────────────────────────
app.get('/api/conversations', (_req, res) => res.json(conversations))
app.post('/api/conversations', (req, res) => {
  const c = { id: String(nextId++), title: req.body?.title || 'New chat', messages: [], updatedAt: Date.now() }
  conversations.unshift(c)
  persistLocalState()
  res.status(201).json(c)
})
app.get('/api/conversations/:id', (req, res) => {
  const c = conversations.find(x => x.id === req.params.id)
  if (!c) return res.status(404).json({ error: { message: 'Conversation not found' } })
  res.json(c)
})
app.put('/api/conversations/:id', (req, res) => {
  const idx = conversations.findIndex(x => x.id === req.params.id)
  if (idx === -1) {
    const c = { id: req.params.id, ...req.body, updatedAt: Date.now() }
    conversations.unshift(c)
    persistLocalState()
    return res.json(c)
  }
  conversations[idx] = { ...conversations[idx], ...req.body, updatedAt: Date.now() }
  persistLocalState()
  res.json(conversations[idx])
})
app.delete('/api/conversations/:id', (req, res) => {
  const idx = conversations.findIndex(x => x.id === req.params.id)
  if (idx !== -1) {
    conversations.splice(idx, 1)
    persistLocalState()
  }
  res.status(204).end()
})

// ─── Client Profiles & Backups ───────────────────────────────────────────────
function sanitizeClientProfile(p) {
  return {
    id: p.id,
    name: p.name,
    maskedKey: p.maskedKey || '••••',
    systemPrompt: p.systemPrompt ?? null,
    enabled: p.enabled !== false,
  }
}
app.get('/api/client-profiles', (_req, res) => res.json(clientProfiles.map(sanitizeClientProfile)))
app.post('/api/client-profiles', (req, res) => {
  const name = String(req.body?.name || '').trim()
  if (!name) return res.status(400).json({ error: 'Name is required' })
  const rawKey = generateClientProfileKey()
  const p = {
    id: nextId++,
    name,
    maskedKey: maskApiKey(rawKey),
    keyHash: hashApiKey(rawKey),
    systemPrompt: req.body?.systemPrompt ? String(req.body.systemPrompt).trim() : null,
    enabled: true,
    createdAt: new Date().toISOString(),
  }
  clientProfiles.push(p)
  persistLocalState()
  res.status(201).json({ ...sanitizeClientProfile(p), key: rawKey })
})
app.patch('/api/client-profiles/:id', (req, res) => {
  const p = clientProfiles.find(x => x.id === Number(req.params.id))
  if (!p) return res.status(404).json({ error: 'Client profile not found' })
  if (req.body?.name !== undefined) p.name = String(req.body.name).trim() || p.name
  if (req.body?.systemPrompt !== undefined) p.systemPrompt = req.body.systemPrompt ? String(req.body.systemPrompt).trim() : null
  if (req.body?.enabled !== undefined) p.enabled = Boolean(req.body.enabled)
  persistLocalState()
  res.json(sanitizeClientProfile(p))
})
app.post('/api/client-profiles/:id/rotate', (req, res) => {
  const p = clientProfiles.find(x => x.id === Number(req.params.id))
  if (!p) return res.status(404).json({ error: 'Client profile not found' })
  const rawKey = generateClientProfileKey()
  p.maskedKey = maskApiKey(rawKey)
  p.keyHash = hashApiKey(rawKey)
  persistLocalState()
  res.json({ ...sanitizeClientProfile(p), key: rawKey })
})
app.delete('/api/client-profiles/:id', (req, res) => {
  const idx = clientProfiles.findIndex(x => x.id === Number(req.params.id))
  if (idx !== -1) {
    clientProfiles.splice(idx, 1)
    persistLocalState()
  }
  res.status(204).end()
})

app.get('/api/backups', (_req, res) => res.json({ items: [], total: 0, page: 1, pageSize: 10 }))
app.get('/api/backups/schedule', (_req, res) => res.json({ schedule: { enabled: false, intervalHours: 24, keepCount: 5 } }))
app.put('/api/backups/schedule', (req, res) => res.json({ schedule: req.body || { enabled: false, intervalHours: 24, keepCount: 5 } }))
app.get('/api/backups/tables', (_req, res) => res.json({ tables: [] }))
app.delete('/api/backups/:id', (_req, res) => res.status(204).end())

// ─── Settings / Updates / Premium ────────────────────────────────────────────
app.get('/api/settings/api-key', (_req, res) => res.json({ apiKey: unifiedApiKey }))
app.post('/api/settings/api-key/regenerate', (_req, res) => {
  unifiedApiKey = generateUnifiedKey()
  persistLocalState()
  res.json({ apiKey: unifiedApiKey })
})
app.get('/api/settings/version', (_req, res) => res.json({ version: '0.8.7', current: '0.8.7', commit: null, installMethod: 'source' }))
app.get('/api/settings/update-check', (_req, res) => res.json(settings.updateCheck))
app.put('/api/settings/update-check', (req, res) => {
  Object.assign(settings.updateCheck, req.body || {})
  res.json(settings.updateCheck)
})
app.get('/api/settings/agent-compatibility', (_req, res) => res.json(settings.agentCompatibility))
app.put('/api/settings/agent-compatibility', (req, res) => {
  Object.assign(settings.agentCompatibility, req.body || {})
  res.json(settings.agentCompatibility)
})
app.patch('/api/settings/agent-compatibility', (req, res) => {
  Object.assign(settings.agentCompatibility, req.body || {})
  res.json(settings.agentCompatibility)
})
app.get('/api/settings/anthropic-map', (_req, res) => res.json(settings.anthropicMap))
app.put('/api/settings/anthropic-map', (req, res) => {
  settings.anthropicMap = req.body || {}
  res.json(settings.anthropicMap)
})
app.get('/api/settings/gemini-map', (_req, res) => res.json(settings.geminiMap))
app.put('/api/settings/gemini-map', (req, res) => {
  settings.geminiMap = req.body || {}
  res.json(settings.geminiMap)
})
app.get('/api/settings/compression', (_req, res) => res.json(settings.compression))
app.put('/api/settings/compression', (req, res) => {
  Object.assign(settings.compression, req.body || {})
  res.json(settings.compression)
})
app.get('/api/settings/enable-mcp', (_req, res) => res.json({ enabled: settings.enableMcp }))
app.put('/api/settings/enable-mcp', (req, res) => {
  settings.enableMcp = Boolean(req.body?.enabled)
  res.json({ enabled: settings.enableMcp })
})
app.get('/api/settings/fusion', (_req, res) => res.json(settings.fusion))
app.put('/api/settings/fusion', (req, res) => {
  const incoming = req.body?.config ?? req.body ?? {}
  Object.assign(settings.fusion.config, incoming)
  res.json(settings.fusion)
})
app.get('/api/settings/min-reliability-floor', (_req, res) => res.json({ floor: settings.minReliabilityFloor }))
app.put('/api/settings/min-reliability-floor', (req, res) => {
  settings.minReliabilityFloor = Number(req.body?.floor ?? 0)
  res.json({ floor: settings.minReliabilityFloor })
})
app.get('/api/settings/models-ready-only', (_req, res) => res.json({ enabled: settings.modelsReadyOnly }))
app.put('/api/settings/models-ready-only', (req, res) => {
  settings.modelsReadyOnly = Boolean(req.body?.enabled)
  res.json({ enabled: settings.modelsReadyOnly })
})
app.get('/api/settings/provider-moment-attribution', (_req, res) => res.json({ enabled: settings.providerMomentAttribution }))
app.put('/api/settings/provider-moment-attribution', (req, res) => {
  settings.providerMomentAttribution = Boolean(req.body?.enabled)
  res.json({ enabled: settings.providerMomentAttribution })
})
app.get('/api/settings/proxy', (_req, res) => res.json(settings.proxy))
app.put('/api/settings/proxy', (req, res) => {
  Object.assign(settings.proxy, req.body || {})
  res.json(settings.proxy)
})
app.post('/api/settings/proxy/test', (_req, res) => res.json({ ok: false, error: 'Proxy testing is not available in this environment.' }))
app.get('/api/settings/system-date', (_req, res) => res.json({ enabled: settings.systemDate }))
app.put('/api/settings/system-date', (req, res) => {
  settings.systemDate = Boolean(req.body?.enabled)
  res.json({ enabled: settings.systemDate })
})
app.get('/api/settings/unify', (_req, res) => res.json(settings.unify))
app.put('/api/settings/unify', (req, res) => {
  Object.assign(settings.unify, req.body || {})
  res.json(settings.unify)
})
app.get('/api/settings/url-tokens', (_req, res) => res.json(urlTokens))
app.post('/api/settings/url-tokens', (req, res) => {
  const token = { id: nextId++, label: req.body?.label || 'Token', createdAt: new Date().toISOString() }
  urlTokens.push(token)
  persistLocalState()
  res.status(201).json(token)
})
app.delete('/api/settings/url-tokens/:id', (req, res) => {
  const idx = urlTokens.findIndex(t => t.id === Number(req.params.id))
  if (idx !== -1) {
    urlTokens.splice(idx, 1)
    persistLocalState()
  }
  res.status(204).end()
})

app.get('/api/update/check', (_req, res) => res.json({ updateAvailable: false, currentVersion: '0.8.7', latestVersion: '0.8.7' }))
app.get('/api/update/release', (_req, res) => res.json({ notes: '', version: '0.8.7' }))
app.post('/api/update/apply', (_req, res) => res.status(501).json({ error: { message: 'Auto-update is disabled in this environment.' } }))

app.get('/api/premium', (_req, res) => res.json({
  hasKey: false,
  maskedKey: null,
  license: null,
  catalog: {
    baseUrl: '',
    appliedVersion: null,
    appliedTier: null,
    lastSyncMs: null,
    lastError: null,
  },
  siteUrl: 'https://openllm.dev',
}))
app.post('/api/premium/key', (_req, res) => res.status(501).json({ error: { message: 'Premium licensing is not active in this environment.' } }))
app.post('/api/premium/sync', (_req, res) => res.status(501).json({ error: { message: 'Premium licensing is not active in this environment.' } }))
app.post('/api/premium/portal', (_req, res) => res.status(501).json({ error: { message: 'Premium licensing is not active in this environment.' } }))

// Fallback for any other /api or /v1 routes so client gets JSON, not HTML
app.use('/api', (_req, res) => res.json({}))
app.use('/v1', (_req, res) => res.status(501).json({
  error: { message: 'Endpoint not implemented in this local server.', type: 'not_implemented' },
}))

// ─── Frontend Serving ────────────────────────────────────────────────────────
const clientRoot = path.resolve(__dirname, 'client')
const clientDist = path.resolve(clientRoot, 'dist')
const clientIndex = path.join(clientDist, 'index.html')
const hasClientDist = fs.existsSync(clientIndex)
const isRender = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID)
const useStaticProd = (isProd || isRender) && hasClientDist

function serveStaticClient() {
  app.use(express.static(clientDist))
  app.use((_req, res) => {
    res.sendFile(clientIndex)
  })
}

if (useStaticProd) {
  serveStaticClient()
} else {
  let viteReady = false
  if (!isProd && !isRender) {
    try {
      const { createRequire } = await import('node:module')
      const { pathToFileURL } = await import('node:url')
      const clientRequire = createRequire(path.join(clientRoot, 'package.json'))
      const viteEntry = pathToFileURL(clientRequire.resolve('vite')).href
      const { createServer: createViteServer } = await import(viteEntry)
      const vite = await createViteServer({
        root: clientRoot,
        configFile: path.join(clientRoot, 'vite.config.ts'),
        server: {
          middlewareMode: true,
          allowedHosts: true,
        },
        appType: 'spa',
      })
      app.use(vite.middlewares)
      viteReady = true
    } catch (err) {
      console.warn('Vite middleware unavailable, falling back to static dist:', err instanceof Error ? err.message : String(err))
    }
  }
  if (!viteReady) {
    if (hasClientDist) {
      serveStaticClient()
    } else {
      app.use((_req, res) => {
        res.status(503).send('Frontend build not found (client/dist/index.html missing). Run "npm install --include=dev && npm run build" as the Build Command.')
      })
    }
  }
}

process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err)
})
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err)
})

app.listen(PORT, HOST, () => {
  console.log(`OpenLLM dashboard running at http://${HOST}:${PORT} (mode: ${useStaticProd ? 'static-prod' : isRender ? 'render' : 'dev'}, dist: ${hasClientDist})`)
  // Warm up provider model cache asynchronously after binding port
  ensureAllConfiguredModelsSynced().catch(() => {})
})

