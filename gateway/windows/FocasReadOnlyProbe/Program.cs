using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace Nexus.FocasReadOnlyProbe
{
    internal static class Program
    {
        private const string DefaultHost = "192.0.2.13";
        private const ushort DefaultPort = 8193;
        private const int DefaultTimeoutSeconds = 5;
        private const string DefaultDllDirectory = @"C:\Program Files (x86)\FANUC\NCGuide_iHMI\FS0i-F Plus\app\iHMI";

        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);

            try
            {
                Options options = Options.Parse(args);
                return Run(options);
            }
            catch (ArgumentException error)
            {
                WriteFailure("arguments", error.Message, null, null);
                return 2;
            }
            catch (Exception error)
            {
                WriteFailure("runtime", error.GetType().Name + ": " + error.Message, null, null);
                return 1;
            }
        }

        private static int Run(Options options)
        {
            string dispatcherPath = Path.Combine(options.DllDirectory, "Fwlib32.dll");
            if (!Directory.Exists(options.DllDirectory))
            {
                WriteFailure("dll-check", "FOCAS DLL 目录不存在", options, null);
                return 3;
            }

            if (!File.Exists(dispatcherPath))
            {
                WriteFailure("dll-check", "未找到 Fwlib32.dll", options, null);
                return 3;
            }

            if (!NativeMethods.SetDllDirectory(options.DllDirectory))
            {
                WriteFailure("dll-load", "SetDllDirectory 失败，Win32Error=" + Marshal.GetLastWin32Error(), options, null);
                return 4;
            }

            ushort handle = 0;
            short connectCode;
            try
            {
                connectCode = Focas.cnc_allclibhndl3(options.Host, options.Port, options.TimeoutSeconds, out handle);
            }
            catch (DllNotFoundException error)
            {
                WriteFailure("dll-load", error.Message, options, null);
                return 4;
            }
            catch (BadImageFormatException error)
            {
                WriteFailure("dll-load", "DLL 与测试程序位数不匹配：" + error.Message, options, null);
                return 4;
            }
            catch (EntryPointNotFoundException error)
            {
                WriteFailure("dll-load", error.Message, options, null);
                return 4;
            }

            if (connectCode != 0)
            {
                WriteFailure("connect", FocasError.Describe(connectCode), options, connectCode);
                return 5;
            }

            short sysinfoCode = short.MinValue;
            short freeCode = short.MinValue;
            OdbSys systemInfo = new OdbSys();
            try
            {
                sysinfoCode = Focas.cnc_sysinfo(handle, out systemInfo);
            }
            finally
            {
                freeCode = Focas.cnc_freelibhndl(handle);
            }

            if (sysinfoCode != 0)
            {
                WriteFailure("read-system-info", FocasError.Describe(sysinfoCode), options, sysinfoCode);
                return 6;
            }

            if (freeCode != 0)
            {
                WriteFailure("disconnect", FocasError.Describe(freeCode), options, freeCode);
                return 7;
            }

            Dictionary<string, object> result = BaseResult(true, "complete", options);
            result["connectReturnCode"] = connectCode;
            result["systemInfoReturnCode"] = sysinfoCode;
            result["disconnectReturnCode"] = freeCode;
            result["controllerType"] = systemInfo.CncType;
            result["machineType"] = systemInfo.MachineType;
            result["series"] = systemInfo.Series;
            result["version"] = systemInfo.Version;
            result["axes"] = systemInfo.Axes;
            result["maxAxes"] = systemInfo.MaxAxis;
            result["additionalInfo"] = systemInfo.AdditionalInfo;
            result["readOnly"] = true;
            Console.WriteLine(Json.Serialize(result));
            return 0;
        }

        private static Dictionary<string, object> BaseResult(bool ok, string stage, Options options)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = ok;
            result["stage"] = stage;
            result["capturedAt"] = DateTime.UtcNow.ToString("o");
            if (options != null)
            {
                result["host"] = options.Host;
                result["port"] = options.Port;
                result["timeoutSeconds"] = options.TimeoutSeconds;
                result["dllDirectory"] = options.DllDirectory;
            }
            return result;
        }

        private static void WriteFailure(string stage, string message, Options options, short? returnCode)
        {
            Dictionary<string, object> result = BaseResult(false, stage, options);
            result["error"] = message;
            if (returnCode.HasValue)
            {
                result["returnCode"] = returnCode.Value;
            }
            result["readOnly"] = true;
            Console.WriteLine(Json.Serialize(result));
        }

        private sealed class Options
        {
            public string Host { get; private set; }
            public ushort Port { get; private set; }
            public int TimeoutSeconds { get; private set; }
            public string DllDirectory { get; private set; }

            private Options()
            {
                Host = DefaultHost;
                Port = DefaultPort;
                TimeoutSeconds = DefaultTimeoutSeconds;
                DllDirectory = DefaultDllDirectory;
            }

            public static Options Parse(string[] args)
            {
                Options options = new Options();
                for (int index = 0; index < args.Length; index++)
                {
                    string name = args[index];
                    if (name == "--help" || name == "-h")
                    {
                        throw new ArgumentException("用法：FocasReadOnlyProbe.exe [--host IP] [--port 8193] [--timeout 5] [--dll-dir PATH]");
                    }

                    if (index + 1 >= args.Length)
                    {
                        throw new ArgumentException("参数 " + name + " 缺少值");
                    }

                    string value = args[++index];
                    if (name == "--host")
                    {
                        if (String.IsNullOrWhiteSpace(value)) throw new ArgumentException("--host 不能为空");
                        options.Host = value.Trim();
                    }
                    else if (name == "--port")
                    {
                        ushort port;
                        if (!UInt16.TryParse(value, out port) || port == 0) throw new ArgumentException("--port 必须是 1 到 65535");
                        options.Port = port;
                    }
                    else if (name == "--timeout")
                    {
                        int timeout;
                        if (!Int32.TryParse(value, out timeout) || timeout < 1 || timeout > 30) throw new ArgumentException("--timeout 必须是 1 到 30 秒");
                        options.TimeoutSeconds = timeout;
                    }
                    else if (name == "--dll-dir")
                    {
                        if (String.IsNullOrWhiteSpace(value)) throw new ArgumentException("--dll-dir 不能为空");
                        options.DllDirectory = Path.GetFullPath(value.Trim());
                    }
                    else
                    {
                        throw new ArgumentException("未知参数：" + name);
                    }
                }
                return options;
            }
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

        public short AdditionalInfo { get { return additionalInfo; } }
        public short MaxAxis { get { return maxAxis; } }
        public string CncType { get { return Decode(cncType0, cncType1); } }
        public string MachineType { get { return Decode(machineType0, machineType1); } }
        public string Series { get { return Decode(series0, series1, series2, series3); } }
        public string Version { get { return Decode(version0, version1, version2, version3); } }
        public string Axes { get { return Decode(axes0, axes1); } }

        private static string Decode(params byte[] bytes)
        {
            return Encoding.ASCII.GetString(bytes).Trim('\0', ' ');
        }
    }

    internal static class Focas
    {
        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, CharSet = CharSet.Ansi, ExactSpelling = true)]
        internal static extern short cnc_allclibhndl3(string ipAddress, ushort port, int timeoutSeconds, out ushort libraryHandle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_sysinfo(ushort libraryHandle, out OdbSys systemInfo);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_freelibhndl(ushort libraryHandle);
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
                case -17: return "EW_PROTOCOL (-17)：FOCAS 协议错误";
                case -16: return "EW_SOCKET (-16)：TCP/IP Socket 错误";
                case -15: return "EW_NODLL (-15)：缺少控制器对应的 FOCAS DLL";
                case -8: return "EW_HANDLE (-8)：FOCAS 句柄无效";
                case -7: return "EW_VERSION (-7)：CNC/FOCAS 版本不匹配";
                case -5: return "EW_SYSTEM (-5)：FOCAS 系统错误";
                case -1: return "EW_BUSY (-1)：FOCAS 正忙";
                case 1: return "EW_FUNC (1)：控制器不支持该函数";
                case 6: return "EW_NOOPT (6)：控制器缺少所需选件";
                default: return "FOCAS 返回码 " + code;
            }
        }
    }

    internal static class Json
    {
        internal static string Serialize(Dictionary<string, object> values)
        {
            StringBuilder builder = new StringBuilder();
            builder.Append('{');
            bool first = true;
            foreach (KeyValuePair<string, object> item in values)
            {
                if (!first) builder.Append(',');
                first = false;
                builder.Append('"').Append(Escape(item.Key)).Append("\":");
                AppendValue(builder, item.Value);
            }
            builder.Append('}');
            return builder.ToString();
        }

        private static void AppendValue(StringBuilder builder, object value)
        {
            if (value == null)
            {
                builder.Append("null");
            }
            else if (value is bool)
            {
                builder.Append((bool)value ? "true" : "false");
            }
            else if (value is byte || value is sbyte || value is short || value is ushort || value is int || value is uint || value is long || value is ulong)
            {
                builder.Append(Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture));
            }
            else
            {
                builder.Append('"').Append(Escape(Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture))).Append('"');
            }
        }

        private static string Escape(string value)
        {
            if (value == null) return String.Empty;
            StringBuilder builder = new StringBuilder();
            foreach (char character in value)
            {
                switch (character)
                {
                    case '"': builder.Append("\\\""); break;
                    case '\\': builder.Append("\\\\"); break;
                    case '\b': builder.Append("\\b"); break;
                    case '\f': builder.Append("\\f"); break;
                    case '\n': builder.Append("\\n"); break;
                    case '\r': builder.Append("\\r"); break;
                    case '\t': builder.Append("\\t"); break;
                    default:
                        if (character < 32) builder.Append("\\u").Append(((int)character).ToString("x4"));
                        else builder.Append(character);
                        break;
                }
            }
            return builder.ToString();
        }
    }
}
