using System.Text.Json;

namespace ElderEcho.Desktop;

// Width and height describe the normal window in 96-DPI logical pixels.
internal sealed record WindowPlacement(double Width, double Height, bool Maximized);
internal sealed record WindowLayout(Size Size, Size MinimumSize);

internal static class WindowPlacementRules
{
    public static bool IsValid(WindowPlacement value) =>
        double.IsFinite(value.Width) && double.IsFinite(value.Height) && value.Width > 0 && value.Height > 0;

    public static WindowLayout Resolve(WindowPlacement? saved, int dpi, Size workArea, int minimumHeight = 640)
    {
        var scale = dpi / 96d;
        var margin = (int)Math.Round(24 * scale);
        var available = new Size(Math.Max(1, workArea.Width - margin * 2), Math.Max(1, workArea.Height - margin * 2));
        var minimum = new Size((int)Math.Round(Math.Min(900 * scale, available.Width)),
            (int)Math.Round(Math.Min(minimumHeight * scale, available.Height)));
        var desired = saved is not null && IsValid(saved) ? saved : new WindowPlacement(1000, 644, false);
        // Clamp in floating point before conversion, including very large saved values.
        return new(new Size((int)Math.Round(Math.Clamp(desired.Width * scale, minimum.Width, available.Width)),
            (int)Math.Round(Math.Clamp(desired.Height * scale, minimum.Height, available.Height))), minimum);
    }
}

internal sealed class WindowSizeMemory(WindowPlacement initial)
{
    public WindowPlacement Current { get; private set; } = initial;

    public void ObserveState(FormWindowState state)
    {
        if (state != FormWindowState.Minimized) Current = Current with { Maximized = state == FormWindowState.Maximized };
    }

    public void Capture(FormWindowState state, Size size, int dpi)
    {
        if (state == FormWindowState.Minimized) return;
        ObserveState(state);
        if (state == FormWindowState.Maximized) return;
        if (size.Width <= 0 || size.Height <= 0) return;
        Current = new(size.Width * 96d / dpi, size.Height * 96d / dpi, false);
    }
}

internal sealed class WindowStateStore(string dataDir, string fileName = "window-state.json")
{
    public string FilePath { get; } = Path.Combine(dataDir, fileName);

    public WindowPlacement? Load()
    {
        if (!File.Exists(FilePath)) return null;
        try
        {
            using var json = JsonDocument.Parse(File.ReadAllText(FilePath));
            var root = json.RootElement;
            if (root.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("version", out var version) || version.ValueKind != JsonValueKind.Number || !version.TryGetInt32(out var v) || v != 1 ||
                !root.TryGetProperty("width", out var width) || width.ValueKind != JsonValueKind.Number || !width.TryGetDouble(out var w) ||
                !root.TryGetProperty("height", out var height) || height.ValueKind != JsonValueKind.Number || !height.TryGetDouble(out var h) ||
                !root.TryGetProperty("maximized", out var maximized) || maximized.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return null;
            var value = new WindowPlacement(w, h, maximized.GetBoolean());
            return WindowPlacementRules.IsValid(value) ? value : null;
        }
        catch (JsonException) { return null; }
    }

    public void Save(WindowPlacement value)
    {
        if (!WindowPlacementRules.IsValid(value)) throw new ArgumentException("Window size must be finite and positive.", nameof(value));
        Directory.CreateDirectory(dataDir);
        var temporary = FilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temporary, JsonSerializer.Serialize(new { version = 1, width = value.Width, height = value.Height, maximized = value.Maximized }));
            File.Move(temporary, FilePath, overwrite: true);
        }
        finally
        {
            try { if (File.Exists(temporary)) File.Delete(temporary); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
