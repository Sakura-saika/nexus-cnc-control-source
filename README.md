# NEXUS CNC

2026-12-10 中文支持更新：增加 NC 文件编码选择与预览、逐机编码配置、写入前字符预检及严格回读。新 Web 的真实下发需要同时升级网关；完整配置、接口与兼容性边界见 [中文程序支持说明](docs/chinese-program-support.md)。

面向 FANUC 数控设备的多机管理平台。用一套浅色工业工作台管理设备、NC 程序、批量任务与操作记录，并通过 Pi Agent 和 MCP 提供可追踪、需确认的 AI 操作入口。

没有机床也可以运行：默认演示环境包含 12 台虚拟设备和 3 条产线，可体验程序检查、批准、下发、启动、暂停、复位及逐台任务结果。演示与真实设备的数据独立存储。

本仓库提供 Web、Agent 与 Windows FOCAS 网关源码，不包含离线打包、桌面可执行封装、安装器和预编译二进制。网关的常规源码编译及配置脚本保留。

## 主要功能

- **统一设备工作台**：按产线筛选、多选设备、查看状态、报警、机床程序与维护信息；单台和批量操作共用业务规则。
- **NC 程序库**：Monaco 编辑、文件导入、基础 G-code 检查、版本保存和批准；下发固定已批准版本，保留逐机部署记录。
- **物料派发**：本地按设备与物料匹配已发布方案，也可接收外部系统请求；固定程序版本、本地逐次确认、同号冲突阻断、仅保存和回读验证。外部未配置时本地仍可独立使用。
- **后台任务与审计**：异步执行、逐台预检与结果、重复请求保护、设备占用互斥、结果待核对与操作来源追踪。
- **AI 助手**：Pi SDK 驱动，设置页面与浮动对话框；支持历史会话、SSE 流式 Markdown、工具调用展示和操作确认卡。
- **MCP 接入**：29 个业务工具，覆盖设备、程序、分组、任务与审计；其他 Agent 可以使用 Streamable HTTP 连接。
- **Windows 网关**：提供 C# x86 源码、构建和 Windows 服务安装脚本，通过 FANUC FOCAS2 接入设备，支持多机配置和逐机白名单。

## 快速体验

需要 **Node.js 22.19 或以上**及 npm。获取项目后，在项目根目录执行；以下命令适用于 Windows PowerShell、macOS 和 Linux：

```sh
npm ci
npm run dev:ai
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。无需网关即可使用演示工作区；配置模型后才能使用 AI 对话。

进入 **系统设置 → AI 助手**，填写模型协议、模型 ID、接口地址和所需 API Key，保存并验证连接。支持 OpenAI 兼容 Chat Completions、OpenAI Responses 和 Anthropic 协议，模型需支持工具调用。

联合启动命令会生成本机访问令牌到 `.dev.vars`，启动 Web 控制台与独立 Node Agent 服务。默认端口分别为 `3000` 和 `4318`；端口调整及独立启动见 [AI 与 MCP 使用说明](docs/agent-and-mcp.md)。模型凭据与会话保存在不提交 Git 的 `.nexus-agent/` 中。

## 架构

```text
浏览器：设备工作台 / 程序库 / 任务中心 / 设置 / AI 对话
                         │
                         ▼
                  Web API 与统一业务服务
                    │             ▲
                    │             │ MCP
                    │       Pi Agent / 外部 Agent
                    ▼
          D1 数据存储 + Durable Object 后台任务
                    │
                    ▼
       Windows x86 FOCAS 网关（本机 HTTP + Token）
                    │ FANUC FOCAS2
                    ▼
               多台 FANUC CNC
```

前端使用 React、TypeScript、vinext/Vite 与 Monaco；应用运行于 Cloudflare Workers 本地运行时，使用 D1 和 SQLite Durable Object 持久化业务数据与任务。Pi Agent 是独立 Node 进程，通过与外部客户端相同的 MCP 业务工具访问平台。

## 真实设备与权限

| 能力 | 演示环境 | 真实设备 |
| --- | --- | --- |
| 状态、报警、程序目录和内容查询 | 支持 | 通过 Windows 网关读取 |
| 已批准程序下发 | 支持 | 需网关程序号白名单，上传后回读校验 |
| 设置写入 | 支持 | 仅限网关明确开放的宏变量白名单，写入后回读 |
| 启动、暂停、复位、远程选择加工程序 | 支持演示流程 | 当前网关未实现 |

AI 默认只读，可在设置中切换“允许演示操作”或“确认后操作 · 含真实设备”。内置助手在确认后操作策略下，每次写入均需人工确认；执行与下发在任何可写策略下都需二次确认。确认不会绕过版本、白名单、设备状态与网关能力检查。外部 MCP 客户端当前对真实设备保持只读。

**程序下发仅传输程序内容，不会自动选择程序或启动加工。** 基础 G-code 检查不包含刀路仿真或碰撞检测。真实设备集成需要现场验证；软件演示与自动化测试不能替代机床验收。

平台目前面向本机操作员，没有多用户登录/RBAC。默认使用回环地址；不要将现有 HTTP 服务直接公开到互联网或局域网。

## Windows 网关

源码位于 [`gateway/windows/NexusFocasGateway`](gateway/windows/NexusFocasGateway)。目标环境为 Windows 10 x64 与 .NET Framework 4.8，网关进程以 x86 运行。在 Windows 网关目录执行 `build.cmd` 构建，再按 [网关说明](gateway/windows/NexusFocasGateway/README.md) 和 [部署指南](docs/deployment-guide.md) 配置并安装服务。

公开交付包含网关源码与脚本，不包含预编译网关 EXE、FANUC/OEM 专有 DLL、SDK 示例程序或未获再分发授权的运行库。连接真实设备前，请从合法授权来源取得兼容的 FOCAS x86 运行库，并按运行库说明完成校验。Node.js、.NET Framework 与 Windows 安装程序也需自行准备。

## 开发验证

```sh
npm run typecheck
npm run lint
npm run test:unit
```

在 macOS/Linux 可运行 `npm test` 完成构建和全量测试。Windows PowerShell 的构建命令及部署步骤见 [部署指南](docs/deployment-guide.md)。涉及真实 FOCAS 连接的验证必须在具备授权运行库和设备的 Windows 环境执行。

## 文档

- [项目总结与完整 API 文档](docs/api-reference.md)
- [SDK 接入指南](docs/sdk-integration.md)
- [物料派发使用与 API 接入](docs/material-dispatch-api.md)
- [机床与物料驱动的完整设计](docs/material-dispatch-design.md)
- [统一设备工作台与演示流程](docs/multi-machine-platform.md)
- [AI 助手、确认机制与 MCP 接入](docs/agent-and-mcp.md)
- [Windows 网关与部署](docs/deployment-guide.md)
- [网关 API](docs/gateway-api.md)
- [FOCAS 能力与开放范围](docs/focas-sdk-capabilities.md)
- [项目结构与业务说明](docs/project-guide.md)
- [依赖与环境准备](docs/dependency-inventory.md)
- [公共源码范围](docs/distribution.md)
