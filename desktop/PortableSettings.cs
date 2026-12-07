using System.Text.Json;

namespace ElderEcho.Desktop;

// Continue preferences only. Recovery records stay with their original data directory.
internal static class PortableSettings
{
    private static readonly string[] Settings = ["ui-state.json", "ui-layout.json", "window-state.json", "source-configs.json"];
    private const string Marker = "portable-migration.json";

    public static void Continue(string destination, string legacy)
    {
        destination = Path.GetFullPath(destination); legacy = Path.GetFullPath(legacy);
        if (HostOptions.SameDirectory(destination, legacy)) return;
        var marker = Path.Combine(destination, Marker);
        var resuming = false;
        if (Exists(marker))
        {
            RegularFile(marker);
            using var state = JsonDocument.Parse(File.ReadAllBytes(marker));
            if (state.RootElement.GetProperty("version").GetInt32() != 1 ||
                !HostOptions.SameDirectory(state.RootElement.GetProperty("legacyDataDir").GetString() ?? "", legacy))
                throw new IOException("旧设置接续标记无效，请检查 portable-migration.json。");
            if (state.RootElement.GetProperty("completed").GetBoolean()) return;
            resuming = true;
        }
        if (!resuming && Settings.Any(name => Exists(Path.Combine(destination, name)))) return;
        if (!Exists(legacy)) return;
        OrdinaryDirectory(legacy);
        EnsureSettled(legacy);
        var records = new Dictionary<string, byte[]>();
        foreach (var name in Settings)
        {
            var file = Path.Combine(legacy, name);
            if (!Exists(file)) continue;
            RegularFile(file);
            var bytes = File.ReadAllBytes(file);
            using var json = JsonDocument.Parse(bytes);
            if (json.RootElement.ValueKind != JsonValueKind.Object) throw new IOException($"旧设置格式无效：{name}");
            records.Add(name, bytes);
        }
        Directory.CreateDirectory(destination); OrdinaryDirectory(destination);
        WriteMarker(marker, legacy, false);
        foreach (var (name, bytes) in records)
        {
            var file = Path.Combine(destination, name);
            if (Exists(file))
            {
                RegularFile(file);
                if (!File.ReadAllBytes(file).SequenceEqual(bytes)) throw new IOException($"接续期间设置已变化，未覆盖：{name}");
                continue;
            }
            WriteAtomically(file, bytes, false);
        }
        EnsureSettled(legacy);
        WriteMarker(marker, legacy, true);
    }

    private static void EnsureSettled(string root)
    {
        void Pending() => throw new IOException($"旧程序数据目录仍有未完成操作，未接续设置。请先用 --data-dir \"{root}\" 启动并处理恢复。");
        foreach (var name in new[] { ".identity.lock", ".mod-restore.lock", ".transfer-import.lock" })
            if (Exists(Path.Combine(root, name))) Pending();
        foreach (var name in new[] { "pending-identities", "mod-restores", "plugin-restores" })
        {
            var folder = Path.Combine(root, name);
            if (!Exists(folder)) continue;
            OrdinaryDirectory(folder);
            foreach (var entry in Directory.EnumerateDirectories(folder))
            {
                OrdinaryDirectory(entry);
                if (name == "pending-identities" || Exists(Path.Combine(entry, "pending"))) Pending();
            }
        }
        var tasks = Path.Combine(root, "attached-tasks");
        if (!Exists(tasks)) return;
        OrdinaryDirectory(tasks);
        foreach (var file in Directory.EnumerateFiles(tasks, "*.json"))
        {
            RegularFile(file);
            using var json = JsonDocument.Parse(File.ReadAllBytes(file));
            if (!json.RootElement.TryGetProperty("task", out var task) ||
                !task.TryGetProperty("phase", out var phase) || phase.GetString() is not ("completed" or "mod-failed" or "ended")) Pending();
        }
    }

    private static bool Exists(string file)
    {
        try { File.GetAttributes(file); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }
    private static void OrdinaryDirectory(string file)
    {
        var attributes = File.GetAttributes(file);
        if (!attributes.HasFlag(FileAttributes.Directory) || attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("设置目录不能是链接或其他文件：" + file);
    }
    private static void RegularFile(string file)
    {
        var attributes = File.GetAttributes(file);
        if (attributes.HasFlag(FileAttributes.Directory) || attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("设置文件不能是链接或目录：" + file);
    }
    private static void WriteMarker(string file, string legacy, bool completed) =>
        WriteAtomically(file, JsonSerializer.SerializeToUtf8Bytes(new { version = 1, legacyDataDir = legacy, completed }), true);
    private static void WriteAtomically(string file, byte[] bytes, bool replace)
    {
        var temporary = file + ".tmp-" + Guid.NewGuid();
        try
        {
            using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            { output.Write(bytes); output.Flush(true); }
            File.Move(temporary, file, replace);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}
