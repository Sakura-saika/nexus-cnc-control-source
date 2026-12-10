# 中文名称、NC 文件编码与机床注释

更新日期：2026-12-10。本页描述已经实现的文件导入和字符预检；不代表现场机床已经验证支持中文。本次代码验证未连接 CNC、未上传或运行机床程序。

## 平台名称与机床程序号

平台程序名称、物料编码保留 Unicode 文本，包括中文、全角标点和业务分隔符。名称目前最长 80 字符，物料编码最长 80 字符；精确匹配不自动替换全角标点、转拼音或从文件名拆解业务字段。

平台名称不会自动写进 NC 正文。下发仍使用 O 程序号，具体目标依靠程序 ID、设备和工序方案确定。平台支持中文名称不表示控制器支持中文文件名或中文指令。Windows 文件名仍受操作系统字符限制，导出时应另外生成文件名，不能修改业务编码作为替代。

## 导入已有 NC 文件

在程序库点击“新建程序”，选择文件后先看“文件编码”和完整正文预览，再勾选已核对内容。

- 自动模式识别 UTF-8 / UTF-16 的 BOM；无 BOM 时先尝试严格 UTF-8。
- 对 GBK（936）或 Shift-JIS（932）文件，手动选择对应编码。每次切换都重新解码原始字节，核对勾选会清空。
- 支持手动指定 UTF-16 小端、大端。UTF-32 不支持，需先另存为 UTF-8。
- 多种编码可能都能解码同一文件。自动识别不是中文正确性的证明，必须比较原文件与预览。
- 无效字节、空字符、乱码替代符、二进制控制字符和超过 1 MiB 的文件会被拒绝，不静默删除或替换。
- 导入后平台保存 Unicode 正文，文件源编码不决定机床接收编码。原始字节仅在当前导入组件中保留，尚未建立原始附件归档。

## 每台机床的程序字符配置

网关根节点的 `ProgramEncodingCodePage` 保留为默认值（未设置时为 932）。单台 `Machine` 或多台 `Machines[]` 的条目可覆盖它：

```json
{
  "Id": "CNC-003",
  "Name": "示例加工中心",
  "ControllerName": "FANUC",
  "Host": "192.0.2.3",
  "Port": 8193,
  "TimeoutSeconds": 3,
  "ProgramEncodingCodePage": 936,
  "NonAsciiProgramCommentsConfirmed": false,
  "ProgramCommentMaxBytes": 0,
  "ProgramLineMaxBytes": 0,
  "AllowedProgramNumbers": [7777],
  "WritableSettings": []
}
```

| 字段 | 含义 |
| --- | --- |
| `ProgramEncodingCodePage` | 支持 20127（ASCII）、932（Shift-JIS）、936（GBK）、950（Big5）、65001（UTF-8）；缺省继承根节点 |
| `NonAsciiProgramCommentsConfirmed` | 默认 false。只有现场确认当前控制器支持所选编码的非 ASCII 注释后才设为 true；不是自动检测结果 |
| `ProgramCommentMaxBytes` | 每个括号注释内容的编码字节上限，不含外层括号；0 表示未配置，不代表控制器无限制 |
| `ProgramLineMaxBytes` | 每行编码后的字节上限，不含换行符；0 表示未配置 |

这些配置从网关文件读取，需要受控重启网关生效。控制台“连接与设备能力”显示当前返回的配置；尚无在线修改这些配置的接口。实际 `gateway.json` 不随源码提交，也没有在本次更新中改动。不要仅因希望支持中文就把全部机床改成 936。

## 下发前的字符检查

直接下发对话框和物料派发确认页会预检所选程序的当前版本。检查不建立 FOCAS 连接、不写程序，不验证刀路、装夹、设备模式或加工安全。

网关检查括号注释结构、非 ASCII 字符所在位置、现场确认状态、严格编码、编码往返一致性及配置的字节长度。NC 指令区的全角字母/数字、中文标点或汉字会阻断；只有括号注释内的非 ASCII 字符可以在逐机确认后参与编码检查。不自动删注释、替换字符或改写程序。

后台执行器对所有真实下发（含物料、直接下发和兼容入口）在写入前再次预检，将编码配置、配置指纹和编码字节数记入 `task.programTextValidation`，实际写入携带 `textProfileId`。网关发现预检后配置已变化时拒绝写入。预检失败记录为未写入的失败，不凭此标成保存成功；写入开始后的通信异常仍可能需要现场核对。

回读程序及目录注释使用严格解码，错误会明确报告；原有正文 SHA-256 回读校验继续执行。注释字段截断导致不完整多字节字符时也会报错，不拼造丢失字符。程序注释能编码不等于 CNC 支持显示，现场还需确认目录和正文显示。

## API

### 控制台 `POST /api/fleet/program-text`

沿用受信任本机控制台入口，拒绝跨站 Origin；不要作为第三方公开鉴权接口。只接收以下字段，不接受传入正文或覆盖编码配置：

```json
{"mode":"demo","machineId":"CNC-003","programId":"平台程序 ID","expectedVersion":1}
```

成功返回 `{ok,mode,machineId,programId,version,validation,message}`，其中 `validation` 为下述网关结构。演示环境只模拟 UTF-8 字符检查，并明确提示不代表实体支持；不会调用网关。程序版本或适用机床不匹配时拒绝。失败返回 HTTP 400 和 `{code,error}`；跨站为 403、正文超过 16 KiB 为 413。

### 网关 `POST /v1/machines/{id}/programs:validate-text`

使用既有 Bearer 鉴权，接收 `{oNumber,content}`。只做本地文本检查，不调用 FOCAS：

```json
{
  "ok": true,
  "encodedBytes": 80,
  "textProfile": {
    "codePage": 936,
    "encodingName": "gb2312",
    "nonAsciiCommentsConfirmed": true,
    "maxCommentBytes": 0,
    "maxLineBytes": 0,
    "profileId": "64位小写SHA256",
    "validationVersion": 1
  }
}
```

示例中的 true 只展示响应结构，不表示现场已验证。检查失败返回 HTTP 400/413 和具体行、列说明。原 `/programs:deploy`、`/programs:deploy-safe` 增加可选 `textProfileId`；新版平台会传入，网关无论是否收到此字段都执行字符检查。设备能力响应增加 `programTextProfile`。

## 升级和验证

需要同时更新 Web 与 Windows 网关。新版平台遇到缺少字符预检接口的旧网关会阻断下发，不回退跳过检查；已有普通读取和平台编辑不依赖该预检接口。源码构建通过 `gateway/windows/NexusFocasGateway/build.cmd`，需包含新增 `ProgramTextCodec.cs`。

本地自动测试覆盖 UTF-8、GBK、Shift-JIS、UTF-16、乱码、中文指令拒绝、逐机配置隔离、注释/行字节长度、旧配置指纹和严格回读；Windows 使用纯编码 C# 测试，不加载 FOCAS DLL。实体中文注释支持仍需按机床手册与现场试存、回读和屏幕核对确认，禁止启动加工。
