using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace Nexus.FocasGateway
{
    internal sealed class GatewayServer
    {
        private const int MaxRequestBytes = 1100 * 1024;
        private readonly GatewayConfig config;
        private readonly Dictionary<string, FocasClient> clients;
        private readonly HttpListener listener;
        private readonly JavaScriptSerializer json;
        private volatile bool stopping;

        private GatewayServer(GatewayConfig config)
        {
            this.config = config;
            GatewayLog.Initialize(config.LogDirectory);
            clients = new Dictionary<string, FocasClient>(StringComparer.OrdinalIgnoreCase);
            foreach (MachineConfig machine in config.Machines) clients.Add(machine.Id, new FocasClient(config.ForMachine(machine)));
            listener = new HttpListener();
            listener.Prefixes.Add(config.ListenPrefix);
            json = new JavaScriptSerializer();
            json.MaxJsonLength = 2 * 1024 * 1024;
        }

        internal string ListenPrefix { get { return config.ListenPrefix; } }

        internal static GatewayServer Create(string configPath)
        {
            return new GatewayServer(GatewayConfig.Load(configPath));
        }

        internal void Start()
        {
            stopping = false;
            listener.Start();
            Thread thread = new Thread(ListenLoop);
            thread.IsBackground = true;
            thread.Name = "Nexus FOCAS HTTP listener";
            thread.Start();
            GatewayLog.Write("info", "网关启动", "listenPrefix", config.ListenPrefix);
        }

        internal void Stop()
        {
            stopping = true;
            try { listener.Close(); } catch { }
            GatewayLog.Write("info", "网关停止", null, null);
        }

        private void ListenLoop()
        {
            while (!stopping)
            {
                try
                {
                    HttpListenerContext context = listener.GetContext();
                    ThreadPool.QueueUserWorkItem(delegate { Handle(context); });
                }
                catch (HttpListenerException)
                {
                    if (!stopping) GatewayLog.Write("error", "HTTP 监听失败", null, null);
                }
                catch (ObjectDisposedException)
                {
                    return;
                }
                catch (Exception error)
                {
                    GatewayLog.Write("error", "HTTP 接收异常", "error", error.Message);
                }
            }
        }

        private void Handle(HttpListenerContext context)
        {
            Stopwatch timer = Stopwatch.StartNew();
            string requestId = SafeRequestId(context.Request.Headers["x-nexus-request-id"]);
            int statusCode = 500;
            try
            {
                string path = context.Request.Url.AbsolutePath.TrimEnd('/');
                if (path.Length == 0) path = "/";

                if (context.Request.HttpMethod == "GET" && path == "/health/live")
                {
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, ObjectResult("ok", true, "service", "NexusCncGateway"));
                    return;
                }

                RequireAuthorization(context.Request);

                if (context.Request.HttpMethod == "GET" && path == "/health/ready")
                {
                    Dictionary<string, object> ready = ObjectResult("ok", true, "focasDll", "available");
                    ready["machineIds"] = new List<string>(clients.Keys).ToArray();
                    ready["machineId"] = config.Machine.Id;
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, ready);
                    return;
                }

                if (context.Request.HttpMethod == "POST" && path == "/v1/machines:probe")
                {
                    Dictionary<string, object> input = ReadObject(context.Request);
                    string host = RequiredString(input, "host");
                    int port = RequiredInt(input, "port");
                    FocasClient target = null;
                    foreach (MachineConfig machine in config.Machines) if (String.Equals(machine.Host, host, StringComparison.OrdinalIgnoreCase) && machine.Port == port) target = clients[machine.Id];
                    if (target == null) throw new GatewayException(403, "目标 CNC 不在网关设备白名单中");
                    Dictionary<string, object> result = target.Probe(host, port);
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }

                FocasClient focas = null;
                if (path.StartsWith("/v1/machines/", StringComparison.Ordinal)) {
                    string remaining = path.Substring("/v1/machines/".Length);
                    int separator = remaining.IndexOf('/');
                    string machineId = Uri.UnescapeDataString(separator < 0 ? remaining : remaining.Substring(0, separator));
                    if (!clients.TryGetValue(machineId, out focas)) throw new GatewayException(404, "设备不在网关配置中");
                }

                if (context.Request.HttpMethod == "POST" && path.StartsWith("/v1/machines/", StringComparison.Ordinal) && path.EndsWith("/programs:validate-text", StringComparison.Ordinal))
                {
                    string id = Uri.UnescapeDataString(path.Substring("/v1/machines/".Length, path.Length - "/v1/machines/".Length - "/programs:validate-text".Length));
                    Dictionary<string, object> input = ReadObject(context.Request);
                    WriteJson(context.Response, 200, focas.ValidateProgramText(id, RequiredString(input, "oNumber"), RequiredString(input, "content")));
                    statusCode = 200;
                    return;
                }
                if (context.Request.HttpMethod == "GET" && path.StartsWith("/v1/machines/", StringComparison.Ordinal) && path.EndsWith("/programs:inspect", StringComparison.Ordinal))
                {
                    const string prefix = "/v1/machines/";
                    const string suffix = "/programs:inspect";
                    string id = Uri.UnescapeDataString(path.Substring(prefix.Length, path.Length - prefix.Length - suffix.Length));
                    string oNumber = context.Request.QueryString["oNumber"];
                    if (String.IsNullOrEmpty(oNumber)) throw new GatewayException(400, "缺少 oNumber");
                    WriteJson(context.Response, 200, focas.InspectProgram(id, oNumber));
                    statusCode = 200;
                    return;
                }
                if (context.Request.HttpMethod == "POST" && path.StartsWith("/v1/machines/", StringComparison.Ordinal) && path.EndsWith("/programs:deploy-safe", StringComparison.Ordinal))
                {
                    const string prefix = "/v1/machines/";
                    const string suffix = "/programs:deploy-safe";
                    string id = Uri.UnescapeDataString(path.Substring(prefix.Length, path.Length - prefix.Length - suffix.Length));
                    Dictionary<string, object> input = ReadObject(context.Request);
                    WriteJson(context.Response, 200, focas.DeployProgramSafely(id, RequiredString(input, "oNumber"), RequiredString(input, "content"), RequiredString(input, "sha256"), RequiredString(input, "expiresAt"), input.ContainsKey("textProfileId") ? RequiredString(input, "textProfileId") : null));
                    statusCode = 200;
                    return;
                }
                if (context.Request.HttpMethod == "POST" && path.StartsWith("/v1/machines/", StringComparison.Ordinal) && path.EndsWith("/programs:deploy", StringComparison.Ordinal))
                {
                    const string prefix = "/v1/machines/";
                    const string suffix = "/programs:deploy";
                    string encodedId = path.Substring(prefix.Length, path.Length - prefix.Length - suffix.Length);
                    Dictionary<string, object> input = ReadObject(context.Request);
                    Dictionary<string, object> result = focas.DeployProgram(
                        Uri.UnescapeDataString(encodedId),
                        RequiredString(input, "oNumber"),
                        RequiredString(input, "content"),
                        RequiredString(input, "sha256"), input.ContainsKey("textProfileId") ? RequiredString(input, "textProfileId") : null);
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }

                if (context.Request.HttpMethod == "POST" && path.StartsWith("/v1/machines/", StringComparison.Ordinal) && path.EndsWith("/settings:write", StringComparison.Ordinal))
                {
                    const string prefix = "/v1/machines/";
                    const string suffix = "/settings:write";
                    string encodedId = path.Substring(prefix.Length, path.Length - prefix.Length - suffix.Length);
                    Dictionary<string, object> input = ReadObject(context.Request);
                    Dictionary<string, object> result = focas.WriteSetting(
                        Uri.UnescapeDataString(encodedId),
                        RequiredString(input, "id"),
                        RequiredDouble(input, "value"),
                        RequiredString(input, "reason"));
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }

                const string machinePrefix = "/v1/machines/";
                const string snapshotSuffix = "/snapshot";
                if (context.Request.HttpMethod == "GET" && path.StartsWith(machinePrefix, StringComparison.Ordinal) && path.EndsWith(snapshotSuffix, StringComparison.Ordinal))
                {
                    string encodedId = path.Substring(machinePrefix.Length, path.Length - machinePrefix.Length - snapshotSuffix.Length);
                    string machineId = Uri.UnescapeDataString(encodedId);
                    Dictionary<string, object> result = focas.Snapshot(machineId);
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }

                if (context.Request.HttpMethod == "GET" && path.StartsWith(machinePrefix, StringComparison.Ordinal) && path.EndsWith("/alarms", StringComparison.Ordinal))
                {
                    string encodedId = path.Substring(machinePrefix.Length, path.Length - machinePrefix.Length - "/alarms".Length);
                    Dictionary<string, object> result = focas.ReadAlarms(Uri.UnescapeDataString(encodedId));
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }

                if (context.Request.HttpMethod == "GET" && path.StartsWith(machinePrefix, StringComparison.Ordinal) && path.EndsWith("/macros", StringComparison.Ordinal))
                {
                    string encodedId = path.Substring(machinePrefix.Length, path.Length - machinePrefix.Length - "/macros".Length);
                    int firstNumber = QueryInt(context.Request, "from", 500);
                    int count = QueryInt(context.Request, "count", 20);
                    Dictionary<string, object> result = focas.ReadMacros(Uri.UnescapeDataString(encodedId), firstNumber, count);
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }

                if (context.Request.HttpMethod == "GET" && path.StartsWith(machinePrefix, StringComparison.Ordinal) && path.EndsWith("/capabilities", StringComparison.Ordinal))
                {
                    string encodedId = path.Substring(machinePrefix.Length, path.Length - machinePrefix.Length - "/capabilities".Length);
                    Dictionary<string, object> result = focas.ReadCapabilityValidation(Uri.UnescapeDataString(encodedId));
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }

                string programsMarker = "/programs/";
                if (context.Request.HttpMethod == "GET" && path.StartsWith(machinePrefix, StringComparison.Ordinal) && path.EndsWith("/programs", StringComparison.Ordinal))
                {
                    string encodedId = path.Substring(machinePrefix.Length, path.Length - machinePrefix.Length - "/programs".Length);
                    Dictionary<string, object> result = focas.ListPrograms(Uri.UnescapeDataString(encodedId));
                    statusCode = 200;
                    WriteJson(context.Response, statusCode, result);
                    return;
                }
                if (context.Request.HttpMethod == "GET" && path.StartsWith(machinePrefix, StringComparison.Ordinal))
                {
                    int markerIndex = path.IndexOf(programsMarker, machinePrefix.Length, StringComparison.Ordinal);
                    if (markerIndex > machinePrefix.Length)
                    {
                        string encodedId = path.Substring(machinePrefix.Length, markerIndex - machinePrefix.Length);
                        string encodedONumber = path.Substring(markerIndex + programsMarker.Length);
                        if (encodedONumber.Length == 0 || encodedONumber.IndexOf('/') >= 0) throw new GatewayException(404, "接口不存在");
                        Dictionary<string, object> result = focas.ReadProgram(Uri.UnescapeDataString(encodedId), Uri.UnescapeDataString(encodedONumber));
                        statusCode = 200;
                        WriteJson(context.Response, statusCode, result);
                        return;
                    }
                }

                throw new GatewayException(404, "接口不存在");
            }
            catch (GatewayException error)
            {
                statusCode = error.StatusCode;
                Dictionary<string, object> result = ObjectResult("error", error.Message, "requestId", requestId);
                if (error.FocasReturnCode.HasValue) result["focasReturnCode"] = error.FocasReturnCode.Value;
                WriteJson(context.Response, statusCode, result);
            }
            catch (Exception error)
            {
                statusCode = 500;
                WriteJson(context.Response, statusCode, ObjectResult("error", "网关内部错误", "requestId", requestId));
                GatewayLog.Write("error", "请求处理异常", "error", error.ToString());
            }
            finally
            {
                timer.Stop();
                GatewayLog.WriteRequest(requestId, context.Request.HttpMethod, context.Request.Url.AbsolutePath, statusCode, timer.ElapsedMilliseconds);
                try { context.Response.Close(); } catch { }
            }
        }

        private Dictionary<string, object> ReadObject(HttpListenerRequest request)
        {
            if (!request.HasEntityBody) throw new GatewayException(400, "请求体不能为空");
            if (request.ContentLength64 > MaxRequestBytes) throw new GatewayException(413, "请求体过大");
            using (StreamReader reader = new StreamReader(request.InputStream, request.ContentEncoding ?? Encoding.UTF8, true, 4096, false))
            {
                string body = reader.ReadToEnd();
                if (Encoding.UTF8.GetByteCount(body) > MaxRequestBytes) throw new GatewayException(413, "请求体过大");
                try
                {
                    Dictionary<string, object> value = json.Deserialize<Dictionary<string, object>>(body);
                    if (value == null) throw new GatewayException(400, "JSON 对象不能为空");
                    return value;
                }
                catch (InvalidOperationException)
                {
                    throw new GatewayException(400, "请求体不是有效 JSON");
                }
            }
        }

        private void RequireAuthorization(HttpListenerRequest request)
        {
            string authorization = request.Headers["Authorization"];
            const string prefix = "Bearer ";
            if (String.IsNullOrEmpty(authorization) || !authorization.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) ||
                !FixedTimeEquals(authorization.Substring(prefix.Length), config.Token))
            {
                throw new GatewayException(401, "网关令牌无效");
            }
        }

        private static bool FixedTimeEquals(string supplied, string expected)
        {
            if (supplied == null || expected == null) return false;
            int difference = supplied.Length ^ expected.Length;
            int length = Math.Max(supplied.Length, expected.Length);
            for (int index = 0; index < length; index++)
            {
                char left = index < supplied.Length ? supplied[index] : (char)0;
                char right = index < expected.Length ? expected[index] : (char)0;
                difference |= left ^ right;
            }
            return difference == 0;
        }

        private static string RequiredString(Dictionary<string, object> input, string name)
        {
            object value;
            string text = input.TryGetValue(name, out value) ? Convert.ToString(value) : null;
            if (String.IsNullOrWhiteSpace(text)) throw new GatewayException(400, name + " 不能为空");
            return text.Trim();
        }

        private static int RequiredInt(Dictionary<string, object> input, string name)
        {
            object value;
            int number;
            if (!input.TryGetValue(name, out value) || !Int32.TryParse(Convert.ToString(value), out number))
                throw new GatewayException(400, name + " 必须是整数");
            return number;
        }

        private static double RequiredDouble(Dictionary<string, object> input, string name)
        {
            object value;
            double number;
            if (!input.TryGetValue(name, out value) || !Double.TryParse(Convert.ToString(value), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out number))
                throw new GatewayException(400, name + " 必须是有效数字");
            return number;
        }

        private static int QueryInt(HttpListenerRequest request, string name, int fallback)
        {
            string value = request.QueryString[name];
            int result;
            return String.IsNullOrWhiteSpace(value) ? fallback : (Int32.TryParse(value, out result) ? result : fallback);
        }

        private void WriteJson(HttpListenerResponse response, int statusCode, object value)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json.Serialize(value));
            response.StatusCode = statusCode;
            response.ContentType = "application/json; charset=utf-8";
            response.ContentEncoding = Encoding.UTF8;
            response.ContentLength64 = bytes.Length;
            response.Headers["Cache-Control"] = "no-store";
            response.OutputStream.Write(bytes, 0, bytes.Length);
        }

        private static Dictionary<string, object> ObjectResult(string firstName, object firstValue, string secondName, object secondValue)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result[firstName] = firstValue;
            result[secondName] = secondValue;
            return result;
        }

        private static string SafeRequestId(string value)
        {
            if (String.IsNullOrWhiteSpace(value)) return Guid.NewGuid().ToString("N");
            StringBuilder safe = new StringBuilder();
            foreach (char character in value)
            {
                if ((character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') ||
                    (character >= '0' && character <= '9') || character == '-' || character == '_') safe.Append(character);
                if (safe.Length == 64) break;
            }
            return safe.Length == 0 ? Guid.NewGuid().ToString("N") : safe.ToString();
        }
    }

    internal sealed class GatewayException : Exception
    {
        internal GatewayException(int statusCode, string message, short? focasReturnCode = null) : base(message)
        {
            StatusCode = statusCode;
            FocasReturnCode = focasReturnCode;
        }

        internal int StatusCode { get; private set; }
        internal short? FocasReturnCode { get; private set; }
    }
}
