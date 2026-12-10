# SDK 接入指南

2026-12-10 中文支持更新：增加 NC 文件编码选择与预览、逐机编码配置、写入前字符预检及严格回读。新 Web 的真实下发需要同时升级网关；完整配置、接口与兼容性边界见 [中文程序支持说明](chinese-program-support.md)。

核对日期：2026-11-16。本文说明本项目如何接入 FANUC FOCAS、如何复用网关封装，以及业务系统如何通过 HTTP/MCP 访问平台。示例不执行程序上传、参数写入、程序选择或启动加工。

## 1. 选择接入层

本仓库没有独立发布的“NEXUS npm/NuGet SDK”。现有可复用部分是 C# FOCAS 封装、TypeScript 网关客户端，以及 MCP 工具协议。

2026-12-10 增补：ERP/MES 等业务系统必须发送机床号、物料编码和 `operationCode` 工序，通过专用 Bearer 接口创建派发、查询状态和取消未执行请求。同一台机床可配置多个工序，各工序分别绑定程序。完整配置与 Node.js `fetch` 示例见 [物料派发接入文档](material-dispatch-api.md)。此流程无需对方加载 FOCAS DLL，且不会绕过本地确认或启动加工。

平台程序以 `programId` 为身份，允许同号独立记录。`programs_create` 可传 `machineId` 限定设备，返回新程序摘要及其 ID；`machine_program_pull` 默认新建该机床草稿。更新导入必须同时传 `targetProgramId` 与 `expectedVersion`，不能再仅靠 O 号或版本号覆盖已有程序。HTTP 创建接口返回 `createdProgramId`，导入接口返回 `programId`，网络重试应复用 `requestId`。

| 场景 | 建议入口 | 是否直接加载 FOCAS DLL |
| --- | --- | --- |
| 开发/维护 Windows 采集网关 | FocasClient + FocasNative | 是，x86 进程 |
| Web 后端读取设备信息 | 网关 HTTP 或本项目 lib/gateway.ts | 否 |
| 外部 Agent 接入平台 | @modelcontextprotocol/sdk → /api/mcp | 否 |
| 扩展本机控制台业务 | platform-service / machine-service | 否，经统一业务规则访问网关 |

实体链路为：

```text
控制台 / 内置助手 / 外部 MCP 客户端
                  ↓
        平台业务服务、版本与任务队列
                  ↓ HTTP + Bearer
         Windows x86 FOCAS 网关
                  ↓ P/Invoke
       Fwlib32.dll 与配套依赖 → CNC
```

完整请求参数和错误结构见 [API 文档](api-reference.md)。浏览器不加载 DLL，也不持有网关令牌。实体写入应走平台版本、白名单和任务流程；外部 MCP 身份对 live 工作区只读。

## 2. 运行环境与运行库

| 项目 | 要求 |
| --- | --- |
| 操作系统 | 目标为 Windows 10/11 x64，需在目标系统验证 |
| 网关进程 | x86，与现有 32 位 FOCAS 运行库匹配；不是 AnyCPU |
| .NET | .NET Framework 4.8；build.cmd 使用 Framework 目录内的 C# 编译器 |
| 主 DLL | Fwlib32.dll |
| 依赖 | 以取得的兼容运行库套件为准；不能只凭主 DLL 文件名判断完整性 |
| Web/Agent | Node.js ≥22.19；不要求与 x86 网关同位数 |
| 网络 | 网关主机能访问 CNC 的实际 FOCAS 端口，示例为 8193 |

公共仓库只包含自有源码、示例配置和说明，不包含 FANUC/OEM DLL、厂商 SDK 头文件/导入库、VC++ 运行库、预编译 EXE、离线安装包或桌面封装。兼容运行库由使用者自行准备。

参考运行库曾使用 fwlib30i.dll、fwlibe1.dll、fwlibNCG.dll、msvcp90.dll、msvcr90.dll，具体依赖取决于实际套件和控制器，不能将此列表视为所有设备的固定要求。详见 [运行库说明](../gateway/windows/NexusFocasGateway/runtime/fanuc-x86/README.md)。

将运行库放入网关的 runtime/fanuc-x86 目录；为实际使用的 DLL 生成 DEPENDENCIES.sha256，再执行 verify-runtime.ps1。该脚本检查 SHA-256、x86 PE 标记和清单一致性；校验通过不证明 CNC 兼容。

## 3. 先验证原生连接

仓库提供 [FocasReadOnlyProbe](../gateway/windows/FocasReadOnlyProbe/README.md)，只调用：

1. cnc_allclibhndl3：建立 FOCAS 连接。
2. cnc_sysinfo：读取控制器基本信息。
3. cnc_freelibhndl：释放句柄。

在仓库根目录打开 PowerShell。以下地址只是文档保留地址，运行前替换为实际 CNC 地址；显式指定 DLL 路径，避免探针默认加载本机其他软件目录。

```powershell
$repoRoot = (Get-Location).Path
$cncHost = '192.0.2.13' # 替换为实际地址
$runtimePath = Join-Path $repoRoot 'gateway\windows\NexusFocasGateway\runtime\fanuc-x86'
$probePath = Join-Path $repoRoot 'gateway\windows\FocasReadOnlyProbe'

Push-Location $probePath
try {
    .\build.cmd
    if ($LASTEXITCODE -ne 0) { throw '只读探针编译失败' }
    $probeArguments = @('--host', $cncHost, '--port', '8193', '--timeout', '5', '--dll-dir', $runtimePath)
    & .\bin\FocasReadOnlyProbe.exe @probeArguments
    if ($LASTEXITCODE -ne 0) { throw '只读连接失败，请检查上一行 JSON' }
} finally {
    Pop-Location
}
```

这是源码编译和只读连通性检查，不是发布安装包。生成的本地二进制不提交 Git。

探针输出一行 JSON。成功条件为 ok=true、stage=complete，且 connectReturnCode、systemInfoReturnCode、disconnectReturnCode 均为 0。返回包含 controllerType、machineType、additionalInfo、series、version、axes、maxAxes、capturedAt 和 readOnly=true。

失败时检查 stage：

| stage | 主要排查方向 |
| --- | --- |
| arguments | 参数缺失或不合法 |
| dll-check | 目录或 Fwlib32.dll 不存在 |
| dll-load | DLL 位数、配套依赖、导出入口或加载路径 |
| connect | 地址、路由、端口、CNC 通信功能或返回码 |
| read-system-info | 已连接，但系统信息调用失败 |
| disconnect | 句柄释放返回错误 |
| runtime | 未归入上述阶段的运行时异常 |

探针结果可能包含本地 DLL 路径和设备地址，对外分享前应处理这些现场信息。ping 通只能证明 ICMP 可达，TCP 8193 可连接也不能替代一次实际 FOCAS 调用。

## 4. 配置并启动网关

### 4.1 单机与多机

单机模板：[gateway.example.json](../gateway/windows/NexusFocasGateway/gateway.example.json)；多机模板：[gateway.multi.example.json](../gateway/windows/NexusFocasGateway/gateway.multi.example.json)。

| 配置 | 含义 |
| --- | --- |
| ListenPrefix | 仅允许本机 HTTP，默认 http://127.0.0.1:8787/，末尾需 / |
| Token | 至少 32 字符的非示例令牌，与 Web 的 GATEWAY_TOKEN 一致 |
| FocasDllDirectory | DLL 目录；相对路径以配置文件目录解析 |
| LogDirectory | 日志目录 |
| ProgramEncodingCodePage | CNC 程序传输编码，默认 932；不同于 API JSON 的 UTF-8 |
| ProgramDirectory | 默认 //CNC_MEM/USER/PATH1/，供程序传输路径使用 |
| Machine / Machines | 单机对象或多机数组，不能同时配置 |
| Id | 网关设备 ID，供 /v1/machines/{id} 使用 |
| Host / Port | 实际 CNC 地址/FOCAS 端口；HTTP 8787 不是此端口 |
| TimeoutSeconds | 原生连接超时，单位秒 |
| AllowedProgramNumbers | 允许写入的数字程序号；空数组禁止程序写入 |
| WritableSettings | 可写宏变量白名单；空数组禁止设置写入 |

多机模式每台设备分别声明 AllowedProgramNumbers 和 WritableSettings；不要依赖顶层白名单自动继承。设备 ID 和网络目标不能重复。ControllerName 是配置的说明文字，实际识别还结合 CNC 返回信息。

首次单机初始化可在网关目录执行：

```powershell
.\configure.ps1 -MachineHost '192.0.2.13' -MachinePort 8193 -MachineId 'fanuc-01'
```

生成 gateway.json，程序号和设置白名单默认为空。此脚本会输出本机令牌供配置使用；不要在已有环境随意重新生成并替换运行配置，也不要把输出或 gateway.json 提交到公共仓库。

### 4.2 编译与本机调试

在 gateway/windows/NexusFocasGateway 目录执行，前提是运行库和清单已准备好：

```powershell
.\build.cmd
if ($LASTEXITCODE -ne 0) { throw '网关编译失败' }
.\verify-runtime.ps1
if (-not $?) { throw '运行库校验失败' }
& .\release\windows-x86\NexusFocasGateway.exe --console --config gateway.json
```

控制台进程持续占用当前终端。若已运行相同端口的服务，不要再启动第二个实例。Windows 服务部署另见 [网关说明](../gateway/windows/NexusFocasGateway/README.md)，本文不包含离线打包或安装器封装步骤。

## 5. 从业务侧读取网关

### 5.1 PowerShell 只读验证

在另一个 PowerShell 终端切到网关目录，使用本地配置读取令牌，不把实际值写入脚本：

```powershell
$config = Get-Content -LiteralPath '.\gateway.json' -Raw | ConvertFrom-Json
$baseUri = $config.ListenPrefix.TrimEnd('/')
$headers = @{ Authorization = 'Bearer ' + $config.Token }
$machine = if ($config.Machines) { @($config.Machines)[0] } else { $config.Machine }
$gatewayId = [Uri]::EscapeDataString([string]$machine.Id)

Invoke-RestMethod "$baseUri/health/live"
Invoke-RestMethod "$baseUri/health/ready" -Headers $headers
Invoke-RestMethod "$baseUri/v1/machines/$gatewayId/snapshot" -Headers $headers
Invoke-RestMethod "$baseUri/v1/machines/$gatewayId/capabilities" -Headers $headers
```

live 表示 HTTP 进程存活；ready 表示初始化/运行库配置就绪，不逐台确认 CNC 在线。snapshot 和 capabilities 才会访问指定 CNC。

### 5.2 Node 后端读取示例

本机受信后端可直接使用 HTTP 读取。下面为 Node ESM 示例，无额外依赖；需要预先配置进程环境 GATEWAY_TOKEN 和 GATEWAY_MACHINE_ID。

```javascript
const token = process.env.GATEWAY_TOKEN;
const id = process.env.GATEWAY_MACHINE_ID;
if (!token || !id) throw new Error('缺少网关令牌或网关设备 ID');
const endpoint = 'http://127.0.0.1:8787/v1/machines/'
  + encodeURIComponent(id) + '/snapshot';

const response = await fetch(endpoint, {
  headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  signal: AbortSignal.timeout(8000)
});
const result = await response.json();
if (!response.ok) {
  throw new Error(JSON.stringify({
    status: response.status,
    error: result.error,
    requestId: result.requestId,
    focasReturnCode: result.focasReturnCode
  }));
}
console.log({
  status: result.status,
  mode: result.mode,
  program: result.program,
  capturedAt: result.capturedAt
});
```

本项目 [lib/gateway.ts](../lib/gateway.ts) 已封装探测、快照、目录、程序正文、报警、宏变量、能力验证及受控写入。它依赖 cloudflare:workers 的 env，不能直接当作独立 Node 包导入；普通 Node 客户端使用上述 HTTP 方式。

### 5.3 接入 Web 与 MCP

Web 的本机 .dev.vars 使用以下字段，令牌填入 configure.ps1 生成的真实值：

```dotenv
GATEWAY_BASE_URL=http://127.0.0.1:8787
GATEWAY_TOKEN=replace-with-your-local-gateway-token
GATEWAY_TIMEOUT_MS=8000
```

该文件不提交 Git。启动 Web 后，在控制台登记与网关配置一致的 CNC 地址/端口；平台 machineId 可与 gatewayMachineId 不同。probe 成功只探测，登记设备才会保存平台映射；syncMachine 用于刷新能力与白名单。

外部 Agent 使用项目依赖的 @modelcontextprotocol/sdk 连接 /api/mcp，携带 PLATFORM_MCP_TOKEN；初始化、工具清单和 Node 调用示例见 [API 文档 MCP 部分](api-reference.md#7-mcp-接口)。该令牌与网关令牌、内置 Agent 令牌不是同一用途。

## 6. C# 原生封装与扩展位置

主要实现集中于 [FocasClient.cs](../gateway/windows/NexusFocasGateway/FocasClient.cs)：

| 实现 | 职责 |
| --- | --- |
| FocasNative | P/Invoke 声明，指定 Fwlib32.dll、CallingConvention.Winapi、ExactSpelling |
| OdbSys、OdbStatus30 等结构 | 与所用原生接口对应的数据布局 |
| WithHandle | 连接成功后执行操作，在 finally 释放句柄 |
| machineLock | 同一设备上的原生调用串行化 |
| FocasClient 各业务方法 | 白名单、状态、编码、缓冲区与返回值检查 |
| GatewayServer | 将受控业务能力映射为 HTTP 路由，不透传任意 SDK 函数 |

当前连接声明使用 short 返回码、ushort 句柄/端口、int 秒级超时；目录 cnc_rdprogdir3 的起始程序号使用 ref int。扩展前应按实际运行库对应的厂商头文件/接口说明核对参数宽度、结构布局、字符编码和缓冲区长度，不能只靠函数名猜测。

新增能力需贯穿三个层次：

1. 原生声明和最小只读验证，处理非零返回码，保证句柄/缓冲区释放。
2. 网关业务方法、输入范围、设备白名单和明确错误响应。
3. 平台能力模型、业务规则、API/MCP Schema 和对应文档。

新增 DLL 导出并不等于当前 CNC 支持该能力，也不等于可以新增写接口。现有 [能力清单](focas-sdk-capabilities.md) 包含特定参考运行库/现场的历史结果，接入新设备仍以该设备实际 checks 返回为准。

## 7. 写入边界与故障定位

本指南的示例只读。需要保存程序时使用平台已批准版本和 deploy 任务：EDIT、停止、无报警、O 号白名单 → 下载 → 程序回读 → 规范化 SHA-256 一致。网关 accepted:true 不等于平台 succeeded。

同号保存没有自动备份/回滚保证；写入结果不确定时标记 uncertain，不能自动重试。x-nexus-request-id 是日志追踪编号，幂等由平台 requestId 负责。真实程序选择、启动、暂停和复位未开放。

| 现象 | 定位顺序 |
| --- | --- |
| DLL 无法加载 | 主 DLL 路径 → x86 进程与 DLL → 配套依赖 → 对应版本导出 |
| 连接失败 / EW_SOCKET (-16) | 以太网地址与端口 → 路由/防火墙/CNC 通信服务 → 原生连接返回码 |
| EW_VERSION (-7) | 具体失败函数及传输方式 → 运行库与控制器兼容性；不能只通过换 HTTP 参数解决 |
| EW_DATA (5) | 调用阶段与参数 → 控制器数据/程序条件；不能单凭该码认定重复 O 号 |
| 403 | 目标地址或程序号白名单，以及程序保护等网关错误说明 |
| 409 | EDIT、运行/停止、急停与报警条件 |
| 写入后超时或回读失败 | 查询平台任务和现场内容，保留待核对状态 |

网关 HTTP 错误保留 error、requestId 和可选 focasReturnCode；原生探针保留 stage/returnCode。排查时保留两层信息，避免只记录“接口失败”。

## 8. 相关资料

- [项目总结与完整 API 文档](api-reference.md)
- [AI 与 MCP 接入](agent-and-mcp.md)
- [网关 API 简版](gateway-api.md)
- [FOCAS 能力清单](focas-sdk-capabilities.md)
- [FOCAS 验证清单](focas-validation-checklist.md)
- [网关源码与配置](../gateway/windows/NexusFocasGateway/README.md)
- [只读连通性探针](../gateway/windows/FocasReadOnlyProbe/README.md)
- [只读能力探针](../gateway/windows/FocasCapabilityProbe/README.md)

本文是项目接入说明，不是完整 FANUC SDK 手册；未新增客户端 SDK 软件包，也未将运行库、打包脚本或可执行封装发布到公共仓库。
