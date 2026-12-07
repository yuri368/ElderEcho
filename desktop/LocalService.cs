using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;

namespace ElderEcho.Desktop;

internal sealed class LocalService(HostOptions options, HostLog log) : IDisposable
{
    // Windows can take just over two seconds to report ConnectionRefused on loopback.
    private readonly HttpClient client = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(8) };
    private Process? child;
    private bool stopRequested;
    public bool OwnsService => child is not null;
    public bool IsStopping => stopRequested;

    public async Task StartOrReuseAsync(CancellationToken cancellationToken)
    {
        var existing = await ProbeAsync(cancellationToken);
        if (existing is not null)
        {
            RequireIdentity(existing.Value);
            log.Write("Reusing local service with matching data directory.");
            return;
        }
        cancellationToken.ThrowIfCancellationRequested();
        var script = Path.Combine(options.AppRoot, "src", "server.mjs");
        if (!File.Exists(options.NodePath)) throw new FileNotFoundException("未找到随附的 Node.js，请重新解压完整桌面包。", options.NodePath);
        if (!File.Exists(script)) throw new FileNotFoundException("未找到应用后端，请重新解压完整桌面包。", script);
        var info = new ProcessStartInfo(options.NodePath)
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = options.AppRoot,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (var argument in new[] { script, "--port", options.Port.ToString(), "--data-dir", options.DataDir, "--desktop-host", "1" }) info.ArgumentList.Add(argument);
        child = new Process { StartInfo = info, EnableRaisingEvents = true };
        child.OutputDataReceived += (_, args) => { if (args.Data is not null) log.Write("node: " + args.Data); };
        child.ErrorDataReceived += (_, args) => { if (args.Data is not null) log.Write("node error: " + args.Data); };
        child.Start();
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();
        log.Write($"Started owned service, PID {child.Id}.");
        var deadline = DateTime.UtcNow.AddSeconds(40);
        while (DateTime.UtcNow < deadline)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (child.HasExited) throw new InvalidOperationException("本地后台服务未能启动。详情请查看日志。");
            var status = await ProbeAsync(cancellationToken);
            if (status is not null) { RequireIdentity(status.Value); return; }
            await Task.Delay(180, cancellationToken);
        }
        throw new TimeoutException("本地后台服务启动超时。请查看日志后重试。");
    }

    public async Task<JsonElement?> ProbeAsync(CancellationToken cancellationToken)
    {
        try
        {
            using var response = await client.GetAsync(new Uri(options.Origin, "/api/status"), cancellationToken);
            if (response.StatusCode != HttpStatusCode.OK) throw Occupied();
            using var body = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);
            return body.RootElement.Clone();
        }
        catch (HttpRequestException error) when (error.InnerException is SocketException { SocketErrorCode: SocketError.ConnectionRefused }) { return null; }
        catch (JsonException) { throw Occupied(); }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested) { throw Occupied(); }
        catch (HttpRequestException) { throw Occupied(); }
    }

    private InvalidOperationException Occupied() => new($"端口 {options.Port} 已被其他服务占用或未能响应。请关闭相关服务，或使用 --port 指定其他端口。现有进程未被修改。");

    private void RequireIdentity(JsonElement status)
    {
        if (status.ValueKind != JsonValueKind.Object ||
            !status.TryGetProperty("app", out var app) || app.ValueKind != JsonValueKind.String || app.GetString() != "ElderEcho" ||
            !status.TryGetProperty("dataDir", out var dataDir) || dataDir.ValueKind != JsonValueKind.String ||
            !HostOptions.SameDirectory(dataDir.GetString() ?? "", options.DataDir)) throw Occupied();
    }

    public async Task<bool> IsBusyAsync(CancellationToken cancellationToken)
    {
        var status = await ProbeAsync(cancellationToken);
        if (status is null) return false;
        RequireIdentity(status.Value);
        return status.Value.TryGetProperty("busy", out var busy) && busy.ValueKind == JsonValueKind.True;
    }

    public async Task<bool> StopOwnedAsync()
    {
        if (child is null || child.HasExited) return true;
        if (!stopRequested)
        {
            stopRequested = true;
            log.Write("Requesting graceful shutdown of owned service via stdin EOF.");
            child.StandardInput.Close();
        }
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        try { await child.WaitForExitAsync(timeout.Token); log.Write("Owned service exited."); return true; }
        catch (OperationCanceledException) { log.Write("Owned service still finishing shutdown; no forced termination."); return false; }
    }

    public void Dispose()
    {
        if (child is not null)
        {
            try { if (!child.HasExited && !stopRequested) child.StandardInput.Close(); }
            catch (InvalidOperationException) { }
            catch (IOException) { }
            child.Dispose();
        }
        client.Dispose();
    }
}
