/**
 * dsh-balance-card —— browser half.
 *
 * 两处界面：
 *   1. 设置 → 余额：DeepSeek 两张卡（各自按币种分行）+ 其他供应商一行一个，
 *      60 秒自动刷新，可手动刷新。
 *   2. 侧边栏底部常驻小条：两个主余额，随时可见，点一下打开设置里的详情。
 * 数据都来自 host 半边的 /balance-card/api/state（host 侧已做 60 秒缓存）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-balance-card',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    const name = 'balance-card'
    const inject = ['slots']
    const STATE_PATH = '/balance-card/api/state'
    const REFRESH_MS = 60_000

    const CARD = {
      flex: '1 1 0',
      minWidth: 200,
      border: '1px solid rgba(127,127,127,0.25)',
      borderRadius: 12,
      padding: '14px 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: 6,
    }
    const LABEL = { fontSize: 12, opacity: 0.62, letterSpacing: 0.2 }
    const AMOUNT = { fontSize: 26, fontWeight: 600, fontVariantNumeric: 'tabular-nums', lineHeight: 1.15 }
    const NOTE = { fontSize: 12, opacity: 0.66 }
    const ERR = { fontSize: 12, color: '#d93025', lineHeight: 1.4 }

    const SYMBOLS = { CNY: '¥', USD: '$', EUR: '€', GBP: '£', HKD: 'HK$', JPY: 'JP¥' }

    function money(value, code) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const currency = String(code ?? 'CNY').toUpperCase()
      const symbol = SYMBOLS[currency]
      return symbol === undefined ? `${currency} ${value.toFixed(2)}` : symbol + value.toFixed(2)
    }

    /** host 现在给 entries 数组；老格式的 {total,currency} 也认。 */
    function entriesOf(node) {
      if (node === undefined || node === null) return []
      if (Array.isArray(node.entries) && node.entries.length > 0) return node.entries
      if (typeof node.total === 'number') return [{ currency: node.currency ?? 'CNY', total: node.total, granted: node.granted, toppedUp: node.toppedUp, spent: node.spent }]
      return []
    }

    function clock(at) {
      if (typeof at !== 'number') return ''
      try { return new Date(at).toLocaleTimeString() } catch { return '' }
    }

    async function fetchState(force) {
      const response = await fetch(STATE_PATH, {
        method: force ? 'POST' : 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    }

    /** 共享取数：60 秒轮询一次，返回 { data, failure, busy, reload }。 */
    function useBalance() {
      const [data, setData] = React.useState(undefined)
      const [failure, setFailure] = React.useState('')
      const [busy, setBusy] = React.useState(false)

      const reload = React.useCallback(async (force) => {
        setBusy(true)
        try {
          setData(await fetchState(force))
          setFailure('')
        } catch (error) {
          setFailure(String(error && error.message ? error.message : error))
        } finally {
          setBusy(false)
        }
      }, [])

      React.useEffect(() => {
        reload(false)
        const timer = setInterval(() => reload(false), REFRESH_MS)
        return () => clearInterval(timer)
      }, [reload])

      return { data, failure, busy, reload }
    }

    /** 设置面板是由 shell 拥有的模态框，这里用命令自己的快捷键把它叫出来。 */
    function openSettings() {
      const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.platform ?? '')
      const withAlt = typeof navigator !== 'undefined' && !/Electron/u.test(navigator.userAgent ?? '')
      const fire = (type) => {
        const event = new KeyboardEvent(type, {
          key: ',', code: 'Comma', keyCode: 188, which: 188,
          bubbles: true, cancelable: true,
          ctrlKey: !isMac, metaKey: isMac, altKey: withAlt,
        })
        ;(document.activeElement ?? document.body).dispatchEvent(event)
      }
      try { fire('keydown'); fire('keyup'); return true } catch { return false }
    }

    /** 多币种：主数字用第一条，其余币种在下面各占一行。 */
    function currencyRows(entries) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
        entries.map((entry) => h('div', {
          key: entry.currency,
          style: { ...NOTE, display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 11 },
        },
          h('span', null, entry.currency),
          h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, money(entry.total, entry.currency)),
        )),
      )
    }

    /** 失败原因压成一句短的；完整报错挂在 title 上，卡片高度不被技术细节撑开。 */
    function shortError(text) {
      const error = String(text ?? '')
      if (/已下线|deprecated/u.test(error)) return '接口已下线（410）'
      if (/401|不接受/u.test(error)) return 'key 与站点不匹配（401）'
      if (/凭据里没有/u.test(error)) return '缺少对应凭据'
      if (/没有已知的余额接口/u.test(error)) return '没有已知的余额接口'
      if (/timeout|aborted|超时/iu.test(error)) return '请求超时'
      return error === '' ? '不可用' : (error.length > 24 ? `${error.slice(0, 24)}…` : error)
    }

    function card(title, subtitle, data, detail, tooltip) {
      const entries = entriesOf(data)
      const ok = data !== undefined && data !== null && data.ok === true && entries.length > 0
      const primary = entries[0]
      return h('div', { style: CARD, title: tooltip === undefined ? title : `${title}\n${tooltip}` },
        h('div', { style: LABEL }, title),
        h('div', { style: { ...AMOUNT, opacity: ok ? 1 : 0.4 } }, ok ? money(primary.total, primary.currency) : '—'),
        ok && entries.length > 1 ? currencyRows(entries) : null,
        ok
          ? h('div', { style: NOTE }, detail(entries))
          : h('div', { style: ERR }, shortError(data && data.error)),
        h('div', { style: { ...NOTE, fontSize: 11 } }, subtitle),
      )
    }

    function detailLines(entries, build) {
      return entries.map((entry) => build(entry)).join(' · ')
    }

    /** 其他供应商也用同一张卡：样式一致，失败时主数字是 —，原因压成一句短话。 */
    function sourceCard(source) {
      const entries = entriesOf(source)
      const detail = [source.note, ...entries.map((entry) => entry.note)].filter(Boolean).join(' · ')
      return card(
        source.label ?? source.id ?? '供应商',
        source.host ?? '',
        source,
        () => detail,
        source.error,
      )
    }

    function BalanceSection() {
      const { data, failure, busy, reload } = useBalance()

      const sources = data !== undefined && data !== null && Array.isArray(data.sources) ? data.sources : []
      const uncovered = data !== undefined && data !== null && Array.isArray(data.uncovered) ? data.uncovered : []

      const header = h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 4 } },
        h('div', { style: { fontSize: 15, fontWeight: 600 } }, '余额'),
        h('div', { style: { ...NOTE, flex: 1 } }, data && data.at ? `更新于 ${clock(data.at)}` : ''),
        h('button', {
          type: 'button',
          onClick: () => reload(true),
          disabled: busy,
          style: {
            fontSize: 12, padding: '4px 10px', borderRadius: 8,
            border: '1px solid rgba(127,127,127,0.3)', background: 'transparent',
            color: 'inherit', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.5 : 1,
          },
        }, busy ? '刷新中…' : '刷新'),
      )

      const cards = h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
        card('API Key', 'api.deepseek.com/user/balance', data && data.api,
          (entries) => detailLines(entries, (d) => `${d.currency} 赠送 ${money(d.granted, d.currency)} · 充值 ${money(d.toppedUp, d.currency)}`)),
        card('账号登录', 'platform.deepseek.com', data && data.account,
          (entries) => detailLines(entries, (d) => `${d.currency} 赠送 ${money(d.granted, d.currency)} · 消费 ${money(d.spent, d.currency)}`)),
        sources.map((source) => sourceCard(source)),
      )

      const notes = uncovered.length > 0 || (sources.length === 0 && uncovered.length > 0)
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
            uncovered.length > 0
              ? h('div', { style: { ...NOTE, fontSize: 11 } },
                  `未接入余额查询：${uncovered.map((item) => item.name ?? item.id).join('、')}（这些供应商没有公开的余额接口，只能去各自控制台看）`)
              : null,
            sources.length === 0 && uncovered.length > 0
              ? h('div', { style: { ...NOTE, fontSize: 11 } },
                  '想接入已知厂商或中转站的余额，在 profile 的 balance-card 配置里加 sources，见 README。')
              : null,
          )
        : null

      const totals = new Map()
      for (const node of [data && data.api, data && data.account]) {
        for (const entry of entriesOf(node)) {
          if (typeof entry.total !== 'number') continue
          totals.set(entry.currency, (totals.get(entry.currency) ?? 0) + entry.total)
        }
      }
      const foot = totals.size > 0
        ? h('div', { style: { ...NOTE, fontSize: 12 } },
            `DeepSeek 合计 ${[...totals].map(([code, value]) => money(value, code)).join(' · ')}（两处余额分别计算，互不通用；其他供应商各自独立，不计入）`)
        : null

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 0' } },
        header, cards, notes, foot,
        failure ? h('div', { style: ERR }, `读取失败：${failure}`) : null,
      )
    }

    /** 侧边栏底部常驻小条：一行两个余额，点击打开设置里的详情。 */
    function BalanceChip(props) {
      const { data, failure } = useBalance()
      const api = data && data.api && data.api.ok === true ? entriesOf(data.api)[0] : undefined
      const account = data && data.account && data.account.ok === true ? entriesOf(data.account)[0] : undefined
      const sources = data !== undefined && data !== null && Array.isArray(data.sources) ? data.sources : []
      const extra = sources.filter((source) => source.ok === true)

      const item = (label, entry) => h('span', {
        style: { display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 },
      },
        h('span', {
          style: {
            width: 6, height: 6, borderRadius: '50%', flex: '0 0 auto',
            background: entry ? '#1f9d55' : '#d93025',
            boxShadow: entry ? '0 0 0 3px rgba(31,157,85,0.12)' : '0 0 0 3px rgba(217,48,37,0.12)',
          },
        }),
        h('span', { style: { opacity: 0.55, fontSize: 11, lineHeight: 1 } }, label),
        h('span', {
          style: {
            fontVariantNumeric: 'tabular-nums',
            fontWeight: 600,
            fontSize: 12,
            lineHeight: 1,
            color: entry ? 'inherit' : '#d93025',
          },
        }, entry ? money(entry.total, entry.currency) : '—'),
      )

      const divider = h('span', {
        style: { width: 1, height: 12, background: 'rgba(127,127,127,0.18)', flex: '0 0 auto' },
      })

      const tip = [
        'API Key：' + (api ? money(api.total, api.currency) : '不可用'),
        '账号：' + (account ? money(account.total, account.currency) : '不可用'),
        ...extra.map((source) => {
          const entry = entriesOf(source)[0]
          return `${source.label ?? source.id}：${entry ? money(entry.total, entry.currency) : '不可用'}`
        }),
        failure ? `读取失败：${failure}` : '',
        '点击查看详情',
      ].filter(Boolean).join('\n')

      return h('div', {
        role: 'button',
        tabIndex: 0,
        title: tip,
        onClick: () => props.open && props.open(),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); props.open && props.open() }
        },
        style: {
          margin: '2px 2px 6px',
          padding: '6px 10px',
          border: '1px solid rgba(127,127,127,0.16)',
          borderRadius: 9,
          background: 'rgba(127,127,127,0.06)',
          color: 'inherit',
          font: 'inherit',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          width: 'auto',
          boxSizing: 'border-box',
          transition: 'background .15s ease, border-color .15s ease',
        },
        onMouseEnter: (event) => {
          event.currentTarget.style.background = 'rgba(127,127,127,0.12)'
          event.currentTarget.style.borderColor = 'rgba(127,127,127,0.28)'
        },
        onMouseLeave: (event) => {
          event.currentTarget.style.background = 'rgba(127,127,127,0.06)'
          event.currentTarget.style.borderColor = 'rgba(127,127,127,0.16)'
        },
      },
        item('API', api),
        divider,
        item('账号', account),
      )
    }

    function apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'balance-card',
        order: 44,
        label: () => '余额',
      }, BalanceSection))

      ctx.inject(['layout'], (layoutCtx) => {
        layoutCtx.slots.inject('sidebar.footer.action', () => layoutCtx.slots.register({
          name: 'sidebar.footer.action',
          id: 'balance-card-chip',
          order: 90,
          inject: () => ({ open: openSettings }),
        }, BalanceChip))
      })
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = name
    return module.exports
  },
})
