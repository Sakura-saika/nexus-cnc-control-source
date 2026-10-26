[CmdletBinding()]
param(
    [string]$RuntimeDirectory = ".\runtime\fanuc-x86"
)

$ErrorActionPreference = "Stop"
if (-not [IO.Path]::IsPathRooted($RuntimeDirectory)) { $RuntimeDirectory = Join-Path $PSScriptRoot $RuntimeDirectory }
$manifestPath = Join-Path $RuntimeDirectory "DEPENDENCIES.sha256"
if (-not (Test-Path $manifestPath)) { throw "缺少运行库哈希清单: $manifestPath" }

$verified = 0
$expectedNames = @()
foreach ($line in Get-Content $manifestPath) {
    $value = $line.Trim()
    if ($value.Length -eq 0 -or $value.StartsWith("#")) { continue }
    if ($value -notmatch '^([A-Fa-f0-9]{64})\s+(.+)$') { throw "无效的哈希清单行: $line" }
    $expected = $Matches[1].ToLowerInvariant()
    $name = $Matches[2].TrimStart('*')
    $expectedNames += $name
    $path = Join-Path $RuntimeDirectory $name
    if (-not (Test-Path $path)) { throw "缺少 FOCAS 运行库: $name" }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "FOCAS 运行库校验失败: $name" }

    $stream = [IO.File]::OpenRead($path)
    $reader = New-Object IO.BinaryReader($stream)
    try {
        $stream.Seek(0x3c, [IO.SeekOrigin]::Begin) | Out-Null
        $peOffset = $reader.ReadInt32()
        $stream.Seek($peOffset + 4, [IO.SeekOrigin]::Begin) | Out-Null
        $machine = $reader.ReadUInt16()
        if ($machine -ne 0x014c) { throw "运行库不是 Windows x86 文件: $name" }
    } finally {
        $reader.Dispose()
        $stream.Dispose()
    }
    $verified++
}

if ($verified -eq 0) { throw "运行库哈希清单为空" }
$actualNames = @(Get-ChildItem -Path $RuntimeDirectory -Filter "*.dll" -File | ForEach-Object { $_.Name })
$difference = @(Compare-Object -ReferenceObject $expectedNames -DifferenceObject $actualNames)
if ($difference.Count -ne 0) {
    $details = ($difference | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" }) -join "; "
    throw "运行库目录与哈希清单不一致: $details"
}
Write-Host "FOCAS x86 运行库校验通过，共 $verified 个文件。"
