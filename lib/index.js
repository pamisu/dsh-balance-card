/**
 * dsh-balance-card —— host half.
 *
 * 一条数据面，三类来源：
 *   1. DeepSeek API Key  → https://api.deepseek.com/user/balance
 *                          （Authorization: Bearer <key>；balance_infos 是多币种数组）
 *   2. DeepSeek 账号登录 → https://platform.deepseek.com/api/v0/users/get_user_summary
 *                          （x-dsh-auth-token；normal/bonus wallet 也按币种分条）
 *   3. 其他供应商        → 见 PROBES：已知厂商按 host 认路由，其余靠显式配置
 *                          （kind / url / baseURL），未知厂商不自动发请求。
 *
 * 凭据解析顺序：credentials 服务（支持环境变量层）→ $DSH_HOME/.credentials.yaml。
 * 余额缓存 60 秒，POST 强制刷新。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

export const name = 'balance-card'
export const inject = ['webServer']

const CACHE_MS = 60_000
const TIMEOUT_MS = 10_000
const DEFAULT_KEY_REF = 'DEEPSEEK_API_KEY'
const DEEPSEEK_API = 'https://api.deepseek.com'
const PLATFORM_API = 'https://platform.deepseek.com'

let cache = { at: 0, data: undefined }

function dshHome() {
  return process.env.DSH_HOME || join(process.env.HOME || '', '.dsh')
}

/** js-yaml 只用来读 .credentials.yaml；宿主没有就退化成空凭据，不抛。 */
function yamlLoader() {
  const candidates = [
    join(dshHome(), 'profiles', 'web', 'placeholder.js'),
    join(dshHome(), 'placeholder.js'),
  ]
  for (const anchor of candidates) {
    try {
      return createRequire(anchor)('js-yaml')
    } catch {}
  }
  return undefined
}

function credentialsDoc() {
  const yaml = yamlLoader()
  if (yaml === undefined) return {}
  try {
    return yaml.load(readFileSync(join(dshHome(), '.credentials.yaml'), 'utf8')) ?? {}
  } catch {
    return {}
  }
}

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function currency(value) {
  return String(value ?? 'CNY').toUpperCase()
}

function trimBase(base) {
  return String(base ?? '').replace(/\/+$/, '')
}

async function fetchJson(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  const text = await response.text()
  let json
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: response.status, json, text }
}

/** 先问 credentials 服务（覆盖环境变量层），落回凭据文件。 */
async function resolveSecret(ctx, ref) {
  const service = ctx.get?.('credentials')
  if (service?.resolve !== undefined) {
    try {
      const hit = await service.resolve(ref)
      if (typeof hit?.value === 'string' && hit.value !== '') return hit.value
    } catch {}
  }
  const stored = credentialsDoc()?.refs?.[ref]
  return typeof stored === 'string' && stored !== '' ? stored : undefined
}

/** 账号登录 token 存在 records 里，服务侧只给 listRecords，落回文件兜底。 */
async function resolveAccountToken(ctx) {
  const service = ctx.get?.('credentials')
  if (service?.listRecords !== undefined) {
    try {
      const list = await service.listRecords()
      for (const entry of list ?? []) {
        const key = String(entry?.key ?? entry?.id ?? entry?.scope ?? '')
        if (!key.startsWith('deepseek-account-platform/')) continue
        const payload = entry?.payload ?? entry?.value ?? entry?.record?.payload
        if (typeof payload?.token === 'string' && payload.token !== '') return payload.token
      }
    } catch {}
  }
  const stored = credentialsDoc()?.records?.['deepseek-account-platform/default']?.payload?.token
  return typeof stored === 'string' && stored !== '' ? stored : undefined
}

/** balance_infos 是数组：一个币种一条。扁平字段的中转也认。 */
function balanceEntries(json) {
  const list = Array.isArray(json?.balance_infos) ? json.balance_infos : []
  const entries = list.map((item) => ({
    currency: currency(item?.currency),
    total: num(item?.total_balance),
    granted: num(item?.granted_balance),
    toppedUp: num(item?.topped_up_balance),
    spent: null,
    note: '',
  })).filter((entry) => entry.total !== null || entry.granted !== null || entry.toppedUp !== null)
  if (entries.length > 0) return entries

  const flat = num(json?.total_balance ?? json?.balance)
  return flat === null
    ? []
    : [{ currency: currency(json?.currency), total: flat, granted: null, toppedUp: null, spent: null, note: '' }]
}

/** 账号侧：normal/bonus wallet 各一条按币种，费用另算。 */
function accountEntries(json) {
  const biz = json?.data?.biz_data ?? json?.data ?? json
  const normals = Array.isArray(biz?.normal_wallets) ? biz.normal_wallets : []
  const bonus = Array.isArray(biz?.bonus_wallets) ? biz.bonus_wallets : []
  const costs = Array.isArray(biz?.total_costs) ? biz.total_costs : []

  const byCurrency = new Map()
  const row = (code) => {
    if (!byCurrency.has(code)) {
      byCurrency.set(code, { currency: code, total: 0, granted: 0, toppedUp: 0, spent: null, note: '', seen: false })
    }
    return byCurrency.get(code)
  }

  for (const wallet of normals) {
    const value = num(wallet?.balance)
    if (value === null) continue
    const entry = row(currency(wallet?.currency))
    entry.total += value
    entry.toppedUp += value
    entry.seen = true
  }
  for (const wallet of bonus) {
    const value = num(wallet?.balance)
    if (value === null) continue
    const entry = row(currency(wallet?.currency))
    entry.total += value
    entry.granted += value
    entry.seen = true
  }
  for (const cost of costs) {
    const value = num(cost?.amount)
    if (value === null) continue
    row(currency(cost?.currency)).spent = value
  }

  return [...byCurrency.values()].filter((entry) => entry.seen)
}

async function deepseekApiCard(ctx, keyRef) {
  const key = await resolveSecret(ctx, keyRef)
  if (key === undefined) return { ok: false, error: `凭据里没有 ${keyRef}` }
  try {
    const { status, json } = await fetchJson(`${DEEPSEEK_API}/user/balance`, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
    })
    if (status !== 200 || json === undefined) return { ok: false, error: `HTTP ${status}` }
    const entries = balanceEntries(json)
    if (entries.length === 0) return { ok: false, error: '接口没返回 balance_infos' }
    return { ok: true, entries, available: json.is_available === true, ref: keyRef }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

async function deepseekAccountCard(ctx) {
  const token = await resolveAccountToken(ctx)
  if (token === undefined) return { ok: false, error: '凭据里没有账号 token' }
  try {
    const { status, json } = await fetchJson(`${PLATFORM_API}/api/v0/users/get_user_summary`, {
      headers: { 'x-dsh-auth-token': token, accept: 'application/json' },
    })
    if (status === 401 || status === 403) return { ok: false, error: `登录态失效或被限流（HTTP ${status}）` }
    if (status !== 200 || json === undefined) return { ok: false, error: `HTTP ${status}` }
    const entries = accountEntries(json)
    if (entries.length === 0) return { ok: false, error: '接口没返回钱包余额' }
    return { ok: true, entries }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/* ------------------------------------------------------------------ *
 * 其他供应商：余额接口没有标准，一家一个样子
 * ------------------------------------------------------------------ */

/** OpenRouter：/credits 给总额与已用，/key 给 limit_remaining（USD）。 */
async function openrouterProbe(base, key) {
  const root = trimBase(base)
  const headers = { authorization: `Bearer ${key}`, accept: 'application/json' }
  const credits = await fetchJson(`${root}/credits`, { headers })
  if (credits.status === 200 && credits.json !== undefined) {
    const data = credits.json.data ?? credits.json
    const total = num(data.total_credits)
    const used = num(data.total_usage)
    if (total !== null) {
      return {
        entries: [{ currency: 'USD', total: total - (used ?? 0), granted: null, toppedUp: null, spent: used, note: `额度 ${total} · 已用 ${used ?? 0}` }],
        note: '/credits',
      }
    }
  }
  const keyInfo = await fetchJson(`${root}/key`, { headers })
  const remaining = num(keyInfo.json?.data?.limit_remaining)
  if (keyInfo.status === 200 && remaining !== null) {
    return { entries: [{ currency: 'USD', total: remaining, granted: null, toppedUp: null, spent: null, note: 'limit_remaining' }], note: '/key' }
  }
  throw new Error(`/credits HTTP ${credits.status}${credits.status === 200 ? '，字段不认识' : ''}`)
}

/**
 * 硅基流动：/user/info 的 totalBalance 是总余额（CNY）。
 * .cn 在 2026 年初下线了这个接口（410 / code 20092），官方文档还没写替代品；
 * .com 国际站仍然在。两个 host 都要试，并且把 410 讲清楚，别只丢一个状态码。
 */
const SILICONFLOW_PATHS = ['/user/info', '/user/balance', '/account/balance', '/users/me/balance']

async function siliconflowProbe(base, key) {
  const root = trimBase(base)
  const headers = { authorization: `Bearer ${key}`, accept: 'application/json' }
  const attempts = []
  for (const path of SILICONFLOW_PATHS) {
    const { status, json } = await fetchJson(`${root}${path}`, { headers })
    attempts.push({ path, status, json })
    if (status !== 200 || json === undefined) continue
    const data = json.data ?? json
    const total = num(data.totalBalance ?? data.total_balance ?? data.balance ?? data.chargeBalance)
    if (total === null) continue
    return {
      entries: [{ currency: currency(data.currency), total, granted: null, toppedUp: num(data.chargeBalance), spent: null, note: '' }],
      note: path,
    }
  }
  if (attempts.some((attempt) => attempt.status === 410)) {
    throw new Error('硅基流动已下线 /v1/user/info（410，code 20092）：.cn 与 .com 两个站都下线了，官方暂无公开替代接口，只能去控制台看余额')
  }
  if (attempts.some((attempt) => attempt.status === 401)) {
    throw new Error('key 不被这个站点接受（401）：.cn 与 .com 是两套账号，确认 baseURL 和 key 同源')
  }
  throw new Error(`没有可用的余额接口（试过 ${attempts.map((attempt) => `${attempt.path}=${attempt.status}`).join('、')}）`)
}

/** Kimi / Moonshot：/users/me/balance 的 available_balance（CNY）。 */
async function moonshotProbe(base, key) {
  const root = trimBase(base)
  const { status, json } = await fetchJson(`${root}/users/me/balance`, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' } })
  if (status !== 200 || json === undefined) throw new Error(`HTTP ${status}`)
  const data = json.data ?? json
  const total = num(data.available_balance ?? data.availableBalance ?? data.balance)
  if (total === null) throw new Error('/users/me/balance 里没有 available_balance')
  return {
    entries: [{
      currency: currency(data.currency),
      total,
      granted: num(data.voucher_balance),
      toppedUp: num(data.cash_balance),
      spent: null,
      note: '',
    }],
    note: '/users/me/balance',
  }
}

/** OpenAI 风格的账单接口：不少中转站照抄了这一套。 */
async function openaiBillingProbe(base, key) {
  const root = trimBase(base)
  const headers = { authorization: `Bearer ${key}`, accept: 'application/json' }
  const sub = await fetchJson(`${root}/dashboard/billing/subscription`, { headers })
  if (sub.status !== 200 || sub.json === undefined) throw new Error(`/dashboard/billing/subscription HTTP ${sub.status}`)
  const granted = num(sub.json.hard_limit_usd ?? sub.json.system_hard_limit_usd ?? sub.json.total_granted)
  const usage = await fetchJson(`${root}/dashboard/billing/usage`, { headers })
  const reported = num(usage.json?.total_usage)
  const used = reported !== null ? reported / 100 : num(sub.json.total_usage)
  const available = num(sub.json.total_available ?? sub.json.remaining)
  const total = available !== null ? available : (granted !== null && used !== null ? granted - used : null)
  if (total === null) throw new Error('账单接口没有可用余额字段')
  return {
    entries: [{ currency: 'USD', total, granted, toppedUp: null, spent: used, note: 'billing' }],
    note: '/dashboard/billing',
  }
}

/** 兜底探测：按候选路径挨个问，扫到像余额的数字就用，并标出猜中的字段。 */
const AUTO_PATHS = ['/user/balance', '/user/info', '/balance', '/users/me/balance', '/credits', '/dashboard/billing/subscription']
const AMOUNT_KEY = /(^|_)(total|available|remaining|left)?_?(balance|credits?)$|^(remaining|quota|available_balance)$/iu

function scanAmount(node, path = []) {
  if (node === null || typeof node !== 'object') return undefined
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'number' && AMOUNT_KEY.test(key)) return { path: [...path, key].join('.'), value }
    if (value !== null && typeof value === 'object') {
      const hit = scanAmount(value, [...path, key])
      if (hit !== undefined) return hit
    }
  }
  return undefined
}

async function autoProbe(base, key) {
  const root = trimBase(base)
  const tried = []
  for (const path of AUTO_PATHS) {
    const { status, json } = await fetchJson(`${root}${path}`, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' } })
    tried.push(`${path}=${status}`)
    if (status !== 200 || json === undefined) continue
    const hit = scanAmount(json)
    if (hit === undefined) continue
    return {
      entries: [{ currency: currency(json.currency ?? json.data?.currency), total: hit.value, granted: null, toppedUp: null, spent: null, note: `字段 ${hit.path}` }],
      note: `${path}（字段自动识别）`,
      guessed: true,
    }
  }
  throw new Error(`没有可识别的余额接口（试过 ${tried.join('、')}）`)
}

const PROBES = {
  openrouter: openrouterProbe,
  siliconflow: siliconflowProbe,
  moonshot: moonshotProbe,
  'openai-billing': openaiBillingProbe,
  auto: autoProbe,
}

/** host → 已知厂商。只在这里列了的才自动查，避免对不认识的端点乱发请求。 */
const KNOWN_VENDORS = [
  { kind: 'openrouter', match: /openrouter\.ai$/i },
  { kind: 'siliconflow', match: /siliconflow\.(cn|com)$/i },
  { kind: 'moonshot', match: /(moonshot\.(cn|ai|com)|kimi\.com)$/i },
]

function vendorFor(baseURL, kind) {
  if (typeof kind === 'string' && PROBES[kind] !== undefined) return { kind, probe: PROBES[kind] }
  if (typeof baseURL !== 'string' || baseURL === '') return undefined
  let host
  try { host = new URL(baseURL).hostname } catch { return undefined }
  const hit = KNOWN_VENDORS.find((vendor) => vendor.match.test(host))
  return hit === undefined ? undefined : { kind: hit.kind, probe: PROBES[hit.kind] }
}

/** 已接入的供应商路由：settings 描述 → profile 补丁文档 → llm 路由名。 */
function discoverProviders(ctx) {
  const found = new Map()
  const add = (id, name, baseURL, apiKeyEnv) => {
    if (typeof id !== 'string' || id === '') return
    const seen = found.get(id)
    found.set(id, {
      id,
      name: name ?? seen?.name ?? id,
      baseURL: baseURL ?? seen?.baseURL,
      apiKeyEnv: apiKeyEnv ?? seen?.apiKeyEnv,
    })
  }

  try {
    const settings = ctx.get?.('settings')
    for (const descriptor of settings?.describe?.({ redactSecrets: true }) ?? []) {
      const value = descriptor?.value
      const providers = value?.providers ?? (value?.llm !== null && typeof value?.llm === 'object' ? value.llm.providers : undefined)
      if (providers === null || typeof providers !== 'object' || Array.isArray(providers)) continue
      for (const [id, profile] of Object.entries(providers)) add(id, profile?.displayName, profile?.baseURL, profile?.apiKeyEnv)
    }
  } catch {}

  try {
    const documentPath = ctx.get?.('settings')?.documentPath
    const yaml = yamlLoader()
    if (typeof documentPath === 'string' && yaml !== undefined) {
      const document = yaml.load(readFileSync(documentPath, 'utf8'))
      for (const entry of Array.isArray(document) ? document : []) {
        const providers = entry?.config?.providers
        if (providers === null || typeof providers !== 'object' || Array.isArray(providers)) continue
        for (const [id, profile] of Object.entries(providers)) add(id, profile?.displayName, profile?.baseURL, profile?.apiKeyEnv)
      }
    }
  } catch {}

  try {
    for (const provider of ctx.get?.('llm')?.listProviders?.() ?? []) add(provider?.id, provider?.name)
  } catch {}

  return [...found.values()]
}

const DEEPSEEK_ROUTES = new Set(['deepseek-official', 'deepseek-account'])

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

async function probeSource(ctx, source) {
  const host = hostOf(source.baseURL)
  const key = source.apiKey ?? (source.apiKeyEnv === undefined ? undefined : await resolveSecret(ctx, source.apiKeyEnv))
  if (key === undefined) {
    return { id: source.id, label: source.label, host, ok: false, error: `凭据里没有 ${source.apiKeyEnv ?? 'API Key'}` }
  }
  const vendor = vendorFor(source.baseURL, source.kind)
  if (vendor === undefined) {
    return { id: source.id, label: source.label, host, ok: false, error: '没有已知的余额接口，可在配置里指定 kind 或 baseURL' }
  }
  try {
    const result = await vendor.probe(source.baseURL, key)
    return { id: source.id, label: source.label, host, ok: true, entries: result.entries, note: result.note, guessed: result.guessed === true }
  } catch (error) {
    return { id: source.id, label: source.label, host, ok: false, error: String(error?.message ?? error) }
  }
}

/** 配置的 sources 在前，自动发现且认得厂商的在后；同 id 只留一份。 */
function assembleSources(ctx, config) {
  const sources = []
  const seen = new Set()
  const add = (source) => {
    const id = source.id ?? source.label ?? source.baseURL
    if (id === undefined || seen.has(id)) return
    seen.add(id)
    sources.push({ ...source, id })
  }

  for (const source of Array.isArray(config?.sources) ? config.sources : []) add(source)

  for (const provider of discoverProviders(ctx)) {
    if (DEEPSEEK_ROUTES.has(provider.id)) continue
    if (provider.baseURL === undefined || provider.apiKeyEnv === undefined) continue
    if (vendorFor(provider.baseURL, undefined) === undefined) continue
    add({ id: provider.id, label: provider.name ?? provider.id, baseURL: provider.baseURL, apiKeyEnv: provider.apiKeyEnv })
  }

  return sources
}

async function snapshot(ctx, config) {
  const keyRef = typeof config?.apiKeyRef === 'string' && config.apiKeyRef !== '' ? config.apiKeyRef : DEFAULT_KEY_REF
  const [api, account] = await Promise.all([
    deepseekApiCard(ctx, keyRef),
    deepseekAccountCard(ctx),
  ])
  const sources = await Promise.all(assembleSources(ctx, config).map((source) => probeSource(ctx, source)))
  const handled = new Set([...DEEPSEEK_ROUTES, ...sources.map((source) => source.id)])
  const uncovered = discoverProviders(ctx)
    .filter((provider) => !handled.has(provider.id))
    .map((provider) => ({ id: provider.id, name: provider.name }))
  return { at: Date.now(), api, account, sources, uncovered }
}

export function apply(ctx, config) {
  ctx.webServer.register({
    kind: 'prefix',
    path: '/balance-card',
    handler: async (request, response) => {
      const path = String(request.url ?? '').split('?')[0].replace(/\/+$/, '')
      if (!path.endsWith('/api/state')) {
        response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
        response.end('{"error":"unknown endpoint"}')
        return
      }
      try {
        const forced = request.method === 'POST'
        if (forced || cache.data === undefined || Date.now() - cache.at > CACHE_MS) {
          cache = { at: Date.now(), data: await snapshot(ctx, config ?? {}) }
        }
        response.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify(cache.data))
      } catch (error) {
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: String(error?.message ?? error) }))
      }
    },
  })
}
