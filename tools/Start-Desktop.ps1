param([string]$DataDir, [int]$Port = 8002)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$program = Join-Path $taskRoot 'publish/ElderEcho-desktop-win-x64/ElderEcho.exe'
if (-not (Test-Path -LiteralPath $program)) { throw 'Run npm run desktop:build first.' }
$startInfo = [Diagnostics.ProcessStartInfo]::new($program)
$startInfo.UseShellExecute = $false
$startInfo.ArgumentList.Add('--port')
$startInfo.ArgumentList.Add([string]$Port)
if ($DataDir) { $startInfo.ArgumentList.Add('--data-dir'); $startInfo.ArgumentList.Add($DataDir) }
$process = [Diagnostics.Process]::Start($startInfo)
$process.Dispose()
