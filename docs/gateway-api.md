# NEXUS CNC 边缘网关 API 契约

2026-12-10 中文支持更新：增加 NC 文件编码选择与预览、逐机编码配置、写入前字符预检及严格回读。新 Web 的真实下发需要同时升级网关；完整配置、接口与兼容性边界见 [中文程序支持说明](chinese-program-support.md)。

边缘网关运行在可访问 CNC 生产 VLAN 的 Windows 主机上，并使用 FANUC 官方 FOCAS2 SDK。NEXUS Worker 仅调用下列受控业务接口，不允许透传任意 FOCAS 函数。

本简版按 2026-11-16 工作区实现校正。Web 业务接口、29 个 MCP 工具、AI 会话和完整错误语义见 [项目总结与完整 API 文档](api-reference.md)。

## 通用要求

- 当前 Windows 网关只允许监听本机 HTTP（127.0.0.1 或 localhost）；跨主机接入由外层 HTTPS/受控隧道提供，不能直接修改监听为公开地址。
- 除 `GET /health/live` 外，每个请求使用 `Authorization: Bearer <token>`。
- `x-nexus-request-id` 仅用于日志追踪，没有网关幂等去重；写操作去重由平台 `requestId` 与任务队列负责。
- JSON 响应使用 UTF-8。成功返回 2xx；失败返回 `{ "error": "可操作的错误说明" }`。
- 每台机床的 FOCAS 调用串行化，每次连接申请句柄并在结束后释放。
- 网关不得自动执行 Cycle Start，不得绕过急停、安全门、安全 PLC 或 OEM PMC 联锁。

## 1. 探测设备

`POST /v1/machines:probe`

```json
{
  "host": "192.0.2.13",
  "port": 8193
}
```

成功响应：

```json
{
  "gatewayMachineId": "cnc-01",
  "controller": "FANUC 0i-MF Plus",
  "series": "0i-F Plus",
  "version": "01.2",
  "axes": ["X", "Y", "Z"],
  "latencyMs": 18,
  "capabilities": {
    "snapshots": true,
    "alarms": true,
    "programDirectory": true,
    "programRead": true,
    "programWrite": true,
    "macroRead": true,
    "macroWrite": true,
    "settingWrite": true,
    "offsetRead": true,
    "parameterRead": true,
    "diagnosticRead": true,
    "historyRead": false,
    "pmcRead": true,
    "dataServer": false,
    "machineControl": false,
    "allowedProgramNumbers": [9001, 9002]
  },
  "writableSettings": [
    {
      "id": "macro-500",
      "groupName": "宏变量白名单",
      "label": "#500 测头基准 Z",
      "value": "-248",
      "unit": "µm",
      "minValue": -5000,
      "maxValue": 5000
    }
  ]
}
```

`writableSettings` 来自已配置的宏变量白名单。`allowedProgramNumbers` 授权可写 O 号，不代表这些号码空闲；平台与网关均会检查。基础读取能力标志表示接口开放，扩展能力由预定义探针确定，均不能替代每次调用的结果。probe 仅接受网关配置内匹配的 host/port，不扫描网段。

## 2. 现场能力验证

`GET /v1/machines/{gatewayMachineId}/capabilities`

该接口只执行预定义的只读探针，返回 `{capabilities, checks, readOnly: true, capturedAt}`。checks 包含每个函数的 `returnCode`、`returnLabel`、`status` 和测试范围。结果取决于具体控制器和选项，不能把一台设备的验证结果推广到其他设备。接口不接受任意函数名、参数号或 PMC 地址。

## 3. 读取快照

`GET /v1/machines/{gatewayMachineId}/snapshot`

```json
{
  "status": "ready",
  "mode": "MEM",
  "program": "O1001",
  "sequence": 120,
  "progress": null,
  "spindle": 0,
  "feed": 0,
  "positions": { "X": 65.0, "Y": -2.0, "Z": 100.0 },
  "parts": null,
  "alarm": null,
  "capturedAt": "2026-08-03T03:00:00.000Z",
  "latencyMs": 21
}
```

`status` 只能是 `running`、`ready`、`alarm`、`offline`、`paused` 或 `unknown`。无法可靠计算加工进度时，`progress` 必须为 `null`。

## 4. 读取当前报警

`GET /v1/machines/{gatewayMachineId}/alarms`

返回当前报警号、类型、轴号和控制器文本。没有报警时返回 `alarms: []`，不能把读取失败伪装成空数组。

## 5. 读取程序目录

`GET /v1/machines/{gatewayMachineId}/programs`

返回 CNC 内存中的程序号、注释、字节数和修改时间。

当前网关使用 `cnc_rdprogdir3`，起始程序号按 32 位整数引用传入，替代此前的 `cnc_rdprogdir4` 调用。单次最多读取 200 项，未实现分页或全目录遍历；列表没有某个号码不能独立证明该号码未被占用。

## 6. 读取程序

`GET /v1/machines/{gatewayMachineId}/programs/{oNumber}`

```json
{
  "oNumber": "O1001",
  "name": "阀体粗加工",
  "content": "%\nO1001 (VALVE BODY)\nG21 G90\nM30\n%"
}
```

网关需规范化 FOCAS 分块读取，保留程序内容语义，并拒绝响应中出现多个 O 号。

## 7. 读取宏变量范围

`GET /v1/machines/{gatewayMachineId}/macros?from=500&count=20`

单次最多读取 100 个。每项返回变量号、数值、小数位和 `available`；个别变量不可用时保留对应 FOCAS 返回码。

## 8. 上传程序到 CNC（内部接口名 deploy）

`POST /v1/machines/{gatewayMachineId}/programs:deploy`

```json
{
  "oNumber": "O1001",
  "content": "%\nO1001 (VALVE BODY)\nG21 G90\nM30\n%",
  "sha256": "64-character-lowercase-hex"
}
```

成功响应：

```json
{
  "accepted": true,
  "operationId": "01J4..."
}
```

网关 `deploy` 仅保存程序，不选择程序或执行 Cycle Start。网关检查 O 号白名单、内容/散列、编码和大小，以及 EDIT、停止、无急停/报警条件；程序保护和存储空间等控制器限制由 FOCAS 调用返回，没有独立容量预检、同号备份或回滚流程。

`accepted: true` 表示下载调用链成功，不表示已回读。完整平台流程随后读取该程序并比较规范化 SHA-256，只有一致才将逐机任务标为 `succeeded`；写入后出错或回读失败标为 `uncertain`，交本地人工核对，不自动重试。`operationId` 不是平台 `jobId`，网关没有按它查询任务的接口。

## 9. 写入白名单设置

`POST /v1/machines/{gatewayMachineId}/settings:write`

```json
{
  "id": "macro-500",
  "value": -250,
  "reason": "工单 WO-2026-0813 测头校准"
}
```

成功响应：

```json
{
  "value": -250,
  "verified": true
}
```

网关校验设置白名单、数值范围、非空原因和机床状态，按配置的小数位写入宏变量并回读验证。回读不一致返回 422。它不处理平台操作者登录/确认凭证，也没有独立的原值备份与自动回滚接口；业务操作应通过平台统一服务。

## 失败状态

- `400`：字段、O 号或范围无效
- `401/403`：令牌无效或操作未授权
- `404`：路由、配置设备或白名单设置不存在；CNC 程序不存在不一定返回 404
- `409`：机床模式、运行、急停或报警状态不满足写入条件
- `413`：请求体或程序超过大小限制
- `422`：设置回读不一致
- `500/502/504`：网关内部异常、FOCAS 错误或传输超时；Web 客户端另可能返回未配置的 503

网关错误体为 `{error, requestId, focasReturnCode?}`。单凭 EW_DATA (5) 不能认定是程序号重复，应结合失败函数、阶段和现场结果判断。

错误信息不得包含令牌、DLL 路径、内存内容或其他敏感配置。

## 物料派发安全保存接口（2026-12-09）

新增 `GET /v1/machines/{id}/programs:inspect?oNumber=O6668` 和 `POST /v1/machines/{id}/programs:deploy-safe`。后者接收 `oNumber,content,sha256,expiresAt`，在设备锁内检查目标号：不存在才保存，相同规范化内容只验证，不同内容阻断。响应 `{accepted,written,operationId?,error?}`，必须检查 `accepted`，不能仅看 HTTP 200。原部署接口继续保留。

第一版只支持标准 PATH1 目录；旧网关不支持时平台拒绝物料派发，不回退到普通部署。完整返回语义、异常待核对策略和现场边界见 [物料派发 API](material-dispatch-api.md#7-网关升级与实际限制)。
