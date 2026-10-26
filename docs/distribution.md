# 公共源码范围

本仓库发布当前 Web 控制台、Pi Agent、MCP 服务、Windows FOCAS 网关、配置示例、测试、文档及依赖锁文件。网关常规编译和服务配置脚本属于源码开发流程。

不包含离线打包、桌面 EXE 封装、便携运行时、系统安装器、依赖缓存、构建产物、FANUC/OEM 专有 DLL、现场 NC 程序、运行数据库、会话、日志或真实连接凭据。

## 获取和启动

安装 Node.js 22.19 或以上版本后，在源码目录执行：

```sh
npm ci
npm run dev:ai
```

浏览器打开 http://127.0.0.1:3000。默认演示工作区无需机床。连接真实设备前按 [部署指南](deployment-guide.md) 配置授权 FOCAS 运行库及现场地址；AI 模型凭据在系统设置中自行填写。

本仓库从当前源码快照建立独立历史，不携带原工作目录的运行数据和历史二进制文件。GitHub 下载的源码 ZIP 不包含 Git 历史；需要版本记录时使用 git clone。

模型凭据、实际 gateway.json、.dev.vars、.wrangler 和 .nexus-agent 均不得提交。第三方组件遵循各自许可；公开源码不授予 FANUC/OEM 专有软件的使用或再分发权。
