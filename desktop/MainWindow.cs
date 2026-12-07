using System.Text.Json;
using System.Drawing.Drawing2D;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ElderEcho.Desktop;

internal sealed class MainWindow : Form
{
    private readonly HostOptions options;
    private readonly HostLog log;
    private readonly LocalService service;
    private readonly bool ownsLifecycle;
    private readonly WindowStateStore windowState;
    private MainWindow? transferWindow;
    private Task<bool>? closeAttempt;
    private WindowSizeMemory? windowSize;
    private readonly WebView2 web = new() { Dock = DockStyle.Fill, Visible = false };
    private readonly Label loading = new() { Dock = DockStyle.Fill, Text = "正在启动 ElderEcho…", TextAlign = ContentAlignment.MiddleCenter };
    private readonly CancellationTokenSource lifetime = new();
    private Task initialization = Task.CompletedTask;
    private bool busy;
    private bool picking;
    private bool closing;
    private bool allowClose;
    private bool ready;
    private bool resourcesDisposed;
    private bool updatingFrame;
    private bool frameRefreshQueued;

    public MainWindow(HostOptions options, HostLog log) : this(options, log, null) { }

    private MainWindow(HostOptions options, HostLog log, LocalService? sharedService)
    {
        this.options = options;
        this.log = log;
        ownsLifecycle = sharedService is null;
        service = sharedService ?? new(options, log);
        windowState = new(options.DataDir, ownsLifecycle ? "window-state.json" : "transfer-window-state.json");
        Text = ownsLifecycle ? "ElderEcho" : "个人 MOD 迁移 · ElderEcho";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = Color.FromArgb(0xe5, 0xef, 0xff);
        SetStyle(ControlStyles.ResizeRedraw, true);
        web.DefaultBackgroundColor = Color.FromArgb(0xf5, 0xf8, 0xff);
        web.SizeChanged += (_, _) => UpdateWindowFrame();
        Controls.Add(web);
        Controls.Add(loading);
        Shown += (_, _) => initialization = InitializeAsync();
        FormClosing += OnClosing;
    }

    protected override void OnHandleCreated(EventArgs args)
    {
        base.OnHandleCreated(args);
        WindowChrome.ApplyFrameAppearance(Handle);
        UpdateWindowFrame();
    }

    protected override void OnLoad(EventArgs args)
    {
        base.OnLoad(args);
        // At this point the handle has its monitor's DPI and WinForms has applied scaling.
        var work = Screen.FromHandle(Handle).WorkingArea;
        WindowPlacement? saved = null;
        try { saved = windowState.Load(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { log.Write("Window size could not be read; using defaults: " + error.Message); }
        var layout = WindowPlacementRules.Resolve(saved, DeviceDpi, work.Size, ownsLifecycle ? 640 : 480);
        MinimumSize = layout.MinimumSize;
        // NCCALCSIZE makes the whole normal window its client area. ClientSize's
        // standard caption adjustment would otherwise add an invisible second frame.
        Size = layout.Size;
        Location = new Point(work.Left + (work.Width - Width) / 2, work.Top + (work.Height - Height) / 2);
        windowSize = new(new(Width * 96d / DeviceDpi, Height * 96d / DeviceDpi, saved?.Maximized ?? false));
        if (saved?.Maximized == true) WindowState = FormWindowState.Maximized;
        log.Write($"Initial window DPI={DeviceDpi}, normal={layout.Size.Width}x{layout.Size.Height}, maximized={saved?.Maximized ?? false}, work={work.Width}x{work.Height}, saved={saved is not null}.");
    }

    protected override void WndProc(ref Message message)
    {
        // A custom window region can make USER32 repaint a classic gray frame on
        // activation. Only our client-area outline should paint the window edge.
        if (message.Msg == WindowChrome.WmNcPaint && WindowState != FormWindowState.Minimized)
        {
            message.Result = IntPtr.Zero;
            return;
        }
        if (message.Msg == WindowChrome.WmNcActivate && WindowState != FormWindowState.Minimized)
        {
            // Preserve activation processing, with the documented no-repaint flag.
            message.LParam = (IntPtr)(-1);
            base.WndProc(ref message);
            Invalidate();
            return;
        }
        // Keep the system's resizable window style, but let HTML occupy the entire window.
        if (message.Msg == WindowChrome.WmNcCalcSize)
        {
            if (WindowChrome.IsMaximized(message.HWnd))
                WindowChrome.ConstrainMaximizedClient(message.LParam);
            message.Result = IntPtr.Zero;
            return;
        }
        if (message.Msg == WindowChrome.WmNcHitTest && !closing && !picking &&
            !WindowChrome.IsMaximized(message.HWnd))
        {
            var packed = message.LParam.ToInt64();
            var cursor = PointToClient(new Point(unchecked((short)packed), unchecked((short)(packed >> 16))));
            if (WindowChrome.ResizeBorderHitTest(cursor, ClientSize, Padding.Left,
                (int)Math.Round(WindowChrome.LogicalCornerRadius * DeviceDpi / 96d)) is { } hitTest)
            {
                message.Result = (IntPtr)hitTest;
                return;
            }
        }
        base.WndProc(ref message);
        if (message.Msg == WindowChrome.WmGetMinMaxInfo)
        {
            var screen = Screen.FromHandle(Handle);
            WindowChrome.SetMaximizedWorkArea(message.LParam, screen.Bounds, screen.WorkingArea);
        }
    }

    protected override void OnSizeChanged(EventArgs args)
    {
        base.OnSizeChanged(args);
        // Remember state immediately; a maximize then minimize can precede the queued layout refresh.
        windowSize?.ObserveState(WindowState);
        UpdateWindowFrame();
        QueueFrameRefresh();
    }

    protected override void OnDpiChanged(DpiChangedEventArgs args)
    {
        base.OnDpiChanged(args);
        if (windowSize is not null)
        {
            var work = Screen.FromHandle(Handle).WorkingArea;
            var layout = WindowPlacementRules.Resolve(new(Width * 96d / DeviceDpi, Height * 96d / DeviceDpi, false), DeviceDpi, work.Size, ownsLifecycle ? 640 : 480);
            MinimumSize = layout.MinimumSize;
            if (WindowState == FormWindowState.Normal)
            {
                Size = layout.Size;
                Location = new Point(Math.Clamp(Left, work.Left, work.Right - Width), Math.Clamp(Top, work.Top, work.Bottom - Height));
            }
        }
        UpdateWindowFrame();
        QueueFrameRefresh();
    }

    private void QueueFrameRefresh()
    {
        if (!IsHandleCreated || IsDisposed || closing || updatingFrame || frameRefreshQueued) return;
        frameRefreshQueued = true;
        // Restoring a Form can finish native positioning and Dock layout after SizeChanged.
        BeginInvoke((Action)(() =>
        {
            frameRefreshQueued = false;
            if (IsDisposed || closing) return;
            UpdateWindowFrame();
            windowSize?.Capture(WindowState, Size, DeviceDpi);
            SendWindowState();
        }));
    }

    private void UpdateWindowFrame()
    {
        if (!IsHandleCreated || IsDisposed || updatingFrame || WindowState == FormWindowState.Minimized ||
            ClientSize.Width <= 0 || ClientSize.Height <= 0) return;
        updatingFrame = true;
        try
        {
            // WinForms updates WindowState before raising SizeChanged; IsZoomed can
            // still describe the preceding state while restoring from maximized.
            var maximized = WindowState == FormWindowState.Maximized;
            var scale = DeviceDpi / 96f;
            // Keep the native sizing strip, inside the only visible outline.
            var width = maximized ? 0 : Math.Max(1, (int)Math.Round(3 * scale));
            if (Padding != new Padding(width)) Padding = new Padding(width);
            PerformLayout();
            if (maximized)
            {
                Region = null;
                web.Region = null;
            }
            else
            {
                var radius = WindowChrome.LogicalCornerRadius * scale;
                using var outline = WindowChrome.RoundedPath(new RectangleF(PointF.Empty, ClientSize), radius);
                Region = new Region(outline);
                // A windowed WebView2 can cover parent painting; clip its own HWND too.
                if (web.ClientSize.Width > 0 && web.ClientSize.Height > 0)
                {
                    using var inner = WindowChrome.RoundedPath(new RectangleF(PointF.Empty, web.ClientSize), radius - width);
                    web.Region = new Region(inner);
                }
            }
            Invalidate();
        }
        finally { updatingFrame = false; }
    }

    protected override void OnPaintBackground(PaintEventArgs args)
    {
        if (ClientSize.Width <= 0 || ClientSize.Height <= 0) return;
        using var surface = new LinearGradientBrush(ClientRectangle,
            Color.FromArgb(0xf3, 0xf7, 0xfd), Color.FromArgb(0xe9, 0xf1, 0xfd), 90f);
        args.Graphics.FillRectangle(surface, ClientRectangle);
    }

    protected override void OnPaint(PaintEventArgs args)
    {
        base.OnPaint(args);
        if (!IsHandleCreated || WindowState == FormWindowState.Maximized || ClientSize.Width <= 1 || ClientSize.Height <= 1) return;
        var stroke = DeviceDpi / 96f;
        var bounds = new RectangleF(stroke / 2, stroke / 2, ClientSize.Width - stroke, ClientSize.Height - stroke);
        using var outline = WindowChrome.RoundedPath(bounds, WindowChrome.LogicalCornerRadius * stroke - stroke / 2);
        using var pen = new Pen(Color.FromArgb(0xb9, 0xcf, 0xf8), stroke);
        args.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        args.Graphics.DrawPath(pen, outline);
    }

    private async Task InitializeAsync()
    {
        var cancellationToken = lifetime.Token;
        try
        {
            Directory.CreateDirectory(options.DataDir);
            if (ownsLifecycle) await service.StartOrReuseAsync(cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: Path.Combine(options.DataDir, "WebView2"));
            if (IsDisposed || closing || cancellationToken.IsCancellationRequested) return;
            await web.EnsureCoreWebView2Async(environment);
            if (IsDisposed || closing || cancellationToken.IsCancellationRequested) return;
            var core = web.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsBuiltInErrorPageEnabled = false;
            core.Settings.IsNonClientRegionSupportEnabled = true;
            core.NavigationStarting += (_, args) => { if (!options.AllowsNavigation(args.Uri)) { args.Cancel = true; log.Write("Blocked navigation: " + args.Uri); } };
            core.FrameNavigationStarting += (_, args) => { if (!options.AllowsNavigation(args.Uri)) args.Cancel = true; };
            core.NewWindowRequested += (_, args) => { args.Handled = true; log.Write("Blocked new window: " + args.Uri); };
            core.DownloadStarting += (_, args) => { args.Cancel = true; log.Write("Blocked download."); };
            core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            core.WebMessageReceived += OnMessage;
            core.DocumentTitleChanged += (_, _) => { if (!IsDisposed && !closing) Text = string.IsNullOrWhiteSpace(core.DocumentTitle) ? "ElderEcho" : core.DocumentTitle; };
            core.ProcessFailed += (_, args) => { if (IsDisposed || closing) return; log.Write("WebView2 process failed: " + args.ProcessFailedKind); ShowProblem("页面进程已停止，请关闭窗口后重新打开。"); };
            core.NavigationCompleted += (_, args) =>
            {
                if (IsDisposed || closing || cancellationToken.IsCancellationRequested) return;
                if (args.IsSuccess) { loading.Visible = false; web.Visible = true; QueueFrameRefresh(); }
                else if (!lifetime.IsCancellationRequested) { log.Write("Navigation failed: " + args.WebErrorStatus); ShowProblem("本地页面加载失败，请关闭窗口后重试。"); }
            };
            var bridge = Path.Combine(options.AppRoot, "web", "desktop-bridge.js");
            if (!File.Exists(bridge)) throw new FileNotFoundException("桌面桥接文件缺失，请重新解压完整桌面包。", bridge);
            var bridgeScript = await File.ReadAllTextAsync(bridge, cancellationToken);
            if (IsDisposed || closing || cancellationToken.IsCancellationRequested) return;
            await core.AddScriptToExecuteOnDocumentCreatedAsync(bridgeScript);
            if (IsDisposed || closing || cancellationToken.IsCancellationRequested) return;
            ready = true;
            core.Navigate(ownsLifecycle ? options.Origin.ToString() : new Uri(options.Origin, "/transfer").ToString());
            log.Write("WebView2 initialized.");
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { }
        catch (Exception error)
        {
            log.Write(error.ToString());
            if (!IsDisposed && !closing && !cancellationToken.IsCancellationRequested)
            {
                ShowProblem("桌面窗口未能启动：" + error.Message);
                // Let initialization finish before the common close path awaits it.
                BeginInvoke((Action)Close);
            }
        }
    }

    private void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (IsDisposed || !options.AllowsNavigation(args.Source)) return;
        try
        {
            if (args.WebMessageAsJson.Length > 40000) return;
            using var json = JsonDocument.Parse(args.WebMessageAsJson);
            var value = json.RootElement;
            if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("type", out var type)) return;
            if (type.GetString() == "busy")
            {
                if (value.TryGetProperty("value", out var state) && state.ValueKind is JsonValueKind.True or JsonValueKind.False) busy = state.GetBoolean();
                return;
            }
            if (closing) return;
            if (type.GetString() == "open-transfer")
            {
                if (ownsLifecycle) OpenTransferWindow();
                return;
            }
            if (type.GetString() == "focus-workbench")
            {
                if (!ownsLifecycle && Owner is MainWindow owner && !owner.closing && !owner.IsDisposed)
                {
                    // An owned window stays above its owner even after owner.Activate().
                    // Minimize this window so the workbench is visible and can reopen it.
                    WindowState = FormWindowState.Minimized;
                    if (owner.WindowState == FormWindowState.Minimized)
                        owner.WindowState = owner.windowSize?.Current.Maximized == true ? FormWindowState.Maximized : FormWindowState.Normal;
                    owner.Activate();
                }
                return;
            }
            if (type.GetString() == "window-ready") { SendWindowState(); return; }
            if (type.GetString() == "window-command")
            {
                if (TryText(value, "action", 24, out var action) && WindowChrome.IsWindowAction(action))
                    BeginInvoke((Action)(() => RunWindowAction(action)));
                return;
            }
            if (type.GetString() != "pick-folder" || !TryText(value, "id", 128, out var id) || string.IsNullOrWhiteSpace(id)) return;
            if (!TryText(value, "kind", 16, out var kind) || kind is not ("mods" or "profiles" or "export" or "import" or "game") ||
                !TryText(value, "initialPath", 32767, out var initialPath))
            { Reply(id, null, "文件夹请求参数无效。"); return; }
            if (picking) { Reply(id, null, "已有文件夹选择窗口正在打开。"); return; }
            picking = true;
            try
            {
                using var dialog = new FolderBrowserDialog
                {
                    Description = kind switch
                    {
                        "mods" => "选择 MOD 文件夹",
                        "profiles" => "选择 profiles 文件夹",
                        "export" => "选择迁移导出目录",
                        "game" => "选择游戏目录",
                        _ => "选择迁移导入目录"
                    },
                    UseDescriptionForTitle = true, ShowNewFolderButton = kind == "export",
                    SelectedPath = Directory.Exists(initialPath) ? initialPath : ""
                };
                var result = dialog.ShowDialog(this);
                Reply(id, result == DialogResult.OK ? dialog.SelectedPath : null);
            }
            catch (Exception error) { log.Write(error.ToString()); Reply(id, null, "文件夹选择窗口未能打开。日志：" + log.FilePath); }
            finally { picking = false; }
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException) { log.Write("Invalid page message: " + error.Message); }
    }

    private static bool TryText(JsonElement value, string key, int maximum, out string result)
    {
        result = "";
        if (!value.TryGetProperty(key, out var property) || property.ValueKind != JsonValueKind.String) return false;
        result = property.GetString() ?? "";
        return result.Length <= maximum && !result.Contains('\0');
    }

    private void OpenTransferWindow()
    {
        if (!ownsLifecycle || closing || IsDisposed || picking || !ready || service.IsStopping) return;
        if (transferWindow is { IsDisposed: false } existing)
        {
            if (existing.closing) return;
            if (existing.WindowState == FormWindowState.Minimized)
                existing.WindowState = existing.windowSize?.Current.Maximized == true ? FormWindowState.Maximized : FormWindowState.Normal;
            existing.Activate();
            return;
        }
        MainWindow? created = null;
        try
        {
            created = new MainWindow(options, log, service);
            transferWindow = created;
            created.FormClosed += (_, _) => { if (ReferenceEquals(transferWindow, created)) transferWindow = null; };
            created.Show(this);
        }
        catch (Exception error)
        {
            if (ReferenceEquals(transferWindow, created)) transferWindow = null;
            created?.Dispose();
            log.Write(error.ToString());
            ShowProblem("迁移窗口未能打开：" + error.Message);
        }
    }

    private void Reply(string id, string? path, string? error = null)
    {
        if (closing || IsDisposed || web.IsDisposed || !ready || !options.AllowsNavigation(web.Source?.ToString())) return;
        web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "folder-result", id, path, error }));
    }

    private void RunWindowAction(string action)
    {
        if (IsDisposed || closing || picking) return;
        switch (action)
        {
            case "minimize": WindowState = FormWindowState.Minimized; break;
            case "toggle-maximize":
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                QueueFrameRefresh();
                break;
            case "close": Close(); break; // Always use the service/busy checks in OnClosing.
        }
    }

    private void SendWindowState()
    {
        if (closing || IsDisposed || web.IsDisposed || !ready || !options.AllowsNavigation(web.Source?.ToString())) return;
        log.Write($"Window state={WindowState}, DPI={DeviceDpi}, bounds={Bounds}, client={ClientSize}, work={Screen.FromHandle(Handle).WorkingArea}, frameInset={Padding.Left}, rounded={Region is not null}, webRounded={web.Region is not null}, display={DisplayRectangle}, web={web.Bounds}.");
        web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "window-state", maximized = WindowState == FormWindowState.Maximized }));
    }

    private async void OnClosing(object? sender, FormClosingEventArgs args)
    {
        if (allowClose) return;
        args.Cancel = true;
        await RequestCloseAsync();
    }

    private Task<bool> RequestCloseAsync()
    {
        if (IsDisposed) return Task.FromResult(true);
        if (closeAttempt is { IsCompleted: false }) return closeAttempt;
        closeAttempt = CloseWindowAsync();
        return closeAttempt;
    }

    private async Task<bool> CloseWindowAsync()
    {
        if (busy || picking) { ShowProblem(picking ? "请先关闭文件夹选择窗口。" : "正在完成操作，请等待完成后再关闭。"); return false; }
        closing = true;
        web.Enabled = false;
        try
        {
            if (ready && !service.IsStopping && await service.IsBusyAsync(lifetime.Token)) { ShowProblem("后台正在完成操作，请等待完成后再关闭。"); return false; }
            if (IsDisposed) return true;
            // A new page operation can report busy while the status request is in flight.
            if (busy) { ShowProblem("正在完成操作，请等待完成后再关闭。"); return false; }
            if (transferWindow is { IsDisposed: false } child && !await child.RequestCloseAsync()) return false;
            if (IsDisposed) return true;
            if (busy) { ShowProblem("正在完成操作，请等待完成后再关闭。"); return false; }
            lifetime.Cancel();
            await initialization;
            if (IsDisposed) return true;
            loading.Text = ownsLifecycle ? "正在关闭后台服务…" : "正在关闭迁移窗口…";
            loading.Visible = true;
            if (ownsLifecycle && !await service.StopOwnedAsync())
            {
                ShowProblem("后台仍在完成关闭，请稍后再次关闭窗口。没有强制终止服务。");
                return false;
            }
            if (IsDisposed) return true;
            if (windowSize is not null)
            {
                windowSize.Capture(WindowState, Size, DeviceDpi);
                try
                {
                    windowState.Save(windowSize.Current);
                    log.Write($"Saved normal window size={windowSize.Current.Width}x{windowSize.Current.Height}, maximized={windowSize.Current.Maximized}.");
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                { log.Write("Window size could not be saved: " + error.Message); }
            }
            allowClose = true;
            Close();
            return IsDisposed;
        }
        catch (Exception error) { log.Write(error.ToString()); ShowProblem("暂时无法确认后台状态，请稍后重试。" + Environment.NewLine + error.Message); return false; }
        finally
        {
            if (!IsDisposed)
            {
                closing = false;
                web.Enabled = !service.IsStopping;
                loading.Visible = !ready || service.IsStopping;
            }
        }
    }

    private void ShowProblem(string message)
    {
        if (!IsDisposed) MessageBox.Show(this, message + "\n\n日志：" + log.FilePath, "ElderEcho", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !resourcesDisposed)
        {
            resourcesDisposed = true;
            lifetime.Cancel();
            if (ownsLifecycle) service.Dispose();
            lifetime.Dispose();
        }
        base.Dispose(disposing);
    }
}
