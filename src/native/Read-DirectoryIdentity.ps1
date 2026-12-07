param([string]$CompileAssembly)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $definition = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class ElderEchoDirectoryId {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, byte[] info, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint length, uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool GetVolumeInformationByHandleW(SafeFileHandle handle, StringBuilder volumeName, uint volumeLength, out uint serial, out uint maxComponent, out uint flags, StringBuilder fileSystem, uint fsLength);
    public static string[] Read(string path) {
        using (var handle = CreateFileW(path, 0x80, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            var fs = new StringBuilder(64); uint serial, max, flags;
            if (!GetVolumeInformationByHandleW(handle, null, 0, out serial, out max, out flags, fs, 64)) throw new Win32Exception(Marshal.GetLastWin32Error());
            // This first adapter is validated on local NTFS only.
            if (fs.ToString() != "NTFS") throw new InvalidOperationException("暂只支持本地 NTFS 来源目录");
            var id = new byte[24];
            if (!GetFileInformationByHandleEx(handle, 18, id, 24)) throw new Win32Exception(Marshal.GetLastWin32Error());
            var caseInfo = new byte[4];
            if (!GetFileInformationByHandleEx(handle, 23, caseInfo, 4)) throw new Win32Exception(Marshal.GetLastWin32Error());
            if ((BitConverter.ToUInt32(caseInfo, 0) & 1) != 0) throw new InvalidOperationException("暂不支持区分大小写的 Windows 来源目录");
            var basic = new byte[40];
            if (!GetFileInformationByHandleEx(handle, 0, basic, 40)) throw new Win32Exception(Marshal.GetLastWin32Error());
            var actual = new StringBuilder(32768);
            uint n = GetFinalPathNameByHandleW(handle, actual, 32768, 0);
            if (n == 0 || n >= 32768) throw new Win32Exception(Marshal.GetLastWin32Error());
            string resolved = actual.ToString();
            if (resolved.StartsWith(@"\\?\UNC\")) throw new InvalidOperationException("暂不支持网络来源目录");
            if (resolved.StartsWith(@"\\?\")) resolved = resolved.Substring(4);
            return new string[] { resolved, BitConverter.ToUInt64(id, 0).ToString("x16"), BitConverter.ToString(id, 8, 16).Replace("-", "").ToLowerInvariant(), BitConverter.ToInt64(basic, 0).ToString(), fs.ToString() };
        }
    }
}
'@
    if ($CompileAssembly) {
        Add-Type -TypeDefinition $definition -OutputAssembly $CompileAssembly -ErrorAction Stop
        return
    }
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $assembly = Join-Path $PSScriptRoot 'ElderEcho.DirectoryIdentity.dll'
    if (Test-Path -LiteralPath $assembly) { Add-Type -Path $assembly -ErrorAction Stop }
    else { Add-Type -TypeDefinition $definition -ErrorAction Stop }
    $rows = @(foreach ($sourcePath in $request.paths) {
        $id = [ElderEchoDirectoryId]::Read([string]$sourcePath)
        [ordered]@{ path = $id[0]; volumeSerial = $id[1]; fileId = $id[2]; creationTime = $id[3]; fileSystem = $id[4] }
    })
    [ordered]@{ ok = $true; directories = $rows } | ConvertTo-Json -Depth 6 -Compress
} catch {
    [ordered]@{ ok = $false; message = $_.Exception.Message } | ConvertTo-Json -Compress
    exit 1
}
