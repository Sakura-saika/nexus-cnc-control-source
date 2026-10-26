@echo off
setlocal

set "CSC=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo ERROR: 32-bit .NET Framework C# compiler was not found: %CSC%
  exit /b 1
)

if not exist "bin" mkdir "bin"
"%CSC%" /nologo /target:exe /platform:x86 /optimize+ /out:"bin\FocasReadOnlyProbe.exe" "Program.cs"
if errorlevel 1 exit /b %errorlevel%

echo Built bin\FocasReadOnlyProbe.exe
