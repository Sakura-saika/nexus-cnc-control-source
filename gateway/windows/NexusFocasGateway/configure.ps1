[CmdletBinding()]
param(
    [string]$OutputPath = ".\gateway.json",
    [string]$MachineHost = "192.0.2.13",
    [int]$MachinePort = 8193,
    [string]$MachineId = "fanuc-0imf-01",
    [string]$MachineName = "FANUC 0i-MF",
    [string]$ControllerName = "FANUC Series 0i-Model F (0i-MF)",
    [int[]]$AllowedProgramNumbers = @()
)

$ErrorActionPreference = "Stop"
if ($MachinePort -lt 1 -or $MachinePort -gt 65535) { throw "MachinePort 无效" }
foreach ($number in $AllowedProgramNumbers) {
    if ($number -lt 1 -or $number -gt 99999999) { throw "AllowedProgramNumbers 包含无效程序号: $number" }
}

$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$token = [Convert]::ToBase64String($bytes)

$config = [ordered]@{
    ListenPrefix = "http://127.0.0.1:8787/"
    Token = $token
    FocasDllDirectory = "runtime\fanuc-x86"
    LogDirectory = "logs"
    ProgramEncodingCodePage = 932
    ProgramDirectory = "//CNC_MEM/USER/PATH1/"
    AllowedProgramNumbers = @($AllowedProgramNumbers)
    WritableSettings = @()
    Machine = [ordered]@{
        Id = $MachineId
        Name = $MachineName
        ControllerName = $ControllerName
        Host = $MachineHost
        Port = $MachinePort
        TimeoutSeconds = 5
    }
}

if (-not [IO.Path]::IsPathRooted($OutputPath)) { $OutputPath = Join-Path $PSScriptRoot $OutputPath }
$parent = Split-Path -Parent $OutputPath
if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
$config | ConvertTo-Json -Depth 8 | Set-Content -Path $OutputPath -Encoding UTF8

Write-Host "已创建网关配置: $OutputPath"
Write-Host "请把以下两行复制到 Windows 项目根目录的 .dev.vars（不要提交该文件）："
Write-Host "GATEWAY_BASE_URL=http://127.0.0.1:8787"
Write-Host "GATEWAY_TOKEN=$token"
