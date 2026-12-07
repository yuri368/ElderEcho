import fs from 'node:fs';
import path from 'node:path';
import { fail } from './errors.mjs';
import { assertDataOutsideSource, atomicJson } from './app-data.mjs';
import { validUuid } from './text.mjs';
import { validPersonalPrefix } from './source.mjs';

const defaults = () => ({ source: null, preferences: { separatorStrategy: 'A', modStrategy: 'conservative',
  newModState: 'preserve', restorePlugins: false, nameStrategy: 'current' }, selectedBackupId: null, associations: [] });
const string = value => typeof value === 'string' && value.length <= 32767 && !/[\x00\r\n]/.test(value);

// Layout is independent of source/restore settings and never advances their revision.
export class UiLayoutStore {
  constructor(dataDir) { this.file = path.join(dataDir, 'ui-layout.json'); }
  validate(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'batchRatio') ||
      !Number.isFinite(value.batchRatio) || value.batchRatio < 0.1 || value.batchRatio > 0.9) {
      fail('UI_LAYOUT_INVALID', '列表高度设置无效');
    }
    return { batchRatio: value.batchRatio };
  }
  read() {
    try { return this.validate(JSON.parse(fs.readFileSync(this.file, 'utf8'))); }
    catch (error) {
      if (error.code === 'ENOENT' || error.code === 'UI_LAYOUT_INVALID' || error instanceof SyntaxError) return { batchRatio: 0.36 };
      throw error;
    }
  }
  write(value) { const result = this.validate(value); atomicJson(this.file, result); return result; }
}

export class UiStateStore {
  constructor(dataDir) { this.file = path.join(dataDir, 'ui-state.json'); }
  validate(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key =>
      !['source', 'preferences', 'selectedBackupId', 'associations'].includes(key))) fail('UI_STATE_INVALID', '界面配置字段无效');
    const result = { ...defaults(), ...value };
    const p = result.preferences;
    if (!p || Object.keys(p).some(key => !['separatorStrategy', 'modStrategy', 'newModState', 'restorePlugins', 'nameStrategy'].includes(key)) ||
      !['A', 'B'].includes(p.separatorStrategy) || !['conservative', 'aggressive'].includes(p.modStrategy) ||
      !['preserve', 'disable'].includes(p.newModState) || typeof p.restorePlugins !== 'boolean' ||
      p.nameStrategy !== undefined && !['current', 'historical'].includes(p.nameStrategy)) fail('UI_STATE_INVALID', '全局策略配置无效');
    result.preferences = { ...p, nameStrategy: p.nameStrategy || 'current' };
    if (result.selectedBackupId !== null && !validUuid(result.selectedBackupId)) fail('UI_STATE_INVALID', '所选备份 ID 无效');
    if (!Array.isArray(result.associations) || result.associations.length > 10000) fail('UI_STATE_INVALID', '分隔符关联格式无效');
    const historical = new Set(), current = new Set();
    for (const pair of result.associations) {
      if (!pair || Object.keys(pair).sort().join(',') !== 'current,historical' ||
        ![pair.historical, pair.current].every(name => string(name) && name.endsWith('_separator') && !/[\\/:<>"|?*]/.test(name)) ||
        historical.has(pair.historical.toLowerCase()) || current.has(pair.current.toLowerCase())) fail('UI_STATE_INVALID', '分隔符关联必须一对一');
      historical.add(pair.historical.toLowerCase()); current.add(pair.current.toLowerCase());
    }
    if (result.source !== null) {
      const source = result.source;
      if (!source || Object.keys(source).some(key => !['instanceDir', 'modsDir', 'profilesDir', 'profile', 'res'].includes(key)) ||
        !['modsDir', 'profilesDir', 'profile'].every(key => string(source[key])) ||
        (source.instanceDir !== undefined && !string(source.instanceDir)) ||
        /[\\/:<>"|?*]/.test(source.profile) || /[. ]$/.test(source.profile) || ['.', '..'].includes(source.profile) ||
        (source.res !== undefined && !validPersonalPrefix(source.res))) fail('UI_STATE_INVALID', '来源配置无效');
      for (const key of ['instanceDir', 'modsDir', 'profilesDir']) if (source[key] && !path.isAbsolute(source[key])) fail('UI_STATE_INVALID', '请选择绝对路径');
      // Partial paths may be saved while a user fills the form; they never initiate a scan or write.
      const instanceDir = source.instanceDir || (source.profilesDir ? path.dirname(source.profilesDir) : null);
      if (instanceDir && source.modsDir && source.profilesDir) {
        const resolve = value => fs.existsSync(value) ? fs.realpathSync.native(value) : value;
        assertDataOutsideSource(this.file, {
        instanceDir, modsDir: source.modsDir, profilesDir: source.profilesDir,
        profileDir: path.join(source.profilesDir, source.profile || '__unselected_profile__')
        });
        assertDataOutsideSource(this.file, { instanceDir: resolve(instanceDir), modsDir: resolve(source.modsDir),
          profilesDir: resolve(source.profilesDir), profileDir: resolve(path.join(source.profilesDir, source.profile || '__unselected_profile__')) });
      }
    }
    return structuredClone(result);
  }
  read() {
    try { return this.validate(JSON.parse(fs.readFileSync(this.file, 'utf8'))); }
    catch (error) { if (error.code === 'ENOENT') return defaults(); fail('UI_STATE_INVALID', '已保存的界面配置无法读取，请检查应用数据目录', { cause: error.message }); }
  }
  write(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        (value.preferences !== undefined && (!value.preferences || typeof value.preferences !== 'object' || Array.isArray(value.preferences)))) {
      fail('UI_STATE_INVALID', '界面配置必须为对象');
    }
    const previous = this.read(), next = this.validate({ ...previous, ...value,
      preferences: { ...previous.preferences, ...(value.preferences || {}) } });
    const sourceKey = s => JSON.stringify(s && [s.instanceDir || '', s.modsDir, s.profilesDir, s.profile, s.res || '368']);
    if (sourceKey(previous.source) !== sourceKey(next.source) || previous.selectedBackupId !== next.selectedBackupId) {
      // A supplied explicit new relationship set can be saved with a freshly selected source/backup;
      // an omitted set must never leak over from the old selection.
      if (!Object.hasOwn(value, 'associations')) next.associations = [];
    }
    atomicJson(this.file, next); return next;
  }
}
