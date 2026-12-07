import { pathToFileURL } from 'node:url';
import { fail, errorResult } from './errors.mjs';
import { listProfiles } from './source.mjs';
import { ElderEchoService } from './service.mjs';

export function options(args, extraAllowed = []) {
  const result = {};
  const allowed = new Set(['instance', 'mods', 'profiles', 'profile', 'res', 'name', 'data-dir', 'id', 'port',
    'action', 'mod', 'first', 'second', 'keeper', 'backup-id', 'history-uuid', 'target', 'holder-mode', 'confirm',
    'separator-strategy', 'mod-strategy', 'new-mod-state', 'associations', 'restore-plugins', ...extraAllowed]);
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]?.replace(/^--/, '');
    if (!args[index]?.startsWith('--') || !allowed.has(key) || !args[index + 1] || args[index + 1].startsWith('--')) {
      fail('INVALID_ARGUMENT', '参数应为 --名称 值：' + args[index]);
    }
    if (key in result) fail('INVALID_ARGUMENT', '参数重复：' + args[index]);
    result[key] = args[index + 1];
  }
  return result;
}

export const sourceOptions = input => ({ instanceDir: input.instance, modsDir: input.mods,
  profilesDir: input.profiles, profile: input.profile, res: input.res });

export async function runCli(args) {
  const [command = 'help', ...rest] = args, input = options(rest), source = sourceOptions(input);
  const service = new ElderEchoService(input['data-dir']), store = service.store;
  await service.initialize();
  switch (command) {
    case 'profiles': return { profiles: listProfiles(source) };
    case 'scan': return service.scan(source);
    case 'backup': return service.backup(source, input.name);
    case 'list': return { backups: store.list(source) };
    case 'show': return store.read(input.id, source);
    case 'check-source': return store.checkSource(input.id, source);
    case 'recover-identities': return service.identity.recoverAll();
    case 'restore-mod': {
      const restoreOptions = {};
      for (const [argument, field] of [['separator-strategy', 'separatorStrategy'], ['mod-strategy', 'modStrategy'], ['new-mod-state', 'newModState']]) {
        if (input[argument] !== undefined) restoreOptions[field] = input[argument];
      }
      if (input.associations) {
        try { restoreOptions.associations = JSON.parse(input.associations); }
        catch { fail('INVALID_ARGUMENT', '--associations 必须为 JSON 数组'); }
      }
      if (input['restore-plugins'] !== undefined) {
        if (!['yes', 'no'].includes(input['restore-plugins'])) fail('INVALID_ARGUMENT', '--restore-plugins 应为 yes/no');
        restoreOptions.restorePlugins = input['restore-plugins'] === 'yes';
      }
      return service.restoreMods(source, input.id, restoreOptions);
    }
    case 'restore-status': return service.modRestore.pending();
    case 'recover-mod-restore': return service.modRestore.recover(input.id);
    case 'restore-plugins': return service.restorePlugins(source, input.id);
    case 'continue-plugins': return service.continuePlugins(input.id);
    case 'recover-plugin-restore': return service.plugins.transaction.recover(input.id);
    case 'plugin-status': return { transaction: service.plugins.transaction.pending(), attachedTasks: service.plugins.tasks() };
    case 'identity': {
      const request = { action: input.action, name: input.mod, keeper: input.keeper, backupId: input['backup-id'],
        historyUuid: input['history-uuid'], target: input.target, holderMode: input['holder-mode'] };
      if (['swap', 'transfer'].includes(input.action)) request.names = [input.first, input.second];
      else if (input.action === 'initialize' && input.mod) request.names = [input.mod];
      const plan = await service.prepareIdentity(source, request);
      return input.confirm === 'yes' ? service.executeIdentity(plan.planId, { confirmed: true }) : plan;
    }
    case 'help': return { phase: 4, commands: ['profiles', 'scan', 'backup', 'list', 'show', 'check-source', 'identity', 'recover-identities',
      'restore-mod', 'restore-status', 'recover-mod-restore', 'restore-plugins', 'continue-plugins', 'recover-plugin-restore', 'plugin-status'],
      source: '--instance <实例配置目录> --profile <名称> [--mods <MOD目录>] [--profiles <profiles目录>]',
      backups: 'list/show 均须提供来源，只读取所选 Profile 的 ElderEcho 直接目录；JSON文件名就是备份名称',
      identity: '--action initialize|reassign|resolve-duplicate|transfer|swap|inherit；只有显式 --confirm yes 才执行身份写入',
      restore: 'restore-mod --id <备份ID> [--separator-strategy A|B] [--mod-strategy conservative|aggressive] [--new-mod-state preserve|disable]；直接还原 MOD 配置',
      plugins: 'restore-mod --restore-plugins yes：附带插件启停；restore-plugins：独立完整插件配置；continue-plugins --id <附带任务ID>：只续做插件',
      data: '[--data-dir <独立应用数据目录>]', note: 'GUI 与后端已接通。备份存于所选 Profile 的 ElderEcho 目录，程序偏好存于应用数据目录，识别码登记存于实例的 ElderEcho 目录。插件恢复支持 MO2 2.4.4／2.5.2 的 Skyrim Special Edition 实例。' };
    default: fail('INVALID_ARGUMENT', '未知命令：' + command);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runCli(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(JSON.stringify(errorResult(error), null, 2)); process.exitCode = 1; }
}
