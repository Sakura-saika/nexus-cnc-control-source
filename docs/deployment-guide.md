# NEXUS CNC Windows 部署说明

## 1. 部署目标

本文所有 `192.0.2.13`、`192.0.2.123` 均为文档示例地址，**必须替换为现场实际 CNC 地址与网卡地址**，不可直接作为现场网络配置。项目目录 `C:\NexusCnc` 可按需调整。

本说明适用于把 Web 应用和 FOCAS2 网关同时部署到一台 Windows 10 x64 计算机。浏览器、Web 应用和网关都在本机通信，只有网关通过 CNC 专用以太网访问机床。

| 服务 | 地址 |
| --- | --- |
| Web 应用 | `http://127.0.0.1:3000` |
| FOCAS 网关 | `http://127.0.0.1:8787` |
| FANUC CNC | `192.0.2.13:8193` |
| Windows CNC 网卡 | `192.0.2.123/24` |

建议把完整项目目录放到：

```text
C:\NexusCnc
```

网关安装脚本会把实际运行文件复制到：

```text
C:\ProgramData\NexusCncGateway
```

## 2. 部署前准备

Windows 计算机需要具备：

- Windows 10 x64 和管理员权限。
- .NET Framework 4.8（Release 值至少为 `528040`）。
- Node.js 22.23.1 和 npm 10.9.8；Pi Agent 接入后的最低 Node.js 要求为 22.19.0。AI 服务配置见 [AI 与 MCP 接入](agent-and-mcp.md)。
- 一块连接 CNC 网段的有线网卡。
- 项目源码、锁文件与完整 Windows 网关源码。
- 从 FANUC/OEM 等授权渠道获取的兼容 x86 FOCAS DLL 及其合法运行时依赖。

公共源码仓库不含 npm 缓存、离线安装器、FOCAS/VC++ DLL 或预编译 EXE。Windows、.NET Framework 和 Node.js 安装程序均需自行准备。完整范围见[依赖清单](dependency-inventory.md)。

在 PowerShell 中检查环境：

```powershell
node --version
npm --version
(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full').Release
```

要求 Node.js 至少 22.19.0，项目开发环境使用 Node.js 22.23.1 与 npm 10.9.8；.NET Release 不低于 `528040`。

## 3. 配置 CNC 专用网卡

先以管理员身份打开 PowerShell，查看网卡并确认实际连接 CNC 的有线网卡：

```powershell
Get-NetAdapter | Format-Table Name, InterfaceDescription, Status, LinkSpeed, ifIndex
```

下面的命令只用于示例。必须把 `以太网` 改成正确网卡名称，并把文档地址替换为现场实际地址后，再执行地址配置：

```powershell
$cncNic = Get-NetAdapter -Name '以太网'
$cncNic | Format-Table Name, InterfaceDescription, Status, LinkSpeed, ifIndex

Get-NetIPAddress -InterfaceIndex $cncNic.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
New-NetIPAddress -InterfaceIndex $cncNic.ifIndex -IPAddress 192.0.2.123 -PrefixLength 24
```

CNC 网卡不要设置默认网关和 DNS。若该网卡已存在其他静态 IPv4 地址，应先由现场网络负责人确认再调整，不要直接删除不明配置。

验证机床端口：

```powershell
Test-NetConnection 192.0.2.13 -Port 8193
```

只有 `TcpTestSucceeded` 为 `True` 时，才继续测试 FOCAS。

## 4. 安装 FOCAS 网关

### 4.1 准备授权 DLL、构建网关并校验

公开分发不包含 EXE 和 DLL。先按[运行库说明](../gateway/windows/NexusFocasGateway/runtime/fanuc-x86/README.md)取得授权 x86 DLL，放入 `runtime\fanuc-x86` 并生成自己的 `DEPENDENCIES.sha256`。仓库不提供现场运行库哈希；请为自己取得的授权运行库生成清单。哈希只验证完整性，不代表授权或兼容性。

打开 PowerShell，从当前源码构建：

```powershell
cd C:\NexusCnc\gateway\windows\NexusFocasGateway
Set-ExecutionPolicy -Scope Process Bypass
.\build.cmd
if ($LASTEXITCODE -ne 0) { throw 'Gateway build failed' }
.\verify-runtime.ps1
```

构建生成 `release\windows-x86\NexusFocasGateway.exe` 及其 SHA-256；校验脚本检查你实际提供的全部 DLL。任何缺失、哈希不一致或非 x86 文件都必须先处理。实际 CNC 兼容性需在目标现场验证。

### 4.2 生成配置

只读运行时，不开放任何程序上传：

```powershell
.\configure.ps1 -MachineHost 192.0.2.13
```

如果要先对白名单测试程序 `O7777` 开放上传：

```powershell
.\configure.ps1 -MachineHost 192.0.2.13 -AllowedProgramNumbers 7777
```

命令中的 `192.0.2.13` 需替换为实际 CNC 地址。多机接入参照 `gateway.multi.example.json` 的 `Machines` 数组；它与单机 `Machine` 配置不能同时使用。脚本会生成 `gateway.json` 和随机 Token，并打印应写入 `.dev.vars` 的两行配置。白名单只应填写已经在停机测试条件下确认可用的 O 号，不要一次开放全部程序号。

### 4.3 安装 Windows 服务

关闭当前窗口，重新以管理员身份打开 PowerShell：

```powershell
cd C:\NexusCnc\gateway\windows\NexusFocasGateway
Set-ExecutionPolicy -Scope Process Bypass
.\install-service.ps1 -ConfigPath .\gateway.json
Get-Service NexusCncGateway
```

期望服务状态为 `Running`，启动类型为自动。安装脚本会：

- 再次校验网关 EXE 与 FOCAS DLL。
- 把运行文件复制到 `C:\ProgramData\NexusCncGateway`。
- 限制安装目录权限。
- 创建并启动 `NexusCncGateway` 服务。
- 配置服务异常退出后的自动重启。
- 执行带 Token 的就绪检查。

### 4.4 验证网关和 CNC

在管理员 PowerShell 中执行：

```powershell
$gatewayConfig = Get-Content 'C:\ProgramData\NexusCncGateway\gateway.json' -Raw | ConvertFrom-Json
$gatewayHeaders = @{ Authorization = "Bearer $($gatewayConfig.Token)" }

Invoke-RestMethod 'http://127.0.0.1:8787/health/live'
Invoke-RestMethod 'http://127.0.0.1:8787/health/ready' -Headers $gatewayHeaders

$probeBody = @{
    host = '192.0.2.13'
    port = 8193
} | ConvertTo-Json

Invoke-RestMethod `
    'http://127.0.0.1:8787/v1/machines:probe' `
    -Method Post `
    -Headers $gatewayHeaders `
    -ContentType 'application/json' `
    -Body $probeBody
```

前两个请求应返回 `ok: true`，探测请求应返回真实控制器信息。`smoke-test.ps1` 只适用于程序上传白名单为空的只读配置；开放测试 O 号后不要使用它判断上传能力。

## 5. 部署 Web 应用

### 5.1 安装依赖

公共仓库或源码 ZIP：在普通 PowerShell 联网安装。

```powershell
cd C:\NexusCnc
npm ci
```

### 5.2 创建 `.dev.vars`

```powershell
Copy-Item .dev.vars.example .dev.vars
notepad .dev.vars
```

填写以下内容：

```dotenv
GATEWAY_BASE_URL=http://127.0.0.1:8787
GATEWAY_TOKEN=这里粘贴gateway.json中的真实Token
GATEWAY_TIMEOUT_MS=8000
```

`GATEWAY_TOKEN` 必须和 `C:\ProgramData\NexusCncGateway\gateway.json` 中的 `Token` 完全一致。不要添加引号，不要在等号两边加空格，也不要提交 `.dev.vars`。

### 5.3 首次启动和验证

在项目根目录运行：

```powershell
npm run dev:ai
```

浏览器访问：

```text
http://127.0.0.1:3000
```

此命令同时启动 Web 与本机 Pi Agent，生成不同的本机访问令牌并保留网关配置。进入“系统设置 → AI 助手”配置模型；没有模型也可使用设备工作台。停止时回到 PowerShell 按 `Ctrl+C`。

### 5.4 构建并以本地运行时启动

首次验收通过后，在项目根目录构建：

```powershell
$env:WRANGLER_LOG_PATH = '.wrangler\wrangler.log'
& .\node_modules\.bin\vinext.cmd build
Copy-Item .dev.vars .\dist\server\.dev.vars -Force
```

已构建运行时会从 `dist\server\.dev.vars` 读取秘密，所以每次重新构建或轮换 Token 后都要重新执行上面的复制命令。`dist` 已被 Git 忽略，两个秘密文件都不能提交。

启动已构建版本：

```powershell
$env:WRANGLER_LOG_PATH = '.wrangler\wrangler.log'
& .\node_modules\.bin\wrangler.cmd dev `
    --config .\dist\server\wrangler.json `
    --ip 127.0.0.1 `
    --port 3000
```

此构建启动方式仅启动 Web；需要 AI 时，在另一个项目根目录终端运行 `npm run agent`（使用 `dev:ai` 已生成的 `.dev.vars`；默认平台端口 3000）。当前应用没有多用户登录认证，必须保持 `--ip 127.0.0.1`。不要直接绑定 `0.0.0.0`。

## 6. 应用首次配置

打开应用后，切换到真实工作区，在“系统设置”中登记设备：

| 字段 | 建议值 |
| --- | --- |
| 设备 ID | `fanuc-0imf-01` |
| 设备名称 | `FANUC 0i-MF` |
| CNC IP | `192.0.2.13` |
| FOCAS 端口 | `8193` |

先执行“测试连接”，确认型号、版本和能力来自真实 CNC，再保存设备。然后按以下顺序验收：

1. 设备工作台能读取真实状态和报警。
2. 设备详情能读取程序目录和已验证的只读能力。
3. 程序库能从 CNC 获取指定程序，并保存为本地版本。
4. 使用专用测试 O 号验证批准、上传和回读哈希。
5. 确认任务中心记录了逐台结果与成功、失败事件。

程序上传不等于选择或运行程序。内置 AI 的“确认后操作”策略可申请真实下发与白名单设置修改，每次需操作员点击确认。真实启动、暂停、复位和远程选择程序尚未接入网关。测试时仍需确认 EDIT、停止、无报警及程序保护条件。

## 7. Windows 登录后自动启动 Web 应用（可选）

网关已经是自动启动的 Windows 服务。Web 应用可通过任务计划程序在专用 Windows 用户登录后启动。

先在 `C:\NexusCnc` 创建 `start-web.cmd`，内容如下：

```bat
@echo off
cd /d C:\NexusCnc
if not exist logs mkdir logs
set WRANGLER_LOG_PATH=.wrangler\wrangler.log
copy /y .dev.vars dist\server\.dev.vars >nul
node_modules\.bin\wrangler.cmd dev --config dist\server\wrangler.json --ip 127.0.0.1 --port 3000 >> logs\web-app.log 2>&1
```

然后以管理员身份打开 PowerShell：

```powershell
$taskAction = New-ScheduledTaskAction `
    -Execute "$env:SystemRoot\System32\cmd.exe" `
    -Argument '/c "C:\NexusCnc\start-web.cmd"' `
    -WorkingDirectory 'C:\NexusCnc'
$taskTrigger = New-ScheduledTaskTrigger -AtLogOn

Register-ScheduledTask `
    -TaskName 'NEXUS CNC Web' `
    -Action $taskAction `
    -Trigger $taskTrigger `
    -RunLevel Highest `
    -Description 'Start the local NEXUS CNC web application'
```

该任务只启动 Web，在用户登录后运行，不是无人登录的 Windows 服务；AI Agent 需另行启动，或首次使用时改用 `npm run dev:ai` 的联合启动方式。验证任务：

```powershell
Start-ScheduledTask -TaskName 'NEXUS CNC Web'
Get-NetTCPConnection -LocalPort 3000 -State Listen
```

## 8. 备份与恢复

### 8.1 必须备份的内容

| 内容 | 路径 | 说明 |
| --- | --- | --- |
| 项目与本机安装依赖 | `C:\NexusCnc` | 源码、Git、锁文件；自己取得的 DLL 按授权范围受控备份 |
| 应用业务数据 | `C:\NexusCnc\.wrangler\state` | 设备、程序、版本、设置和审计 |
| Web 网关配置 | `C:\NexusCnc\.dev.vars` | 含 Token，需加密或受控保存 |
| AI 配置与历史 | `C:\NexusCnc\.nexus-agent` | 含模型凭据与对话，需限制 ACL 并受控备份 |
| 已安装网关配置 | `C:\ProgramData\NexusCncGateway\gateway.json` | 含 Token 和写入白名单 |
| 网关日志 | `C:\ProgramData\NexusCncGateway\logs` | 现场排障与审计辅助信息 |

备份 `.wrangler\state` 前必须停止 Web 应用，避免复制到不一致的数据库状态。真实 Token 文件不能放入公开 Git、公共网盘或普通聊天记录。

### 8.2 恢复顺序

1. 安装 Windows、.NET Framework 4.8、Node.js 22.23.1 和 npm 10.9.8。
2. 恢复完整 `C:\NexusCnc`。
3. 重新配置 CNC 专用网卡。
4. 从源码运行 `build.cmd`，确认授权运行库及自己的哈希清单，运行 `verify-runtime.ps1` 并重新安装网关服务。
5. 恢复 `.wrangler\state`、`.dev.vars` 和需要保留的 `.nexus-agent`，限制凭据目录权限。
6. 确认 `.dev.vars` 与已安装 `gateway.json` 的 Token 一致。
7. 构建并启动 Web 应用，执行完整验收。

如果不恢复旧 `gateway.json`，应重新运行 `configure.ps1` 生成新 Token，并同步修改 `.dev.vars`。

## 9. 常见故障

### 3000 端口被占用

```powershell
Get-NetTCPConnection -LocalPort 3000 -ErrorAction SilentlyContinue |
    Format-Table LocalAddress, LocalPort, State, OwningProcess
Get-Process -Id <OwningProcess显示的PID>
```

确认该进程可以停止后，再执行：

```powershell
Stop-Process -Id <PID>
```

联合启动可设置 `$env:NEXUS_PORT = "3110"` 后运行 `npm run dev:ai`；独立 Web 命令可修改 `--port`，同时同步 Agent 的 `PLATFORM_MCP_URL`。

### 网关返回 401

`.dev.vars` 中的 `GATEWAY_TOKEN` 与已安装 `gateway.json` 不一致。修改后重启 Web 应用。

### 网关服务无法启动

```powershell
Get-Service NexusCncGateway
Get-Content 'C:\ProgramData\NexusCncGateway\logs\*.log' -Tail 100
```

重新运行 `verify-runtime.ps1`，确认 .NET Framework 4.8、x86 DLL、哈希和目录权限。

### CNC 连接失败

```powershell
Test-NetConnection 192.0.2.13 -Port 8193
```

检查有线网卡地址、网线、CNC Ethernet/FOCAS 设置、端口、控制器允许连接数和现场防火墙。网络端口可达但 FOCAS 仍失败时，查看网关日志中的 FOCAS 错误码。

### 程序上传被拒绝

确认：

- O 号在 `AllowedProgramNumbers` 中。
- Web 应用重新探测后已获得 `programWrite` 能力。
- CNC 处于 EDIT、停止、无报警状态。
- 程序未被保护，CNC 内存充足。
- 上传内容中的 O 号与目标 O 号一致。

修改白名单时，编辑现有 `gateway.json` 中对应设备的 `AllowedProgramNumbers`，保留已有 `Machines`/`Machine`、现场地址和 Token，再运行 `install-service.ps1 -ConfigPath .\gateway.json` 部署，随后在 Web 应用中重新探测设备。只有主动重建单机配置或轮换 Token 时才运行 `configure.ps1`，并完整传入现场参数；该脚本会覆盖原配置、生成新 Token。轮换后还需同步更新根目录 `.dev.vars`，重新构建或复制到 `dist\server\.dev.vars`，再重启 Web 应用。

## 10. 上线验收清单

- [ ] Web 应用和网关都只监听 `127.0.0.1`。
- [ ] CNC 网卡已设置实际现场地址，没有默认网关和 DNS（`192.0.2.123/24` 仅为示例）。
- [ ] 实际 CNC 的 FOCAS 端口可达（`192.0.2.13:8193` 仅为示例）。
- [ ] 网关服务为 `Running`，重启 Windows 后可自动恢复。
- [ ] `/health/live`、`/health/ready` 和真实 CNC 探测均成功。
- [ ] `.dev.vars` 与 `gateway.json` 的 Token 一致且未提交 Git。
- [ ] Web 应用可以读取真实状态、报警、程序目录和程序内容。
- [ ] 使用专用测试 O 号完成上传与回读哈希验证。
- [ ] 白名单只包含已批准的程序号和设置项。
- [ ] 已验证 `.wrangler\state`、配置和日志的备份恢复流程。
- [ ] 现场人员确认程序上传不触发程序选择或机床执行。
