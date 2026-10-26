# FANUC FOCAS2 x86 runtime

Public source distributions do **not** include FANUC or Microsoft runtime DLLs.
Obtain compatible, licensed x86 FOCAS runtime files from FANUC or your machine
OEM, and obtain the required Visual C++ runtime under its applicable terms.
Place the licensed runtime files in this directory before gateway installation.
Do not commit these binaries or include them in a public ZIP.

The gateway uses `Fwlib32.dll`. A reference runtime also used these dependencies:

- `fwlib30i.dll`
- `fwlibe1.dll`
- `fwlibNCG.dll`
- `msvcp90.dll`
- `msvcr90.dll`

The required versions and dependency set depend on the licensed FANUC package
and controller. This source repository does not include a site-specific `DEPENDENCIES.sha256` manifest. After obtaining a trusted, compatible runtime, generate a manifest for
all DLLs you actually deploy. From the gateway directory in PowerShell:

```powershell
$runtimePath = '.\runtime\fanuc-x86'
$runtimeFiles = @(Get-ChildItem $runtimePath -Filter '*.dll' -File | Sort-Object Name)
if ($runtimeFiles.Count -eq 0) { throw 'Supply the licensed runtime DLLs first.' }
$runtimeFiles | ForEach-Object {
    $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($_.Name)"
} | Set-Content (Join-Path $runtimePath 'DEPENDENCIES.sha256') -Encoding ASCII
.\verify-runtime.ps1
```

`verify-runtime.ps1` checks SHA-256, x86 PE architecture, and agreement between
the directory and manifest. Hashes check file integrity; they do not establish
licensing, trusted provenance, or CNC compatibility. Revalidate the gateway on
the intended Windows machine and controller before enabling any writes.
