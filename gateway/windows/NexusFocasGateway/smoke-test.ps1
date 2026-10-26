[CmdletBinding()]
param(
    [string]$BaseUrl = "http://127.0.0.1:8787",
    [string]$MachineId = "fanuc-0imf-01",
    [string]$CncHost = "192.0.2.13",
    [int]$CncPort = 8193
)

$ErrorActionPreference = "Stop"
$token = $env:NEXUS_GATEWAY_TOKEN
if ([string]::IsNullOrWhiteSpace($token)) { throw "请通过 NEXUS_GATEWAY_TOKEN 环境变量提供令牌" }
$headers = @{ Authorization = "Bearer $token"; "x-nexus-request-id" = "smoke-$([Guid]::NewGuid().ToString('N'))" }

$live = Invoke-RestMethod "$BaseUrl/health/live"
if (-not $live.ok) { throw "存活检查失败" }

try {
    Invoke-WebRequest -UseBasicParsing "$BaseUrl/health/ready" | Out-Null
    throw "未授权请求不应成功"
} catch {
    if ([int]$_.Exception.Response.StatusCode -ne 401) { throw }
}

$probeBody = @{ id = $MachineId; name = "FANUC 0i-MF"; host = $CncHost; port = $CncPort } | ConvertTo-Json -Compress
$probe = Invoke-RestMethod "$BaseUrl/v1/machines:probe" -Method Post -Headers $headers -ContentType "application/json" -Body $probeBody
if ($probe.gatewayMachineId -ne $MachineId -or -not $probe.capabilities.snapshots -or -not $probe.capabilities.alarms -or -not $probe.capabilities.programDirectory -or -not $probe.capabilities.macroRead) { throw "设备探测结果无效" }
if ($probe.capabilities.programWrite -or $probe.capabilities.macroWrite -or $probe.capabilities.machineControl) { throw "未配置白名单时不应声明写入或执行能力" }

$snapshot = Invoke-RestMethod "$BaseUrl/v1/machines/$MachineId/snapshot" -Headers $headers
if (-not $snapshot.capturedAt -or -not $snapshot.positions) { throw "快照结果无效" }

$directory = Invoke-RestMethod "$BaseUrl/v1/machines/$MachineId/programs" -Headers $headers
$alarms = Invoke-RestMethod "$BaseUrl/v1/machines/$MachineId/alarms" -Headers $headers
$macros = Invoke-RestMethod "$BaseUrl/v1/machines/$MachineId/macros?from=500&count=5" -Headers $headers
if ($null -eq $alarms.count -or $macros.count -ne 5) { throw "报警或宏变量读取结果无效" }

[PSCustomObject]@{
    service = "ok"
    controller = "$($probe.series) / $($probe.version)"
    status = $snapshot.status
    mode = $snapshot.mode
    axes = ($snapshot.positions.PSObject.Properties.Name -join ",")
    programs = $directory.count
    alarms = $alarms.count
    macros = $macros.count
}
