@echo off
setlocal
pushd "%~dp0"

set "CSC=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo ERROR: 32-bit .NET Framework C# compiler was not found: %CSC%
  goto :failed
)

if not exist "bin" mkdir "bin"
"%CSC%" /nologo /target:exe /platform:x86 /optimize+ /out:"bin\NexusFocasGateway.exe" /reference:System.ServiceProcess.dll /reference:System.Web.Extensions.dll Program.cs GatewayConfig.cs ProgramTextCodec.cs FocasClient.cs GatewayServer.cs GatewayLog.cs
if errorlevel 1 goto :failed

if not exist "release\windows-x86" mkdir "release\windows-x86"
copy /y "bin\NexusFocasGateway.exe" "release\windows-x86\NexusFocasGateway.exe" >nul
if errorlevel 1 goto :failed
powershell -NoProfile -Command "$hash=(Get-FileHash -Algorithm SHA256 'release\windows-x86\NexusFocasGateway.exe').Hash.ToLowerInvariant(); Set-Content -NoNewline -Encoding ASCII 'release\windows-x86\NexusFocasGateway.exe.sha256' ($hash + '  NexusFocasGateway.exe')"
if errorlevel 1 goto :failed

echo Built bin\NexusFocasGateway.exe
echo Updated release\windows-x86\NexusFocasGateway.exe
popd
exit /b 0

:failed
echo ERROR: Gateway build failed.
popd
exit /b 1
