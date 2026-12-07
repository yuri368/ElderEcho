using System.Globalization;

namespace ElderEcho.Desktop;

internal sealed record HostOptions(string AppRoot, string NodePath, string DataDir, int Port, bool Help, bool SelfTest)
{
    public Uri Origin => new($"http://127.0.0.1:{Port}");

    public static HostOptions Parse(string[] args)
    {
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        var flags = new HashSet<string>(StringComparer.Ordinal);
        for (var index = 0; index < args.Length; index++)
        {
            var key = args[index];
            if (key is "--help" or "--self-test")
            {
                if (!flags.Add(key)) throw new ArgumentException($"参数重复：{key}");
                continue;
            }
            if (key is not ("--app-root" or "--node-path" or "--data-dir" or "--port") ||
                index + 1 >= args.Length || args[index + 1].StartsWith("--", StringComparison.Ordinal))
                throw new ArgumentException($"参数无效：{key}");
            if (!values.TryAdd(key, args[++index])) throw new ArgumentException($"参数重复：{key}");
        }
        var port = 8002;
        if (values.TryGetValue("--port", out var portText) &&
            (!int.TryParse(portText, NumberStyles.None, CultureInfo.InvariantCulture, out port) || port < 1 || port > 65535))
            throw new ArgumentException("端口必须是 1 到 65535 的整数。");
        var root = FullPath(values.GetValueOrDefault("--app-root", Path.Combine(AppContext.BaseDirectory, "app")));
        var node = FullPath(values.GetValueOrDefault("--node-path", Path.Combine(AppContext.BaseDirectory, "runtime", "node.exe")));
        var data = FullPath(values.GetValueOrDefault("--data-dir", AppContext.BaseDirectory));
        return new(root, node, data, port, flags.Contains("--help"), flags.Contains("--self-test"));
    }

    private static string FullPath(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || path.Contains('\0')) throw new ArgumentException("路径不能为空或包含空字符。");
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
    }

    public static bool SameDirectory(string left, string right)
    {
        try { return string.Equals(FullPath(left), FullPath(right), StringComparison.OrdinalIgnoreCase); }
        catch (Exception error) when (error is ArgumentException or NotSupportedException or PathTooLongException) { return false; }
    }

    public bool AllowsNavigation(string? url) => Uri.TryCreate(url, UriKind.Absolute, out var candidate) &&
        candidate.Scheme == Uri.UriSchemeHttp && string.IsNullOrEmpty(candidate.UserInfo) &&
        string.Equals(candidate.GetLeftPart(UriPartial.Authority), Origin.GetLeftPart(UriPartial.Authority), StringComparison.Ordinal);
}
