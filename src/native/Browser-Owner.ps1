Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class ElderEchoBrowserOwner {
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint command);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder text, int length);
  [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW", SetLastError=true)] static extern IntPtr SetOwner64(IntPtr h, int index, IntPtr value);
  [DllImport("user32.dll", EntryPoint="SetWindowLongW", SetLastError=true)] static extern int SetOwner32(IntPtr h, int index, int value);
  [DllImport("kernel32.dll")] static extern void SetLastError(uint value);
  public static bool Matches(string process, string className, string title, string expected) {
    bool browser = ((process == "chrome" || process == "msedge") && className == "Chrome_WidgetWin_1") ||
      (process == "firefox" && className == "MozillaWindowClass");
    return browser && (title == expected || title.StartsWith(expected + " - ", StringComparison.Ordinal) || title.StartsWith(expected + " — ", StringComparison.Ordinal));
  }
  static bool Eligible(IntPtr h, string expected) {
    if (!IsWindowVisible(h) || !IsWindowEnabled(h) || GetWindow(h, 4) != IntPtr.Zero) return false;
    uint pid; GetWindowThreadProcessId(h, out pid);
    var title = new StringBuilder(1024); GetWindowText(h, title, title.Capacity);
    var name = new StringBuilder(256); GetClassName(h, name, name.Capacity);
    try { return Matches(Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(), name.ToString(), title.ToString(), expected); }
    catch (ArgumentException) { return false; }
    catch (System.ComponentModel.Win32Exception) { return false; }
  }
  public static IntPtr Find(string expected) {
    var matches = new List<IntPtr>();
    EnumWindows((h,p) => { if (Eligible(h, expected)) matches.Add(h); return true; }, IntPtr.Zero);
    if (matches.Count != 1) throw new InvalidOperationException("无法确认唯一的 ElderEcho 浏览器窗口，请切回 Chrome、Edge 或 Firefox 后重试。");
    return matches[0];
  }
  public static void AttachProxy(IntPtr proxy, IntPtr browser, string expected) {
    uint pid; GetWindowThreadProcessId(proxy, out pid);
    if (pid != (uint)Process.GetCurrentProcess().Id || !Eligible(browser, expected)) throw new InvalidOperationException("目录选择窗口归属已变化，请重试。");
    // Only our own hidden proxy is changed. Never subclass or disable the browser.
    SetLastError(0);
    IntPtr previous = IntPtr.Size == 8 ? SetOwner64(proxy, -8, browser) : new IntPtr(SetOwner32(proxy, -8, browser.ToInt32()));
    if (previous == IntPtr.Zero && Marshal.GetLastWin32Error() != 0) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    if (GetWindow(proxy, 4) != browser) throw new InvalidOperationException("无法关联目录选择窗口。");
  }
}
'@
