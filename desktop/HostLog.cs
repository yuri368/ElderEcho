namespace ElderEcho.Desktop;

internal sealed class HostLog(string dataDir)
{
    private readonly object gate = new();
    public string FilePath { get; } = Path.Combine(dataDir, "desktop.log");
    public void Write(string message)
    {
        try
        {
            lock (gate)
            {
                Directory.CreateDirectory(dataDir);
                File.AppendAllText(FilePath, $"[{DateTimeOffset.Now:O}] {message}{Environment.NewLine}");
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
