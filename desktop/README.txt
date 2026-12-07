ElderEcho desktop (Windows x64)

运行 ElderEcho.exe 打开独立桌面窗口。请保留 app、runtime 及其他随附文件。
窗口内嵌 WebView2，不会启动 Chrome / Edge 浏览器窗口。
需要 .NET 8 Desktop Runtime 和 Microsoft Edge WebView2 Runtime。
随附 Node.js 22.13.0；程序只连接本机 127.0.0.1。

默认程序设置目录：ElderEcho.exe 所在文件夹（需可写）。
首次便携启动会接续旧默认目录中的路径、窗口和列表设置，保留旧文件。
旧目录有未完成操作时停止接续，请先用 --data-dir 指向旧目录处理恢复。
默认端口：8002
自定义示例：ElderEcho.exe --data-dir "D:\ElderEcho-data" --port 8004（显式目录不自动接续旧设置）
与浏览器方式共用同一数据目录；只复用身份与数据目录均匹配的服务。
关闭桌面窗口只退出由它启动的后台服务，已有服务继续运行。
桌面日志：数据目录内 desktop.log。
