# NEXUS CNC 项目说明

## 项目定位

NEXUS CNC 是面向 FANUC 数控设备的本地多机管理平台。单机详情与批量操作共用设备上下文、程序库、任务执行器和审计记录；浅色工程控制台提供设备状态查看、程序版本管理、批准后下发、白名单设置修改，以及 Pi AI 助手和 MCP 接口。

无需实体设备即可使用独立演示工作区。演示提供 12 台虚拟设备、产线与任务流程，数据与真实工作区隔离。真实工作区只展示实际网关结果，调用失败不会伪装成功。

## 系统架构

```text
本机浏览器：统一设备工作台 + AI 气泡
        │ HTTP / 127.0.0.1:3000
        ▼
Web 应用：React / vinext / Cloudflare 本地运行时
        ├── D1：设备、程序版本、任务与审计
        ├── Durable Object：后台逐台执行任务
        ├── MCP Server ← 外部 MCP 客户端
        ├── Node Pi Agent ← 配置的本地或远程模型
        │       └── 经 MCP 调用同一业务服务
        │ Bearer Token / 127.0.0.1:8787
        ▼
NexusCncGateway Windows Service（x86）
        │ 自行提供的授权 FANUC FOCAS2 x86 DLL
        │ Ethernet / TCP 8193（按现场配置）
        ▼
一台或多台 FANUC CNC
```

浏览器不直接访问 CNC，也不持有网关令牌。实际 CNC 由 Windows 网关连接；未配置硬件时可以在开发环境体验演示和 AI。Web 默认只监听本机，当前未实现多用户登录或 RBAC。

## 主要功能

| 入口 | 功能 |
| --- | --- |
| 设备工作台 | 产线筛选、状态与报警、明确勾选操作目标、单机详情、批量预检与提交 |
| 程序库 | Monaco 编辑、导入/从机床获取、检查、不可覆盖版本、批准与明确选机下发 |
| 任务中心 | 单台/批量任务、逐台结果、取消排队项目、结果待核对、操作记录和 CSV |
| 系统设置 | 设备登记、分组、连接能力、演示数据恢复、AI 模型与权限 |
| AI 气泡 | 会话历史、流式 Markdown、工具进度、操作确认卡与任务结果链接 |
| MCP | 29 个业务工具，供内置 Pi 与其他兼容 Agent 调用 |

设备详情包含概览、机床程序、报警与维护；点击设备只改变查看对象，勾选才创建批量操作目标。单台与多台操作使用同一业务规则，最多一批 50 台。

## 程序与任务流程

1. 新建、导入或从 CNC 获取程序，保存为本地版本。
2. 检查程序并批准明确版本；存在阻断错误或版本冲突时拒绝下发。
3. 选择具体设备，预检连接、能力、模式、占用与网关白名单。
4. 确认后创建持久任务，由后台执行器逐台执行。
5. 真实下发后回读并比较规范化内容的 SHA-256，查看逐台结果。

“下发”只传输程序内容，不自动选择程序或启动加工。界面关闭后已受理任务仍由后台执行，应用服务须保持运行。取消仅影响尚未执行的项目；物理写入结果不明时标记“结果待核对”，阻断该设备后续写入，交由本地操作员处理，不盲目重试。

程序编辑提供基础 G-code 检查，不包含刀路仿真或碰撞检测。任务固定目标、程序内容与版本，记录调用来源，并通过请求 ID 保证重复提交不会重复执行。

## AI 与 MCP

内置助手使用真实 Pi SDK 和官方 MCP SDK。平台只给它 CNC 业务工具，不提供 shell、文件编辑或任意 FOCAS 透传。模型可配置 OpenAI 兼容 Chat Completions、OpenAI Responses 或 Anthropic 协议，也可接入支持工具调用的本地模型。

权限包括只读分析、允许演示操作、确认后操作（含真实设备）。执行/下发必须弹出操作确认卡；“确认后操作”模式的每次业务写入均需点击确认。确认绑定环境、目标、版本和参数，不能用聊天中的“确认”替代。真实程序下发与白名单设置修改通过原有业务和网关校验。

外部 Agent 可连接 `/api/mcp`，使用独立 Bearer Token；当前外部令牌的真实工作区仅可读，没有本地人工确认签名时不能执行真实写入。外部 MCP 使用固定客户端身份，尚未实现多租户授权。详见 [AI 与 MCP 接入](agent-and-mcp.md)。

## Windows 网关与硬件边界

网关使用 .NET Framework 4.8，强制 x86。多机配置使用 `Machines` 数组，每台设备独立串行锁及程序/设置白名单；兼容旧 `Machine` 配置，两者不可同时使用。

公共仓库和 ZIP **不含 FANUC/VC++ DLL、预编译 EXE 或旧 EXE 校验文件**。接收方从授权渠道取得兼容 x86 DLL，按[运行库说明](../gateway/windows/NexusFocasGateway/runtime/fanuc-x86/README.md)生成自己的 SHA-256 清单，再在 Windows 执行 `build.cmd` 和服务安装脚本。哈希仅检查文件完整性，不证明许可或机床兼容性。

真实启动、暂停、复位和远程选择程序尚未由网关实现，预检会拒绝；演示支持这些流程，不意味着物理机床能力已接通。本次公开打包未完成 Windows 重新编译或实体多机验收，接入时需逐台验证只读与测试程序号下发。

## 安装与数据

要求 Node.js 22.19 或以上。公共仓库/源码 ZIP 联网安装：

```sh
npm ci
npm run dev:ai
```

打开 `http://127.0.0.1:3000`。本仓库不含依赖缓存、离线安装器、模型权重或厂商 DLL。

D1 自动初始化，业务数据位于 `.wrangler/state/`；AI 凭据与会话在 `.nexus-agent/`；网关令牌在 `.dev.vars` 与网关 `gateway.json`。这些文件不进入公共仓库或分享 ZIP，接收方需生成自己的配置。备份时先停止服务并受控保存凭据、业务数据。

真实设备示例地址在文档中统一使用 `192.0.2.13`（CNC）和 `192.0.2.123`（网卡），均须替换为现场实际地址；Windows 项目目录示例为 `C:\NexusCnc`。

## 主要目录

```text
app/                                      页面、组件与服务端 API
agent/                                    Pi Agent 服务与会话持久化
db/、drizzle/                             数据访问与迁移
lib/                                      统一业务、任务、MCP、网关客户端
worker/                                   后台任务执行器
gateway/windows/NexusFocasGateway/        C# 网关源码、构建与服务脚本
gateway/windows/FocasReadOnlyProbe/       只读连通性工具源码
gateway/windows/FocasCapabilityProbe/     能力探针源码
scripts/                                  开发、验收与依赖维护
tests/                                    业务、MCP、Agent 与 UI 支撑测试
docs/                                     设计、接口、部署与分发说明
```

## 相关文档

- [统一设备工作台](multi-machine-platform.md)
- [AI 与 MCP 接入](agent-and-mcp.md)
- [Windows 部署说明](deployment-guide.md)
- [依赖清单](dependency-inventory.md)
- [分发说明](distribution.md)
- [边缘网关 API](gateway-api.md)
- [FOCAS SDK 能力](focas-sdk-capabilities.md)
