# NEXUS CNC 边缘网关 API 契约

边缘网关运行在可访问 CNC 生产 VLAN 的 Windows 主机上，并使用 FANUC 官方 FOCAS2 SDK。NEXUS Worker 仅调用下列受控业务接口，不允许透传任意 FOCAS 函数。

## 通用要求

- 仅接受 HTTPS；建议额外使用 mTLS 或企业零信任隧道。
- 每个请求使用 `Authorization: Bearer <token>`。
- `x-nexus-request-id` 用于端到端追踪和幂等去重。
- JSON 响应使用 UTF-8。成功返回 2xx；失败返回 `{ "error": "可操作的错误说明" }`。
- 每台机床的 FOCAS 调用必须串行化；句柄需要超时、释放、心跳和断线重连。
- 网关不得自动执行 Cycle Start，不得绕过急停、安全门、安全 PLC 或 OEM PMC 联锁。

## 1. 探测设备

`POST /v1/machines:probe`

```json
{
  "id": "CNC-01",
  "name": "VMC-850 A",
  "host": "10.10.1.21",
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

只有经过现场验证的设置才能出现在 `writableSettings`。`allowedProgramNumbers` 是网关明确允许上传覆盖的 O 号；应用上传前会检查，网关仍必须再次强制校验。控制器不支持的能力必须返回 `false`，不能猜测。

## 2. 现场能力验证

`GET /v1/machines/{gatewayMachineId}/capabilities`

该接口只执行预定义的只读探针并返回每个函数的 `returnCode`、`returnLabel`、`status` 和测试范围。当前 0i-MF 已验证刀补/G54、参数/设置、诊断及 PMC 读取；历史接口返回 `EW_FUNC (1)`，Data Server 返回 `EW_VERSION (-7)`。接口不得接受任意函数名、参数号或 PMC 地址。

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
  "parts": 128,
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

以太网网关使用 `cnc_rdprogdir3`，起始程序号按 32 位整数引用传入；单次最多读取 200 项。`cnc_rdprogdir4` 仅适用于部分控制器的 HSSB 连接，在 0i-F 以太网连接上会返回 `EW_VERSION (-7)`。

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

这里的 `deploy` 仅指“将已批准的本地版本上传到 CNC 程序内存，并回读校验”，不包含程序选择或 Cycle Start。网关在接受前必须检查设备能力、模式、运行/报警状态、程序保护、O 号白名单和可用内存。上传完成后，NEXUS 会调用读取程序接口并自行比较规范化内容的 SHA-256；不一致时不会将版本标记为已上传。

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

网关必须再次校验白名单、范围、单位、机床状态和操作者上下文，保存原值，执行写入并通过独立读取确认。写入状态不明确时必须失败关闭，不能返回 `verified: true`。

## 失败状态

- `400`：字段、O 号或范围无效
- `401/403`：令牌无效或操作未授权
- `404`：设备、程序或设置不存在
- `409`：设备状态、程序冲突或版本前置条件不满足
- `422`：控制器不支持该能力或回读不一致
- `502/503/504`：FOCAS、CNC 网络或网关暂不可用

错误信息不得包含令牌、DLL 路径、内存内容或其他敏感配置。
