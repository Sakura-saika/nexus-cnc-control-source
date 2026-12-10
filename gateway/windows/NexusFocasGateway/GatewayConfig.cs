using System;
using System.IO;
using System.Collections.Generic;
using System.Web.Script.Serialization;

namespace Nexus.FocasGateway
{
    internal sealed class GatewayConfig
    {
        public string ListenPrefix { get; set; }
        public string Token { get; set; }
        public string FocasDllDirectory { get; set; }
        public string LogDirectory { get; set; }
        public int ProgramEncodingCodePage { get; set; }
        public string ProgramDirectory { get; set; }
        public int[] AllowedProgramNumbers { get; set; }
        public WritableSettingConfig[] WritableSettings { get; set; }
        public MachineConfig Machine { get; set; }
        public MachineConfig[] Machines { get; set; }
        private bool legacySingleMachine;

        internal GatewayConfig ForMachine(MachineConfig machine)
        {
            return new GatewayConfig {
                ListenPrefix = ListenPrefix, Token = Token, FocasDllDirectory = FocasDllDirectory,
                LogDirectory = LogDirectory, ProgramEncodingCodePage = machine.ProgramEncodingCodePage ?? ProgramEncodingCodePage,
                ProgramDirectory = ProgramDirectory, Machine = machine,
                AllowedProgramNumbers = machine.AllowedProgramNumbers ?? (legacySingleMachine ? AllowedProgramNumbers : new int[0]),
                WritableSettings = machine.WritableSettings ?? (legacySingleMachine ? WritableSettings : new WritableSettingConfig[0])
            };
        }

        internal static GatewayConfig Load(string path)
        {
            string fullPath = Path.GetFullPath(path);
            if (!File.Exists(fullPath)) throw new FileNotFoundException("网关配置文件不存在", fullPath);
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            GatewayConfig config = serializer.Deserialize<GatewayConfig>(File.ReadAllText(fullPath));
            if (config == null) throw new InvalidDataException("网关配置文件为空");
            config.ResolvePaths(Path.GetDirectoryName(fullPath));
            config.Validate();
            return config;
        }

        private void ResolvePaths(string configDirectory)
        {
            if (!String.IsNullOrWhiteSpace(FocasDllDirectory) && !Path.IsPathRooted(FocasDllDirectory))
                FocasDllDirectory = Path.GetFullPath(Path.Combine(configDirectory, FocasDllDirectory));
            if (!String.IsNullOrWhiteSpace(LogDirectory) && !Path.IsPathRooted(LogDirectory))
                LogDirectory = Path.GetFullPath(Path.Combine(configDirectory, LogDirectory));
        }

        private void Validate()
        {
            Uri listenUri;
            if (String.IsNullOrWhiteSpace(ListenPrefix) ||
                !Uri.TryCreate(ListenPrefix, UriKind.Absolute, out listenUri) ||
                listenUri.Scheme != "http" ||
                !(listenUri.Host == "127.0.0.1" || listenUri.Host == "localhost") ||
                !ListenPrefix.EndsWith("/", StringComparison.Ordinal))
            {
                throw new InvalidDataException("ListenPrefix 必须是以 / 结尾的本机 HTTP 地址，例如 http://127.0.0.1:8787/");
            }
            if (String.IsNullOrWhiteSpace(Token) || Token.Length < 32 || Token.IndexOf("replace-with", StringComparison.OrdinalIgnoreCase) >= 0)
                throw new InvalidDataException("Token 至少需要 32 个字符且不能使用示例占位值");
            if (String.IsNullOrWhiteSpace(FocasDllDirectory) || !File.Exists(Path.Combine(FocasDllDirectory, "Fwlib32.dll")))
                throw new InvalidDataException("FocasDllDirectory 中未找到 Fwlib32.dll");
            if (String.IsNullOrWhiteSpace(LogDirectory)) throw new InvalidDataException("LogDirectory 不能为空");
            if (ProgramEncodingCodePage == 0) ProgramEncodingCodePage = 932;
            try { ProgramTextCodec.ValidateCodePage(ProgramEncodingCodePage); }
            catch { throw new InvalidDataException("ProgramEncodingCodePage 无效"); }
            if (String.IsNullOrWhiteSpace(ProgramDirectory)) ProgramDirectory = "//CNC_MEM/USER/PATH1/";
            if (AllowedProgramNumbers == null) AllowedProgramNumbers = new int[0];
            if (WritableSettings == null) WritableSettings = new WritableSettingConfig[0];
            foreach (int number in AllowedProgramNumbers)
            {
                if (number < 1 || number > 99999999) throw new InvalidDataException("AllowedProgramNumbers 包含无效程序号");
            }
            foreach (WritableSettingConfig setting in WritableSettings) setting.Validate();
            legacySingleMachine = Machines == null || Machines.Length == 0;
            if (legacySingleMachine) {
                if (Machine == null) throw new InvalidDataException("Machine 或 Machines 配置不能为空");
                Machines = new MachineConfig[] { Machine };
            } else if (Machine != null) throw new InvalidDataException("Machine 与 Machines 不能同时配置");
            HashSet<string> ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> targets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (MachineConfig machine in Machines) {
                if (machine == null) throw new InvalidDataException("设备配置不能为空");
                machine.Validate();
                if (!ids.Add(machine.Id) || !targets.Add(machine.Host + ":" + machine.Port)) throw new InvalidDataException("设备 ID 或网络地址重复");
            }
            Machine = Machines[0];
        }
    }

    internal sealed class MachineConfig
    {
        public int? ProgramEncodingCodePage { get; set; }
        public bool NonAsciiProgramCommentsConfirmed { get; set; }
        public int ProgramCommentMaxBytes { get; set; }
        public int ProgramLineMaxBytes { get; set; }
        public string Id { get; set; }
        public string Name { get; set; }
        public string ControllerName { get; set; }
        public string Host { get; set; }
        public int Port { get; set; }
        public int TimeoutSeconds { get; set; }
        public int[] AllowedProgramNumbers { get; set; }
        public WritableSettingConfig[] WritableSettings { get; set; }

        internal void Validate()
        {
            if (ProgramEncodingCodePage.HasValue) ProgramTextCodec.ValidateCodePage(ProgramEncodingCodePage.Value);
            if (ProgramCommentMaxBytes < 0 || ProgramCommentMaxBytes > 1048576 || ProgramLineMaxBytes < 0 || ProgramLineMaxBytes > 1048576) throw new InvalidDataException("程序注释或行字节限制必须为 0（未配置）至 1048576");
            if (String.IsNullOrWhiteSpace(Id) || !System.Text.RegularExpressions.Regex.IsMatch(Id, "^[A-Za-z0-9_-]+$")) throw new InvalidDataException("Machine.Id 只允许字母、数字、下划线和连字符");
            if (AllowedProgramNumbers != null) foreach (int number in AllowedProgramNumbers) if (number < 1 || number > 99999999) throw new InvalidDataException("设备程序白名单无效");
            if (WritableSettings != null) foreach (WritableSettingConfig setting in WritableSettings) { if (setting == null) throw new InvalidDataException("设置白名单不能为空项"); setting.Validate(); }
            if (String.IsNullOrWhiteSpace(Name)) throw new InvalidDataException("Machine.Name 不能为空");
            if (String.IsNullOrWhiteSpace(ControllerName)) throw new InvalidDataException("Machine.ControllerName 不能为空");
            if (String.IsNullOrWhiteSpace(Host)) throw new InvalidDataException("Machine.Host 不能为空");
            if (Port < 1 || Port > 65535) throw new InvalidDataException("Machine.Port 无效");
            if (TimeoutSeconds < 1 || TimeoutSeconds > 30) throw new InvalidDataException("Machine.TimeoutSeconds 必须是 1～30 秒");
        }
    }

    internal sealed class WritableSettingConfig
    {
        public string Id { get; set; }
        public string Kind { get; set; }
        public int Number { get; set; }
        public string GroupName { get; set; }
        public string Label { get; set; }
        public string Unit { get; set; }
        public double MinValue { get; set; }
        public double MaxValue { get; set; }
        public int Decimals { get; set; }

        internal void Validate()
        {
            if (String.IsNullOrWhiteSpace(Id)) throw new InvalidDataException("WritableSettings.Id 不能为空");
            if (!String.Equals(Kind, "macro", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("当前 WritableSettings.Kind 只允许 macro");
            if (Number < 1 || Number > 9999) throw new InvalidDataException("宏变量编号无效");
            if (String.IsNullOrWhiteSpace(Label)) throw new InvalidDataException("WritableSettings.Label 不能为空");
            if (Double.IsNaN(MinValue) || Double.IsInfinity(MinValue) || Double.IsNaN(MaxValue) || Double.IsInfinity(MaxValue) || MinValue > MaxValue)
                throw new InvalidDataException("WritableSettings 范围无效");
            if (Decimals < 0 || Decimals > 9) throw new InvalidDataException("WritableSettings.Decimals 必须是 0～9");
            if (GroupName == null) GroupName = "宏变量白名单";
            if (Unit == null) Unit = String.Empty;
        }
    }
}
