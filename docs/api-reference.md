# NEXUS CNC 项目总结与 API 文档

2026-12-10 中文支持更新：增加 NC 文件编码选择与预览、逐机编码配置、写入前字符预检及严格回读。新 Web 的真实下发需要同时升级网关；完整配置、接口与兼容性边界见 [中文程序支持说明](chinese-program-support.md)。

核对日期：2026-11-16。依据本仓库的 API 实现整理；不是对远端仓库、在线服务或机床当前状态的检测报告。覆盖 Web 业务接口、MCP、AI Agent 和 Windows FOCAS 网关，不包含离线打包、安装器或 EXE 封装。

运行库准备、原生只读验证和代码复用方式见 [SDK 接入指南](sdk-integration.md)。

2026-12-09 增补：新增本地物料方案与派发，以及外部系统专用 `POST/GET /api/integrations/v1/dispatches`。配置、鉴权、请求模型、状态、幂等和网关安全保存接口见 [物料派发 API](material-dispatch-api.md)。外部系统发送机床号与物料编码后，仍需本地逐次确认；不开放运行控制。原有 API 继续保留。

目录：[项目总结](#1-项目总结) · [通用约定](#2-地址身份与通用约定) · [返回模型](#3-核心返回模型) · [Web API](#4-web-工作台-api) · [下发结果](#5-程序下发与结果判定) · [兼容接口](#6-兼容接口-apicontrol) · [MCP](#7-mcp-接口) · [AI](#8-ai-助手接口) · [网关](#9-windows-focas-网关-api) · [错误处理](#10-对接错误处理) · [源码依据](#11-源码与相关文档)

## 1. 项目总结

主要业务链路：登记设备 → 采集状态 → 管理平台程序 → 批准版本 → 创建下发任务 → 网关写入 → 回读校验 → 保存逐台结果。

| 模块 | 当前实现 |
| --- | --- |
| Web 控制台 | React、TypeScript、vinext/Vite；设备、程序、任务、设置和 AI 对话 |
| 业务服务 | Cloudflare Workers 运行时、D1 数据库、SQLite Durable Object 任务队列 |
| Windows 网关 | C#、.NET Framework 4.8、x86 FOCAS 运行库；多机配置和逐机白名单 |
| 内置 AI | 独立 Node 服务，Pi SDK，通过 MCP 调用同一套业务服务 |
| 外部集成 | 29 个 MCP 工具；外部身份可读真实工作区，不能写真实工作区 |
| 演示工作区 | 虚拟设备和数据独立存储，不调用实体网关 |
| 实体设备写操作 | 保存程序、修改白名单宏变量；没有远程选择程序、启动、暂停、复位接口 |

当前源码已包含控制器型号解析改进、程序目录改用 cnc_rdprogdir3、Vite 控制台转发配置调整及控制器识别测试。控制器 series 是系列/软件标识，不能直接当作完整型号；控制器识别也不等于机床整机品牌、整机型号识别。

**平台程序**是平台数据库中的版本；**机床程序**是 CNC 内存中的内容。创建、保存、批准平台程序不会自动写入机床。pullProgram 将机床程序导入平台；deploy 将平台已批准版本保存到机床，**不会选择程序或启动加工**。

```mermaid
flowchart LR
  UI[Web 控制台] --> API[统一业务服务]
  AI[内置 Pi Agent] --> MCP[MCP 接口]
  EXT[外部 MCP 客户端] --> MCP
  MCP --> API
  API --> DB[D1 数据和版本]
  API --> JOB[Durable Object 任务队列]
  JOB --> GW[Windows x86 FOCAS 网关]
  API --> GW
  GW --> CNC[FANUC CNC]
```

## 2. 地址、身份与通用约定

### 2.1 服务地址

以下为默认地址，实际以配置为准。示例设备/程序/任务 ID 都需替换为查询返回值；192.0.2.13 仅为文档示例地址。

| 服务 | 默认地址 | 用途 |
| --- | --- | --- |
| Web | http://127.0.0.1:3000 | /api/fleet、/api/fleet/machine、/api/control、/api/ai/*、/api/mcp |
| Agent | http://127.0.0.1:4318 | Web 服务端代理访问，浏览器使用 /api/ai/* |
| 网关 HTTP | http://127.0.0.1:8787 | 健康检查与 /v1/* |
| CNC FOCAS | 配置的机床地址和端口，例如 192.0.2.13:8193 | 二进制协议，不能作为 HTTP API 调用 |

Web 页面能打开不代表网关已启动；网关存活不代表 CNC 已连接。

### 2.2 身份边界

| 入口 | 当前鉴权与身份 |
| --- | --- |
| /api/fleet、/api/fleet/machine、/api/control | 无独立 Bearer 鉴权，固定为本地操作员：source=ui、clientId=local-ui |
| /api/mcp 外部调用 | Authorization: Bearer <PLATFORM_MCP_TOKEN>；source=mcp |
| /api/mcp 内置 Agent | 独立 PLATFORM_MCP_AGENT_TOKEN；真实写操作及提交执行任务还需逐次确认凭证 |
| /api/ai/* 代理 | 限本机或 AI_ALLOWED_ORIGIN，拒绝跨源浏览器请求；服务端追加 Agent 令牌 |
| Agent 直连 | Authorization: Bearer <AGENT_SERVICE_TOKEN>；拒绝携带 Origin 的请求 |
| 网关 | 除 GET /health/live 外均需 Authorization: Bearer <GATEWAY_TOKEN> |

当前没有多用户登录/RBAC。UI 业务接口是受信的本地操作员入口，不是对外集成的授权接口；外部客户端使用 MCP，不得通过 UI 接口绕过 MCP 权限或人工核对规则。现有 HTTP 服务应保持本机访问边界。

### 2.3 请求与字段

- JSON 请求使用 Content-Type: application/json，文本按 UTF-8 传输。
- mode 为 demo 或 live。除了 GET /api/fleet 默认 demo，其余需要工作区的接口应显式传入。
- 平台 machineId 与网关 gatewayMachineId 可以不同：Web/MCP 使用前者，网关 URL 使用后者。
- programId 是平台记录 ID；oNumber 是 CNC 程序号，例如 O7777，两者不能互换。
- 时间通常为 ISO 8601；旧数据库记录可能保留原时间格式，客户端应解析后比较。
- null 表示未知或不可用，不能解释为数值 0；结合 capturedAt 判断数据时效。
- 业务服务不信任请求体中的 actor、source、clientId、sessionId、approvalId、context、operationContext 来提升权限。

### 2.4 幂等、版本与大小

requestId 需匹配 `[A-Za-z0-9-]{8,80}`，推荐 UUID。每次新写操作使用新值；同一请求的网络重试保留同一值和相同参数。幂等记录按工作区、可信主体（source + clientId）区分。

相同 requestId 更换参数会被拒绝；成功请求返回已有结果或最新快照；失败/结果未落盘的写入不会被盲目重放。任务创建另外按 requestId 去重，避免重复任务。不能用新 requestId 绕过 uncertain 核对。

UI 一般写操作允许省略 requestId，但 createJob 必填；MCP 写工具均必填。网关 x-nexus-request-id **仅用于追踪，没有实现幂等去重**，不能代替平台 requestId。

saveProgram、approveProgram 使用正整数 expectedVersion；下发推荐始终传 expectedProgramVersion，MCP 下发强制要求该值。版本冲突时重新读取并重新确认。

| 限制位置 | 当前上限 |
| --- | --- |
| POST /api/fleet 原始 JSON 文本 | 1,200,000 个 JavaScript 字符（UTF-16 code unit） |
| POST /api/fleet/machine 原始 JSON 文本 | 10,000 个 JavaScript 字符 |
| MCP 请求 | 1,200,000 字节 |
| AI 代理请求 | 65,536 字节 |
| 网关请求体 | 1,100 × 1,024 字节 |
| 平台程序 | live 创建/保存以及各模式批准均限制 UTF-8 编码后 1 MiB；demo 创建/保存入口先按字符数限制 |
| 网关程序 | 配置的 CNC 编码转换后 1 MiB；读取也限 1 MiB |
| 批量任务 | 每次 1–50 台设备；活动任务数上限 20 |

JSON 转义和外围字段也占请求体空间，因此接近 1 MiB 的程序仍可能超过某一层请求限制。

## 3. 核心返回模型

### 3.1 FleetData

GET/POST /api/fleet 成功直接返回该对象，外面没有 data 或 ok 包装。

| 字段 | 类型/含义 |
| --- | --- |
| mode | demo 或 live |
| gatewayConfigured | Boolean，仅表示地址和令牌配置有效，不证明已连接 |
| capturedAt | 本次数据读取时间 |
| machines | FleetMachine[] |
| programs | FleetProgram[]，包含程序全文 |
| groups | string[] |
| jobs | FleetJob[]，含逐台 tasks |
| events | 操作事件数组，最多合并展示 1,000 条 |
| deployments | 逐机、逐程序版本的部署记录 |
| machinePrograms | 虚拟机床程序内存等内部状态，不能代替真实 CNC 目录 |
| demoSettings | 演示设置值映射 |
| operationRequests | 内部幂等收据，不应作为外部持久化协议依赖 |

**FleetMachine** 字段：

`id, name, group, controller, host, port, gatewayId, status, mode, program, spindle, feed, positions, parts, progress, alarm, latency, capturedAt, programWrite, allowedPrograms, control`。

status 为 running/ready/paused/alarm/offline/unknown。positions 是轴名到数值/null 的映射；latency 单位 ms；allowedPrograms 是数字数组（7777，不是 "O7777"）。program 是当前程序号或 null，不表示最近下发程序；真实设备 control=false。

**FleetProgram**：

`{id,oNumber,name,category,content,version,status,updatedAt}`。状态为 draft/review/approved/deployed；统一工作台将旧 deployed 状态归并为 approved，逐机安装情况以 deployments 为准。

**FleetJob**：

`{id,requestId,command,createdAt,reason,program?,tasks,actor?,source?,clientId?,sessionId?,approvalId?,requestFingerprint?}`。command 为 deploy/start/pause/reset/maintenance；program 是任务固定的版本副本。REST 原始 job 无顶层 status，MCP 任务摘要会增加中文汇总 status。

**FleetTask**：

`{machineId,machineName,status,message,startedAt?,finishedAt?}`。

| task.status | 含义 |
| --- | --- |
| queued | 等待执行，尚不能认定已向 CNC 写入 |
| running | 已领取并执行检查/操作 |
| succeeded | 对真实 deploy，表示规范化 SHA-256 回读一致 |
| blocked | 执行条件不符，查看 message |
| failed | 执行失败或人工核对关闭异常；不等同于硬件一定未发生变化 |
| cancelled | 尚未执行的排队项已取消 |
| uncertain | 已尝试写入但结果/回读不确定，或执行超时；需人工核对 |

**FleetDeployment**：

`{machineId,programId,oNumber,version,verifiedAt,jobId,source}`。source 为 verified/legacy；legacy 不能当作新的回读证明。部分数据库合并记录 jobId 为空，应结合程序、设备和时间关联。

**FleetEvent**：

`{id,at,action,target,detail,level,requestId?,actor?,source?,clientId?,sessionId?,approvalId?}`，level 为 info/success/warning/danger。

### 3.2 MachineEngineeringData

`{mode,machineId,programs,alarms,macros,settings,capabilities,checks,errors,capturedAt}`。

| 数组元素 | 字段 |
| --- | --- |
| programs | {oNumber,size,comment,modifiedAt}，不含正文 |
| alarms | {number,type,typeLabel,axis,message} |
| macros | {number,value,decimals,available,returnCode?}，value/decimals 可为 null |
| settings | {id,label,groupName,value,unit,minValue,maxValue}，value 是字符串 |
| checks | {module,function,returnCode,returnLabel,status,detail?,error?} |

checks.status 为 verified/unsupported/missing-option/call-error/probe-error。

**HTTP 200 也可能包含局部错误。** errors.programs、errors.alarms、errors.macros、errors.capabilities 分别表示模块读取失败。programs 为空且 errors.programs 非空，不能据此判断 CNC 没有程序。

## 4. Web 工作台 API

供本机控制台使用，新增外部集成优先使用第 7 节 MCP。

### 4.1 GET /api/fleet

查询参数：mode=demo 或 live，缺省 demo。成功 HTTP 200 返回 FleetData；失败 HTTP 500 返回 `{"error":"说明"}`。

```powershell
$baseUri = 'http://127.0.0.1:3000'
$fleet = Invoke-RestMethod "$baseUri/api/fleet?mode=demo"
$fleet.machines | Select-Object id, name, status, mode, program
```

live 会查询已登记机床快照。若有已提交的排队/执行中任务，读取还会唤醒后台任务队列；它不是暂停队列的状态查看方式。

### 4.2 POST /api/fleet

共同字段：mode、action，以及按第 2 节要求提供的 requestId。下表列出额外字段，? 表示可选。成功 HTTP 200 返回完整 FleetData；失败 HTTP 400 返回 error。

| action | 必要字段 / 可选字段 | 行为 |
| --- | --- | --- |
| addMachine | id,name,group,host,port | 登记设备；live 先探测网关配置目标 |
| createGroup | group | 创建分组 |
| groupMachines | machineIds,group | 调整设备分组 |
| createProgram | oNumber,name,content；category?,machineModel?,machineId? | 创建独立 v1 草稿，返回 FleetData 和 createdProgramId，不下发 |
| saveProgram | id,expectedVersion,content；message? | 新版本退回 draft |
| approveProgram | id,expectedVersion | 检查并批准指定版本 |
| createJob | requestId,command,machineIds,reason；programId?,expectedProgramVersion? | 异步任务；deploy 必须有已批准的 programId |
| stepJob | jobId | 唤醒队列，不保证同步执行一步 |
| cancelJob | jobId | 只取消 queued 项 |
| acknowledgeTask | jobId,machineId,note | 本地操作员记录现场核对，关闭 uncertain 项 |
| setDemoMode | machineIds,machineMode | 仅 demo，EDIT/AUTO；设备需 ready/paused |
| resetDemo | 无 | 仅 demo，恢复演示数据，保留幂等收据 |

主要约束：

- 设备 id 为 2–32 位字母/数字/下划线/连字符，首字符为字母或数字，存储前转大写；其他记录 ID 使用返回值。
- name ≤80 字符，group ≤40，host ≤200 且只含字母、数字、点、下划线、冒号或连字符；port 为 1–65535 整数。
- oNumber 输入最长 12 字符，规范形式为 O 加 1–8 位数字。平台保留前导零写法；编号字段与正文保持一致。网关只接受正数程序号，并格式化为至少四位数字。
- createProgram 的 category、machineModel 在 live 可选，各 ≤80，默认“平台程序”和“FANUC”；demo 使用固定分类。
- 2026-12-10：同一 O 号可建立多份独立平台程序，以 `id` 区分版本和批准记录。可选 `machineId` 必须是已登记设备，限定后不可派发到其他机床；不传表示未限定设备，需要逐机核对适用性。`createdProgramId` 指向本次创建的记录，携带相同 `requestId` 和参数重试仍返回该 ID。不要用 O 号查找第一条程序作为创建结果。
- content 非空，入口最多 1,048,576 字符；live 创建时执行静态检查，live 保存时检查 1 MiB UTF-8 大小，各模式批准时执行静态检查。它不是刀路、机型适配或碰撞验证。
- message ≤160；reason、人工核对 note 均为 4–200 字符。
- command 为 deploy/start/pause/reset，**live 只接受 deploy**。REST 可省略 expectedProgramVersion，但调用方应显式传入。
- 新增 live 设备的 host/port 必须已在网关配置白名单内；接口不扩展网关配置，不修改 CNC 网络参数。
- acknowledgeTask 只供本地人类操作员现场核对。它将异常项关闭为 failed，记录说明，不将失败改成上传成功，不重试或操作 CNC。

创建草稿示例（仅 demo，程序号需未被占用）：

```json
{
  "mode": "demo",
  "action": "createProgram",
  "requestId": "a9a8a476-2cce-44ed-990a-781f6ac9dd01",
  "oNumber": "O7777",
  "name": "接口保存示例",
  "content": "%\nO7777 (API EXAMPLE)\nM30\n%"
}
```

批准时使用返回的 program.id 和 version：

```json
{
  "mode": "demo",
  "action": "approveProgram",
  "requestId": "a9a8a476-2cce-44ed-990a-781f6ac9dd02",
  "id": "<programId>",
  "expectedVersion": 1
}
```

下发任务示例（替换设备 ID，并满足白名单、EDIT 等条件）：

```json
{
  "mode": "demo",
  "action": "createJob",
  "requestId": "a9a8a476-2cce-44ed-990a-781f6ac9dd03",
  "command": "deploy",
  "machineIds": ["CNC-001"],
  "programId": "<programId>",
  "expectedProgramVersion": 1,
  "reason": "验证程序保存接口"
}
```

从返回 jobs 中按 requestId 找到任务，继续查询 tasks。HTTP 200 时任务也可能已是 blocked，不能直接显示“上传成功”。

### 4.3 GET /api/fleet/machine

| 查询参数 | 必填 | 说明 |
| --- | --- | --- |
| mode | 是 | demo/live |
| machineId | 是 | 平台设备 ID |
| macroFrom | 否 | 默认 500，1–9999 |
| macroCount | 否 | 默认 10，1–100，末项 ≤9999 |

成功 HTTP 200 返回 MachineEngineeringData；整体校验/查询错误 HTTP 400。

```powershell
Invoke-RestMethod "$baseUri/api/fleet/machine?mode=demo&machineId=CNC-001&macroFrom=500&macroCount=10"
```

### 4.4 POST /api/fleet/machine

共同字段：mode、action、machineId。写操作另按通用规则传 requestId。

| action | 额外字段 | 返回与作用 |
| --- | --- | --- |
| readMachineProgram | oNumber | {ok:true,program:{oNumber,name?,content}}，只读 CNC |
| pullProgram | oNumber；targetProgramId?,expectedVersion? | {ok:true,programId}，导入平台草稿 |
| updateSetting | id,value,reason | {ok:true}，修改白名单设置并回读 |
| syncMachine | 无 | {ok:true}，重新探测连接、能力和白名单 |
| removeMachine | 无 | {ok:true}，停用平台登记，保留历史 |
| selectProgram | oNumber | {ok:true}，仅 demo，选择已在虚拟内存中的程序，不启动 |

成功 HTTP 200，失败 HTTP 400。此接口不返回新 FleetData，需要时另行刷新。

2026-12-10：pullProgram 默认新建当前机床专用的独立草稿，即使库中已有同号程序也不更新它。需要更新时，必须同时明确提供 targetProgramId 和 expectedVersion，且目标平台程序已限定为当前机床、O 号一致；成功后该 ID 的版本递增并成为 draft。单独传 expectedVersion 会被拒绝。只写平台记录，不向 CNC 写入。

updateSetting 的 id 来自工程 settings，通常形如 CNC-001:macro-500；value 必须有限且在白名单上下限内，reason 为 4–200 字符。真实写入在网关侧还要求 EDIT、复位/停止、无急停和报警。

除 readMachineProgram/pullProgram 外，有 queued/running/uncertain 任务时会拒绝维护。live 的 updateSetting/syncMachine/removeMachine 使用共享维护占用，避免与下发冲突。

```json
{
  "mode": "demo",
  "action": "readMachineProgram",
  "machineId": "CNC-001",
  "oNumber": "O7777"
}
```

## 5. 程序下发与结果判定

1. 查询设备和能力，确认目标程序号在 allowedPrograms 内。
2. 获取 CNC 目录，必要时读取同号正文。目录最多返回 200 项，不能把“列表没有此号”无条件视为程序号空闲。
3. 创建/保存平台程序，记录 programId、version，批准指定版本。
4. 操作员让设备保持 EDIT、停止且无报警，创建 deploy 任务。
5. 平台执行前再次核对版本、批准状态、白名单、设备状态和任务占用。
6. 网关执行 FOCAS 下载，平台再读取同一 CNC 的该 O 号并比较规范化 SHA-256。
7. 只有目标 tasks 为 succeeded 才表示回读验证通过，deployments 记录对应版本和时间。

| 返回位置 | 能证明什么 |
| --- | --- |
| REST 返回任务 / MCP 返回 jobId | 请求已受理，仍需查询逐机状态 |
| 网关 accepted:true | 下载调用链返回成功；该接口没有完成程序全文回读 |
| 平台任务 succeeded | 本次程序内容回读散列一致；未选择或启动程序 |
| 平台任务 uncertain | 写入结果或验证不确定；不能宣称成功，也不能宣称一定未写入 |

代码没有“同号自动备份”“发现同号必定拒绝”“失败自动回滚”保证。写入已有 O 号可能影响原内容，具体由控制器处理；白名单只授权号码，不代表号码空闲。

运行超过 120 秒的任务可能被标为 uncertain，不会自动重复物理写入。取消队列、停止 AI 对话不等于停止机床。人工核对必须由本地操作员完成，Agent/MCP 只能查询待核对项。

## 6. 兼容接口 /api/control

保留早期控制台协议，固定 live 工作区。新增前端功能优先使用统一 fleet 接口。

GET 返回 `{machines,programs,settings,audit,deployments,gateway}`。记录多为数据库 snake_case 字段；machines 附带 snapshot，gateway 为 {configured,polledAt}，不能按 FleetData 解析。GET 失败 HTTP 500。

POST 按 action 分派：

| action | 请求字段 | 成功结果 |
| --- | --- | --- |
| probeMachine | id,name,networkHost,focasPort | {probe:ProbeResult} |
| readSdkCapabilities | machineId? | {machineData:{kind:"capabilities",inventory,modules,machineId,validation}}；未指定设备时 validation=null |
| readMachineAlarms | machineId | {machineData:{kind:"alarms",machineId,alarms,count,capturedAt}} |
| listMachinePrograms | machineId | {machineData:{kind:"programs",machineId,programs,count}} |
| readMachineMacros | machineId,from,count | {machineData:{kind:"macros",machineId,macros,from,count,capturedAt}} |
| addMachine | id,name,networkHost,focasPort,workshop | 完整 control 数据 |
| createProgram/saveProgram/approveProgram | 与统一业务字段一致 | 完整 control 数据；创建时附 createdProgramId |
| syncMachine/removeMachine | machineId；requestId? | 完整 control 数据 |
| pullProgram | machineId,oNumber；targetProgramId?,expectedVersion?,requestId? | 完整 control 数据及 programId |
| updateSetting | id,value,reason；requestId? | 从设置 id 查设备，返回完整 control 数据 |
| deployProgram | id（平台程序 ID）,machineId；expectedVersion?,requestId? | control 数据附加 jobId、queued:true、message |

deployProgram 已转入异步队列。省略 requestId 会生成新值，重试方必须主动携带稳定 requestId。省略 expectedVersion 时使用已有任务版本或当前版本；approveProgram 也可默认当前版本，新调用方应明确传版本。

POST 普通错误 HTTP 400；直接网关错误尽量保留状态码，上游 401 转为 502。所有错误返回 error；不是每层业务错误都会保留网关原始状态。

## 7. MCP 接口

### 7.1 协议与发现

- POST /api/mcp：Bearer 鉴权的无状态 Streamable HTTP。
- 由 SDK 协商初始化与协议版本，服务名 nexus-cnc-platform，版本 1.0.0。
- 支持标准 tools/list、tools/call。传输返回 JSON，不提供 GET SSE 或会话删除通道；认证通过后非 POST 返回 405。
- GET /api/ai/tools 返回工具 JSON Schema、策略与 configured 等标志，不返回令牌，拒绝跨源浏览器访问。
- 可选 x-nexus-session-id 为 1–80 位字母/数字/下划线/连字符，仅用于追踪。
- 工具参数使用严格 Schema，未知字段会被拒绝。

所有工具均含 mode，写工具均含 requestId。分页参数 offset 默认 0，limit 默认 25、范围 1–100；返回 {items,total,offset,limit,nextOffset}，没有下一页时 nextOffset=null。

下表省略共同 mode 和写工具 requestId；? 为可选，“分页”代表 offset?/limit?。

| 工具 | 读/写 | 参数 | 主要结果 |
| --- | --- | --- | --- |
| machines_list | 读 | 分页,group?,status?,query? | 分页设备，加 mode/capturedAt |
| machines_get | 读 | machineId | {mode,machine} |
| machines_register | 写 | id,name,group,host,port | {machine} |
| machines_remove | 写 | machineId | {ok:true} |
| machines_sync | 写 | machineId | {ok:true} |
| engineering_read | 读 | machineId,macroFrom?,macroCount? | MachineEngineeringData |
| machine_program_read | 读 | machineId,oNumber | {ok:true,program}，机床正文 |
| machine_program_pull | 写 | machineId,oNumber,targetProgramId?,expectedVersion? | {ok:true,programId}，默认独立机床草稿 |
| machine_program_select | 写 | machineId,oNumber | {ok:true}，仅 demo |
| settings_update | 写 | machineId,id,value,reason | {ok:true} |
| programs_list | 读 | 分页,query? | 分页程序摘要，加 mode |
| programs_read | 读 | programId | {program}，平台全文 |
| programs_create | 写 | oNumber,name,content,machineId? | {program} 摘要，含独立 ID 和设备限定 |
| programs_update | 写 | id,expectedVersion,content | {program} 摘要 |
| programs_validate | 读 | oNumber,content | {mode,issues,kind:"static-text-check"} |
| programs_approve | 写 | id,expectedVersion | {program} 摘要 |
| deployments_list | 读 | 分页,machineId?,programId? | 分页部署记录 |
| groups_list | 读 | 无 | {groups:[{name,machines}]}，machines 是数量 |
| groups_create | 写 | group | {group} |
| groups_assign | 写 | machineIds,group | {group,machineIds} |
| operations_preview | 读 | command,machineIds,programId?,expectedProgramVersion? | {mode,command,program?,capturedAt,targets} |
| operations_submit | 写 | command,machineIds,reason,programId?,expectedProgramVersion? | {jobId,status,tasks,message} |
| jobs_list | 读 | 分页,machineId? | 分页任务摘要 |
| jobs_get | 读 | jobId | {job} 摘要，包含 tasks |
| jobs_cancel | 写 | jobId | {job}，仅取消 queued 项 |
| jobs_reconciliation | 读 | jobId | {jobId,requiresLocalHuman:true,tasks,message} |
| audit_query | 读 | 分页,query? | 分页事件 |
| demo_mode_set | 写 | machineIds,machineMode | {machineIds,machineMode}，仅 demo |
| demo_reset | 写 | 无 | {mode:"demo",reset:true} |

补充约束：

- identifier 一般非空且 ≤200 字符；query ≤100；reason 4–200；版本为正整数；machineIds 1–50。
- MCP content 同时限制字符长度和 UTF-8 字节数，均 ≤1,048,576。
- operations_submit 的 deploy 必须有 programId 和 expectedProgramVersion；preview 不创建任务，targets 为 {machineId,machineName,allowed,blocker}。
- 程序摘要省略 content，增加 UTF-8 bytes；任务摘要内的 program 同样省略正文。issues 为 {severity,line,message}，severity 是 error/warning/info。
- jobs_reconciliation 只能查看 uncertain 项，没有代替操作员确认的工具。
- 元数据 liveWrite:true 表示平台具备受控写能力，不代表外部令牌有该权限。外部令牌对 live 的全部写工具均被拒绝，包括创建平台草稿、调整分组。

### 7.2 调用示例

下面使用项目已安装的 MCP SDK，仅读取 demo。令牌从进程环境读取，不写入源码。

```javascript
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const token = process.env.PLATFORM_MCP_TOKEN;
if (!token) throw new Error('请配置外部 MCP 令牌');
const client = new Client({ name: 'nexus-api-example', version: '1.0.0' });
try {
  await client.connect(new StreamableHTTPClientTransport(
    new URL('http://127.0.0.1:3000/api/mcp'),
    { requestInit: { headers: { Authorization: 'Bearer ' + token } } }
  ));
  const result = await client.callTool({
    name: 'machines_list',
    arguments: { mode: 'demo', offset: 0, limit: 10 }
  });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  console.log(result.structuredContent ?? result.content);
} finally {
  await client.close();
}
```

成功工具结果位于 JSON-RPC result，包装结构示意：

```json
{
  "content": [{"type": "text", "text": "{\"mode\":\"demo\",\"items\":[]}"}],
  "structuredContent": {"mode": "demo", "items": []}
}
```

实际业务字段以对应工具为准。业务失败可能仍为 HTTP 200，但 result 含 isError:true；客户端应同时检查 HTTP、JSON-RPC error 和工具 isError。

## 8. AI 助手接口

浏览器访问 Web 的 /api/ai 前缀，内部 Agent 路径省略此前缀。写请求必须为 application/json；代理普通超时 8 秒，模型 check 为 25 秒；SSE 建连后持续转发。

### 8.1 配置与模型验证

| 方法和路径 | 请求 | 成功结果 |
| --- | --- | --- |
| GET /api/ai/settings | 无 | 脱敏公开配置 |
| PUT /api/ai/settings | provider?,model?,baseUrl?,apiKey?,policy? | 更新后公开配置 |
| POST /api/ai/check | {} | {ok:true,message}，实际请求模型验证 |
| GET /api/ai/tools | 无 | MCP 工具 Schema 和策略 |

公开配置字段：provider、model、baseUrl、policy、hasApiKey、configured、available、mcpEndpoint，不返回 apiKey。Agent 不可用时 GET settings 仍可能 HTTP 200，带 available:false、configured:false、error；其他代理失败通常为 503。

provider 支持 openai-compatible（兼容 Chat Completions）、openai（Responses）、anthropic（Messages）。

model 最长 200；baseUrl 最长 1024，不允许内嵌认证、查询串或片段；远端 HTTPS，本机可 HTTP。apiKey 最长 4096 且无换行。apiKey 省略/空串时，同供应商同地址沿用旧值；供应商或地址改变时不沿用旧密钥。有活动会话时修改配置返回 409。

| policy | 内置助手权限 |
| --- | --- |
| read-only | 只读 |
| demo-control | 允许 demo 写入，提交执行任务仍需确认；live 只读 |
| confirm-control | 所有写操作需逐次人工确认，可在规则允许范围写 live |

确认凭证绑定会话、工具名、完整参数和有效期；内部令牌不等于永久写权限，聊天文本不能代替确认卡。

### 8.2 会话

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| GET /api/ai/sessions?mode=demo | 必须有 mode | 200 {sessions:[{id,title,mode,updatedAt}]}，最近最多 100 个 |
| POST /api/ai/sessions | {mode} | 201 {id,title,mode,updatedAt} |
| GET /api/ai/sessions/{id} | 无 | 200 会话视图 |
| POST /api/ai/sessions/{id}/messages | {text,context?} | 202 {ok:true}，后台生成 |
| GET /api/ai/sessions/{id}/events | 无 | SSE，事件名 snapshot |
| POST /api/ai/sessions/{id}/stop | {} | 200 {ok:true,message} |
| POST /api/ai/sessions/{id}/approvals/{approvalId} | 只能含 {"decision":"approve"} 或 {"decision":"reject"} | 200 {ok:true} |

会话视图是 {session:{id,title,mode,updatedAt},messages,running}。消息至少有 id、role、text、createdAt，工具/确认消息带额外字段；不能假定所有消息都是自然语言回复。

text 去除首尾空白后为 1–12,000 字符。context 可含：

```json
{
  "machineIds": ["CNC-001"],
  "viewedMachineId": "CNC-001",
  "page": "machines"
}
```

page 为 machines/programs/jobs/settings，默认 machines；设备数组去重后最多 50 个，单个 ID 最长 64。context 是界面上下文，不是授权凭据。

SSE 每个 snapshot 的 data 是完整会话视图，不是文字增量；约每 15 秒发送心跳注释。最多 24 条流，同一会话最多 6 条；没有事件游标重放协议。

```text
event: snapshot
data: {"session":{"id":"<sessionId>","title":"查看设备","mode":"demo","updatedAt":"2026-11-16T00:00:00.000Z"},"messages":[],"running":false}
```

最多同时运行 4 个助手会话；同会话不能并发生成；每个环境最多 200 个会话；已有 1,000 条消息时需新建会话。正常生成有 3 分钟上限，等待人工确认期间暂停计时；确认等待最多 5 分钟。

停止会话/重启 Agent 不撤销已提交任务，也不启动或停止机床。确认接口供本地操作员交互使用，自动客户端不得代人点击确认或关闭现场核对项。

## 9. Windows FOCAS 网关 API

Web 后端到网关的接口。令牌留在服务端；业务调用方优先走平台队列，保留版本、占用、审计和回读记录。

### 9.1 接口总表

{id} 均为 gatewayMachineId，路径参数应 URL 编码。

| 方法和路径 | 请求 | HTTP 200 返回 |
| --- | --- | --- |
| GET /health/live | 无，免鉴权 | {ok:true,service:"NexusCncGateway"} |
| GET /health/ready | Bearer | {ok:true,focasDll:"available",machineIds,machineId} |
| POST /v1/machines:probe | {host,port} | ProbeResult |
| GET /v1/machines/{id}/snapshot | 无 | MachineSnapshot |
| GET /v1/machines/{id}/alarms | 无 | {alarms,count,capturedAt} |
| GET /v1/machines/{id}/programs | 无 | {programs,count} |
| GET /v1/machines/{id}/programs/{oNumber} | 无 | {oNumber,name,content} |
| GET /v1/machines/{id}/macros | from?,count? | {macros,from,count,capturedAt} |
| GET /v1/machines/{id}/capabilities | 无 | {capabilities,checks,readOnly:true,capturedAt} |
| POST /v1/machines/{id}/programs:deploy | {oNumber,content,sha256} | {accepted:true,operationId} |
| POST /v1/machines/{id}/settings:write | {id,value,reason} | {value,verified:true} |

/health/ready 表示初始化与运行库配置就绪，不逐台连接 CNC 验证。probe 只允许配置中完全匹配的 host/port，不扫描网段，不需要平台 id/name。

### 9.2 读取结构与边界

ProbeResult：

`{gatewayMachineId,controller,controllerType,machineType,additionalInfo,series,version,axes,latencyMs,capabilities,writableSettings}`。

网关 controller 来自配置；Web 结合控制器类型等解析显示名称。writableSettings 每项为 {id,groupName,label,value,unit,minValue,maxValue}，id 是网关本地设置 ID，例如 macro-500。

MachineSnapshot：

`{status,mode,program,sequence,progress,spindle,feed,positions,parts,alarm,capturedAt,latencyMs}`。

当前网关 parts/progress 返回 null，部分采集失败的数值也可能为 null。平台转为 FleetMachine 时将 latencyMs 命名为 latency，并在连接失败时构造 offline。

capabilities 字段：

`snapshots,alarms,programDirectory,programRead,programWrite,macroRead,macroWrite,settingWrite,offsetRead,parameterRead,diagnosticRead,historyRead,pmcRead,dataServer,machineControl,allowedProgramNumbers`。

能力标志不代表任意 SDK 函数已开放为 API。offsetRead 等扩展标志来自预定义只读探针，没有任意参数/刀补/PMC 地址读写路由；基础读取标志也不能代替每次请求结果。machineControl=false。

目录使用 cnc_rdprogdir3，一次最多 200 条，**没有分页、全目录遍历或总数保证**。modifiedAt 无法解析时为 null。

宏变量默认 from=500、count=20（Web 工程接口默认 count=10）；from 1–9999、count 1–100、末项 ≤9999。个别变量不可读时保留 available=false/returnCode。

### 9.3 程序写入

协议示意，不是自动执行脚本：

```json
{
  "oNumber": "O7777",
  "content": "%\nO7777 (API EXAMPLE)\nM30\n%",
  "sha256": "<规范化程序文本的64位十六进制SHA-256>"
}
```

sha256 规则与 lib/gcode.ts 一致：CRLF/CR 统一为 LF → 删除每行末尾空格和制表符 → 整体 trim → 对 UTF-8 字节计算 SHA-256，输出十六进制。

要求目标号码在白名单内、通过单程序号码检查、以 % 结束、散列一致，且能用配置的 ProgramEncodingCodePage 编码（默认 932）。CNC 编码用于传输与大小检查，**不是散列编码**；不要发送 NUL。

写入前要求 EDIT、复位或停止、无急停和报警。程序保护/存储空间等限制可能由具体 FOCAS 调用报错；没有独立容量预检或旧程序备份流程。

operationId 是网关生成的标识，不是平台 jobId，也没有网关按 operationId 查询状态接口。accepted 后的平台回读见第 5 节。

### 9.4 设置写入

只允许配置 writableSettings 内的宏变量，数值在范围内、reason 非空，同样要求 EDIT、复位/停止、无急停和报警。写后读取验证，成功返回 value/verified；回读不一致 HTTP 422。

网关自身不处理平台 expectedVersion、操作者登录或逐次 AI 确认，因此业务调用应经平台服务。

### 9.5 网关错误

```json
{
  "error": "读取程序目录失败：EW_VERSION (-7)",
  "requestId": "<追踪编号>",
  "focasReturnCode": -7
}
```

focasReturnCode 只在存在时附带。x-nexus-request-id 缺省由网关生成；传入时仅保留字母、数字、连字符、下划线，最多 64 位。

| HTTP | 常见含义 |
| --- | --- |
| 400 | 字段、范围、编码或 SHA-256 不符合要求 |
| 401 | Bearer 令牌错误 |
| 403 | 地址/程序号不在白名单，或程序受保护不可读等 |
| 404 | 路由、配置设备或白名单设置不存在；不是所有“CNC 无此程序”都返回 404 |
| 409 | 模式、运行、急停或报警状态不满足写入条件 |
| 413 | 请求体或程序过大 |
| 422 | 设置回读不一致 |
| 500 | 网关内部异常 |
| 502 | 非零 FOCAS 返回码或无效返回数据 |
| 504 | FOCAS 传输持续无进展而超时 |

Web 网关客户端另可能产生 503（未配置）/504（HTTP 超时）。GATEWAY_TIMEOUT_MS 为 1000–30000，默认 8000；调整它不会改变 CNC 通信配置。

项目标签包含 EW_SOCKET (-16)、EW_VERSION (-7)、EW_DATA (5)。单个标签不能定位唯一原因，需记录失败发生在连接、目录、下载开始/数据/结束或回读阶段。尤其不能仅凭 EW_DATA (5) 判定重复程序号；写后回读失败仍保留 uncertain。

## 10. 对接错误处理

| 入口 | 必须检查 |
| --- | --- |
| Fleet GET | HTTP 200/500 与 error；机器项也可能 offline |
| Fleet POST、Machine GET/POST | HTTP 200/400 与 error；成功中继续检查 tasks/errors |
| MCP | HTTP、JSON-RPC error、result.isError，再检查任务结果 |
| AI | HTTP 202 只表示消息受理，继续读取会话/SSE |
| 网关写入 | HTTP 与返回体；程序 accepted 后还需平台回读证明 |

只读请求可常规退避重试。写超时先按 requestId/jobId 查记录；uncertain 交本地人工核对。浏览器报错、AI 停止、HTTP 断开，都不能证明 CNC 没收到数据。

AI 的 409 也可能表示会话忙、配置冲突或确认失效；429 表示会话/流并发过多；415 表示缺少 JSON Content-Type。MCP 的 401/403/503 常见于令牌错误、跨源拒绝、令牌配置缺失/冲突。

本次文档整理没有向 CNC 发送程序、修改设置或启动加工。

## 11. 源码与相关文档

| 内容 | 依据 |
| --- | --- |
| Web 路由 | [fleet](../app/api/fleet/route.ts)、[machine](../app/api/fleet/machine/route.ts)、[control](../app/api/control/route.ts) |
| 业务校验与维护 | [platform-service.ts](../lib/platform-service.ts)、[machine-service.ts](../lib/machine-service.ts) |
| 数据、任务与回读 | [fleet.ts](../lib/fleet.ts)、[fleet-executor.ts](../lib/fleet-executor.ts)、[fleet-server.ts](../lib/fleet-server.ts) |
| 幂等与身份 | [operation-context.ts](../lib/operation-context.ts)、[operation-request.ts](../lib/operation-request.ts) |
| MCP Schema/鉴权 | [mcp-tools.ts](../lib/mcp-tools.ts)、[mcp-server.ts](../lib/mcp-server.ts) |
| AI 会话 | [server.mjs](../agent/server.mjs)、[store.mjs](../agent/store.mjs)、[confirmations.mjs](../agent/confirmations.mjs) |
| 网关与 FOCAS | [GatewayServer.cs](../gateway/windows/NexusFocasGateway/GatewayServer.cs)、[FocasClient.cs](../gateway/windows/NexusFocasGateway/FocasClient.cs) |
| 程序检查/散列 | [gcode.ts](../lib/gcode.ts) |
| 使用与部署 | [AI/MCP 说明](agent-and-mcp.md)、[部署指南](deployment-guide.md)、[网关 API 简版](gateway-api.md)、[项目结构](project-guide.md) |

后续修改接口时应同步维护本文与 MCP Schema；实时工具参数以 tools/list 或 /api/ai/tools 返回的 Schema 为准。
