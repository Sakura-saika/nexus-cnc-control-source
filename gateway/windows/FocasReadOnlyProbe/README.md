# FOCAS 只读连通性测试器

该程序只调用以下三个 FOCAS 函数：

- `cnc_allclibhndl3`：建立连接
- `cnc_sysinfo`：读取 CNC 系统基本信息
- `cnc_freelibhndl`：释放连接

它不包含任何程序上传、参数修改、PMC 写入或机床控制函数。

## 目标环境

- Windows 10 64 位
- 测试程序固定编译为 x86，以匹配现场的 PE32 `Fwlib32.dll`
- 默认 CNC：`192.0.2.13:8193`
- 默认从现场已有的 FANUC NCGuide iHMI 目录加载 DLL，不在仓库中复制或分发 FANUC 文件

## 构建和运行

在该目录打开 `cmd.exe`：

```bat
build.cmd
bin\FocasReadOnlyProbe.exe
```

完整参数：

```bat
bin\FocasReadOnlyProbe.exe --host 192.0.2.13 --port 8193 --timeout 5 --dll-dir "C:\Program Files (x86)\FANUC\NCGuide_iHMI\FS0i-F Plus\app\iHMI"
```

程序只向标准输出写一行 JSON。`ok: true` 表示连接、系统信息读取和断开都成功；失败时根据 `stage` 和 `returnCode` 判断发生在 DLL 加载、连接、读取还是断开阶段。

## 边界

这只是现场兼容性验证工具。NCGuide 目录内 DLL 的授权、正式开发许可和生产分发权仍需由 FANUC 或授权渠道确认。生产网关不应依赖未确认授权的仿真软件文件。
