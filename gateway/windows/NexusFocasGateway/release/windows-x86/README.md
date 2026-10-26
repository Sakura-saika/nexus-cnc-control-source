# Windows x86 gateway build output

Public source distributions do **not** include a precompiled executable or its
checksum. Build the current C# source on Windows with .NET Framework 4.8:

```bat
cd C:\NexusCnc\gateway\windows\NexusFocasGateway
build.cmd
```

The script uses the 32-bit .NET Framework C# compiler and creates:

- `bin\NexusFocasGateway.exe`
- `release\windows-x86\NexusFocasGateway.exe`
- `release\windows-x86\NexusFocasGateway.exe.sha256`

`install-service.ps1` uses the release executable and verifies its checksum.
Provide the licensed x86 runtime separately as described in
[`../../runtime/fanuc-x86/README.md`](../../runtime/fanuc-x86/README.md).
Build and validate on the target Windows system; this public source release
is not a claim that an updated executable has passed physical CNC testing.
