$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($request.kind -eq 'directory') {
        [System.IO.Directory]::Move([string]$request.source, [string]$request.destination)
    } elseif ($request.kind -eq 'file') {
        [System.IO.File]::Move([string]$request.source, [string]$request.destination)
    } else {
        throw 'Unknown export publish kind'
    }
    @{ ok = $true } | ConvertTo-Json -Compress
} catch {
    @{ ok = $false; message = $_.Exception.Message } | ConvertTo-Json -Compress
    exit 1
}
