using System.Runtime.InteropServices;
using System.Text.Json;

namespace ElderEcho.Desktop;

internal static class Program
{
    [DllImport("kernel32.dll")] private static extern bool AttachConsole(uint processId);

    [STAThread]
    private static int Main(string[] args)
    {
        HostOptions options;
        try { options = HostOptions.Parse(args); }
        catch (Exception error)
        {
            WriteOutput(JsonSerializer.Serialize(new { ok = false, error = error.Message }));
            if (!args.Contains("--self-test") && !args.Contains("--help")) MessageBox.Show(error.Message, "ElderEcho", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
        if (options.Help)
        {
            WriteOutput("ElderEcho desktop\n--app-root <app directory> --node-path <node.exe> --data-dir <directory> --port <1..65535>\n--help: show options\n--self-test: validate options and navigation policy without starting a window or service\nDefaults: port 8002, data beside ElderEcho.exe; explicit --data-dir disables legacy settings continuation");
            return 0;
        }
        if (options.SelfTest) return SelfTest(options);
        var log = new HostLog(options.DataDir);
        try
        {
            if (!args.Contains("--data-dir")) PortableSettings.Continue(options.DataDir,
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ElderEcho-Next"));
            ApplicationConfiguration.Initialize();
            using var form = new MainWindow(options, log);
            Application.Run(form);
            return 0;
        }
        catch (Exception error)
        {
            log.Write(error.ToString());
            MessageBox.Show($"桌面窗口未能启动：{error.Message}\n\n日志：{log.FilePath}", "ElderEcho", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static void WriteOutput(string value)
    {
        AttachConsole(uint.MaxValue);
        Console.Out.WriteLine(value);
    }

    private static int SelfTest(HostOptions options)
    {
        var origin = options.Origin.ToString().TrimEnd('/');
        var checks = new Dictionary<string, bool>
        {
            ["local-page"] = options.AllowsNavigation(origin + "/index.html?desktop=1"),
            ["remote-denied"] = !options.AllowsNavigation("https://example.com/"),
            ["different-port-denied"] = !options.AllowsNavigation($"http://127.0.0.1:{(options.Port == 65535 ? 65534 : options.Port + 1)}/"),
            ["localhost-alias-denied"] = !options.AllowsNavigation($"http://localhost:{options.Port}/"),
            ["userinfo-denied"] = !options.AllowsNavigation($"http://user@127.0.0.1:{options.Port}/"),
            ["file-denied"] = !options.AllowsNavigation("file:///C:/Windows/win.ini"),
            ["script-denied"] = !options.AllowsNavigation("javascript:alert(1)"),
            ["data-denied"] = !options.AllowsNavigation("data:text/html,hello"),
            ["data-directory-normalized"] = HostOptions.SameDirectory(options.DataDir, options.DataDir + Path.DirectorySeparatorChar),
            ["invalid-port-rejected"] = Rejects(["--port", "0"]),
            ["duplicate-option-rejected"] = Rejects(["--port", "8002", "--port", "8003"]),
            ["unknown-option-rejected"] = Rejects(["--unknown", "value"]),
            ["window-action-allowlist"] = new[] { "minimize", "toggle-maximize", "close" }.All(WindowChrome.IsWindowAction) &&
                !WindowChrome.IsWindowAction("maximize") && !WindowChrome.IsWindowAction(""),
            ["resize-edge-mapping"] = new[] { "w", "e", "n", "nw", "ne", "s", "sw", "se" }
                .Select(WindowChrome.ResizeHitTest).SequenceEqual(Enumerable.Range(10, 8).Select(value => (int?)value)) &&
                WindowChrome.ResizeHitTest("") is null && WindowChrome.ResizeHitTest("north") is null &&
                new[] { new Point(0, 330), new Point(999, 330), new Point(500, 0), new Point(0, 0),
                    new Point(999, 0), new Point(500, 659), new Point(0, 659), new Point(999, 659) }
                    .Select(point => WindowChrome.ResizeBorderHitTest(point, new Size(1000, 660), 3))
                    .SequenceEqual(Enumerable.Range(10, 8).Select(value => (int?)value)) &&
                WindowChrome.ResizeBorderHitTest(new Point(500, 330), new Size(1000, 660), 3) is null &&
                WindowChrome.ResizeBorderHitTest(new Point(0, 330), new Size(1000, 660), 0) is null,
            ["rounded-resize-corners"] = new[] { new Point(6, 6), new Point(993, 6), new Point(6, 637), new Point(993, 637) }
                .Select(point => WindowChrome.ResizeBorderHitTest(point, new Size(1000, 644), 3, 20))
                .SequenceEqual(new int?[] { 13, 14, 16, 17 }) &&
                WindowChrome.ResizeBorderHitTest(new Point(500, 0), new Size(1000, 644), 3, 20) == 12 &&
                WindowChrome.ResizeBorderHitTest(new Point(40, 40), new Size(1000, 644), 3, 20) is null,
            ["rounded-frame-region"] = CheckRoundedRegion()
        };
        var ok = checks.Values.All(value => value);
        WriteOutput(JsonSerializer.Serialize(new { ok, checks, options.AppRoot, options.NodePath, options.DataDir, options.Port }));
        return ok ? 0 : 1;
    }

    private static bool Rejects(string[] args)
    {
        try { HostOptions.Parse(args); return false; }
        catch (ArgumentException) { return true; }
    }

    private static bool CheckRoundedRegion()
    {
        using var outline = WindowChrome.RoundedPath(new RectangleF(0, 0, 1000, 644), 20);
        using var region = new Region(outline);
        using var innerOutline = WindowChrome.RoundedPath(new RectangleF(0, 0, 994, 638), 17);
        using var innerRegion = new Region(innerOutline);
        return !region.IsVisible(0, 0) && !region.IsVisible(999, 643) &&
            region.IsVisible(20, 1) && region.IsVisible(1, 20) && region.IsVisible(500, 322) &&
            !innerRegion.IsVisible(0, 0) && innerRegion.IsVisible(17, 1) && innerRegion.IsVisible(1, 17);
    }
}
