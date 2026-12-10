# 物料派发使用与 API 接入

2026-12-10 中文支持更新：增加 NC 文件编码选择与预览、逐机编码配置、写入前字符预检及严格回读。新 Web 的真实下发需要同时升级网关；完整配置、接口与兼容性边界见 [中文程序支持说明](chinese-program-support.md)。

更新日期：2026-12-10。本文对应已实现功能：按具体机床、物料和工序匹配，本地逐次确认，仅保存和回读验证。无需外部系统即可在控制台独立派发；原程序库的直接下发入口继续可用。

本次没有向真实机床写入，没有选择或启动程序。自动无人确认保存、回调通知、多程序整包和不同内容覆盖尚未实现。完整后续规划见 [设计方案](material-dispatch-design.md)。

## 1. 本地使用

1. 在程序库为各机床、各工序分别准备程序，建议创建时指定适用机床，核对并批准所需版本。目标机床必须已登记，程序号必须在平台和网关白名单中。
2. 打开 **物料派发 → 物料方案**，填写机床、物料编码、物料版本、工序和方案名称，选择已批准程序，核对后发布。
3. 打开 **本地派发与记录**，填写机床、物料编码和必填的工序，可选填物料版本和工单号，点击“匹配方案”。也可在 **物料工序总览** 按机床筛选各道工序，点击“按此方案派发”预填参数；预填不会提交任务。
4. 只能匹配唯一有效方案。详情会显示固定的程序号、版本、SHA-256、设备、来源和有效期。
5. 本地操作员确认现场 EDIT、停止、无报警等条件后，点击“确认仅保存，禁止运行”。
6. 在派发记录或任务中心查看结果。只有 `succeeded` 表示回读验证成功；`queued`、HTTP 202 和“任务已提交”都不表示已保存。

未配置 `INTEGRATION_CLIENTS` 时，上述本地流程仍完整可用。演示和真实工作区的方案、请求、任务分别存储。

方案发布后固定程序 ID、版本、程序号和规范化内容 SHA-256。修改或撤销批准会阻断后续执行；需要停用旧方案、发布新方案、建立新派发。匹配规则精确且区分大小写，不自动去除首尾空白，不做模糊匹配。新请求必须明确工序，即使当前只有一个方案也不能省略。省略物料版本时仍必须只有一个结果。旧请求按原 requestId 和原参数重试仍返回已有收据。

一台机床可以承担多个工序，每个工序分别绑定一个程序；同一物料也可在多台机床上加工。以下三行是独立方案，机床型号不参与替代匹配：

| 具体机床 | 物料 / 版本 | 工序 | 平台程序 |
| --- | --- | --- | --- |
| CNC-061 | PART-A / A | OP10 | 程序 ID A，O1001 |
| CNC-061 | PART-A / A | OP20 | 程序 ID B，O2001 |
| CNC-063 | PART-A / A | OP30 | 程序 ID C，O1001 |

程序库以 `programId` 区分程序，允许 O 号相同但内容、机床、版本独立。创建时可指定 `machineId`，指定后不能派发到其他机床。历史程序保留原 ID、版本、内容和批准状态，未限定设备的程序需要逐机核对适用性。程序的设备限定通过新增 `program_targets` 表保存，不重建旧程序表。

从机床导入默认创建该机床的独立草稿，不按 O 号更新已有平台程序。明确更新时必须同时提供 `targetProgramId` 和 `expectedVersion`，且目标属于当前机床、O 号一致。创建返回 `createdProgramId`，导入返回 `programId`；调用方应保存这些 ID，不要按 O 号取第一条记录。

总览只整理已发布方案，不推断工序先后或加工完成；当前没有一道工序绑定多个程序的程序包功能。机床内同号程序仍只有一个位置：物料派发遇到同号不同内容会阻断，平台允许同号独立记录不代表允许覆盖机床原程序。

“匹配方案”重试同一组输入会复用当前页面的请求号；明确要发起下一次业务请求时点击“开始新请求”。已有请求可在记录中继续处理。刷新页面后仍应先检查记录，避免把通信异常当作需要重新下发。

## 2. 集成配置与信任边界

外部系统只使用 `/api/integrations/v1/dispatches`，不得直接访问网关或借用控制台 API。控制台 `/api/fleet`、`/api/materials` 等延续本项目的受信任本地操作界面模型，不是面向不可信网络的鉴权入口。对外部署时只代理指定集成路径，配置 HTTPS、来源访问控制和请求限速，不把整个控制台或网关端口暴露给对方。

在服务器 `.dev.vars` 或对应 Worker secret 中设置 `INTEGRATION_CLIENTS`，值为 JSON 数组。以下是结构示例，不能直接使用占位哈希：

```json
[
  {
    "id": "erp-line-a",
    "name": "产线业务系统",
    "enabled": true,
    "mode": "demo",
    "tokenSha256": "替换成随机Bearer令牌的64位小写SHA256",
    "machineAliases": { "MC-03": "CNC-003" },
    "materialAliases": { "PART-A": "MAT-001" }
  }
]
```

- `id`：1–80 位字母、数字或连字符，稳定且唯一；不要为同一业务系统随意变更，否则幂等作用域会改变。
- `mode`：固定 `demo` 或 `live`，请求体不能覆盖。
- `machineAliases`：对方机床号 → 本项目机床 ID；不是 IP 地址或网关内部 ID。
- `materialAliases`：对方物料号 → 本项目物料编码；只允许显式配置的映射。
- `tokenSha256`：强随机令牌的 SHA-256；平台不需要保存明文令牌。每个客户独立令牌；与网关、Agent、MCP 令牌分开。
- 接入方不能指定程序内容、程序 ID、O 号、运行命令、操作员身份或审批标识。
- 配置修改后重启 Web 服务。停用客户或移除授权映射，会阻断尚未确认和执行前复核不通过的任务；已经开始的物理 I/O 不会被中止。
- 每客户最多 500 个机床映射、500 个物料映射；最多 50 个客户。配置不合法时集成入口关闭，本地入口仍可用。

管理员可在可信终端生成随机令牌和哈希，然后通过双方约定的安全渠道交付明文令牌。不要提交真实 `.dev.vars` 到 Git，也不要把令牌放入 URL、前端代码或普通日志。

```js
import { randomBytes, createHash } from "node:crypto";
const token = randomBytes(32).toString("hex");
const tokenSha256 = createHash("sha256").update(token, "utf8").digest("hex");
// 在安全的凭据交付流程中保存 token；服务器配置只需要 tokenSha256。
```

## 3. 外部派发 API

所有请求使用 `Authorization: Bearer <token>`。POST 使用 `Content-Type: application/json`，正文最多 **16 KiB UTF-8**。返回设置 `Cache-Control: no-store`。没有放开跨站 CORS，面向服务端到服务端接入。

### 创建或重取相同请求

`POST /api/integrations/v1/dispatches`

```json
{
  "requestId": "erp-wo20261209-0001",
  "machineNo": "MC-03",
  "materialCode": "PART-A",
  "materialRevision": "A",
  "operationCode": "OP10",
  "workOrderNo": "WO-20261209-0001",
  "dispatchSequence": 1001
}
```

| 字段 | 要求 |
| --- | --- |
| `requestId` | 必填，8–80 位字母、数字或连字符；发送前在调用方持久化，重试使用相同值 |
| `machineNo` | 必填，1–80 字符，必须命中本客户机床映射 |
| `materialCode` | 必填，1–80 字符，必须命中本客户物料映射 |
| `materialRevision` | 可选，1–40 字符；多个版本可能匹配时需明确填写 |
| `operationCode` | 必填，1–40 字符；必须精确指定当前要加工的工序 |
| `workOrderNo` | 可选，1–80 字符，仅追溯用途，不代表加工完成状态 |
| `dispatchSequence` | 可选，正的安全整数；按工作区、客户和实际目标设备递增，用于拒绝旧请求 |
| `issuedAt` | 可选，时间字符串，建议带时区的 ISO 8601；允许过去 30 分钟至未来 5 分钟，且早于有效期 |
| `expiresAt` | 可选，建议带时区的 ISO 8601；必须晚于接收时间且在未来 30 分钟内。省略时为接收后 30 分钟 |

新增收据返回 `202`；相同请求重取返回 `200`。两者都要检查 `dispatch.status`：

```json
{
  "mode": "demo",
  "dispatch": {
    "id": "<平台生成的UUID>",
    "requestId": "erp-wo20261209-0001",
    "source": "integration",
    "clientId": "erp-line-a",
    "machineId": "CNC-003",
    "materialCode": "MAT-001",
    "materialRevision": "A",
    "operationCode": "OP10",
    "status": "awaiting_approval",
    "message": "已固定方案，请本地操作员核对后确认；未保存到机床",
    "expiresAt": "<平台计算的有效期>",
    "recipe": {
      "id": "<方案UUID>",
      "programId": "<平台程序ID>",
      "programVersion": 3,
      "oNumber": "O1001",
      "sha256": "<固定的64位哈希>"
    }
  }
}
```

示例省略了部分追溯字段。响应不会包含程序正文、集成令牌或网关凭据。找不到方案或结果不唯一时也会保存收据，状态为 `rejected`，不会产生下发任务。

幂等范围为工作区 + 可信来源 + 客户 ID + requestId。同键不同参数返回 `409 IDEMPOTENCY_CONFLICT`。同键相同参数始终指向原收据，即使已过期、失败或取消也不会重新下发。更改别名映射后也不会把原请求重定向到另一台机床。

### 查询结果

`GET /api/integrations/v1/dispatches?requestId=erp-wo20261209-0001`

返回 `200 { mode, dispatch }`，只能查询当前客户自己的请求，找不到返回 `404`。建议以 2–5 秒间隔查询未完成请求，终态后停止；`uncertain` 需要人工核对，不应据此创建新请求自动补发。

### 取消未开始的请求

`POST /api/integrations/v1/dispatches`

```json
{ "action": "cancel", "requestId": "erp-wo20261209-0001" }
```

只允许取消本客户处于 `awaiting_approval` 或尚未领取的 `queued` 请求。取消与任务领取在同一 CAS 中竞争；执行已经开始时返回 `409 CANCEL_TOO_LATE`，不会发送机床停止命令。重复取消已取消请求返回原结果。

外部入口没有批准、直接选程序、上传程序正文或启动操作。

## 4. 状态与错误

| `dispatch.status` | 含义 / 调用方处理 |
| --- | --- |
| `awaiting_approval` | 唯一方案已固定，等待本地操作员确认，尚未保存 |
| `queued` | 确认已持久化并关联唯一任务，等待执行 |
| `running` | 已领取任务，不保证已经完成写入 |
| `succeeded` | 回读内容的规范化 SHA-256 一致；没有选择或运行程序 |
| `rejected` | 无匹配或多匹配，修正方案或参数后由业务人员建立新请求 |
| `blocked` | 方案、版本或其他条件失效，未自动补发 |
| `failed` | 写入前失败、明确未写入，或待核对任务被本地操作员核对关闭；需看 message |
| `uncertain` | 可能已发生写入或服务中断，需现场核对，持续占用设备，禁止自动重试 |
| `cancelled` | 未开始部分已取消；保留原请求收据 |
| `expired` | 有效期已过，未开始新的保存 |

`succeeded` 时 `resultKind` 为：

- `written_and_verified`：本次保存且回读验证一致。
- `already_present_verified`：同号程序内容已相同，只验证，没有重复写入。

成功含义是规范化程序内容一致（统一换行、移除行末空白及首尾空白），不意味着程序已经选中、运行、工件合格或工单完成。

未创建业务收据的错误体为 `{ "code": "...", "error": "..." }`。常见 HTTP 错误：

| HTTP / code | 处理 |
| --- | --- |
| `400 INVALID_INPUT` / `OPERATION_FAILED` | 字段、格式或本地操作错误，先检查请求；不应无限重试 |
| `401 UNAUTHORIZED` | 令牌错误或客户已停用 |
| `403 SCOPE_DENIED` / `SCOPE_REVOKED` | 机床/物料未授权或授权被撤回 |
| `404 NOT_FOUND` | 当前主体查不到设备、方案或派发 |
| `409 IDEMPOTENCY_CONFLICT` | 相同 requestId 携带不同数据 |
| `409 MACHINE_BUSY` | 同一设备有待确认、排队、执行中或结果待核对的操作 |
| `409 STALE_SEQUENCE` | 新请求序号不大于已经接收的序号 |
| `409 PROGRAM_VERSION_CHANGED` | 方案已停用或程序版本、内容、批准状态发生变化 |
| `409 MACHINE_NOT_READY` | 本地确认时机床未满足 EDIT、停止、无报警等条件 |
| `409 CAPACITY` | 工作区收据/方案已达到首版上限 |
| `413 BODY_TOO_LARGE` | 请求大于 16 KiB |
| `503 INTEGRATION_CONFIG_INVALID` | 配置格式不合法，联系管理员 |

## 5. SDK 调用示例（Node.js）

没有新增独立 npm SDK。Node.js 22+ 的 `fetch` 即可接入；不需要安装 FOCAS 或传输程序正文。

```js
const base = process.env.NEXUS_URL; // 例如内部 HTTPS 入口
const token = process.env.NEXUS_INTEGRATION_TOKEN;
if (!base || !token) throw new Error("缺少集成地址或凭据");

async function call(path, body) {
  const response = await fetch(new URL(path, base), {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status, code: data.code });
  return data;
}

// 从业务数据库取得已经持久化的唯一请求号；网络重试必须复用。
const requestId = "erp-wo20261209-0001";
const receipt = await call("/api/integrations/v1/dispatches", {
  requestId, machineNo: "MC-03", materialCode: "PART-A", materialRevision: "A", operationCode: "OP10",
});
console.log(receipt.dispatch.status); // 通常 awaiting_approval，不能当作保存成功

// 本地操作员确认后再查询；断网重连也先查询同一 requestId。
const result = await call(`/api/integrations/v1/dispatches?requestId=${encodeURIComponent(requestId)}`);
console.log(result.dispatch.status, result.dispatch.resultKind, result.dispatch.message);
```

收不到 POST 响应时，先 GET 查询原请求号；确认没有收据后仍使用同一请求号和完全相同的参数重发。不要因为超时生成新的请求号。

## 6. 控制台内部 API

`POST /api/materials` 使用受信任的本地 UI 身份，拒绝跨站 Origin。每次必须传 `mode: "demo" | "live"`。这些操作不开放到外部集成和 MCP。

| action | 额外字段 | 返回 |
| --- | --- | --- |
| `publishRecipe` | `name,machineId,materialCode,materialRevision,operationCode,programId,expectedVersion` | 固定版本方案 |
| `disableRecipe` | `id`（方案 ID） | `{ok:true}` |
| `createDispatch` | 第 3 节字段，但以内部 `machineId` 代替 `machineNo`，物料号直接使用内部编码 | 派发收据 |
| `approveDispatch` | `id`（派发 ID） | 关联唯一 jobId 的收据 |
| `cancelDispatch` | `id`（派发 ID） | 已取消收据 |

列表通过原有 `GET /api/fleet?mode=demo|live` 的 `material: { recipes, dispatches }` 获取。旧工作区自动补齐字段；无需单独数据库迁移。敏感配置不在该字段中。

## 7. 网关升级与实际限制

真实物料派发需要更新后的 Windows 网关，新增：

| 接口 | 用途 |
| --- | --- |
| `GET /v1/machines/{id}/programs:inspect?oNumber=O6668` | 查询目标程序是否存在；存在时返回规范化内容 sha256；`safeDeploySupported:true` |
| `POST /v1/machines/{id}/programs:deploy-safe` | 接收 `oNumber,content,sha256,expiresAt`，机床锁内再次检查再保存 |

安全保存响应为 `{accepted,written,operationId? ,error?}`。写入前明确被拒绝时可返回 HTTP 200 + `accepted:false,written:false,error`；必须检查 accepted。开始普通部署后的异常仍走原网关错误响应，平台保守记录为待核对。旧网关没有检查接口时直接失败，不回退到原 `/programs:deploy`。

存在性检查使用 `cnc_rdprogdir3` 从目标 O 号开始读取一项，比对返回的实际程序号；不从前 200 条目录推断不存在。该 API 的起始号和返回数量语义参见 [FOCAS 函数说明](https://www.inventcom.net/fanuc-focas-library/program/cnc_rdprogdir3)。无效数量、返回号不一致、FOCAS 失败和读取内容失败都阻断。第一版仅支持标准 `//CNC_MEM/USER/PATH1/` 目录，其他路径关闭安全保存。

网关锁只能串行化本网关的调用，不能锁住现场面板或另一套独立采集/下载软件。因此保存期间仍须避免从其他通道修改同号程序。本次网关已完成编译和平台模拟验证，真实控制器兼容性仍需现场验收。

数据实现复用 `fleet_workspaces` 的 CAS 文档，方案、派发、确认与 jobId 在同一次提交中关联；队列复用原 Durable Object 恢复机制。首版每工作区最多 500 份方案、2000 个派发收据，不自动删除幂等记录，达到上限阻断新增。高流量接入前应完成设计中的独立表和受控归档方案。重置演示会停用演示方案并取消未完成演示派发，保留收据以避免原请求重放。

平台既有设备维护、直接下发、物料派发共用设备占用规则。待确认、排队、执行中和待核对期间不能新增冲突物料请求；现场核对只能通过任务中心由本地操作员完成。
