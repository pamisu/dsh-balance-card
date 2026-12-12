# dsh-balance-card

一个 DSH（DeepSeek Harness）Web 插件：把余额摊在设置页和侧边栏上。

- **DeepSeek 两处余额**：账号登录余额 + API Key 余额，**按币种分行**（`balance_infos` / wallet 有几条就显示几条）。
- **其他供应商**：OpenRouter、硅基流动、Kimi/Moonshot 等有公开余额接口的，认出路由就自动查；中转站可以在配置里指一个 `kind`/`baseURL`。
- **未接入清单**：已接入但查不了余额的供应商会被列出来（各家没有统一协议，只能去控制台看），插件不会对不认识的端点乱发请求。

界面两处：

| 位置 | 内容 |
| --- | --- |
| 设置 → 余额 | 所有供应商同一套卡片：DeepSeek 两张 + 其他供应商各一张（失败时主数字「—」+ 一句短原因，完整报错在 tooltip），60 秒自动刷新 |
| 侧边栏底部 | 常驻小条：API Key 余额 / 账号余额，点一下打开设置里的详情 |

数据都走 host 半边的 `/balance-card/api/state`（60 秒缓存，POST 强制刷新），**API Key 只在服务端用，不回传浏览器**。

## 数据来源

| 来源 | 接口 | 凭据 | 币种 |
| --- | --- | --- | --- |
| DeepSeek API Key | `https://api.deepseek.com/user/balance` | `refs.DEEPSEEK_API_KEY`（可改名） | `balance_infos[]` 多币种 |
| DeepSeek 账号登录 | `https://platform.deepseek.com/api/v0/users/get_user_summary` | `records['deepseek-account-platform/default'].payload.token` | normal/bonus wallet 多币种 |
| OpenRouter | `/api/v1/credits`（回退 `/api/v1/key`） | 配置里的 `apiKeyEnv` | USD |
| 硅基流动 | `/v1/user/info`（.cn/.com 均已下线，见下） | 同上 | CNY |
| Kimi / Moonshot | `/v1/users/me/balance` | 同上 | CNY |
| OpenAI 风格账单 | `/dashboard/billing/subscription` + `/usage` | 同上 | USD |
| 其他中转 | `kind: auto` 时按候选路径挨个试 | 同上 | 从返回里猜 |

凭据解析顺序是 **credentials 服务 → `$DSH_HOME/.credentials.yaml`**，所以环境变量里给的 key 也认。

## 目录内容

```
dsh-balance-card/
├── package.json        # 插件清单：dsh.bundle.patch 与 dsh.client.inject
├── cordis.patch.yml    # 往 profile 树里 insert 一个 id=balance-card 的条目
├── lib/index.js        # host 半边：DeepSeek 两处 + 供应商探测 + 缓存
├── lib/client.js       # browser 半边：设置页卡片 + 侧边栏小条
├── install.sh          # 一键装进某个 DSH profile（Linux / macOS / WSL）
└── README.md
```

插件没有外部 npm 依赖：浏览器侧只用宿主给的 `react`，host 侧只用 `js-yaml`（宿主自带，缺失时退化成空凭据，不抛）。

## 安装

前提：装好 DSH 与 pnpm，目标 profile 已存在（`~/.dsh/profiles/<profile>/package.json`）；Web 界面用 `web` profile。

### 一键

```bash
cd dsh-balance-card
chmod +x install.sh
./install.sh            # 装进 web profile
./install.sh tui        # 装进别的 profile
./install.sh web --link # 不复制插件，profile 直接指向当前目录
```

脚本会：复制插件到 `~/.dsh/profiles/<profile>/plugins/dsh-balance-card`（`--link` 跳过）→
`dsh plugin --profile <profile> add file:<路径>` 登记依赖并追加进 `dsh.profile.bundles` → 校验清单。

### 手工

```bash
cp -R dsh-balance-card ~/.dsh/profiles/web/plugins/dsh-balance-card
dsh plugin --profile web add "file:$HOME/.dsh/profiles/web/plugins/dsh-balance-card"
```

或手改 `~/.dsh/profiles/web/package.json`：`dependencies` 加 `"dsh-balance-card": "file:./plugins/dsh-balance-card"`，
`dsh.profile.bundles` 加 `"dsh-balance-card"`，然后在 profile 目录 `pnpm install`。

### 生效

改动只在启动时读：**退出正在跑的 DSH 进程**，再 `dsh --profile <profile>` 重启；浏览器刷新后设置里出现「余额」。

## 配置其他供应商

DeepSeek 两处不用配。要加别的供应商，在 `~/.dsh/profiles/web/cordis.patch.yml` 里给这个条目补 `config`：

```yaml
- id: balance-card
  name: dsh-balance-card
  config:
    apiKeyRef: DEEPSEEK_API_KEY        # 换 DeepSeek API Key 的 ref 名时用
    sources:
      - id: openrouter
        label: OpenRouter
        baseURL: https://openrouter.ai/api/v1
        apiKeyEnv: OPENROUTER_API_KEY  # 这个 ref 要在凭据里存过，或环境变量里有
      - id: relay
        label: 某中转
        baseURL: https://relay.example.com/v1
        apiKeyEnv: RELAY_KEY
        kind: auto                     # 挨个试候选路径并猜字段
```

字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 否 | 去重键，缺省用 `label` / `baseURL` |
| `label` | 建议 | 界面上的名字 |
| `baseURL` | 是 | 该供应商的 API 根，如 `https://api.siliconflow.cn/v1` |
| `apiKeyEnv` | 二选一 | 凭据 ref 名 |
| `apiKey` | 二选一 | 直接写死 key（不推荐，会落在 profile 配置里明文） |
| `kind` | 否 | `openrouter` / `siliconflow` / `moonshot` / `openai-billing` / `auto`；缺省按 `baseURL` host 自动认 |

不写 `kind` 的中转会得到「没有已知的余额接口」而不是瞎请求；`kind: auto` 才会去试候选路径，
试出来的字段会在界面上标「字段自动识别」，**看到数字顺手核一眼**再信它。

## 覆盖与不覆盖

能显示：

- DeepSeek 官方两处（多币种）
- OpenRouter、硅基流动、Kimi/Moonshot
- 抄了 OpenAI 账单接口的中转（`kind: openai-billing`）
- 其他中转（`kind: auto`，要人工核对）

不能显示：**Anthropic、Groq、Fireworks、阿里 DashScope、智谱 GLM 等本来就没有公开余额接口**的供应商——
它们的余额只在各自控制台里，任何客户端都查不到。插件会把它们列进「未接入余额查询」，不至于让你以为漏了。

硅基流动要单独说一句：`/v1/user/info` 已被官方下线，**`.cn` 和 `.com` 两个站现在都返回 `410` / `code 20092`**
（用有效的 `.com` key 实测确认，不是 key 的问题；`/v1/models` 同时是 200，说明 key 本身可用）。
其余候选路径（`/user/balance`、`/account/balance`、`/billing/balance`、`/credits`、`/dashboard/billing/*` 等 20 个）
全部 404，官方文档也还只写着这一个接口。所以硅基流动的余额目前只能去控制台看，卡片会显示这条原因。

另外：路由清单来自 `settings.describe()` / profile 补丁文档 / `llm.listProviders()`，能拿到 `baseURL`
+ `apiKeyEnv` 的才会自动查；拿不到就只报名字。显式 `sources` 永远优先。

## 卸载

```bash
dsh plugin --profile web remove dsh-balance-card
rm -rf ~/.dsh/profiles/web/plugins/dsh-balance-card
```

## 诊断

```bash
curl -s http://127.0.0.1:3080/balance-card/api/state | jq
```

返回 `{at, api, account, sources[], uncovered[]}`。`api`/`account`/每个 source 都是独立的 `ok`/`error`，
一个源挂了不影响别的；`error` 会写清是凭据缺失、HTTP 状态码、登录态失效还是字段不认识。

## 变更记录

- **0.3.0**：统一显示风格——其他供应商从「一行文字」改成和 DeepSeek 同样的卡片（大数字 + 说明 + host），
  失败原因压成短句（`接口已下线（410）` / `key 与站点不匹配（401）` / `缺少对应凭据`），完整报错进 tooltip；
  标题由「DeepSeek 余额」改成「余额」，合计标注为「DeepSeek 合计」并说明其他供应商不计入。
- **0.2.2**：更正 0.2.1 里「`.com` 仍可用」的错误判断——用有效 `.com` key 实测两个站都是 `410`，文案改为「两个站都下线」。
- **0.2.1**：硅基流动接口下线的处理——多候选路径回退，`410` 给出可读原因；
  插件依赖改成 `link:`，profile 里改 `plugins/` 下的源码重启即生效（`file:` 会拷贝一份到 `node_modules`，改了不生效）。
- **0.2.0**：DeepSeek 两处余额按币种分行（多币种）；新增其他供应商探测（OpenRouter / 硅基流动 / Kimi /
  OpenAI 风格账单 / auto）；新增「未接入」清单；凭据优先走 credentials 服务（环境变量层也认）。
- **0.1.0**：账号登录余额 + API Key 余额并排，60 秒刷新。
