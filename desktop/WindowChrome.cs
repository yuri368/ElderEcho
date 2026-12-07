using System.Runtime.InteropServices;
using System.Drawing.Drawing2D;

namespace ElderEcho.Desktop;

internal static class WindowChrome
{
    internal const int WmNcCalcSize = 0x0083;
    internal const int WmGetMinMaxInfo = 0x0024;
    internal const int WmNcHitTest = 0x0084;
    internal const int WmNcPaint = 0x0085;
    internal const int WmNcActivate = 0x0086;
    internal const int LogicalCornerRadius = 20;

    internal static bool IsWindowAction(string action) => action is "minimize" or "toggle-maximize" or "close";

    internal static void ApplyFrameAppearance(IntPtr handle)
    {
        // Windows 11's DWM outline is separate from the non-client frame. Older Windows ignores this attribute.
        uint colorNone = 0xFFFFFFFE;
        DwmSetWindowAttribute(handle, 34, ref colorNone, sizeof(uint));
        // The form's region supplies the reference radius; do not add a second DWM contour.
        uint appDefinedCorners = 1;
        DwmSetWindowAttribute(handle, 33, ref appDefinedCorners, sizeof(uint));
    }

    internal static GraphicsPath RoundedPath(RectangleF bounds, float radius)
    {
        radius = Math.Clamp(radius, 0, Math.Min(bounds.Width, bounds.Height) / 2);
        var path = new GraphicsPath();
        if (radius == 0) path.AddRectangle(bounds);
        else
        {
            var diameter = radius * 2;
            path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
        }
        return path;
    }

    internal static int? ResizeHitTest(string edge) => edge switch
    {
        "w" => 10, "e" => 11, "n" => 12, "nw" => 13,
        "ne" => 14, "s" => 15, "sw" => 16, "se" => 17,
        _ => null
    };

    internal static int? ResizeBorderHitTest(Point cursor, Size client, int border, int cornerRadius = 0)
    {
        if (border <= 0 || cursor.X < 0 || cursor.Y < 0 || cursor.X >= client.Width || cursor.Y >= client.Height) return null;
        // Rounded regions remove the square outer corner. Keep diagonal sizing on the visible arc.
        var corner = Math.Max(border, cornerRadius + border);
        var cornerVertical = cursor.Y < corner ? "n" : cursor.Y >= client.Height - corner ? "s" : "";
        var cornerHorizontal = cursor.X < corner ? "w" : cursor.X >= client.Width - corner ? "e" : "";
        if (cornerVertical.Length > 0 && cornerHorizontal.Length > 0) return ResizeHitTest(cornerVertical + cornerHorizontal);
        var vertical = cursor.Y < border ? "n" : cursor.Y >= client.Height - border ? "s" : "";
        var horizontal = cursor.X < border ? "w" : cursor.X >= client.Width - border ? "e" : "";
        return ResizeHitTest(vertical + horizontal);
    }

    internal static void SetMaximizedWorkArea(IntPtr pointer, Rectangle monitor, Rectangle work)
    {
        var limits = Marshal.PtrToStructure<MinMaxInfo>(pointer);
        limits.MaxPosition = new NativePoint { X = work.Left - monitor.Left, Y = work.Top - monitor.Top };
        limits.MaxSize = new NativePoint { X = work.Width, Y = work.Height };
        Marshal.StructureToPtr(limits, pointer, false);
    }

    internal static bool IsMaximized(IntPtr handle) => IsZoomed(handle);

    internal static void ConstrainMaximizedClient(IntPtr pointer)
    {
        // Both forms of WM_NCCALCSIZE begin with this RECT. The proposed maximized
        // window includes the system's invisible sizing frame outside its work area.
        var client = Marshal.PtrToStructure<NativeRect>(pointer);
        var proposed = Rectangle.FromLTRB(client.Left, client.Top, client.Right, client.Bottom);
        var work = Screen.FromRectangle(proposed).WorkingArea;
        client.Left = Math.Max(client.Left, work.Left);
        client.Top = Math.Max(client.Top, work.Top);
        client.Right = Math.Min(client.Right, work.Right);
        client.Bottom = Math.Min(client.Bottom, work.Bottom);
        Marshal.StructureToPtr(client, pointer, false);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public NativePoint Reserved;
        public NativePoint MaxSize;
        public NativePoint MaxPosition;
        public NativePoint MinTrackSize;
        public NativePoint MaxTrackSize;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsZoomed(IntPtr handle);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr handle, int attribute, ref uint value, int size);
}
