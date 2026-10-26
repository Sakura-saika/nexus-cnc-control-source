# 源码依赖与环境准备

此仓库只发布源码，依赖通过 package-lock.json 恢复；不提供离线缓存、安装器或桌面封装。

## Web 与 Agent

- Node.js 22.19 或以上版本、npm。
- 执行 npm ci 安装锁定依赖，npm run dev:ai 联合启动 Web 与 Agent。
- React、vinext/Vite、Cloudflare Workers、Monaco、Pi Agent 与 MCP SDK 的具体版本以 package.json 和锁文件为准。
- AI 模型服务和凭据由使用方自行配置，详见 [AI 与 MCP](agent-and-mcp.md)。

## Windows 网关

- Windows x64、.NET Framework 4.8 与系统提供的 x86 C# 编译器。
- 使用 gateway/windows/NexusFocasGateway/build.cmd 从源码构建。
- 兼容的 FOCAS x86 DLL 需从 FANUC/OEM 授权渠道获取；源码仓库不包含厂商二进制。
- 依照 [运行库说明](../gateway/windows/NexusFocasGateway/runtime/fanuc-x86/README.md) 为自己提供的 DLL 生成哈希清单。
- configure.ps1、verify-runtime.ps1 和 install-service.ps1 用于本地配置、校验和服务安装。

## 本地运行数据

.dev.vars、实际 gateway.json、.nexus-agent、.wrangler、node_modules、dist 和 outputs 均不进入源码交付。设备和业务数据需按现场要求单独备份。

完整步骤见 [部署指南](deployment-guide.md)，交付范围见 [公共源码范围](distribution.md)。
