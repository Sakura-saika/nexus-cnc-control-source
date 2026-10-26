[CmdletBinding()]
param(
    [string]$InstallDirectory = "C:\ProgramData\NexusCncGateway",
    [string]$ConfigPath = ".\gateway.json"
)

$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "必须在管理员 PowerShell 中安装网关服务"
}

$dotNet = Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" -ErrorAction SilentlyContinue
if (-not $dotNet -or [int]$dotNet.Release -lt 528040) {
    throw "需要启用或安装 .NET Framework 4.8（Release >= 528040）"
}

$sourceExecutable = Join-Path $PSScriptRoot "release\windows-x86\NexusFocasGateway.exe"
$runtimeDirectory = Join-Path $PSScriptRoot "runtime\fanuc-x86"
$verifyScript = Join-Path $PSScriptRoot "verify-runtime.ps1"
$InstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$installRoot = [IO.Path]::GetPathRoot($InstallDirectory).TrimEnd('\')
if ($InstallDirectory.TrimEnd('\') -eq $installRoot) { throw "InstallDirectory 不能是磁盘根目录" }

$configCandidate = $ConfigPath
if (-not [IO.Path]::IsPathRooted($configCandidate)) {
    $scriptRelativeConfig = Join-Path $PSScriptRoot $configCandidate
    if (Test-Path $scriptRelativeConfig) { $configCandidate = $scriptRelativeConfig }
}
$resolvedConfig = (Resolve-Path $configCandidate).Path
if (-not (Test-Path $sourceExecutable)) { throw "未找到预编译网关，请确认 release\windows-x86\NexusFocasGateway.exe 存在或先运行 build.cmd" }
if (-not (Test-Path $verifyScript)) { throw "缺少 verify-runtime.ps1" }
& $verifyScript -RuntimeDirectory $runtimeDirectory

$executableBytes = [IO.File]::ReadAllBytes($sourceExecutable)
if ($executableBytes.Length -lt 64) { throw "网关可执行文件无效" }
$peOffset = [BitConverter]::ToInt32($executableBytes, 0x3c)
$machine = [BitConverter]::ToUInt16($executableBytes, $peOffset + 4)
if ($machine -ne 0x014c) { throw "网关可执行文件不是 Windows x86 文件" }
$assemblyArchitecture = [Reflection.AssemblyName]::GetAssemblyName($sourceExecutable).ProcessorArchitecture
if ($assemblyArchitecture -ne [Reflection.ProcessorArchitecture]::X86) { throw "网关托管程序集未强制使用 x86" }
$executableHashPath = "$sourceExecutable.sha256"
if (-not (Test-Path $executableHashPath)) { throw "缺少网关可执行文件 SHA-256 清单" }
$expectedExecutableHash = ((Get-Content $executableHashPath -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
$actualExecutableHash = (Get-FileHash -Algorithm SHA256 -Path $sourceExecutable).Hash.ToLowerInvariant()
if ($actualExecutableHash -ne $expectedExecutableHash) { throw "网关可执行文件 SHA-256 校验失败" }

$config = Get-Content $resolvedConfig -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace([string]$config.Token) -or
    ([string]$config.Token).Length -lt 32 -or
    ([string]$config.Token).ToLowerInvariant().Contains("replace-with")) {
    throw "gateway.json 中的 Token 至少需要 32 个字符；请先运行 configure.ps1"
}

$service = Get-Service "NexusCncGateway" -ErrorAction SilentlyContinue
if ($service) {
    if ($service.Status -ne "Stopped") {
        Stop-Service $service.Name -Force
        $service.WaitForStatus("Stopped", [TimeSpan]::FromSeconds(15))
    }
    $service.Dispose()
    $service = $null
    $serviceRecord = Get-CimInstance Win32_Service -Filter "Name='NexusCncGateway'"
    Invoke-CimMethod -InputObject $serviceRecord -MethodName Delete | Out-Null
    for ($attempt = 0; $attempt -lt 50; $attempt++) {
        if (-not (Get-CimInstance Win32_Service -Filter "Name='NexusCncGateway'" -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 200
    }
    if (Get-CimInstance Win32_Service -Filter "Name='NexusCncGateway'" -ErrorAction SilentlyContinue) {
        throw "旧服务仍处于删除等待状态，请关闭占用服务管理器的窗口后重试"
    }
}

$installedFocasDirectory = Join-Path $InstallDirectory "focas"
if (Test-Path $installedFocasDirectory) { Remove-Item $installedFocasDirectory -Recurse -Force }
New-Item -ItemType Directory -Force -Path $InstallDirectory | Out-Null
& icacls.exe $InstallDirectory /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" /T /C | Out-Null
if ($LASTEXITCODE -ne 0) { throw "无法设置安装目录 ACL，icacls exit code: $LASTEXITCODE" }
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDirectory "logs"), $installedFocasDirectory | Out-Null
$installedExecutable = Join-Path $InstallDirectory "NexusFocasGateway.exe"
$installedConfig = Join-Path $InstallDirectory "gateway.json"
Copy-Item $sourceExecutable $installedExecutable -Force
foreach ($line in Get-Content (Join-Path $runtimeDirectory "DEPENDENCIES.sha256")) {
    if ($line.Trim() -match '^([A-Fa-f0-9]{64})\s+(.+)$') {
        $runtimeName = $Matches[2].TrimStart('*')
        if ([IO.Path]::GetFileName($runtimeName) -ne $runtimeName) { throw "运行库清单包含无效文件名" }
        Copy-Item (Join-Path $runtimeDirectory $runtimeName) $installedFocasDirectory -Force
    }
}
Copy-Item (Join-Path $runtimeDirectory "DEPENDENCIES.sha256") $installedFocasDirectory -Force
& $verifyScript -RuntimeDirectory $installedFocasDirectory
if ((Get-FileHash -Algorithm SHA256 -Path $installedExecutable).Hash.ToLowerInvariant() -ne $expectedExecutableHash) {
    throw "安装后的网关可执行文件 SHA-256 校验失败"
}

$config.FocasDllDirectory = "focas"
$config.LogDirectory = "logs"
$config | ConvertTo-Json -Depth 8 | Set-Content -Path $installedConfig -Encoding UTF8

$binaryPath = '"{0}" --config "{1}"' -f $installedExecutable, $installedConfig
New-Service -Name "NexusCncGateway" `
    -BinaryPathName $binaryPath `
    -DisplayName "Nexus FANUC FOCAS Gateway" `
    -Description "Authenticated FANUC FOCAS edge gateway" `
    -StartupType Automatic | Out-Null

& sc.exe failure NexusCncGateway reset= 86400 actions= restart/5000/restart/15000/restart/30000 | Out-Null
if ($LASTEXITCODE -ne 0) { throw "无法配置服务失败恢复，sc.exe exit code: $LASTEXITCODE" }
Start-Service "NexusCncGateway"
(Get-Service "NexusCncGateway").WaitForStatus("Running", [TimeSpan]::FromSeconds(15))
Start-Sleep -Milliseconds 500
$headers = @{ Authorization = "Bearer $($config.Token)" }
$readyUri = $config.ListenPrefix.TrimEnd('/') + "/health/ready"
$ready = Invoke-RestMethod -Method Get -Uri $readyUri -Headers $headers -TimeoutSec 5
if (-not $ready.ok) { throw "网关服务已启动，但就绪检查失败" }
Get-Service "NexusCncGateway"
