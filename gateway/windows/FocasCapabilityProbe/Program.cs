using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

namespace Nexus.FocasCapabilityProbe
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
            Options options;
            try
            {
                options = Options.Parse(args);
            }
            catch (Exception error)
            {
                Console.WriteLine(Serialize(Failure("arguments", error.Message)));
                return 2;
            }

            string dllPath = Path.Combine(options.DllDirectory, "Fwlib32.dll");
            if (!File.Exists(dllPath))
            {
                Console.WriteLine(Serialize(Failure("dll", "未找到 " + dllPath)));
                return 3;
            }
            if (!NativeMethods.SetDllDirectory(options.DllDirectory))
            {
                Console.WriteLine(Serialize(Failure("dll", "SetDllDirectory 失败，Win32Error=" + Marshal.GetLastWin32Error())));
                return 4;
            }

            ushort handle;
            short connectCode = Focas.cnc_allclibhndl3(options.Host, options.Port, options.TimeoutSeconds, out handle);
            if (connectCode != 0)
            {
                Dictionary<string, object> failure = Failure("connect", FocasError.Describe(connectCode));
                failure["returnCode"] = connectCode;
                Console.WriteLine(Serialize(failure));
                return 5;
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["readOnly"] = true;
            result["host"] = options.Host;
            result["port"] = options.Port;
            result["dll"] = FileVersion(dllPath);
            result["capturedAt"] = DateTime.UtcNow.ToString("o");
            List<object> checks = new List<object>();
            try
            {
                checks.Add(ReadToolOffsetInfo(handle));
                checks.Add(ReadToolOffset(handle));
                checks.Add(ReadWorkOffsetInfo(handle));
                checks.Add(ReadWorkOffsetAxis(handle, "X", 1));
                checks.Add(ReadWorkOffsetAxis(handle, "Y", 2));
                checks.Add(ReadWorkOffsetAxis(handle, "Z", 3));
                checks.Add(ReadParameter(handle));
                checks.Add(ReadSetting(handle));
                checks.Add(ReadDiagnostic(handle));
                checks.Add(ReadAlarmHistoryCount(handle));
                checks.Add(ReadOperationHistoryCount(handle));
                checks.Add(ReadSystemSoftware(handle));
                checks.Add(ReadPmcRange(handle, "G", 0));
                checks.Add(ReadPmcRange(handle, "F", 1));
                checks.Add(ReadPmcRange(handle, "X", 3));
                checks.Add(ReadPmcRange(handle, "Y", 2));
                checks.Add(ReadPmcRange(handle, "R", 5));
                checks.Add(ReadPmcRange(handle, "D", 9));
                checks.Add(ReadDataServerMode(handle));
                checks.Add(ReadLegacyDataServerMode(handle));
            }
            finally
            {
                result["disconnectReturnCode"] = Focas.cnc_freelibhndl(handle);
            }

            result["checks"] = checks.ToArray();
            Console.WriteLine(Serialize(result));
            return 0;
        }

        private static object ReadToolOffsetInfo(ushort handle)
        {
            return WithBuffer("offsets", "cnc_rdtofsinfo", 64, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdtofsinfo(handle, buffer);
                return Check("offsets", "cnc_rdtofsinfo", code,
                    Pair("rawPrefix", Hex(buffer, 16)));
            });
        }

        private static object ReadToolOffset(ushort handle)
        {
            return WithBuffer("offsets", "cnc_rdtofs", 8, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdtofs(handle, 1, 0, 8, buffer);
                return Check("offsets", "cnc_rdtofs", code,
                    Pair("toolOffsetNumber", 1), Pair("raw", Hex(buffer, 8)));
            });
        }

        private static object ReadWorkOffsetInfo(ushort handle)
        {
            return WithBuffer("offsets", "cnc_rdzofsinfo", 64, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdzofsinfo(handle, buffer);
                return Check("offsets", "cnc_rdzofsinfo", code,
                    Pair("rawPrefix", Hex(buffer, 16)));
            });
        }

        private static object ReadWorkOffsetAxis(ushort handle, string axisName, short axisNumber)
        {
            const short length = 8;
            return WithBuffer("offsets", "cnc_rdzofs", length, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdzofs(handle, 1, axisNumber, length, buffer);
                return Check("offsets", "cnc_rdzofs", code,
                    Pair("coordinate", "G54"), Pair("axis", axisName),
                    Pair("rawValue", code == 0 ? (object)Marshal.ReadInt32(buffer, 4) : null), Pair("raw", Hex(buffer, length)));
            });
        }

        private static object ReadParameter(ushort handle)
        {
            return WithBuffer("parameters", "cnc_rdparam", 8, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdparam(handle, 0, 0, 8, buffer);
                return Check("parameters", "cnc_rdparam", code,
                    Pair("parameterNumber", 0), Pair("raw", Hex(buffer, 8)));
            });
        }

        private static object ReadSetting(ushort handle)
        {
            return WithBuffer("parameters", "cnc_rdset", 8, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdset(handle, 0, 0, 8, buffer);
                return Check("parameters", "cnc_rdset", code,
                    Pair("settingNumber", 0), Pair("raw", Hex(buffer, 8)));
            });
        }

        private static object ReadDiagnostic(ushort handle)
        {
            return WithBuffer("diagnostics", "cnc_diagnoss", 8, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_diagnoss(handle, 0, 0, 8, buffer);
                return Check("diagnostics", "cnc_diagnoss", code,
                    Pair("diagnosticNumber", 0), Pair("raw", Hex(buffer, 8)));
            });
        }

        private static object ReadAlarmHistoryCount(ushort handle)
        {
            return WithBuffer("history", "cnc_rdalmhisno3", 16, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdalmhisno3(handle, buffer);
                return Check("history", "cnc_rdalmhisno3", code, Pair("raw", Hex(buffer, 16)));
            });
        }

        private static object ReadOperationHistoryCount(ushort handle)
        {
            return WithBuffer("history", "cnc_rdophisno3", 16, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdophisno3(handle, buffer);
                return Check("history", "cnc_rdophisno3", code, Pair("raw", Hex(buffer, 16)));
            });
        }

        private static object ReadSystemSoftware(ushort handle)
        {
            return WithBuffer("history", "cnc_rdsyssoft2", 4096, delegate(IntPtr buffer)
            {
                short code = Focas.cnc_rdsyssoft2(handle, buffer);
                return Check("history", "cnc_rdsyssoft2", code, Pair("rawPrefix", Hex(buffer, 64)));
            });
        }

        private static object ReadPmcRange(ushort handle, string area, short areaType)
        {
            const ushort start = 0;
            const ushort end = 15;
            const ushort length = 24;
            return WithBuffer("pmc", "pmc_rdpmcrng:" + area, length, delegate(IntPtr buffer)
            {
                short code = Focas.pmc_rdpmcrng(handle, areaType, 0, start, end, length, buffer);
                byte[] data = new byte[16];
                if (code == 0) Marshal.Copy(new IntPtr(buffer.ToInt64() + 8), data, 0, data.Length);
                return Check("pmc", "pmc_rdpmcrng", code,
                    Pair("area", area), Pair("start", start), Pair("end", end), Pair("bytes", data));
            });
        }

        private static object ReadDataServerMode(ushort handle)
        {
            return SafeCheck("data-server", "cnc_dtsvgetmode", delegate
            {
                short mode;
                short code = Focas.cnc_dtsvgetmode(handle, out mode);
                return Check("data-server", "cnc_dtsvgetmode", code, Pair("mode", mode));
            });
        }

        private static object ReadLegacyDataServerMode(ushort handle)
        {
            return SafeCheck("data-server", "ds_rdmode", delegate
            {
                short mode;
                short code = Focas.ds_rdmode(handle, out mode);
                return Check("data-server", "ds_rdmode", code, Pair("mode", mode));
            });
        }

        private static object WithBuffer(string module, string function, int length, Func<IntPtr, object> operation)
        {
            return SafeCheck(module, function, delegate
            {
                IntPtr buffer = Marshal.AllocHGlobal(length);
                try
                {
                    for (int index = 0; index < length; index++) Marshal.WriteByte(buffer, index, 0);
                    return operation(buffer);
                }
                finally
                {
                    Marshal.FreeHGlobal(buffer);
                }
            });
        }

        private static object SafeCheck(string module, string function, Func<object> operation)
        {
            try { return operation(); }
            catch (Exception error)
            {
                Dictionary<string, object> result = Check(module, function, Int16.MinValue);
                result["status"] = "probe-error";
                result["error"] = error.GetType().Name + ": " + error.Message;
                return result;
            }
        }

        private static Dictionary<string, object> Check(string module, string function, short code, params KeyValuePair<string, object>[] details)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["module"] = module;
            result["function"] = function;
            result["returnCode"] = code;
            result["returnLabel"] = FocasError.Describe(code);
            result["status"] = code == 0 ? "verified" : code == 1 ? "unsupported" : code == 6 ? "missing-option" : "call-error";
            foreach (KeyValuePair<string, object> detail in details) result[detail.Key] = detail.Value;
            return result;
        }

        private static KeyValuePair<string, object> Pair(string key, object value)
        {
            return new KeyValuePair<string, object>(key, value);
        }

        private static string Hex(IntPtr buffer, int length)
        {
            byte[] bytes = new byte[length];
            Marshal.Copy(buffer, bytes, 0, length);
            StringBuilder output = new StringBuilder(length * 2);
            foreach (byte value in bytes) output.Append(value.ToString("x2"));
            return output.ToString();
        }

        private static string FileVersion(string path)
        {
            try { return System.Diagnostics.FileVersionInfo.GetVersionInfo(path).FileVersion; }
            catch { return "unknown"; }
        }

        private static Dictionary<string, object> Failure(string stage, string message)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = false;
            result["readOnly"] = true;
            result["stage"] = stage;
            result["error"] = message;
            result["capturedAt"] = DateTime.UtcNow.ToString("o");
            return result;
        }

        private static string Serialize(object value)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 1024 * 1024;
            return serializer.Serialize(value);
        }

        private sealed class Options
        {
            internal string Host = DefaultHost;
            internal ushort Port = DefaultPort;
            internal int TimeoutSeconds = DefaultTimeoutSeconds;
            internal string DllDirectory = DefaultDllDirectory;

            internal static Options Parse(string[] args)
            {
                Options options = new Options();
                for (int index = 0; index < args.Length; index++)
                {
                    if (index + 1 >= args.Length) throw new ArgumentException(args[index] + " 缺少值");
                    string name = args[index];
                    string value = args[++index];
                    if (name == "--host") options.Host = value;
                    else if (name == "--port") options.Port = UInt16.Parse(value);
                    else if (name == "--timeout") options.TimeoutSeconds = Int32.Parse(value);
                    else if (name == "--dll-dir") options.DllDirectory = Path.GetFullPath(value);
                    else throw new ArgumentException("未知参数：" + name);
                }
                return options;
            }
        }
    }

    internal static class Focas
    {
        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, CharSet = CharSet.Ansi, ExactSpelling = true)]
        internal static extern short cnc_allclibhndl3(string ipAddress, ushort port, int timeoutSeconds, out ushort libraryHandle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_freelibhndl(ushort libraryHandle);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdtofsinfo(ushort libraryHandle, IntPtr info);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdtofs(ushort libraryHandle, short number, short type, short length, IntPtr value);

        [DllImport("Fwlib32.dll", CallingConvention = CallingConvention.Winapi, ExactSpelling = true)]
        internal static extern short cnc_rdzofsinfo(ushort libraryHandle, IntPtr info);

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
                case -4: return "EW_PARITY (-4)";
                case -3: return "EW_MMCSYS (-3)";
                case -2: return "EW_RESET (-2)";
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
                default: return "FOCAS " + code;
            }
        }
    }
}
