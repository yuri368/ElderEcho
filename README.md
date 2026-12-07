# ElderEcho

ElderEcho 是面向《上古卷轴 V：天际》特别版的 Windows Mod Organizer 2（MO2）配置备份、还原和个人 MOD 迁移工具。配置快照不会备份整个游戏、存档或全部 MOD；需要复制 MOD 文件时，请使用独立的迁移功能。

## 下载与启动

**Windows x64 预览版**：[下载 ZIP](https://github.com/yuri368/ElderEcho/releases/download/v0.1.0-preview.20261207.1/ElderEcho-20261207-win-x64-public-preview.zip) · [SHA-256 校验文件](https://github.com/yuri368/ElderEcho/releases/download/v0.1.0-preview.20261207.1/ElderEcho-20261207-win-x64-public-preview.zip.sha256) · [版本说明](https://github.com/yuri368/ElderEcho/releases/tag/v0.1.0-preview.20261207.1)。

1. 安装 **.NET 8 Desktop Runtime（x64）** 和 **Microsoft Edge WebView2 Runtime**（已有则无需重装）。ZIP 随附 Node.js，无需另装。插件识别、目录选择和迁移等功能还需要可从 PATH 调用的 PowerShell 7（`pwsh`）。
2. 将整个 ZIP 解压到可写目录，运行 `ElderEcho.exe`。请保留旁边的 `app`、`runtime` 等文件，不要单独移动 EXE。
3. 在工作台选择 MO2 实例的 `mods`、`profiles` 目录和要管理的 Profile。需要备份或还原时，先核对 Profile；不要把 MO2 共用的安装目录误选为实例配置目录。

桌面版使用内嵌 WebView2，不需要打开独立浏览器。程序默认在 EXE 目录保存设置，并在本机 `127.0.0.1:8002` 运行工作台。

## 能做什么

- **备份与还原 Profile**：备份左栏 MOD 布局、开关和插件配置。可以只还原 MOD，也可以按适配规则附带部分插件状态，或单独恢复插件配置。备份按 Profile 保存于该 Profile 的 `ElderEcho` 子目录。
- **维护 MOD 身份**：通过 UUID 辅助识别更名后的 MOD；可以手动处理缺失、重复或不再使用的身份。启动不会自动初始化 UUID 或创建新快照。
- **迁移个人 MOD**：按自己设置的目录名前缀导出 MOD 文件及相关分组、Profile 记录，另可选择迁移 ENB／ReShade 配置。在目标 Profile 中先看导入预览；新导入的 MOD 默认禁用，按需启用，并依照目标整合包的流程整理插件顺序。

### 本版的迁移规则



- 精确排除通用 `BS_Output` 目录，改在目标整合包里重新刷 BodySlide。带个人前缀的专用 BodySlide 输出仍按普通个人 MOD 的规则筛选。
- 对能识别整合包根目录的便携 MO2 实例，可将根目录 `AGENTS.md` 当作普通文档随包携带。程序不会执行其中的指令或自动导入黑名单，也不会覆盖目标现有同名文件。无法确定目标根目录时，文档留在导出包里供手动处理。

## 兼容性与预览限制

- 面向 Windows 本地 NTFS 上的 MO2 实例。插件恢复适配 MO2 2.4.4 和 2.5.2；未经适配的版本或格式不应强制使用。MO2 自己在刷新或重开后也可能调整部分插件顺序，不能把程序写入顺序视为最终载入结果。
- 预览版不是全整合包备份。第一次尝试还原或迁移时，建议先另存重要配置，再核对结果。新版规则文档与 BodySlide 迁移条件尚未进行真实整合包的端到端验收。

## 从源码运行或构建

**浏览器工作台 / CLI**：Windows、Node.js **22.13.0 及以上的 22.x，或 24+**，以及可从 PATH 调用的 **PowerShell 7（`pwsh`）**。没有第三方 npm 依赖，不需要运行 `npm install`。

在仓库根目录执行：

```powershell
npm run cli -- help
npm start
```

在浏览器打开 <http://127.0.0.1:8002>。

**桌面构建**：另需 **.NET 8 SDK**。获取 Node.js 的 Windows x64 ZIP（建议使用发布包内同版本 22.13.0），解压后保留 `node.exe` 同目录中的 `LICENSE`，将以下示例路径替换成实际路径：

```powershell
pwsh -NoLogo -NoProfile -File .\tools\Build-Desktop.ps1 -NodePath "C:\path\to\node.exe"
.\publish\ElderEcho-desktop-win-x64\ElderEcho.exe
```

构建需要能还原 WebView2 NuGet 包；运行构建产物仍需上述两个桌面运行时。公开仓库是当前版本的源码快照，不含本地 Git 历史、内部验收资料或真实整合包。

## 反馈

欢迎到 [GitHub Issues](https://github.com/yuri368/ElderEcho/issues) 报告问题。请写明 ElderEcho 和 MO2 版本、实例类型、操作步骤、预期与实际结果。贴日志或截图前，请去掉本机路径、用户名等隐私信息；不要公开上传完整整合包、存档或私人配置。
