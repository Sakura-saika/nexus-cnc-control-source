# FOCAS 只读能力探针

该探针仅调用读取函数，用于区分“DLL 有导出”和“现场 0i-MF 实际可调用”。它不包含任何程序删除、参数/PMC 写入、复位、模式切换或 Cycle Start。

覆盖：刀补、G54、参数、设置、诊断、报警/操作历史、系统软件、PMC G/F/X/Y/R/D 区域和 Data Server 模式探测。结果为 JSON，并保留每个 FOCAS 返回码。

```bat
build.cmd
bin\FocasCapabilityProbe.exe --host 192.0.2.13 --port 8193 --timeout 5 --dll-dir "C:\Program Files (x86)\FANUC\NCGuide_iHMI\FS0i-F Plus\app\iHMI"
```
