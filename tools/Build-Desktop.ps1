param([string]$NodePath, [string]$OutputPath)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
if (-not $NodePath) { $NodePath = Join-Path $taskRoot '.runtime/runtimes/node-v22.13.0-win-x64/node.exe' }
if (-not $OutputPath) { $OutputPath = Join-Path $taskRoot 'publish/ElderEcho-desktop-win-x64' }
$NodePath = (Resolve-Path -LiteralPath $NodePath).Path
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
$sdkPath = Join-Path $taskRoot '.runtime/dotnet-sdk/dotnet.exe'
if (-not (Test-Path -LiteralPath $sdkPath)) { $sdkPath = (Get-Command dotnet -ErrorAction Stop).Source }
$nodeVersion = & $NodePath --version
if ($LASTEXITCODE -ne 0) { throw 'Node.js runtime is unavailable.' }
$sdkVersions = & $sdkPath --list-sdks
if (-not ($sdkVersions -match '^8\.0\.')) { throw '.NET 8 SDK is required; install it locally or on PATH.' }
$env:DOTNET_CLI_HOME = Join-Path $taskRoot '.runtime/dotnet-home'
$env:NUGET_PACKAGES = Join-Path $taskRoot '.runtime/nuget-packages'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
& $sdkPath publish (Join-Path $taskRoot 'desktop/ElderEcho.csproj') -c Release --self-contained false -o $OutputPath --nologo
if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }
$appPath = Join-Path $OutputPath 'app'
$runtimePath = Join-Path $OutputPath 'runtime'
New-Item -ItemType Directory -Path $appPath, $runtimePath -Force | Out-Null
foreach ($folder in @('src', 'web')) { Copy-Item -LiteralPath (Join-Path $taskRoot $folder) -Destination $appPath -Recurse -Force }
# Compile the unchanged directory identity reader once for the distributed app.
$identityAssembly = Join-Path $appPath 'src/native/ElderEcho.DirectoryIdentity.dll'
if (Test-Path -LiteralPath $identityAssembly) { Remove-Item -LiteralPath $identityAssembly -Force }
& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $taskRoot 'src/native/Read-DirectoryIdentity.ps1') -CompileAssembly $identityAssembly
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $identityAssembly)) { throw 'Directory identity reader compilation failed.' }
Copy-Item -LiteralPath $NodePath -Destination (Join-Path $runtimePath 'node.exe') -Force
Copy-Item -LiteralPath (Join-Path $taskRoot 'package.json') -Destination $appPath -Force
$nodeLicense = Join-Path (Split-Path -Parent $NodePath) 'LICENSE'
if (-not (Test-Path -LiteralPath $nodeLicense)) { throw 'The bundled Node.js LICENSE must accompany node.exe.' }
Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $runtimePath 'Node-LICENSE.txt') -Force
$webViewPackage = Join-Path $env:NUGET_PACKAGES 'microsoft.web.webview2/1.0.4314.35'
foreach ($notice in @('LICENSE.txt', 'NOTICE.txt')) { Copy-Item -LiteralPath (Join-Path $webViewPackage $notice) -Destination (Join-Path $OutputPath ('WebView2-' + $notice)) -Force }
Copy-Item -LiteralPath (Join-Path $taskRoot 'desktop/README.txt') -Destination $OutputPath -Force
[ordered]@{ application = 'ElderEcho'; mode = 'WebView2 desktop'; node = $nodeVersion; builtAt = [DateTimeOffset]::Now.ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputPath 'build-info.json') -Encoding utf8
Write-Output (Join-Path $OutputPath 'ElderEcho.exe')
