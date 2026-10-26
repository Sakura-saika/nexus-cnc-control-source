@echo off
setlocal
pushd "%~dp0"

set "CSC=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo ERROR: 32-bit .NET Framework C# compiler was not found: %CSC%
  goto :failed
)

if not exist "bin" mkdir "bin"
"%CSC%" /nologo /target:exe /platform:x86 /optimize+ /reference:System.Web.Extensions.dll /out:"bin\FocasCapabilityProbe.exe" "Program.cs"
if errorlevel 1 goto :failed

echo Built bin\FocasCapabilityProbe.exe
popd
exit /b 0

:failed
echo ERROR: Capability probe build failed.
popd
exit /b 1
