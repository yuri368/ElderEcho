import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { fail, errorResult } from './errors.mjs';
import { options } from './cli.mjs';
import { listProfiles, sourceConfig } from './source.mjs';
import { ElderEchoService } from './service.mjs';
import { pendingIds, lockPath } from './identity-journal.mjs';
import { UiStateStore, UiLayoutStore } from './ui-state.mjs';
import { serveUi, chooseFolder, uiReady, openDataFolder, modFolderPaths } from './ui-host.mjs';
import { previewExport, previewImport } from './transfer-preview.mjs';
import { TransferExportManager } from './transfer-export.mjs';
import { TransferImportManager } from './transfer-import.mjs';
import { pendingImport } from './transfer-import-state.mjs';
import { discoverVisualConfig } from './visual-config.mjs';

export function createServer({ dataDir, serviceOptions, folderPicker = chooseFolder, dataFolderOpener = openDataFolder } = {}) {
  const service = new ElderEchoService(dataDir, serviceOptions), store = service.store;
  const transferExports = new TransferExportManager();
  const transferImports = new TransferImportManager(store.dataDir, { registryFor: config => service.registryFor(config) });
  const uiState = new UiStateStore(store.dataDir);
  const uiLayout = new UiLayoutStore(store.dataDir);
  const uiSession = randomUUID(); let uiCounter = 0;
  const uiRevision = () => uiSession + ':' + uiCounter;
  let recoveryReport;
  const initialization = service.initialize().then(result => { recoveryReport = result; return result; });
  const currentRecovery = () => {
    const pending = pendingIds(store.dataDir).length > 0 || fs.existsSync(lockPath(store.dataDir));
    return { ...(recoveryReport || {}), pending, errors: pending ? recoveryReport?.errors || [] : [] };
  };
  return http.createServer(async (request, response) => {
    const send = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-ElderEcho-Revision': uiRevision() });
      response.end(JSON.stringify(value));
    };
    const changed = (status, value) => { uiCounter++; send(status, value); };
    try {
      const expectedHost = '127.0.0.1:' + request.socket.localPort;
      if (request.headers.host !== expectedHost ||
          (request.headers.origin && request.headers.origin !== 'http://' + expectedHost)) {
        send(403, { ok: false, code: 'LOCAL_REQUEST_REQUIRED' }); return;
      }
      const url = new URL(request.url, 'http://' + expectedHost);
      if (request.method === 'GET' && serveUi(url, response)) return;
      if (request.method === 'GET' && url.pathname === '/api/ui/state') { send(200, uiState.read()); return; }
      if (request.method === 'GET' && url.pathname === '/api/ui/layout') { send(200, uiLayout.read()); return; }
      if (request.method === 'GET' && url.pathname === '/api/status') {
        await initialization;
        send(200, { ok: true, app: 'ElderEcho', phase: 5, dataDir: store.dataDir, busy: transferExports.busy || transferImports.busy, transferImport: pendingImport(store.dataDir), capabilities: ['profiles', 'scan', 'backup', 'list', 'show', 'check-source', 'identity', 'restore-mod', 'restore-plugins', 'continue-plugins', 'transfer-export', 'transfer-import'],
          uiRevision: uiRevision(), guiConnected: uiReady(), interface: 'local-browser', identityWrites: true, restore: true, pluginRestore: true, pluginAdapter: 'MO2 2.4.4 / 2.5.2 · Skyrim Special Edition', recovery: currentRecovery(),
          modRestoreRecovery: service.modRestore.pending(),
          pluginRecovery: service.plugins.transaction.pending(), attachedTasks: service.plugins.tasks(),
          pendingIdentities: pendingIds(store.dataDir).length }); return;
      }
      const match = url.pathname.match(/^\/api\/backups\/([0-9a-f-]{36})$/i);
      if (request.method === 'GET' && (url.pathname === '/api/backups' || match)) {
        fail('SOURCE_REQUIRED', '备份读取必须通过 POST 显式提供当前来源');
      }
      if (request.method !== 'POST' || !['/api/profiles', '/api/scan', '/api/backup', '/api/check-source',
        '/api/backups/list', '/api/backups/read', '/api/backups/rename', '/api/backups/delete', '/api/storage',
        '/api/transfer/export-preview', '/api/transfer/import-preview', '/api/transfer/visual-candidates',
        '/api/transfer/export/start', '/api/transfer/export/status', '/api/transfer/export/cancel',
        '/api/transfer/import/start', '/api/transfer/import/status', '/api/transfer/import/cancel', '/api/transfer/import/recover',
        '/api/identity/prepare', '/api/identity/execute', '/api/identity/recover', '/api/restore/mod', '/api/restore/recover',
        '/api/restore/plugins', '/api/restore/plugins/recover', '/api/restore/plugins/continue', '/api/restore/plugins/end', '/api/ui/state', '/api/ui/layout', '/api/ui/browse', '/api/ui/open-data-folder'].includes(url.pathname)) {
        send(404, { ok: false, code: 'NOT_FOUND' }); return;
      }
      if (request.headers['x-elderecho-request'] !== '1' || !/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) {
        send(403, { ok: false, code: 'LOCAL_JSON_REQUIRED' }); return;
      }
      const chunks = [];
      let size = 0;
      const sizeLimit = 64 * 1024;
      for await (const chunk of request) {
        chunks.push(chunk); size += chunk.length;
        if (size > sizeLimit) fail('REQUEST_TOO_LARGE', '请求过大');
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('INVALID_JSON', '请求 JSON 无效'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_JSON', '请求必须是对象');
      if (url.pathname === '/api/ui/state') changed(200, uiState.write(input));
      else if (url.pathname === '/api/ui/layout') send(200, uiLayout.write(input));
      else if (url.pathname === '/api/ui/browse') send(200, await folderPicker(input));
      else if (url.pathname === '/api/transfer/export-preview') send(200, await previewExport(input));
      else if (url.pathname === '/api/transfer/import-preview') send(200, await previewImport(input));
      else if (url.pathname === '/api/transfer/visual-candidates') send(200, await discoverVisualConfig(input));
      else if (url.pathname === '/api/transfer/export/start') {
        if (transferImports.busy) fail('TRANSFER_BUSY', '正在导入个人 MOD，请等待完成');
        send(202, transferExports.start(input));
      }
      else if (url.pathname === '/api/transfer/export/status') send(200, transferExports.status(input.id));
      else if (url.pathname === '/api/transfer/export/cancel') {
        const exported = transferExports.cancel(input.id);
        if (!exported) fail('TRANSFER_EXPORT_NOT_FOUND', '未找到此导出任务，请刷新后查看');
        send(200, exported);
      }
      else if (url.pathname === '/api/transfer/import/start') {
        await initialization;
        if (transferExports.busy) fail('TRANSFER_BUSY', '正在导出个人 MOD，请等待完成');
        send(202, transferImports.start(input));
      }
      else if (url.pathname === '/api/transfer/import/status') send(200, transferImports.status(input.id));
      else if (url.pathname === '/api/transfer/import/recover') {
        await initialization;
        if (transferExports.busy) fail('TRANSFER_BUSY', '正在导出个人 MOD，请等待完成');
        changed(200, await transferImports.recover(input.id));
      }
      else if (url.pathname === '/api/transfer/import/cancel') {
        const imported = transferImports.cancel(input.id);
        if (!imported) fail('TRANSFER_IMPORT_NOT_FOUND', '未找到此导入任务，请刷新后查看');
        send(200, imported);
      }
      else if (url.pathname === '/api/ui/open-data-folder') {
        await initialization;
        if (input.kind === 'transfer-import') {
          const imported = transferImports.status(input.id);
          if (!imported?.recordPath || imported.busy) fail('TRANSFER_IMPORT_UNAVAILABLE', '导入记录暂不可用，请先查看任务结果');
          const directory = path.dirname(imported.recordPath);
          await dataFolderOpener(directory);
          send(200, { ok: true, path: directory });
          return;
        }
        if (input.kind === 'transfer-export') {
          const exported = transferExports.status(input.id);
          if (!exported || exported.state !== 'completed') fail('TRANSFER_EXPORT_UNAVAILABLE', '导出尚未完成，请先查看导出结果');
          await dataFolderOpener(exported.destination);
          send(200, { ok: true, path: exported.destination });
          return;
        }
        if (['mod', 'historical-mod'].includes(input.kind)) {
          const config = sourceConfig(input.source);
          let selector = { name: input.name };
          if (input.kind === 'historical-mod') {
            const backup = store.read(input.id, input.source);
            const historical = backup.modConfig.mods.find(mod => mod.name === input.name);
            if (!historical) fail('MOD_FOLDER_UNAVAILABLE', '所选备份中未找到此历史 MOD，请刷新列表后重试');
            selector = { uuid: historical.uuid };
          }
          const folders = modFolderPaths(config, selector), opened = [], failed = [];
          for (const folder of folders) {
            try { await dataFolderOpener(folder.path); opened.push(folder); }
            catch (error) { failed.push({ ...folder, message: error.message }); }
          }
          send(200, { ok: failed.length === 0, opened, failed });
          return;
        }
        let directory = store.dataDir;
        if (['mods', 'profile', 'backup-folder'].includes(input.kind)) {
          const config = sourceConfig(input.source);
          if (input.kind === 'backup-folder') store.read(input.id, input.source);
          directory = input.kind === 'backup-folder' ? store.locate(config, input.id).directory : input.kind === 'mods' ? config.modsDir : config.profileDir;
        } else if (input.kind === 'backups') {
          directory = store.backupsDir(input.source);
          if (!fs.statSync(directory).isDirectory()) fail('BACKUP_DIRECTORY_INVALID', '备份位置不是目录');
        } else {
          if (input.kind !== undefined && input.kind !== 'data') fail('INVALID_ARGUMENT', '数据目录类型无效');
          fs.mkdirSync(directory, { recursive: true });
        }
        await dataFolderOpener(directory);
        send(200, { ok: true, path: directory });
      }
      else if (url.pathname === '/api/storage') send(200, { dataDir: store.dataDir, backupDir: store.backupsDir(input.source) });
      else if (url.pathname === '/api/backups/list') send(200, input.view === true ? store.view(input.source, input.selectedId) : store.list(input.source));
      else if (url.pathname === '/api/backups/read') send(200, store.read(input.id, input.source));
      else if (['/api/backups/rename', '/api/backups/delete'].includes(url.pathname)) {
        const action = url.pathname.endsWith('/delete') ? 'delete' : 'rename';
        if (action === 'delete' && input.confirmed !== true) fail('CONFIRMATION_REQUIRED', '删除 MOD备份必须明确确认');
        const data = await service.manageBackup(input.source, input.id, { action, name: input.name, digest: input.digest });
        if (action === 'delete') {
          try {
            const state = uiState.read();
            if (state.selectedBackupId === input.id && state.source?.profile && state.source?.modsDir && state.source?.profilesDir &&
                store.backupsDir(state.source) === store.backupsDir(input.source)) {
              uiState.write({ selectedBackupId: null, associations: [] });
            }
          } catch (error) { data.uiStateWarning = '备份已删除，界面选择未保存，请刷新后重试：' + error.message; }
        }
        changed(200, data);
      }
      else if (url.pathname === '/api/profiles') send(200, { profiles: listProfiles(input.source) });
      else if (url.pathname === '/api/scan') send(200, await service.scan(input.source));
      else if (url.pathname === '/api/backup') changed(201, await service.backup(input.source, input.name));
      else if (url.pathname === '/api/identity/prepare') send(200, await service.prepareIdentity(input.source, input.operation));
      else if (url.pathname === '/api/identity/execute') {
        if (input.progress !== true) changed(200, await service.executeIdentity(input.planId, { confirmed: input.confirmed }));
        else {
          response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-ElderEcho-Revision': uiRevision() });
          // Response closure only detaches the observer. The locked transaction continues.
          response.on('error', () => {});
          const frame = value => {
            if (!response.destroyed && !response.writableEnded) response.write(JSON.stringify(value) + '\n');
          };
          try {
            const data = await service.executeIdentity(input.planId, { confirmed: input.confirmed,
              onProgress: progress => frame({ type: 'progress', ...progress }) });
            uiCounter++;
            frame({ type: 'result', data, uiRevision: uiRevision() });
          } catch (error) { frame({ type: 'error', ...errorResult(error) }); }
          finally { if (!response.destroyed && !response.writableEnded) response.end(); }
        }
      }
      else if (url.pathname === '/api/identity/recover') { recoveryReport = await service.identity.recoverAll(); changed(200, recoveryReport); }
      else if (url.pathname === '/api/restore/mod') changed(200, await service.restoreMods(input.source, input.id, input.options));
      else if (url.pathname === '/api/restore/recover') changed(200, await service.modRestore.recover(input.id));
      else if (url.pathname === '/api/restore/plugins') changed(200, await service.restorePlugins(input.source, input.id));
      else if (url.pathname === '/api/restore/plugins/recover') changed(200, await service.plugins.transaction.recover(input.id));
      else if (url.pathname === '/api/restore/plugins/continue') changed(200, await service.continuePlugins(input.id));
      else if (url.pathname === '/api/restore/plugins/end') changed(200, await service.endPlugins(input.id, input.confirmed));
      else send(200, store.checkSource(input.id, input.source));
    } catch (error) { send(error.code === 'ENOENT' ? 404 : 400, errorResult(error)); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = options(process.argv.slice(2), ['desktop-host']), port = Number(input.port || 8002);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail('PORT_INVALID', '端口无效');
    if (input['desktop-host'] !== undefined && input['desktop-host'] !== '1') fail('INVALID_ARGUMENT', '--desktop-host 应为 1');
    const server = createServer({ dataDir: input['data-dir'] });
    server.on('error', error => { console.error(JSON.stringify(errorResult(error))); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ url: `http://127.0.0.1:${port}`, phase: 5, guiConnected: uiReady(), interface: 'local-browser' })));
    if (input['desktop-host'] === '1') {
      process.stdin.once('end', () => server.close());
      process.stdin.resume();
    }
  } catch (error) { console.error(JSON.stringify(errorResult(error))); process.exitCode = 1; }
}
