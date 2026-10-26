using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace Nexus.FocasGateway
{
    internal static class GatewayLog
    {
        private static readonly object Sync = new object();
        private static string directory;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        internal static void Initialize(string logDirectory)
        {
            directory = logDirectory;
            Directory.CreateDirectory(directory);
        }

        internal static void WriteRequest(string requestId, string method, string path, int status, long durationMs)
        {
            Dictionary<string, object> entry = BaseEntry("info", "http_request");
            entry["requestId"] = requestId;
            entry["method"] = method;
            entry["path"] = path;
            entry["status"] = status;
            entry["durationMs"] = durationMs;
            Append(entry);
        }

        internal static void Write(string level, string message, string propertyName, object propertyValue)
        {
            Dictionary<string, object> entry = BaseEntry(level, message);
            if (!String.IsNullOrEmpty(propertyName)) entry[propertyName] = propertyValue;
            Append(entry);
        }

        private static Dictionary<string, object> BaseEntry(string level, string message)
        {
            Dictionary<string, object> entry = new Dictionary<string, object>();
            entry["timestamp"] = DateTime.UtcNow.ToString("o");
            entry["level"] = level;
            entry["message"] = message;
            return entry;
        }

        private static void Append(Dictionary<string, object> entry)
        {
            if (String.IsNullOrEmpty(directory)) return;
            lock (Sync)
            {
                string path = Path.Combine(directory, "gateway-" + DateTime.UtcNow.ToString("yyyyMMdd") + ".jsonl");
                File.AppendAllText(path, Json.Serialize(entry) + Environment.NewLine, new UTF8Encoding(false));
            }
        }
    }
}
