using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Nexus.FocasGateway
{
    internal sealed class FocasClient
    {
        private readonly GatewayConfig config;
        private readonly object machineLock = new object();

        internal FocasClient(GatewayConfig config)
        {
            this.config = config;
            if (!NativeMethods.SetDllDirectory(config.FocasDllDirectory))
                throw new InvalidOperationException("无法设置 FOCAS DLL 目录，Win32Error=" + Marshal.GetLastWin32Error());
        }

        internal Dictionary<string, object> Probe(string requestedHost, int requestedPort)
        {
            EnsureAllowedTarget(requestedHost, requestedPort);
            lock (machineLock)
            {
                Stopwatch timer = Stopwatch.StartNew();
                return WithHandle(delegate(ushort handle)
                {
                    OdbSys systemInfo = ReadSystemInfo(handle);
                    Dictionary<string, double?> positions = ReadPositions(handle, systemInfo.AxisCount);
                    timer.Stop();

                    Dictionary<string, object> result = new Dictionary<string, object>();
                    result["gatewayMachineId"] = config.Machine.Id;
                    result["controller"] = config.Machine.ControllerName;
                    result["controllerType"] = systemInfo.ControllerType;
                    result["machineType"] = systemInfo.MachineType;
                    result["additionalInfo"] = systemInfo.AdditionalInfo;
                    result["series"] = systemInfo.Series;
                    result["version"] = systemInfo.Version;
                    result["axes"] = new List<string>(positions.Keys).ToArray();
                    result["latencyMs"] = timer.ElapsedMilliseconds;
                    result["capabilities"] = ValidateCapabilities(handle)["capabilities"];
                    result["writableSettings"] = ReadWritableSettings(handle);
                    return result;
                });
            }
        }

        internal Dictionary<string, object> Snapshot(string machineId)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase))
                throw new GatewayException(404, "设备不存在");

            lock (machineLock)
            {
                Stopwatch timer = Stopwatch.StartNew();
                return WithHandle(delegate(ushort handle)
                {
                    OdbSys systemInfo = ReadSystemInfo(handle);
                    OdbStatus30 statusInfo = ReadStatus(handle);
                    Dictionary<string, double?> positions = ReadPositions(handle, systemInfo.AxisCount);
                    int? spindle = ReadActual(handle, true);
                    int? feed = ReadActual(handle, false);
                    ProgramPosition program = ReadProgramPosition(handle);
                    int alarmMask = ReadAlarmMask(handle);
                    timer.Stop();

                    Dictionary<string, object> result = new Dictionary<string, object>();
                    result["status"] = MapStatus(statusInfo, alarmMask);
                    result["mode"] = MapMode(statusInfo.AutomaticMode);
                    result["program"] = program.ProgramNumber.HasValue ? "O" + program.ProgramNumber.Value.ToString("D4", CultureInfo.InvariantCulture) : null;
                    result["sequence"] = program.SequenceNumber;
                    result["progress"] = null;
                    result["spindle"] = spindle;
                    result["feed"] = feed;
                    result["positions"] = positions;
                    result["parts"] = null;
                    result["alarm"] = alarmMask == 0 ? null : "CNC alarm mask 0x" + alarmMask.ToString("X8", CultureInfo.InvariantCulture);
                    result["capturedAt"] = DateTime.UtcNow.ToString("o");
                    result["latencyMs"] = timer.ElapsedMilliseconds;
                    return result;
                });
            }
        }

        internal Dictionary<string, object> ReadProgram(string machineId, string requestedONumber)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase))
                throw new GatewayException(404, "设备不存在");

            string oNumber = NormalizeONumber(requestedONumber);
            lock (machineLock)
            {
                return WithHandle(delegate(ushort handle)
                {
                    short startCode = FocasNative.cnc_upstart4(handle, 0, oNumber);
                    EnsureOk(startCode, "开始读取程序 " + oNumber);
                    MemoryStream output = new MemoryStream();
                    short endCode = Int16.MinValue;
                    try
                    {
                        byte[] buffer = new byte[4096];
                        int emptyReads = 0;
                        while (true)
                        {
                            int length = buffer.Length;
                            short uploadCode = FocasNative.cnc_upload4(handle, ref length, buffer);
                            if (uploadCode == -2) break;
                            if (uploadCode == 10)
                            {
                                emptyReads++;
                                if (emptyReads > 200) throw new GatewayException(504, "读取程序超时：FOCAS 持续返回 EW_BUFFER", uploadCode);
                                ThreadingDelay.ShortYield();
                                continue;
                            }
                            EnsureOk(uploadCode, "读取程序 " + oNumber);
                            if (length < 0 || length > buffer.Length) throw new GatewayException(502, "FOCAS 返回了无效的程序块长度");
                            if (length == 0)
                            {
                                emptyReads++;
                                if (emptyReads > 200) throw new GatewayException(504, "读取程序超时：连续返回空数据");
                                ThreadingDelay.ShortYield();
                                continue;
                            }
                            emptyReads = 0;
                            output.Write(buffer, 0, length);
                            if (output.Length > 1024 * 1024) throw new GatewayException(413, "程序超过网关 1 MiB 限制");
                        }
                    }
                    finally
                    {
                        endCode = FocasNative.cnc_upend4(handle);
                        output.Dispose();
                    }

                    EnsureOk(endCode, "结束读取程序 " + oNumber);
                    byte[] bytes = output.ToArray();
                    string content = ProgramTextCodec.Decode(config, bytes, bytes.Length);
                    ValidateSingleProgram(content, oNumber);

                    Dictionary<string, object> result = new Dictionary<string, object>();
                    result["oNumber"] = oNumber;
                    result["name"] = ReadProgramName(content);
                    result["content"] = content;
                    return result;
                });
            }
        }

        internal Dictionary<string, object> ListPrograms(string machineId)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase))
                throw new GatewayException(404, "设备不存在");

            lock (machineLock)
            {
                return WithHandle(delegate(ushort handle)
                {
                    const short requestedCount = 200;
                    short count = requestedCount;
                    int firstProgramNumber = 0;
                    int elementSize = Marshal.SizeOf(typeof(ProgramDirectoryEntry));
                    IntPtr buffer = Marshal.AllocHGlobal(elementSize * requestedCount);
                    try
                    {
                        // rdprogdir3 supports Ethernet on 0i-F; rdprogdir4 is HSSB-only.
                        // The starting program number is an in/out 32-bit LONG pointer.
                        short code = FocasNative.cnc_rdprogdir3(handle, 2, ref firstProgramNumber, ref count, buffer);
                        EnsureOk(code, "读取程序目录");
                        if (count < 0 || count > requestedCount)
                            throw new GatewayException(502, "FOCAS 返回了无效的程序目录数量");
                        List<Dictionary<string, object>> programs = new List<Dictionary<string, object>>();
                        for (int index = 0; index < count; index++)
                        {
                            IntPtr itemPointer = new IntPtr(buffer.ToInt64() + (long)index * elementSize);
                            ProgramDirectoryEntry entry = (ProgramDirectoryEntry)Marshal.PtrToStructure(itemPointer, typeof(ProgramDirectoryEntry));
                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["oNumber"] = "O" + entry.Number.ToString("D4", CultureInfo.InvariantCulture);
                            item["size"] = entry.Length;
                            item["comment"] = DecodeComment(entry.Comment);
                            item["modifiedAt"] = FormatDate(entry.Modified);
                            programs.Add(item);
                        }
                        Dictionary<string, object> result = new Dictionary<string, object>();
                        result["programs"] = programs.ToArray();
                        result["count"] = programs.Count;
                        return result;
                    }
                    finally
                    {
                        Marshal.FreeHGlobal(buffer);
                    }
                });
            }
        }

        // Query from the exact O number (one entry), never infer absence from the
        // first 200 directory entries. rdprogdir3 returns the first actual number.
        internal Dictionary<string, object> InspectProgram(string machineId, string requestedONumber)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase)) throw new GatewayException(404, "设备不存在");
            if (!String.Equals(config.ProgramDirectory, "//CNC_MEM/USER/PATH1/", StringComparison.Ordinal))
                throw new GatewayException(409, "安全保存目前只支持 PATH1 标准程序目录");
            string oNumber = NormalizeONumber(requestedONumber);
            int number = Int32.Parse(oNumber.Substring(1), CultureInfo.InvariantCulture);
            lock (machineLock)
            {
                bool exists = WithHandle(delegate(ushort handle)
                {
                    short count = 1;
                    int first = number;
                    IntPtr buffer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(ProgramDirectoryEntry)));
                    try
                    {
                        EnsureOk(FocasNative.cnc_rdprogdir3(handle, 0, ref first, ref count, buffer), "检查目标程序号");
                        if (count == 0) return false;
                        if (count != 1) throw new GatewayException(502, "目标程序存在性未知：目录数量无效");
                        ProgramDirectoryEntry entry = (ProgramDirectoryEntry)Marshal.PtrToStructure(buffer, typeof(ProgramDirectoryEntry));
                        if (entry.Number < number || first != entry.Number) throw new GatewayException(502, "目标程序存在性未知：目录响应不一致");
                        return entry.Number == number;
                    }
                    finally { Marshal.FreeHGlobal(buffer); }
                });
                Dictionary<string, object> result = new Dictionary<string, object>();
                result["oNumber"] = oNumber;
                result["exists"] = exists;
                result["safeDeploySupported"] = true;
                if (exists) result["sha256"] = Sha256(NormalizeProgramForHash((string)ReadProgram(machineId, oNumber)["content"]));
                return result;
            }
        }

        internal Dictionary<string, object> ValidateProgramText(string machineId, string oNumber, string content)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase)) throw new GatewayException(404, "设备不存在");
            string normalized = content.Replace("\r\n", "\n").Replace('\r', '\n');
            ValidateSingleProgram(normalized, NormalizeONumber(oNumber));
            if (!normalized.TrimEnd().EndsWith("%", StringComparison.Ordinal)) throw new GatewayException(400, "程序必须以 % 结束");
            byte[] bytes = ProgramTextCodec.Encode(config, normalized);
            return new Dictionary<string, object> { { "ok", true }, { "encodedBytes", bytes.Length }, { "textProfile", ProgramTextCodec.Profile(config) } };
        }

        internal Dictionary<string, object> DeployProgramSafely(string machineId, string oNumber, string content, string sha256, string expiresAt, string textProfileId = null)
        {
            lock (machineLock)
            {
                // Only failures before calling DeployProgram are reported as
                // definitely not written. After that point errors remain uncertain.
                try
                {
                    ProgramTextCodec.RequireProfile(config, textProfileId);
                    ValidateProgramText(machineId, oNumber, content);
                    DateTimeOffset deadline;
                    if (!DateTimeOffset.TryParse(expiresAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out deadline) || deadline <= DateTimeOffset.UtcNow)
                        throw new GatewayException(409, "派发已过期");
                    string normalized = content.Replace("\r\n", "\n").Replace('\r', '\n');
                    ValidateSingleProgram(normalized, NormalizeONumber(oNumber));
                    if (!String.Equals(Sha256(NormalizeProgramForHash(normalized)), sha256, StringComparison.OrdinalIgnoreCase)) throw new GatewayException(400, "程序 SHA-256 不一致");
                    Dictionary<string, object> inspection = InspectProgram(machineId, oNumber);
                    if ((bool)inspection["exists"])
                    {
                        if (!String.Equals((string)inspection["sha256"], sha256, StringComparison.OrdinalIgnoreCase))
                            throw new GatewayException(409, "PROGRAM_CONFLICT：目标已有同号不同内容的程序，禁止覆盖");
                        return new Dictionary<string, object> { { "accepted", true }, { "written", false }, { "operationId", Guid.NewGuid().ToString("N") } };
                    }
                    if (deadline <= DateTimeOffset.UtcNow) throw new GatewayException(409, "派发已过期");
                }
                catch (GatewayException error)
                {
                    return new Dictionary<string, object> { { "accepted", false }, { "written", false }, { "error", error.Message } };
                }
                Dictionary<string, object> result = DeployProgram(machineId, oNumber, content, sha256, textProfileId);
                result["written"] = true;
                return result;
            }
        }

        internal Dictionary<string, object> DeployProgram(string machineId, string requestedONumber, string content, string expectedSha256, string textProfileId = null)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase)) throw new GatewayException(404, "设备不存在");
            string oNumber = NormalizeONumber(requestedONumber);
            int numericONumber = Int32.Parse(oNumber.Substring(1), CultureInfo.InvariantCulture);
            if (!IsAllowedProgramNumber(numericONumber)) throw new GatewayException(403, oNumber + " 不在网关部署白名单中");
            if (String.IsNullOrEmpty(content)) throw new GatewayException(400, "程序内容不能为空");

            ProgramTextCodec.RequireProfile(config, textProfileId);
            string normalizedContent = content.Replace("\r\n", "\n").Replace('\r', '\n');
            ValidateSingleProgram(normalizedContent, oNumber);
            if (!normalizedContent.TrimEnd().EndsWith("%", StringComparison.Ordinal)) throw new GatewayException(400, "程序必须以 % 结束");
            string actualSha256 = Sha256(NormalizeProgramForHash(normalizedContent));
            if (!String.Equals(actualSha256, expectedSha256, StringComparison.OrdinalIgnoreCase)) throw new GatewayException(400, "程序 SHA-256 与请求不一致");

            byte[] bytes = ProgramTextCodec.Encode(config, normalizedContent);

            lock (machineLock)
            {
                WithHandle<object>(delegate(ushort handle)
                {
                    OdbStatus30 status = ReadStatus(handle);
                    int alarmMask = ReadAlarmMask(handle);
                    if (status.Emergency != 0 || status.Alarm != 0 || alarmMask != 0) throw new GatewayException(409, "CNC 当前存在急停或报警，拒绝部署");
                    if (status.Run != 0 && status.Run != 1) throw new GatewayException(409, "CNC 未处于复位或停止状态，拒绝部署");
                    if (status.AutomaticMode != 3) throw new GatewayException(409, "CNC 必须处于 EDIT 模式才能部署程序");

                    short startCode = FocasNative.cnc_dwnstart4(handle, 0, config.ProgramDirectory);
                    EnsureOk(startCode, "开始部署程序 " + oNumber);
                    short endCode = Int16.MinValue;
                    try
                    {
                        int offset = 0;
                        int emptyWrites = 0;
                        while (offset < bytes.Length)
                        {
                            int requested = Math.Min(1280, bytes.Length - offset);
                            byte[] block = new byte[requested];
                            Buffer.BlockCopy(bytes, offset, block, 0, requested);
                            int written = requested;
                            short downloadCode = FocasNative.cnc_download4(handle, ref written, block);
                            if (downloadCode == 10 || (downloadCode == 0 && written == 0))
                            {
                                emptyWrites++;
                                if (emptyWrites > 200) throw new GatewayException(504, "部署程序超时：FOCAS 无法接收数据", downloadCode);
                                ThreadingDelay.ShortYield();
                                continue;
                            }
                            EnsureOk(downloadCode, "传输程序 " + oNumber);
                            if (written < 0 || written > requested) throw new GatewayException(502, "FOCAS 返回了无效的写入长度");
                            emptyWrites = 0;
                            offset += written;
                        }
                    }
                    finally
                    {
                        endCode = FocasNative.cnc_dwnend4(handle);
                    }
                    EnsureOk(endCode, "结束部署程序 " + oNumber);
                    return null;
                });
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["accepted"] = true;
            result["operationId"] = Guid.NewGuid().ToString("N");
            return result;
        }

        internal Dictionary<string, object> WriteSetting(string machineId, string settingId, double value, string reason)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase)) throw new GatewayException(404, "设备不存在");
            WritableSettingConfig setting = FindSetting(settingId);
            if (setting == null) throw new GatewayException(404, "设置项不在网关白名单中");
            if (Double.IsNaN(value) || Double.IsInfinity(value) || value < setting.MinValue || value > setting.MaxValue)
                throw new GatewayException(400, "设置值超出白名单范围");
            if (String.IsNullOrWhiteSpace(reason)) throw new GatewayException(400, "变更原因不能为空");

            double readback;
            lock (machineLock)
            {
                readback = WithHandle(delegate(ushort handle)
                {
                    OdbStatus30 status = ReadStatus(handle);
                    int alarmMask = ReadAlarmMask(handle);
                    if (status.Emergency != 0 || status.Alarm != 0 || alarmMask != 0) throw new GatewayException(409, "CNC 当前存在急停或报警，拒绝写入");
                    if (status.Run != 0 && status.Run != 1) throw new GatewayException(409, "CNC 未处于复位或停止状态，拒绝写入");
                    if (status.AutomaticMode != 3) throw new GatewayException(409, "CNC 必须处于 EDIT 模式才能写入设置");

                    double scale = Math.Pow(10.0, setting.Decimals);
                    double scaled = Math.Round(value * scale, MidpointRounding.AwayFromZero);
                    if (scaled < Int32.MinValue || scaled > Int32.MaxValue) throw new GatewayException(400, "设置值无法转换为 FOCAS 数值");
                    short writeCode = FocasNative.cnc_wrmacro(handle, checked((short)setting.Number), 10, checked((int)scaled), checked((short)setting.Decimals));
                    EnsureOk(writeCode, "写入宏变量 #" + setting.Number);
                    return ReadMacro(handle, setting.Number);
                });
            }

            double tolerance = 0.5 / Math.Pow(10.0, setting.Decimals);
            bool verified = Math.Abs(readback - value) <= tolerance;
            if (!verified) throw new GatewayException(422, "设置写入后的回读值不一致");
            GatewayLog.Write("warning", "设置写入并回读成功", "settingId", setting.Id);
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["value"] = readback;
            result["verified"] = true;
            return result;
        }

        internal Dictionary<string, object> ReadAlarms(string machineId)
        {
            EnsureMachine(machineId);
            lock (machineLock)
            {
                return WithHandle(delegate(ushort handle)
                {
                    const short requestedCount = 32;
                    short count = requestedCount;
                    int elementSize = Marshal.SizeOf(typeof(OdbAlarmMessage));
                    IntPtr buffer = Marshal.AllocHGlobal(elementSize * requestedCount);
                    try
                    {
                        short code = FocasNative.cnc_rdalmmsg(handle, -1, ref count, buffer);
                        EnsureOk(code, "读取当前报警明细");
                        List<object> alarms = new List<object>();
                        for (int index = 0; index < count; index++)
                        {
                            IntPtr itemPointer = new IntPtr(buffer.ToInt64() + (long)index * elementSize);
                            OdbAlarmMessage entry = (OdbAlarmMessage)Marshal.PtrToStructure(itemPointer, typeof(OdbAlarmMessage));
                            int messageLength = Math.Max(0, Math.Min((int)entry.MessageLength, entry.Message == null ? 0 : entry.Message.Length));
                            string message = entry.Message == null ? String.Empty : Encoding.GetEncoding(config.ProgramEncodingCodePage).GetString(entry.Message, 0, messageLength).Trim('\0', ' ');
                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["number"] = entry.Number;
                            item["type"] = entry.Type;
                            item["typeLabel"] = AlarmTypeLabel(entry.Type);
                            item["axis"] = entry.Axis;
                            item["message"] = message;
                            alarms.Add(item);
                        }
                        Dictionary<string, object> result = new Dictionary<string, object>();
                        result["alarms"] = alarms.ToArray();
                        result["count"] = alarms.Count;
                        result["capturedAt"] = DateTime.UtcNow.ToString("o");
                        return result;
                    }
                    finally
                    {
                        Marshal.FreeHGlobal(buffer);
                    }
                });
            }
        }

        internal Dictionary<string, object> ReadMacros(string machineId, int firstNumber, int count)
        {
            EnsureMachine(machineId);
            if (firstNumber < 1 || firstNumber > 9999) throw new GatewayException(400, "宏变量起始编号无效");
            if (count < 1 || count > 100 || firstNumber + count - 1 > 9999) throw new GatewayException(400, "宏变量读取数量必须是 1～100 且不能超过 #9999");
            lock (machineLock)
            {
                return WithHandle(delegate(ushort handle)
                {
                    List<object> values = new List<object>();
                    for (int number = firstNumber; number < firstNumber + count; number++)
                    {
                        OdbMacro raw;
                        short code = FocasNative.cnc_rdmacro(handle, checked((short)number), 10, out raw);
                        Dictionary<string, object> item = new Dictionary<string, object>();
                        item["number"] = number;
                        if (code == 0 && raw.Decimals >= 0 && raw.Decimals <= 9)
                        {
                            item["value"] = raw.Value / Math.Pow(10.0, raw.Decimals);
                            item["decimals"] = raw.Decimals;
                            item["available"] = true;
                        }
                        else
                        {
                            item["value"] = null;
                            item["decimals"] = null;
                            item["available"] = false;
                            item["returnCode"] = code;
                        }
                        values.Add(item);
                    }
                    Dictionary<string, object> result = new Dictionary<string, object>();
                    result["macros"] = values.ToArray();
                    result["from"] = firstNumber;
                    result["count"] = count;
                    result["capturedAt"] = DateTime.UtcNow.ToString("o");
                    return result;
                });
            }
        }

        internal Dictionary<string, object> ReadCapabilityValidation(string machineId)
        {
            EnsureMachine(machineId);
            lock (machineLock)
            {
                return WithHandle(delegate(ushort handle) { return ValidateCapabilities(handle); });
            }
        }

        private T WithHandle<T>(Func<ushort, T> operation)
        {
            ushort handle;
            short connectCode = FocasNative.cnc_allclibhndl3(config.Machine.Host, checked((ushort)config.Machine.Port), config.Machine.TimeoutSeconds, out handle);
            EnsureOk(connectCode, "连接 CNC");
            try
            {
                return operation(handle);
            }
            finally
            {
                short freeCode = FocasNative.cnc_freelibhndl(handle);
                if (freeCode != 0) GatewayLog.Write("warning", "FOCAS 句柄释放失败", "returnCode", freeCode);
            }
        }

        private OdbSys ReadSystemInfo(ushort handle)
        {
            OdbSys value;
            short code = FocasNative.cnc_sysinfo(handle, out value);
            EnsureOk(code, "读取 CNC 系统信息");
            return value;
        }

        private OdbStatus30 ReadStatus(ushort handle)
        {
            OdbStatus30 value;
            short code = FocasNative.cnc_statinfo(handle, out value);
            EnsureOk(code, "读取 CNC 状态");
            return value;
        }

        private Dictionary<string, double?> ReadPositions(ushort handle, short configuredAxes)
        {
            short axisCount = configuredAxes > 0 && configuredAxes <= 32 ? configuredAxes : (short)32;
            int elementSize = Marshal.SizeOf(typeof(OdbPosition));
            IntPtr buffer = Marshal.AllocHGlobal(elementSize * axisCount);
            try
            {
                short returnedAxes = axisCount;
                short code = FocasNative.cnc_rdposition(handle, -1, ref returnedAxes, buffer);
                EnsureOk(code, "读取轴坐标");
                Dictionary<string, double?> result = new Dictionary<string, double?>(StringComparer.OrdinalIgnoreCase);
                for (int index = 0; index < returnedAxes; index++)
                {
                    IntPtr itemPointer = new IntPtr(buffer.ToInt64() + (long)index * elementSize);
                    OdbPosition item = (OdbPosition)Marshal.PtrToStructure(itemPointer, typeof(OdbPosition));
                    string axis = AxisName(item.Absolute.Name, item.Absolute.Suffix, index);
                    result[axis] = Scale(item.Absolute.Data, item.Absolute.Decimals);
                }
                return result;
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        private int? ReadActual(ushort handle, bool spindle)
        {
            OdbActual value;
            short code = spindle ? FocasNative.cnc_acts(handle, out value) : FocasNative.cnc_actf(handle, out value);
            if (code == 0) return value.Data;
            GatewayLog.Write("warning", spindle ? "读取主轴转速失败" : "读取实际进给失败", "returnCode", code);
            return null;
        }

        private ProgramPosition ReadProgramPosition(ushort handle)
        {
            ProgramPosition result = new ProgramPosition();
            OdbProgram16 program;
            short programCode = FocasNative.cnc_rdprgnum(handle, out program);
            if (programCode == 0) result.ProgramNumber = program.Data;
            else GatewayLog.Write("warning", "读取当前程序号失败", "returnCode", programCode);

            OdbSequence sequence;
            short sequenceCode = FocasNative.cnc_rdseqnum(handle, out sequence);
            if (sequenceCode == 0) result.SequenceNumber = sequence.Data;
            else GatewayLog.Write("warning", "读取当前顺序号失败", "returnCode", sequenceCode);
            return result;
        }

        private int ReadAlarmMask(ushort handle)
        {
            int alarm;
            short code = FocasNative.cnc_alarm2(handle, out alarm);
            if (code == 0) return alarm;
            GatewayLog.Write("warning", "读取报警位失败", "returnCode", code);
            return 0;
        }

        private void EnsureAllowedTarget(string requestedHost, int requestedPort)
        {
            if (!String.Equals(requestedHost, config.Machine.Host, StringComparison.OrdinalIgnoreCase) || requestedPort != config.Machine.Port)
                throw new GatewayException(403, "网关只允许访问已配置的 CNC 地址");
        }

        private void EnsureMachine(string machineId)
        {
            if (!String.Equals(machineId, config.Machine.Id, StringComparison.OrdinalIgnoreCase)) throw new GatewayException(404, "设备不存在");
        }

        private static string AlarmTypeLabel(short type)
        {
            switch (type)
            {
                case 0: return "SW";
                case 1: return "PW";
                case 2: return "IO";
                case 3: return "PS";
                case 4: return "OT";
                case 5: return "OH";
                case 6: return "SV";
                case 7: return "SR";
                case 8: return "MC";
                case 9: return "SP";
                case 10: return "DS";
                case 11: return "IE";
                case 12: return "BG";
                case 13: return "SN";
                default: return "TYPE-" + type;
            }
        }

        private Dictionary<string, object> ValidateCapabilities(ushort handle)
        {
            List<Dictionary<string, object>> checks = new List<Dictionary<string, object>>();
            AddBufferCheck(checks, "offsets", "cnc_rdtofsinfo", null, 64,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdtofsinfo(handle, buffer); });
            AddBufferCheck(checks, "offsets", "cnc_rdtofs", "刀补 #1", 8,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdtofs(handle, 1, 0, 8, buffer); });
            AddBufferCheck(checks, "offsets", "cnc_rdzofs", "G54 X", 8,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdzofs(handle, 1, 1, 8, buffer); });
            AddBufferCheck(checks, "offsets", "cnc_rdzofs", "G54 Y", 8,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdzofs(handle, 1, 2, 8, buffer); });
            AddBufferCheck(checks, "offsets", "cnc_rdzofs", "G54 Z", 8,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdzofs(handle, 1, 3, 8, buffer); });
            AddBufferCheck(checks, "parameters", "cnc_rdparam", "参数 #0", 8,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdparam(handle, 0, 0, 8, buffer); });
            AddBufferCheck(checks, "parameters", "cnc_rdset", "设置 #0", 8,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdset(handle, 0, 0, 8, buffer); });
            AddBufferCheck(checks, "diagnostics", "cnc_diagnoss", "诊断 #0", 8,
                delegate(IntPtr buffer) { return FocasNative.cnc_diagnoss(handle, 0, 0, 8, buffer); });
            AddBufferCheck(checks, "history", "cnc_rdalmhisno3", "报警历史", 16,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdalmhisno3(handle, buffer); });
            AddBufferCheck(checks, "history", "cnc_rdophisno3", "操作历史", 16,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdophisno3(handle, buffer); });
            AddBufferCheck(checks, "history", "cnc_rdsyssoft2", "系统软件", 4096,
                delegate(IntPtr buffer) { return FocasNative.cnc_rdsyssoft2(handle, buffer); });
            AddPmcCheck(checks, handle, "G", 0);
            AddPmcCheck(checks, handle, "F", 1);
            AddPmcCheck(checks, handle, "X", 3);
            AddPmcCheck(checks, handle, "Y", 2);
            AddPmcCheck(checks, handle, "R", 5);
            AddPmcCheck(checks, handle, "D", 9);
            short dataServerMode;
            AddCapabilityCheck(checks, "data-server", "cnc_dtsvgetmode", "Data Server 新接口", FocasNative.cnc_dtsvgetmode(handle, out dataServerMode));
            AddCapabilityCheck(checks, "data-server", "ds_rdmode", "Data Server 兼容接口", FocasNative.ds_rdmode(handle, out dataServerMode));

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["snapshots"] = true;
            result["alarms"] = true;
            result["programDirectory"] = true;
            result["programRead"] = true;
            result["programWrite"] = config.AllowedProgramNumbers.Length > 0;
            result["macroRead"] = true;
            result["macroWrite"] = config.WritableSettings.Length > 0;
            result["settingWrite"] = config.WritableSettings.Length > 0;
            result["offsetRead"] = IsModuleVerified(checks, "offsets");
            result["parameterRead"] = IsModuleVerified(checks, "parameters");
            result["diagnosticRead"] = IsModuleVerified(checks, "diagnostics");
            result["historyRead"] = IsModuleVerified(checks, "history");
            result["pmcRead"] = IsModuleVerified(checks, "pmc");
            result["dataServer"] = IsModuleVerified(checks, "data-server");
            result["machineControl"] = false;
            result["allowedProgramNumbers"] = config.AllowedProgramNumbers;
            result["programTextProfile"] = ProgramTextCodec.Profile(config);
            Dictionary<string, object> validation = new Dictionary<string, object>();
            validation["capabilities"] = result;
            validation["checks"] = checks.ToArray();
            validation["readOnly"] = true;
            validation["capturedAt"] = DateTime.UtcNow.ToString("o");
            return validation;
        }

        private static void AddPmcCheck(List<Dictionary<string, object>> checks, ushort handle, string area, short addressType)
        {
            AddBufferCheck(checks, "pmc", "pmc_rdpmcrng", area + "0.." + area + "15", 24,
                delegate(IntPtr buffer) { return FocasNative.pmc_rdpmcrng(handle, addressType, 0, 0, 15, 24, buffer); });
        }

        private static void AddBufferCheck(List<Dictionary<string, object>> checks, string module, string function, string detail, int length, Func<IntPtr, short> operation)
        {
            IntPtr buffer = Marshal.AllocHGlobal(length);
            try
            {
                for (int index = 0; index < length; index++) Marshal.WriteByte(buffer, index, 0);
                AddCapabilityCheck(checks, module, function, detail, operation(buffer));
            }
            catch (Exception error)
            {
                Dictionary<string, object> check = CapabilityCheck(module, function, Int16.MinValue);
                check["status"] = "probe-error";
                check["error"] = error.GetType().Name + ": " + error.Message;
                if (!String.IsNullOrEmpty(detail)) check["detail"] = detail;
                checks.Add(check);
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        private static void AddCapabilityCheck(List<Dictionary<string, object>> checks, string module, string function, string detail, short code)
        {
            Dictionary<string, object> check = CapabilityCheck(module, function, code);
            if (!String.IsNullOrEmpty(detail)) check["detail"] = detail;
            checks.Add(check);
        }

        private static Dictionary<string, object> CapabilityCheck(string module, string function, short code)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["module"] = module;
            result["function"] = function;
            result["returnCode"] = code;
            result["returnLabel"] = FocasError.Describe(code);
            result["status"] = code == 0 ? "verified" : code == 1 ? "unsupported" : code == 6 ? "missing-option" : "call-error";
            return result;
        }

        private static bool IsModuleVerified(List<Dictionary<string, object>> checks, string module)
        {
            foreach (Dictionary<string, object> check in checks)
            {
                if (String.Equals(Convert.ToString(check["module"], CultureInfo.InvariantCulture), module, StringComparison.Ordinal) &&
                    Convert.ToInt16(check["returnCode"], CultureInfo.InvariantCulture) == 0) return true;
            }
            return false;
        }

        private object[] ReadWritableSettings(ushort handle)
        {
            List<object> results = new List<object>();
            foreach (WritableSettingConfig setting in config.WritableSettings)
            {
                double value = ReadMacro(handle, setting.Number);
                Dictionary<string, object> item = new Dictionary<string, object>();
                item["id"] = setting.Id;
                item["groupName"] = setting.GroupName;
                item["label"] = setting.Label;
                item["value"] = value.ToString(CultureInfo.InvariantCulture);
                item["unit"] = setting.Unit;
                item["minValue"] = setting.MinValue;
                item["maxValue"] = setting.MaxValue;
                results.Add(item);
            }
            return results.ToArray();
        }

        private double ReadMacro(ushort handle, int number)
        {
            OdbMacro value;
            short code = FocasNative.cnc_rdmacro(handle, checked((short)number), 10, out value);
            EnsureOk(code, "读取宏变量 #" + number);
            if (value.Decimals < 0 || value.Decimals > 9) throw new GatewayException(502, "宏变量 #" + number + " 返回了无效小数位");
            return value.Value / Math.Pow(10.0, value.Decimals);
        }

        private WritableSettingConfig FindSetting(string id)
        {
            foreach (WritableSettingConfig setting in config.WritableSettings)
            {
                if (String.Equals(setting.Id, id, StringComparison.OrdinalIgnoreCase)) return setting;
            }
            return null;
        }

        private bool IsAllowedProgramNumber(int number)
        {
            foreach (int allowed in config.AllowedProgramNumbers) if (allowed == number) return true;
            return false;
        }

        private static void EnsureOk(short code, string operation)
        {
            if (code != 0) throw new GatewayException(502, operation + "失败：" + FocasError.Describe(code), code);
        }

        private static string MapMode(short mode)
        {
            switch (mode)
            {
                case 0: return "MDI";
                case 1: return "MEM";
                case 3: return "EDIT";
                case 4: return "HANDLE";
                case 5: return "JOG";
                case 6: return "TEACH JOG";
                case 7: return "TEACH HANDLE";
                case 8: return "INC";
                case 9: return "REF";
                case 10: return "REMOTE";
                case 11: return "TEST";
                default: return "UNKNOWN(" + mode + ")";
            }
        }

        private static string MapStatus(OdbStatus30 status, int alarmMask)
        {
            if (status.Emergency != 0 || status.Alarm != 0 || alarmMask != 0) return "alarm";
            if (status.Run == 3 || status.Run == 4) return "running";
            if (status.Run == 2) return "paused";
            if (status.Run == 0 || status.Run == 1) return "ready";
            return "unknown";
        }

        private static string AxisName(byte name, byte suffix, int index)
        {
            char axis = name >= 32 && name <= 126 ? (char)name : '?';
            char subscript = suffix >= 32 && suffix <= 126 ? (char)suffix : '\0';
            if (axis == '?') return "AXIS" + (index + 1).ToString(CultureInfo.InvariantCulture);
            return subscript == '\0' || subscript == ' ' ? axis.ToString() : axis.ToString() + subscript;
        }

        private static double Scale(int data, short decimals)
        {
            if (decimals <= 0) return data;
            return data / Math.Pow(10.0, decimals);
        }

        private static string NormalizeONumber(string value)
        {
            Match match = Regex.Match(value ?? String.Empty, "^[Oo]([0-9]{1,8})$");
            if (!match.Success) throw new GatewayException(400, "程序号格式无效");
            int number;
            if (!Int32.TryParse(match.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out number) || number < 1)
                throw new GatewayException(400, "程序号格式无效");
            return "O" + number.ToString("D4", CultureInfo.InvariantCulture);
        }

        private static void ValidateSingleProgram(string content, string expectedONumber)
        {
            if (Regex.Replace(content ?? String.Empty, @"[%\s]", String.Empty).Length == 0)
                throw new GatewayException(403, expectedONumber + " 的内容受 CNC 程序保护，无法读取");
            MatchCollection matches = Regex.Matches(content ?? String.Empty, @"(?m)^\s*[Oo:]0*([0-9]{1,8})(?:[^0-9]|$)");
            HashSet<int> numbers = new HashSet<int>();
            foreach (Match match in matches)
            {
                int number;
                if (Int32.TryParse(match.Groups[1].Value, out number)) numbers.Add(number);
            }
            int expected = Int32.Parse(expectedONumber.Substring(1), CultureInfo.InvariantCulture);
            if (numbers.Count == 0)
                throw new GatewayException(403, expectedONumber + " 的返回内容中没有可读取的程序号，程序可能受 CNC 保护");
            if (numbers.Count != 1 || !numbers.Contains(expected))
                throw new GatewayException(502, "CNC 返回内容未通过单程序完整性检查");
        }

        private static string Sha256(string value)
        {
            using (SHA256 algorithm = SHA256.Create())
            {
                byte[] hash = algorithm.ComputeHash(Encoding.UTF8.GetBytes(value));
                StringBuilder text = new StringBuilder(hash.Length * 2);
                foreach (byte item in hash) text.Append(item.ToString("x2", CultureInfo.InvariantCulture));
                return text.ToString();
            }
        }

        private static string NormalizeProgramForHash(string value)
        {
            string[] lines = value.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
            for (int index = 0; index < lines.Length; index++) lines[index] = lines[index].TrimEnd(' ', '\t');
            return String.Join("\n", lines).Trim();
        }

        private static string ReadProgramName(string content)
        {
            Match match = Regex.Match(content ?? String.Empty, @"(?m)^\s*[Oo][0-9]{1,8}\s*\(([^\r\n)]{1,80})\)");
            return match.Success ? match.Groups[1].Value.Trim() : String.Empty;
        }

        private string DecodeComment(byte[] bytes)
        {
            if (bytes == null) return String.Empty;
            int length = Array.IndexOf(bytes, (byte)0);
            if (length < 0) length = bytes.Length;
            return ProgramTextCodec.Decode(config, bytes, length).Trim();
        }

        private static string FormatDate(FocasDate value)
        {
            if (value.Year < 1980 || value.Month < 1 || value.Month > 12 || value.Day < 1 || value.Day > 31) return null;
            try
            {
                return new DateTime(value.Year, value.Month, value.Day, Math.Max(0, Math.Min(23, (int)value.Hour)), Math.Max(0, Math.Min(59, (int)value.Minute)), 0, DateTimeKind.Local).ToString("o");
            }
            catch
            {
                return null;
            }
        }

        private sealed class ProgramPosition
        {
            internal int? ProgramNumber;
            internal int? SequenceNumber;
        }
    }

    internal static class ThreadingDelay
    {
        internal static void ShortYield()
        {
            System.Threading.Thread.Sleep(10);
        }
    }

    [StructLayout(LayoutKind.Explicit, Size = 18, Pack = 2)]
    internal struct OdbSys
    {
        [FieldOffset(0)] private short additionalInfo;
        [FieldOffset(2)] private short maxAxis;
        [FieldOffset(4)] private byte cncType0;
        [FieldOffset(5)] private byte cncType1;
        [FieldOffset(6)] private byte machineType0;
        [FieldOffset(7)] private byte machineType1;
        [FieldOffset(8)] private byte series0;
        [FieldOffset(9)] private byte series1;
        [FieldOffset(10)] private byte series2;
        [FieldOffset(11)] private byte series3;
        [FieldOffset(12)] private byte version0;
        [FieldOffset(13)] private byte version1;
        [FieldOffset(14)] private byte version2;
        [FieldOffset(15)] private byte version3;
        [FieldOffset(16)] private byte axes0;
        [FieldOffset(17)] private byte axes1;

        internal short AdditionalInfo { get { return additionalInfo; } }
        internal string ControllerType { get { return Decode(cncType0, cncType1); } }
        internal string MachineType { get { return Decode(machineType0, machineType1); } }
        internal string Series { get { return Decode(series0, series1, series2, series3); } }
        internal string Version { get { return Decode(version0, version1, version2, version3); } }
        internal short AxisCount
        {
            get
            {
                short value;
                return Int16.TryParse(Decode(axes0, axes1), NumberStyles.Integer, CultureInfo.InvariantCulture, out value) ? value : (short)0;
            }
        }

        private static string Decode(params byte[] bytes)
        {
            return Encoding.ASCII.GetString(bytes).Trim('\0', ' ');
        }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    internal struct OdbStatus30
    {
        internal short HandleRetrace;
        internal short TurningMillingMode;
        internal short AutomaticMode;
        internal short Run;
        internal short Motion;
        internal short Mstb;
        internal short Emergency;
        internal short Alarm;
        internal short Edit;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    internal struct PositionElement
    {
        internal int Data;
        internal short Decimals;
        internal short Unit;
        internal short Display;
        internal byte Name;
        internal byte Suffix;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    internal struct OdbPosition
    {
        internal PositionElement Absolute;
        internal PositionElement Machine;
        internal PositionElement Relative;
        internal PositionElement DistanceToGo;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    internal struct OdbActual
    {
        internal short Dummy0;
        internal short Dummy1;
        internal int Data;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    internal struct OdbProgram16
    {
        internal short Dummy0;
        internal short Dummy1;
        internal short Data;
        internal short MainData;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    internal struct OdbSequence
    {
        internal short Dummy0;
        internal short Dummy1;
        internal int Data;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    internal struct FocasDate
    {
        internal short Year;
        internal short Month;
        internal short Day;
        internal short Hour;
        internal short Minute;
        internal short Dummy;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    internal struct ProgramDirectoryEntry
    {
        internal int Number;
        internal int Length;
        internal int Page;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 52)]
        internal byte[] Comment;
        internal FocasDate Modified;
        internal FocasDate Created;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    internal struct OdbMacro
    {
        internal short Number;
        internal short Dummy;
        internal int Value;
        internal short Decimals;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    internal struct OdbAlarmMessage
    {
        internal int Number;
        internal short Type;
        internal short Axis;
        internal short Dummy;
        internal short MessageLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)]
        internal byte[] Message;
    }

    internal static class FocasNative
    {
        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, CharSet = CharSet.Ansi, ExactSpelling = true)]
        internal static extern short cnc_allclibhndl3(string ipAddress, ushort port, int timeoutSeconds, out ushort libraryHandle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_freelibhndl(ushort libraryHandle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_sysinfo(ushort libraryHandle, out OdbSys systemInfo);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_statinfo(ushort libraryHandle, out OdbStatus30 statusInfo);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdposition(ushort libraryHandle, short type, ref short axisCount, IntPtr positions);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_acts(ushort libraryHandle, out OdbActual actualSpindle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_actf(ushort libraryHandle, out OdbActual actualFeed);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdprgnum(ushort libraryHandle, out OdbProgram16 programNumber);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdseqnum(ushort libraryHandle, out OdbSequence sequenceNumber);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_alarm2(ushort libraryHandle, out int alarmMask);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, CharSet = CharSet.Ansi, ExactSpelling = true)]
        internal static extern short cnc_upstart4(ushort libraryHandle, short type, string fileName);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_upload4(ushort libraryHandle, ref int length, [Out] byte[] data);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_upend4(ushort libraryHandle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdprogdir3(ushort libraryHandle, short type, ref int topProgram, ref short programCount, IntPtr directoryEntries);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, CharSet = CharSet.Ansi, ExactSpelling = true)]
        internal static extern short cnc_dwnstart4(ushort libraryHandle, short type, string directoryName);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_download4(ushort libraryHandle, ref int length, [In] byte[] data);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_dwnend4(ushort libraryHandle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdmacro(ushort libraryHandle, short number, short length, out OdbMacro value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_wrmacro(ushort libraryHandle, short number, short length, int value, short decimals);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdalmmsg(ushort libraryHandle, short type, ref short alarmCount, IntPtr alarmMessages);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdtofsinfo(ushort libraryHandle, IntPtr info);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdtofs(ushort libraryHandle, short number, short type, short length, IntPtr value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdzofs(ushort libraryHandle, short number, short axis, short length, IntPtr value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdparam(ushort libraryHandle, short number, short axis, short length, IntPtr value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdset(ushort libraryHandle, short number, short axis, short length, IntPtr value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_diagnoss(ushort libraryHandle, short number, short axis, short length, IntPtr value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdalmhisno3(ushort libraryHandle, IntPtr count);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdophisno3(ushort libraryHandle, IntPtr count);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdsyssoft2(ushort libraryHandle, IntPtr software);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short pmc_rdpmcrng(ushort libraryHandle, short addressType, short dataType, ushort start, ushort end, ushort length, IntPtr value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_dtsvgetmode(ushort libraryHandle, out short mode);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short ds_rdmode(ushort libraryHandle, out short mode);
    }

    internal static class NativeMethods
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool SetDllDirectory(string directoryPath);
    }

    internal static class FocasError
    {
        internal static string Describe(short code)
        {
            switch (code)
            {
                case 0: return "EW_OK (0)";
                case -17: return "EW_PROTOCOL (-17)";
                case -16: return "EW_SOCKET (-16)";
                case -15: return "EW_NODLL (-15)";
                case -8: return "EW_HANDLE (-8)";
                case -7: return "EW_VERSION (-7)";
                case -5: return "EW_SYSTEM (-5)";
                case -1: return "EW_BUSY (-1)";
                case 1: return "EW_FUNC (1)";
                case 2: return "EW_LENGTH (2)";
                case 3: return "EW_NUMBER (3)";
                case 4: return "EW_ATTRIB (4)";
                case 5: return "EW_DATA (5)";
                case 6: return "EW_NOOPT (6)";
                case 7: return "EW_PROT (7)";
                case 8: return "EW_OVRFLOW (8)";
                case 9: return "EW_PARAM (9)";
                case 10: return "EW_BUFFER (10)";
                case 11: return "EW_PATH (11)";
                case 12: return "EW_MODE (12)";
                case 13: return "EW_REJECT (13)";
                case 14: return "EW_DTSRVR (14)";
                default: return "FOCAS return code " + code;
            }
        }
    }
}
