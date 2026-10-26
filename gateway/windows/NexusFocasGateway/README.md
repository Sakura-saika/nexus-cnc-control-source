# Nexus FOCAS Gateway

面向 FANUC 的 Windows x86 网关。支持设备探测、状态快照、程序目录与正文读取、白名单程序上传和设置写入。多机配置使用 `Machines` 数组，每台设备有独立串行锁、程序号白名单与设置白名单；兼容旧 `Machine` 单机配置，两种配置不能同时使用。

## 交付范围与前置条件

公共仓库与分享 ZIP 包含完整 C# 源码、`build.cmd`、配置生成、运行库校验及 Windows 服务安装脚本；**不包含 FANUC/VC++ DLL、预编译 EXE 或旧 EXE 的校验文件**。需在 Windows 自行构建，并从 FANUC/OEM 等授权渠道取得兼容 x86 运行库。

目标环境是启用 .NET Framework 4.8 的 Windows x64；网关强制 x86，需系统提供 `C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe`。本次公开打包没有完成目标 Windows 编译或实体 CNC 验收。

## 首次部署

将网关目录放到 `C:\NexusCnc\gateway\windows\NexusFocasGateway`。先根据 [运行库说明](runtime/fanuc-x86/README.md) 放入已授权 DLL，并为自己的运行库生成 `DEPENDENCIES.sha256`。仓库内原清单仅作为历史参考，校验不能替代授权或兼容性验证。

在 PowerShell 中构建并验证：

```powershell
cd C:\NexusCnc\gateway\windows\NexusFocasGateway
Set-ExecutionPolicy -Scope Process Bypass
.\build.cmd
if ($LASTEXITCODE -ne 0) { throw 'Gateway build failed' }
.\verify-runtime.ps1
```

生成配置，**把示例地址 `192.0.2.13` 替换为现场 CNC 地址**。默认不允许写入；如需测试程序上传，明确填写已批准测试 O 号：

```powershell
.\configure.ps1 -MachineHost 192.0.2.13
# 仅在已确认测试 O 号及现场条件后使用：
# .\configure.ps1 -MachineHost 192.0.2.13 -AllowedProgramNumbers 7777
```

多机配置参照 `gateway.multi.example.json`，为每台设备配置地址与白名单。`configure.ps1` 输出项目 `.dev.vars` 所需的 `GATEWAY_TOKEN`，并写入被 Git 忽略的 `gateway.json`；不要分享该文件。

然后在管理员 PowerShell 中安装服务：

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\install-service.ps1 -ConfigPath .\gateway.json
```

服务名为 `NexusCncGateway`，自动启动并配置失败重启。EXE、运行库、配置和日志安装到 `C:\ProgramData\NexusCncGateway`，目录 ACL 只保留 `SYSTEM` 和本机管理员。重新修改源码后先运行 `build.cmd`，再部署新构建。

## 控制台运行与检查

```bat
release\windows-x86\NexusFocasGateway.exe --console --config gateway.json
curl http://127.0.0.1:8787/health/live
```

只读配置可运行：

```powershell
$env:NEXUS_GATEWAY_TOKEN = "实际令牌"
.\smoke-test.ps1
Remove-Item Env:NEXUS_GATEWAY_TOKEN
```

## 安全边界

- HTTP 只监听 `127.0.0.1`，所有 `/v1` 请求要求 Bearer Token。
- 只访问配置中的 CNC 地址、端口；每次调用独立申请并释放 FOCAS 句柄。
- `AllowedProgramNumbers` 和 `WritableSettings` 默认为空，写接口失败关闭。
- 程序上传只允许白名单 O 号，要求 EDIT、停止、无报警，并回读核验。
- 设置写入只支持白名单宏变量，执行范围检查及强制回读。
- 不实现真实启动、暂停、复位或远程选择加工程序，不透传任意 FOCAS 函数。
- 内置 AI 可在操作员逐次确认后申请真实程序下发与设置写入，但仍经过相同网关校验；AI 权限不会扩展硬件能力。

## 当前 API

- `GET /health/live`
- `GET /health/ready`
- `POST /v1/machines:probe`
- `GET /v1/machines/{id}/snapshot`
- `GET /v1/machines/{id}/capabilities`
- `GET /v1/machines/{id}/alarms`
- `GET /v1/machines/{id}/programs`
- `GET /v1/machines/{id}/programs/{oNumber}`
- `GET /v1/machines/{id}/macros?from=500&count=20`
- `POST /v1/machines/{id}/programs:deploy`
- `POST /v1/machines/{id}/settings:write`

完整部署见 [部署说明](../../../docs/deployment-guide.md)，能力范围见 [FOCAS SDK 能力](../../../docs/focas-sdk-capabilities.md)。
