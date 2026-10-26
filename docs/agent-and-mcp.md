# AI 助手与 MCP 接入

平台使用 Pi SDK 作为内置 Agent 引擎，使用官方 MCP TypeScript SDK 暴露业务工具。React 助手、HTTP API 与外部 MCP 客户端共用平台业务规则和后台任务执行器。

## 本机启动

要求 Node.js **22.19 或以上**。在项目根目录运行：

```sh
npm ci
npm run dev:ai
```

打开 `http://127.0.0.1:3000`，进入 **系统设置 → AI 助手**。填写供应商协议、模型 ID、模型接口地址及所需 API Key，保存后点击“验证连接”。右下角气泡打开助手；支持固定右栏、会话历史及窄屏全屏布局。

`dev:ai` 同时启动控制台和独立 Node Agent 服务（默认端口 4318）。首次运行自动生成三个不同的随机令牌到已忽略提交的 `.dev.vars`，不打印令牌，保留已有网关配置。端口被占用时退出，不会偷偷切换端口导致 Agent 连错平台。

自定义端口（macOS/Linux）：

```sh
NEXUS_PORT=3110 AGENT_PORT=4320 npm run dev:ai
```

PowerShell：

```powershell
$env:NEXUS_PORT="3110"
$env:AGENT_PORT="4320"
npm run dev:ai
```

默认 `npm run dev` 仍可独立启动工作台；未启动 Agent 时，助手明确显示服务未连接。只启动 Agent 可用 `npm run agent`，它读取 `.dev.vars`；自定义平台地址需设置 `PLATFORM_MCP_URL`。

## 模型配置与会话

支持 OpenAI 兼容 Chat Completions、OpenAI Responses、Anthropic 三种协议。模型 ID 由实际供应商提供，不内置不可验证的默认模型。兼容本地模型端点（例如 `http://127.0.0.1:11434/v1`），无认证的本地端点可不填 Key；远程地址必须为 HTTPS。模型需要支持工具调用。

凭据保存在 `.nexus-agent/settings.json`，会话存储在 `.nexus-agent/sessions` 与 `.nexus-agent/pi-sessions`。该目录被 Git 忽略，Unix 下根目录权限 0700，平台保存的设置与会话摘要文件权限 0600；独立 Agent 进程以 umask 0077 创建后续文件，Pi 原生会话还受父目录保护。这是操作系统文件权限保护，并非加密密钥库。Windows 部署应限制目录 ACL。浏览器只收到“是否已配置凭据”，不回显或持久化 Key。供应商或地址改变时不会复用旧 Key，需要重新填写。

每个会话绑定一个演示/真实环境，发送时保存选中设备与当前页面快照。切换环境会显示对应环境的会话，不会把旧目标带入新环境。会话恢复使用 Pi 自身持久化历史；服务重启后不会自动重放中断的工具操作。

内置助手只加载 CNC 工具，不加载终端、文件编辑、项目技能或用户 `~/.pi` 扩展。一次运行最多 20 轮，每段模型执行最多 3 分钟；等待操作员确认期间暂停执行计时，确认卡 5 分钟后失效。同一会话不接受重叠消息，同时最多运行 4 个会话。更改配置前需停止正在执行的会话。

**停止生成只停止 Agent。** 已提交任务由平台后台执行；任务取消只取消排队项目，不等于暂停机床。工具提交卡片提供任务中心链接，最终结果以逐台状态为准。

使用外部模型时，用户消息以及工具读取的设备、程序或日志内容会发送到所配置的模型服务；若需数据仅留本机，配置本地模型端点。

## 权限范围

| 入口/策略 | 演示环境 | 真实设备 |
| --- | --- | --- |
| 内置助手：只读分析（默认） | 查询、分析、预检 | 查询、分析、预检 |
| 内置助手：允许演示操作 | 普通业务写入；执行/下发逐次确认 | 只读 |
| 内置助手：确认后操作 · 含真实设备 | 每次写入人工确认 | 每次写入人工确认 |
| 外部 MCP 令牌 | 查询与业务写操作 | 只读 |

真实程序下发与白名单设置写入可由内置助手发起，操作员确认后使用平台现有执行链路。真实启动、暂停、复位及远程选择程序仍未接入网关，预检会明确拒绝；权限放开不会制造这些硬件能力。结果待核对的任务必须由本地操作员在任务中心处理，Agent 只能查询待核对项。

当前仍是**本机操作员平台**，没有多用户登录/RBAC。默认仅监听回环地址。AI 代理拒绝非本机 Host、跨源请求和重定向；不要直接向公网或局域网开放现有 HTTP API。非本机 AI 代理只有显式配置 `AI_ALLOWED_ORIGIN` 才可使用，且部署者须先提供可信反向代理认证。远程正式部署需要独立可访问的 Agent 服务，不能在云 Worker 中使用 `127.0.0.1` 连接开发电脑。

## 逐次确认与流式显示

在“确认后操作”策略下，每次业务写入均先显示确认卡。任何策略下的执行/下发都需要二次确认；预检失败时不申请执行。卡片绑定当前会话、环境、工具、全部目标、程序 ID/版本和完整参数，操作员可展开核对，点击确认或拒绝。聊天中输入“确认”不能替代点击。修改参数必须重新发起确认。

确认决定先保存，再由独立 Agent 服务签发 60 秒 HMAC 凭证（验证最多接受 120 秒寿命），使用独立于两种 MCP Bearer 的 `AGENT_SERVICE_TOKEN`。凭证通过服务端请求头传递，不进入模型、前端或聊天历史。MCP 再次验证完整参数摘要；任务/审计记录 `approvalId`。重复点击拒绝，网络重试由原有 requestId 幂等规则保护；拒绝、超时、停止或重启不会自动继续。真实提交/执行仍检查程序批准状态、版本、设备模式、白名单与活动任务。

浏览器通过同源 SSE 接收增量快照，约 100ms 更新变化内容；连接异常时回退轮询。助手回答支持 Markdown 标题、列表、表格、引用、链接和代码块，未闭合的流式代码块可增量显示。模型生成的 HTML 不执行，外部图片不自动加载。

## 外部 MCP 客户端

入口为当前平台的 `/api/mcp`，使用 **Streamable HTTP**。不同 MCP 客户端配置格式不同，应设置：

```json
{
  "url": "http://127.0.0.1:3000/api/mcp",
  "headers": {
    "Authorization": "Bearer <.dev.vars 中的 PLATFORM_MCP_TOKEN>"
  }
}
```

令牌仅在客户端受保护的配置/环境变量中使用。不要把 `PLATFORM_MCP_AGENT_TOKEN` 发给外部客户端；该令牌专供内置 Pi 服务。`AGENT_SERVICE_TOKEN` 用于平台代理与 Node 服务之间的认证及内置助手的确认签名，必须与两种 MCP Bearer 不同。外部客户端不能仅凭 MCP 令牌确认真实写入。

当前只有一个外部客户端身份（`external-mcp`），不是多租户授权系统。多个外部客户端共享令牌时会共享该身份和幂等范围。可传可选 `X-Nexus-Session-Id` 用于追踪，但它不改变权限或主体身份。

已开放 **29 个工具**，完整 JSON Schema 与中文说明见系统设置中的工具清单或 `GET /api/ai/tools`：

| 分类 | 工具 |
| --- | --- |
| 设备 | `machines_list/get/register/remove/sync` |
| 工程 | `engineering_read`、`machine_program_read/pull/select`、`settings_update` |
| 程序 | `programs_list/read/create/update/validate/approve`、`deployments_list` |
| 分组 | `groups_list/create/assign` |
| 执行 | `operations_preview/submit` |
| 任务 | `jobs_list/get/cancel/reconciliation` |
| 审计 | `audit_query` |
| 演示 | `demo_mode_set/reset` |

所有工具明确传入 `mode`。写操作携带 8–80 位、由字母数字与连字符组成的 `requestId`。幂等范围为 **工作区 + source + clientId + requestId**；同键重试参数必须相同，不得用新键重试结果不明的物理写入。程序保存/审批携带期望版本，下发还需固定 `programId` 和 `expectedProgramVersion`。

典型流程：`machines_list` → `programs_read` → `operations_preview` → `operations_submit` → `jobs_get`。提交返回 `jobId` 只是受理回执，不能当作完成证明。列表默认分页，不返回所有程序全文。

其他 Agent 可以直接连接这个 MCP Server，不必先通过内置 Pi。当前没有额外实现 Agent 互相委派任务的编排系统，也没有任意第三方 MCP Server 配置入口。

## 开发与验证

```sh
npm run typecheck
npm run lint
npm run test:unit
npm test
```

本机联合服务启动且尚未配置真实模型时，可执行：

```sh
NEXUS_TEST_URL=http://127.0.0.1:3000 node scripts/verify-agent-api.mjs
```

这会启动明确标识的本地模型测试夹具，经**实际 Pi SDK → MCP HTTP → 统一业务服务 → 后台任务执行器**申请复位两台待机虚拟设备，仅对本次脚本明确绑定的演示请求确认，再查询完成结果。会留下标注为软件验收的演示任务和会话；结束后恢复未配置模型状态，不调用外部付费模型或实体 CNC。已有用户模型/凭据时拒绝覆盖。

实现入口：`agent/pi-runtime.mjs`、`agent/server.mjs`、`lib/mcp-tools.ts`、`lib/mcp-server.ts`、`lib/platform-service.ts`、`app/components/AiAssistant.tsx`。
