param()
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$owner = $null
$folderDialog = $null
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $replyPrefix = 'ELDERECHO_FOLDER_RESULT:' + $request.responseToken + ':'
  Add-Type -AssemblyName System.Windows.Forms
  . (Join-Path $PSScriptRoot 'Browser-Owner.ps1')
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $description = switch ($request.kind) {
    'mods' { '选择 MOD 文件夹' }
    'profiles' { '选择 profiles 文件夹' }
    'export' { '选择导出目录' }
    'import' { '选择导入目录' }
    'game' { '选择游戏目录' }
    default { throw '文件夹请求参数无效' }
  }
  $expectedTitle = 'ElderEcho · ' + $description
  $browserOwner = [ElderEchoBrowserOwner]::Find($expectedTitle)
  # CommonDialog hooks and disables only this process's invisible proxy. The
  # browser owns the proxy, so its native dialog follows the browser window.
  $owner = [System.Windows.Forms.Form]::new()
  $owner.Text = 'ElderEcho 路径选择代理'
  $owner.ShowInTaskbar = $false
  $owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
  [ElderEchoBrowserOwner]::AttachProxy($owner.Handle, $browserOwner, $expectedTitle)
  $folderDialog = [System.Windows.Forms.FolderBrowserDialog]::new()
  $folderDialog.Description = $description
  $folderDialog.UseDescriptionForTitle = $true
  $folderDialog.ShowNewFolderButton = $request.kind -eq 'export'
  if ($request.initialPath -and (Test-Path -LiteralPath $request.initialPath -PathType Container)) { $folderDialog.SelectedPath = $request.initialPath }
  $answer = $folderDialog.ShowDialog($owner)
  $chosen = if ($answer -eq [System.Windows.Forms.DialogResult]::OK) { $folderDialog.SelectedPath } else { $null }
  [Console]::Out.WriteLine($replyPrefix + (@{path=$chosen} | ConvertTo-Json -Compress))
} catch {
  [Console]::Out.WriteLine($replyPrefix + (@{error=$_.Exception.Message} | ConvertTo-Json -Compress))
  exit 1
} finally {
  if ($null -ne $folderDialog) { $folderDialog.Dispose() }
  if ($null -ne $owner) { $owner.Close(); $owner.Dispose() }
}
