using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Nexus.FocasGateway
{
    // Pure text checks. These methods never open a FOCAS handle or write a CNC.
    internal static class ProgramTextCodec
    {
        internal static void ValidateCodePage(int codePage)
        {
            if (codePage != 20127 && codePage != 932 && codePage != 936 && codePage != 950 && codePage != 65001)
                throw new ArgumentException("程序编码仅支持 ASCII(20127)、Shift-JIS(932)、GBK(936)、Big5(950)、UTF-8(65001)");
            Encoding.GetEncoding(codePage, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
        }

        private static Encoding EncodingFor(GatewayConfig config)
        {
            ValidateCodePage(config.ProgramEncodingCodePage);
            return Encoding.GetEncoding(config.ProgramEncodingCodePage, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
        }

        internal static Dictionary<string, object> Profile(GatewayConfig config)
        {
            return new Dictionary<string, object> {
                { "codePage", config.ProgramEncodingCodePage }, { "encodingName", EncodingFor(config).WebName },
                { "nonAsciiCommentsConfirmed", config.Machine.NonAsciiProgramCommentsConfirmed },
                { "maxCommentBytes", config.Machine.ProgramCommentMaxBytes }, { "maxLineBytes", config.Machine.ProgramLineMaxBytes },
                { "profileId", ProfileId(config) }, { "validationVersion", 1 }
            };
        }

        internal static string ProfileId(GatewayConfig config)
        {
            string value = "text-v1|" + config.Machine.Id + "|" + config.ProgramEncodingCodePage.ToString(CultureInfo.InvariantCulture) + "|" + config.Machine.NonAsciiProgramCommentsConfirmed + "|" + config.Machine.ProgramCommentMaxBytes.ToString(CultureInfo.InvariantCulture) + "|" + config.Machine.ProgramLineMaxBytes.ToString(CultureInfo.InvariantCulture);
            using (SHA256 algorithm = SHA256.Create()) return BitConverter.ToString(algorithm.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
        }

        internal static void RequireProfile(GatewayConfig config, string expected)
        {
            if (!String.IsNullOrEmpty(expected) && !String.Equals(expected, ProfileId(config), StringComparison.Ordinal))
                throw new GatewayException(409, "程序编码配置已变化，请重新预检；未写入机床");
        }

        internal static byte[] Encode(GatewayConfig config, string content)
        {
            if (String.IsNullOrEmpty(content)) throw new GatewayException(400, "程序内容不能为空");
            Encoding encoding = EncodingFor(config);
            bool comment = false;
            int commentStart = 0;
            for (int index = 0; index < content.Length; index++)
            {
                char value = content[index];
                if (value == '(') {
                    if (comment) throw At(content, index, "不支持嵌套括号注释");
                    comment = true; commentStart = index + 1;
                } else if (value == ')') {
                    if (!comment) throw At(content, index, "注释右括号没有对应左括号");
                    if (config.Machine.ProgramCommentMaxBytes > 0 && Count(encoding, content, commentStart, index - commentStart) > config.Machine.ProgramCommentMaxBytes)
                        throw At(content, commentStart, "注释超过已配置的 " + config.Machine.ProgramCommentMaxBytes + " 字节限制");
                    comment = false;
                } else if ((Char.IsControl(value) && value != '\t' && value != '\r' && value != '\n') || value == '\uFFFD') {
                    throw At(content, index, "存在无效控制字符或乱码替代符 U+" + ((int)value).ToString("X4"));
                } else if (value > 127) {
                    if (!comment) throw At(content, index, "字符“" + value + "”位于注释之外，NC 指令区仅允许 ASCII");
                    if (!config.Machine.NonAsciiProgramCommentsConfirmed) throw At(content, index, "此机床尚未确认支持非 ASCII 注释，不能发送中文；平台名称不受影响");
                }
            }
            if (comment) throw At(content, commentStart - 1, "括号注释未闭合");
            byte[] bytes;
            try { bytes = encoding.GetBytes(content); }
            catch (EncoderFallbackException error) { throw At(content, Math.Max(0, error.Index), "字符无法用机床配置的 " + encoding.WebName + " 表示"); }
            string restored = encoding.GetString(bytes);
            if (!String.Equals(restored, content, StringComparison.Ordinal)) {
                int index = 0; while (index < restored.Length && index < content.Length && restored[index] == content[index]) index++;
                throw At(content, index, "编码往返转换会改变字符，拒绝有损传输");
            }
            if (bytes.Length > 1024 * 1024) throw new GatewayException(413, "程序超过网关 1 MiB 限制");
            if (config.Machine.ProgramLineMaxBytes > 0) {
                int start = 0;
                foreach (string line in content.Split('\n')) {
                    if (encoding.GetByteCount(line.TrimEnd('\r')) > config.Machine.ProgramLineMaxBytes) throw At(content, start, "程序行超过已配置的 " + config.Machine.ProgramLineMaxBytes + " 字节限制");
                    start += line.Length + 1;
                }
            }
            return bytes;
        }

        private static int Count(Encoding encoding, string content, int start, int length)
        {
            try { return encoding.GetByteCount(content.Substring(start, length)); }
            catch (EncoderFallbackException error) { throw At(content, start + Math.Max(0, error.Index), "注释含当前编码无法表示的字符"); }
        }

        internal static string Decode(GatewayConfig config, byte[] bytes, int count)
        {
            try {
                string text = EncodingFor(config).GetString(bytes, 0, count);
                if (text.IndexOf('\uFFFD') >= 0 || text.IndexOf('\0') >= 0) throw new GatewayException(502, "回读含乱码替代符或空字符，未自动删除；请核对机床编码");
                return text;
            } catch (DecoderFallbackException error) {
                throw new GatewayException(502, "回读字节无法按机床编码 " + config.ProgramEncodingCodePage + " 解码，字节位置 " + Math.Max(0, error.Index) + "；未用替代字符掩盖错误");
            }
        }

        private static GatewayException At(string content, int index, string message)
        {
            int line = 1; int column = 1;
            for (int position = 0; position < index && position < content.Length; position++) { if (content[position] == '\n') { line++; column = 1; } else column++; }
            return new GatewayException(400, "第 " + line + " 行、第 " + column + " 列：" + message);
        }
    }
}
