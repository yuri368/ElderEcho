import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fail, ElderEchoError } from './errors.mjs';
import { child } from './source.mjs';
import { modRole } from './mo2.mjs';
import { uuidMeta, validUuid } from './text.mjs';

const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
export const uiReady = () => fs.existsSync(path.join(webRoot, 'index.html')) && fs.existsSync(path.join(webRoot, 'app.mjs'));
const files = new Map([['/', ['index.html', 'text/html']], ['/maintenance', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']], ['/app.css', ['app.css', 'text/css']],
  ['/app.mjs', ['app.mjs', 'text/javascript']], ['/ui-model.mjs', ['ui-model.mjs', 'text/javascript']], ['/short-id.mjs', ['short-id.mjs', 'text/javascript']],
  ['/pane-layout.mjs', ['pane-layout.mjs', 'text/javascript']],
  ['/transfer', ['transfer.html', 'text/html']], ['/transfer.css', ['transfer.css', 'text/css']],
  ['/transfer.mjs', ['transfer.mjs', 'text/javascript']]]);
export function serveUi(url, response) {
  const route = files.get(url.pathname);
  if (!route) return false;
  let bytes;
  try { bytes = fs.readFileSync(path.join(webRoot, route[0])); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
  response.writeHead(200, { 'Content-Type': route[1] + '; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'" });
  response.end(bytes); return true;
}

// The server supplies its own data directory; this is not an arbitrary shell opener.
export function openDataFolder(directory) {
  if (process.platform !== 'win32') fail('DATA_FOLDER_OPEN_UNAVAILABLE', '请复制路径后在文件管理器中打开');
  return new Promise((resolve, reject) => {
    // This is a user-requested visible Explorer window, not a background helper.
    const child = spawn('explorer.exe', [directory], { windowsHide: false, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export function modFolderPaths(config, selector) {
  if (Object.hasOwn(selector, 'name')) {
    const directory = child(config.modsDir, selector.name);
    let stat;
    try { stat = fs.lstatSync(directory); }
    catch { fail('MOD_FOLDER_UNAVAILABLE', '无法访问此 MOD 文件夹，请确认目录仍然存在且可以访问'); }
    if (modRole(selector.name) !== 'mod' || !stat.isDirectory() || stat.isSymbolicLink()) {
      fail('MOD_FOLDER_UNAVAILABLE', '此 MOD 文件夹无法打开，请刷新当前列表后重试');
    }
    return [{ name: selector.name, path: directory }];
  }
  if (!validUuid(selector.uuid)) fail('MOD_FOLDER_UNAVAILABLE', '历史 MOD 没有有效识别码，无法查找对应文件夹');
  const uuid = selector.uuid.toLowerCase(), folders = [];
  for (const entry of fs.readdirSync(config.modsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || modRole(entry.name) !== 'mod') continue;
    const directory = child(config.modsDir, entry.name);
    let identity;
    try { identity = uuidMeta(fs.readFileSync(path.join(directory, 'meta.ini'))); }
    catch { continue; }
    if (identity.uuid === uuid) folders.push({ name: entry.name, path: directory });
  }
  if (!folders.length) fail('MOD_FOLDER_UNAVAILABLE', '未找到此历史 MOD 对应的当前 MOD 文件夹，请刷新列表后重试');
  return folders;
}

let choosing = false;
export function parseFolderDialogResult(output, responseToken) {
  const prefix = 'ELDERECHO_FOLDER_RESULT:' + responseToken + ':';
  const replies = output.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/).filter(line => line.startsWith(prefix));
  if (replies.length !== 1) throw new Error('目录选择器未返回唯一结果');
  const answer = JSON.parse(replies[0].slice(prefix.length));
  if (typeof answer?.error === 'string' && answer.error) throw new ElderEchoError('FOLDER_DIALOG_NATIVE_ERROR', answer.error);
  if (!answer || answer.error || !(answer.path === null || typeof answer.path === 'string')) throw new Error('无有效目录结果');
  return { path: answer.path };
}
export function completeFolderDialog(error, output, responseToken) {
  let answer;
  try { answer = parseFolderDialogResult(output, responseToken); }
  catch (replyError) { throw replyError.code === 'FOLDER_DIALOG_NATIVE_ERROR' ? replyError : error || replyError; }
  // A path emitted before a failed cleanup must not turn a failed process into success.
  if (error) throw error;
  return answer;
}
export async function chooseFolder({ kind, initialPath = '' } = {}) {
  if (!['mods', 'profiles', 'export', 'import', 'game'].includes(kind) || typeof initialPath !== 'string' || initialPath.length > 32767 || /[\x00\r\n]/.test(initialPath)) fail('INVALID_ARGUMENT', '目录选择参数无效');
  if (process.platform !== 'win32') fail('FOLDER_DIALOG_UNAVAILABLE', '此环境没有 Windows 目录对话框，请直接粘贴路径');
  if (choosing) fail('FOLDER_DIALOG_BUSY', '目录选择对话框已经打开');
  choosing = true;
  try {
    const responseToken = randomUUID();
    const completion = await new Promise(resolve => {
      const child = execFile('pwsh.exe', ['-NoLogo', '-NoProfile', '-STA', '-File',
        fileURLToPath(new URL('./native/Select-Folder.ps1', import.meta.url))],
      { windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 10 * 60 * 1000 }, (error, stdout) => {
        resolve({ error, output: stdout });
      });
      child.stdin.end(JSON.stringify({ kind, initialPath, responseToken }));
    });
    return completeFolderDialog(completion.error, completion.output, responseToken);
  } catch (error) { fail('FOLDER_DIALOG_UNAVAILABLE', error.code === 'FOLDER_DIALOG_NATIVE_ERROR' ? error.message : '无法打开目录选择器', { cause: error.message }); }
  finally { choosing = false; }
}
