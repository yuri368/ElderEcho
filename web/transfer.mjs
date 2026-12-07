const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];

const iconPaths = {
  leaf: '<path d="M20 4C13 3 6 7 6 15c0 2 1 4 4 4 7 0 12-7 10-15z"/><path d="M5 21c3-7 7-10 13-14"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v11H3z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 8a8 8 0 0 1 13-1l1 5M4 12l1 5a8 8 0 0 0 13-1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7h.01"/>',
  cube: '<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="M3 7v10l9 5 9-5V7M12 12v10"/>',
  image: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5"/>'
};

function icon(name) {
  return '<span class="ico" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    iconPaths[name] + '</svg></span>';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

all('[data-icon]').forEach(element => {
  element.innerHTML = icon(element.dataset.icon);
});

const state = {
  mode: 'export', source: null, preview: null, loading: false, error: '',
  paths: { export: '', import: '' }, collapsed: new Set(), epoch: 0, controller: null,
  operationJob: null, operationStarting: false, operationCancelling: false, operationConnectionError: false, importPlan: null,
  visual: { export: visualState(), import: { ...visualState(), packageDir: '' } }, picking: false
};
function visualState() {
  return { gameDir: '', selections: [], actions: {}, candidates: [], warnings: [], categories: [], loading: false, request: 0 };
}
const visualCategories = { enb: 'ENB 配置', reshade: 'ReShade 预设', resources: '关联资源' };
const visualInputs = { enb: '#visualEnb', reshade: '#visualReshade', resources: '#visualResources' };
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('elderecho-ui') : null;
const windowId = crypto.randomUUID();
let operationPollTimer, operationPulse, operationBusy = false;
const displayGroup = name => name.replace(/_separator$/, '');
const technical = value => '<span class="notranslate technical" translate="no">' + escapeHtml(value) + '</span>';

function bytes(value) {
  if (value < 1024) return value + ' B';
  const power = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return (value / 1024 ** power).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' ' + ['B', 'KB', 'MB', 'GB'][power];
}

async function api(route, input, signal) {
  const options = { signal, cache: 'no-store' };
  if (input !== undefined) Object.assign(options, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ElderEcho-Request': '1' },
    body: JSON.stringify(input)
  });
  const response = await fetch(route, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || data.code || '读取失败，请重试');
    error.code = data.code;
    throw error;
  }
  return data;
}

function toast(message) {
  clearTimeout(toast.timer);
  $('#transferToast').textContent = message;
  $('#transferToast').hidden = false;
  toast.timer = setTimeout(() => { $('#transferToast').hidden = true; }, 3500);
}

function dialog(title, body) {
  $('#exportResultActions').hidden = true;
  $('#importResultActions').hidden = true;
  $('#importConfirmActions').hidden = true;
  $('#dismissModal').hidden = false;
  $('#dialogHeading').textContent = title;
  $('#modalBody').innerHTML = body;
  if (!$('#transferDialog').open) $('#transferDialog').showModal();
}

function invalidate() {
  state.epoch++;
  state.controller?.abort();
  state.controller = null;
  state.loading = false;
  state.preview = null;
  state.error = '';
  state.importPlan = null;
  $('#transferDialog').close();
}

function importPackageKey(value) {
  return value.trim().replaceAll('\\', '/').replace(/([^:/])\/+$/, '$1').toLowerCase();
}

function bindImportVisual(packageDir) {
  const visual = state.visual.import;
  if (importPackageKey(visual.packageDir) === importPackageKey(packageDir)) return;
  Object.assign(visual, { packageDir, selections: [], actions: {}, candidates: [], warnings: [], categories: [] });
  saveVisualOptions();
}

function visualOptions() {
  const visual = state.visual[state.mode];
  if (!visual.selections.length) return undefined;
  return state.mode === 'export'
    ? { gameDir: visual.gameDir.trim(), selections: visual.selections.map(({ path, category }) => ({ path, category })) }
    : { gameDir: visual.gameDir.trim(), selectedPaths: visual.selections.map(item => item.path), actions: { ...visual.actions } };
}

function executableVisualFiles() {
  return state.preview?.visualConfig?.files?.filter(file => file.action !== 'skip').length || 0;
}

function hasTransferContent() {
  const rules = state.preview?.projectRules;
  return Boolean((rules && (state.mode === 'export' || rules.action === 'create')) || state.preview?.totals.mods || executableVisualFiles() || state.preview?.visualConfig?.directories?.length);
}

function visualLocked() {
  return operationIsRunning() || state.loading || state.picking || Boolean(state.importPlan) || state.visual[state.mode].loading;
}

function renderVisual() {
  const visual = state.visual[state.mode], importing = state.mode === 'import', locked = visualLocked();
  $('#visualGameLabel').textContent = importing ? '目标游戏目录' : '来源游戏目录';
  $('#visualGameDir').value = visual.gameDir;
  $('#visualGameDir').placeholder = importing ? '选择画面文件的目标游戏目录' : '选择包含画面配置的游戏目录';
  $('#visualGameDir').disabled = locked;
  $('#chooseVisualGame').disabled = locked;
  $('#visualFiles').disabled = locked;
  for (const [category, selector] of Object.entries(visualInputs)) {
    $(selector).checked = visual.categories.includes(category);
    $(selector).disabled = locked;
  }
  $('#visualSelection').textContent = visual.selections.length ? '已选 ' + visual.selections.length + ' 项' : '未选择';
  const plan = state.preview?.visualConfig;
  $('#visualNote').textContent = visual.loading ? '正在读取画面配置候选…' : plan?.files?.length
    ? plan.files.length + ' 个画面文件 · ' + bytes(plan.files.reduce((sum, file) => sum + file.bytes, 0)) + (importing ? ' · 同名文件按逐文件策略处理' : '')
    : visual.selections.length ? '范围已调整，刷新预览后核对实际文件。'
      : importing ? '先读取导出包，再勾选需要导入的文件。' : '选择游戏目录后，可查看候选文件并增删迁移范围。';
}

function updateVisualSelection() {
  const visual = state.visual[state.mode];
  visual.categories = Object.keys(visualCategories).filter(category => visual.selections.some(item => item.category === category));
  invalidate();
  saveVisualOptions();
  render();
}

async function readVisualCandidates() {
  const mode = state.mode, visual = state.visual[mode];
  if (mode !== 'export' || !visual.gameDir.trim()) return;
  const request = ++visual.request, gameDir = visual.gameDir.trim();
  visual.loading = true;
  render();
  try {
    const result = await api('/api/transfer/visual-candidates', { gameDir });
    if (visual.request !== request || visual.gameDir.trim() !== gameDir) return;
    visual.candidates = result.candidates || [];
    visual.warnings = [...(result.warnings || []), ...(result.externalReferences || []).map(value => '外部引用 ' + referenceText(value)), ...(result.missingReferences || []).map(value => '缺失引用 ' + referenceText(value))];
    const selected = new Map(visual.selections.map(item => [item.path, item]));
    for (const item of visual.candidates) if (visual.categories.includes(item.category)) selected.set(item.path, { path: item.path, category: item.category });
    visual.selections = [...selected.values()];
  } catch (error) {
    if (visual.request === request) visual.warnings = [error.message];
  } finally {
    if (visual.request === request) { visual.loading = false; render(); }
  }
}

function referenceText(value) {
  return typeof value === 'string' ? value : value.path || value.reference || value.message || JSON.stringify(value);
}

function acceptVisualAvailable(preview) {
  const visual = state.visual[state.mode], available = preview.visualConfig?.available;
  if (state.mode !== 'import' || !available) return;
  visual.candidates = [...(available.directories || []).map(item => ({ ...item, type: 'directory' })), ...(available.files || []).map(item => ({ ...item, type: 'file' }))];
  visual.selections = visual.selections.map(item => ({ ...item,
    category: visual.candidates.find(candidate => candidate.path === item.path)?.category || item.category }));
  visual.categories = Object.keys(visualCategories).filter(category => visual.selections.some(item => item.category === category));
  saveVisualOptions();
  visual.warnings = preview.visualConfig.warnings || [];
}

function visualPathSelected(path) {
  const visual = state.visual[state.mode], plan = state.preview?.visualConfig;
  const directories = [...visual.candidates.filter(item => item.type === 'directory'), ...(plan?.directories || [])];
  const target = path.toLocaleLowerCase();
  return visual.selections.some(item => item.path.toLocaleLowerCase() === target ||
    directories.some(directory => directory.path === item.path) && target.startsWith(item.path.toLocaleLowerCase().replace(/\/$/, '') + '/'));
}

function removeVisualPath(path) {
  const visual = state.visual[state.mode], files = state.preview?.visualConfig?.files || visual.candidates.filter(item => item.type === 'file');
  const target = path.toLocaleLowerCase();
  visual.selections = visual.selections.flatMap(item => {
    const selected = item.path.toLocaleLowerCase();
    if (selected === target || selected.startsWith(target.replace(/\/$/, '') + '/')) return [];
    if (!target.startsWith(selected.replace(/\/$/, '') + '/')) return [item];
    return files.filter(file => {
      const relative = file.path.toLocaleLowerCase();
      return relative.startsWith(selected.replace(/\/$/, '') + '/') && relative !== target && !relative.startsWith(target.replace(/\/$/, '') + '/');
    })
      .map(({ path, category }) => ({ path, category }));
  });
}

function showVisualFiles() {
  const visual = state.visual[state.mode], importing = state.mode === 'import';
  const plan = state.preview?.visualConfig;
  const candidates = new Map(visual.candidates.map(item => [item.path, item]));
  for (const item of visual.selections) if (!candidates.has(item.path)) candidates.set(item.path, {
    ...item, type: plan?.directories?.some(directory => directory.path === item.path) ? 'directory' : 'file'
  });
  for (const item of plan?.files || []) if (!candidates.has(item.path)) candidates.set(item.path, { ...item, type: 'file' });
  const rows = [...candidates.values()].map(item => {
    const selected = visualPathSelected(item.path);
    const file = plan?.files?.find(file => file.path === item.path);
    const policy = visual.actions[item.path] || 'skip';
    return '<div class="visual-file-row"><label class="visual-file-choice"><input type="checkbox" data-visual-path="' + escapeHtml(item.path) + '" data-visual-category="' + item.category + '"' + (selected ? ' checked' : '') + '>' + icon(item.type === 'directory' ? 'folder' : 'file') + '<span class="notranslate" translate="no">' + escapeHtml(item.path) + '</span></label>' +
      '<span class="visual-file-meta">' + escapeHtml(visualCategories[item.category] || item.category) + (file ? ' · ' + bytes(file.bytes) + ' · ' + ({ add: '新增', skip: '跳过', replace: '保存副本后替换' }[file.action] || '') : item.type === 'directory' ? ' · 目录' : '') + '</span>' +
      (importing && item.type !== 'directory' ? '<select data-visual-policy="' + escapeHtml(item.path) + '" aria-label="' + escapeHtml(item.path) + ' 同名处理"><option value="skip"' + (policy === 'skip' ? ' selected' : '') + '>同名保留目标</option><option value="replace"' + (policy === 'replace' ? ' selected' : '') + '>保存副本后替换</option></select>' : '') +
      '<button class="text-button" data-remove-visual="' + escapeHtml(item.path) + '"' + (!selected ? ' disabled' : '') + ' aria-label="移除 ' + escapeHtml(item.path) + '">移除</button></div>';
  }).join('');
  const planned = plan?.files || [];
  dialog('画面配置文件', '<p>' + (importing ? '勾选需要导入的相对路径。同名默认保留目标，替换前会保存目标副本。' : '勾选需要导出的相对路径，可添加配置文件或关联资源目录。') + '</p>' +
    '<div class="visual-file-list">' + (rows || '<p>尚无候选文件。' + (importing ? '请先读取包含画面配置的导出包。' : '请先选择来源游戏目录，或添加相对路径。') + '</p>') + '</div>' +
    (!importing ? '<div class="visual-add-row"><input id="visualRelativePath" class="notranslate" translate="no" placeholder="相对路径，如 enbseries.ini" aria-label="新增相对路径"><select id="visualAddCategory" aria-label="新增路径分类">' + Object.entries(visualCategories).map(([value, label]) => '<option value="' + value + '">' + label + '</option>').join('') + '</select><button class="secondary" id="addVisualPath">添加</button></div>' : '') +
    (planned.length ? '<details class="visual-plan" open><summary>逐文件预览 · ' + planned.length + ' 文件</summary>' + planned.map(file => '<div class="config-file">' + technical(file.path) + '<span>' + bytes(file.bytes) + (importing ? ' · ' + ({ add: '新增', skip: '跳过', replace: '保存副本后替换' }[file.action] || '') : '') + '</span>' +
      (importing && file.action !== 'add' ? '<select data-visual-policy="' + escapeHtml(file.path) + '" aria-label="' + escapeHtml(file.path) + ' 同名处理"><option value="skip"' + (visual.actions[file.path] !== 'replace' ? ' selected' : '') + '>同名保留目标</option><option value="replace"' + (visual.actions[file.path] === 'replace' ? ' selected' : '') + '>保存副本后替换</option></select>' : '') + '</div>').join('') + '</details>' : '<p class="visual-note">调整范围后点击“刷新文件预览”，核对实际文件与目标状态。</p>') +
    (visual.warnings.length ? '<ul class="detail-list visual-warnings">' + visual.warnings.map(warning => '<li>' + escapeHtml(referenceText(warning)) + '</li>').join('') + '</ul>' : '') +
    '<div class="visual-preview-action"><button class="secondary" id="refreshVisualPreview">刷新文件预览</button></div>');
  for (const element of all('[data-visual-path]')) {
    const relative = element.dataset.visualPath.toLocaleLowerCase().replace(/\/$/, '');
    element.indeterminate = !visualPathSelected(element.dataset.visualPath) && visual.selections.some(item => item.path.toLocaleLowerCase().startsWith(relative + '/'));
    element.onchange = () => {
    if (visualLocked()) return;
    removeVisualPath(element.dataset.visualPath);
    if (element.checked) visual.selections.push({ path: element.dataset.visualPath, category: element.dataset.visualCategory });
    updateVisualSelection(); showVisualFiles();
    };
  }
  for (const element of all('[data-remove-visual]')) element.onclick = () => {
    if (visualLocked()) return;
    removeVisualPath(element.dataset.removeVisual);
    updateVisualSelection(); showVisualFiles();
  };
  for (const element of all('[data-visual-policy]')) element.onchange = () => {
    if (visualLocked()) return;
    visual.actions[element.dataset.visualPolicy] = element.value;
    updateVisualSelection(); showVisualFiles();
  };
  if (!importing) $('#addVisualPath').onclick = () => {
    if (visualLocked()) return;
    const path = $('#visualRelativePath').value.trim().replaceAll('\\', '/');
    if (!path || /^(?:[a-z]:|\/)|(^|\/)\.\.(\/|$)/i.test(path)) { toast('请输入游戏目录内的相对路径'); return; }
    const category = $('#visualAddCategory').value;
    visual.selections = visual.selections.filter(item => item.path.toLocaleLowerCase() !== path.toLocaleLowerCase());
    visual.selections.push({ path, category });
    updateVisualSelection(); showVisualFiles();
  };
  $('#refreshVisualPreview').onclick = async () => {
    if (visualLocked()) return;
    await refreshPreview();
    showVisualFiles();
  };
}

function rowHtml(mod, index) {
  const name = '<span class="transfer-name notranslate" translate="no" title="' + escapeHtml(mod.name) + '">' + escapeHtml(mod.name) + '</span>';
  const uuid = '<span class="transfer-uuid notranslate" translate="no" title="' + escapeHtml(mod.uuid || '缺少 UUID') + '">' + escapeHtml(mod.uuid?.slice(0, 8) || '—') + '</span>';
  const stats = (mod.complete ? '' : '至少 ') + mod.files + ' 文件 · ' + bytes(mod.bytes);
  const status = state.mode === 'import' ? (mod.importName !== mod.name ? '重名已调整' : '禁用') : (mod.enabled ? '来源启用' : '来源禁用');
  const warning = mod.warnings.length > 0;
  const statusHtml = warning
    ? '<button class="text-button transfer-state warning" data-mod-detail="' + index + '" title="' + escapeHtml(mod.warnings.join('\n')) + '">' + escapeHtml(mod.warnings[0].split('：')[0]) + '</button>'
    : '<span class="transfer-state ' + (mod.enabled && state.mode === 'export' ? 'source-enabled' : '') + '">' + status + '</span>';
  const values = state.mode === 'import'
    ? [icon('cube'), name, '<span class="name-arrow">' + icon('right') + '</span>',
      '<span class="transfer-name transfer-target notranslate" translate="no" title="' + escapeHtml(mod.importName) + '">' + escapeHtml(mod.importName) + '</span>', uuid, statusHtml]
    : [icon('cube'), name, uuid, '<span class="transfer-files" title="' + stats + '">' + stats + '</span>', statusHtml];
  return '<div class="transfer-mod" title="' + escapeHtml(stats) + '">' + values.join('') + '</div>';
}

function render() {
  const importing = state.mode === 'import', preview = state.preview;
  const running = operationIsRunning(), locked = running || Boolean(state.importPlan) || state.picking || state.visual[state.mode].loading;
  $('#transferWindow').classList.toggle('is-import', importing);
  for (const mode of ['export', 'import']) {
    const selected = state.mode === mode, tab = $('#' + mode + 'Tab');
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    tab.disabled = locked || state.loading;
  }
  $('#transferPanel').setAttribute('aria-labelledby', state.mode + 'Tab');
  $('#packagePathLabel').textContent = importing ? '从目录导入' : '导出到';
  $('#packagePath').placeholder = importing ? '选择包含 export.json 的导出目录' : '选择临时存放目录';
  $('#sourceLabel').textContent = importing ? '目标 MOD' : '来源 MOD';
  $('#modsPath').textContent = state.source?.modsDir || '请先在工作台选择 MOD 文件夹和 Profile';
  $('#modsPath').title = state.source?.modsDir || '';
  $('#prefixLabel').textContent = preview?.prefix || state.source?.res || '—';
  $('#prefixCaption').textContent = importing && preview ? '导出前缀' : '个人前缀';
  $('#prefixLabel').title = '当前配置的个人前缀为 ' + (state.source?.res || '尚未选择');
  $('#profileSummary').textContent = (importing ? '目标配置  ' : '来源配置  ') + (state.source?.profile || '尚未选择');
  $('#profileSummary').title = state.source?.profile || '';
  $('#listTitle').textContent = importing ? '导入预览' : '导出内容';
  $('#importNotice').hidden = !importing;
  $('#previewCard').setAttribute('aria-busy', String(state.loading));
  $('#refreshPreview').disabled = state.loading || locked;
  $('#packagePath').disabled = locked || state.loading;
  $('#choosePackage').disabled = locked || state.loading;
  $('#startExport').hidden = importing || running;
  $('#startExport').disabled = locked || state.loading || !hasTransferContent();
  $('#startImport').hidden = !importing || running;
  $('#startImport').disabled = locked || state.loading || !hasTransferContent() || !preview?.previewToken;
  $('#profileFiles').disabled = !preview || Boolean(state.importPlan);
  $('#previewDetails').disabled = Boolean(state.importPlan);
  $('#scopeHelp').disabled = Boolean(state.importPlan);
  $('#tableHeading').innerHTML = importing
    ? '<span></span><span>来源 MOD</span><span></span><span>导入名称</span><span>UUID</span><span>提示</span>'
    : '<span></span><span>个人 MOD</span><span>UUID</span><span>文件数与大小</span><span>来源状态</span>';
  const warnings = preview ? [...preview.warnings, ...(preview.visualConfig?.warnings || []), ...preview.groups.flatMap(group => group.mods.flatMap(mod => mod.warnings))] : [];
  $('#previewWarning').hidden = warnings.length === 0;
  $('#warningText').textContent = warnings.length + ' 项提示' + (preview?.totals.identityIssues ? ' · ' + preview.totals.identityIssues + ' 个 MOD 需要维护识别码' : '');
  $('#sizeSummary').textContent = preview ? (preview.totals.complete ? '' : '至少 ') + bytes(preview.totals.bytes) : '';
  const found = preview?.profileFiles.filter(file => file.present).length;
  $('#configCopy').textContent = preview ? '来源 Profile 配置 ' + found + ' / 4 份' + (preview.projectRules ? ' · 项目规则 AGENTS.md' : '') : '四份 Profile 原始配置';
  $('#operationNote').textContent = state.loading ? '正在读取文件与目录…' : state.error ? '读取失败，可刷新重试' : importing ? '导入后全部禁用' : '以复制方式导出';
  renderOperationProgress();
  renderVisual();
  if (!preview) {
    $('#listCount').textContent = '';
    const message = running ? '正在' + (state.mode === 'import' ? '导入' : '导出') + '个人 MOD，可在底部查看进度' : state.loading ? '正在读取个人 MOD 和文件统计…' : state.error || (importing ? '选择导出目录，读取个人 MOD 与分组预览' : '选择当前 Profile 后，点击“刷新预览”');
    $('#transferList').innerHTML = '<div class="empty-list' + (state.error ? ' error' : '') + '" role="status">' + escapeHtml(message) + '</div>';
    return;
  }
  const query = $('#listQuery').value.trim().toLocaleLowerCase(), mods = preview.groups.flatMap(group => group.mods);
  const modIndices = new Map(mods.map((mod, index) => [mod, index]));
  let count = 0, groupCount = 0;
  const output = preview.groups.map((group, groupIndex) => {
    const groupMatch = [group.name, group.importName || ''].some(name => name.toLocaleLowerCase().includes(query));
    const visible = group.mods.filter(mod => groupMatch || [mod.name, mod.importName || '', mod.uuid || ''].some(name => name.toLocaleLowerCase().includes(query)));
    if (!visible.length) return '';
    count += visible.length;
    groupCount++;
    const collapsed = state.collapsed.has(groupIndex), groupName = displayGroup(group.name);
    return '<section><button class="transfer-group" data-group="' + groupIndex + '" aria-expanded="' + !collapsed + '">' + icon(collapsed ? 'right' : 'down') +
      '<strong class="notranslate" translate="no" title="' + escapeHtml(groupName) + '">' + escapeHtml(groupName) + '</strong>' +
      (importing ? '<span class="name-arrow">' + icon('right') + '</span><span class="group-rename notranslate" translate="no" title="' + escapeHtml(group.importName) + '">' + escapeHtml(displayGroup(group.importName)) + '</span>' : '') +
      '<span class="group-count">' + visible.length + '</span></button>' + (collapsed ? '' : visible.map(mod => rowHtml(mod, modIndices.get(mod))).join('')) + '</section>';
  }).join('');
  $('#listCount').textContent = count + ' 个 MOD · ' + groupCount + ' 个分组';
  $('#transferList').innerHTML = output || '<div class="empty-list">' + (query ? '没有匹配的 MOD 或分隔符' : importing ? '导出清单没有可导入的 MOD' : '此配置没有符合个人前缀的 MOD') + '</div>';
}

async function refreshPreview() {
  if (operationIsRunning()) return;
  invalidate();
  const epoch = state.epoch, mode = state.mode;
  const packageDir = state.paths.import.trim();
  if (mode === 'import') bindImportVisual(packageDir);
  const controller = state.controller = new AbortController();
  state.loading = true;
  render();
  try {
    const ui = await api('/api/ui/state', undefined, controller.signal);
    if (epoch !== state.epoch) return;
    state.source = ui.source;
    if (!ui.source) throw new Error('请先在工作台选择 MOD 文件夹、profiles 文件夹和当前配置');
    if (mode === 'import' && !packageDir) return;
    const preview = await api('/api/transfer/' + mode + '-preview', {
      source: ui.source, ...(mode === 'import' ? { packageDir } : {}),
      ...(visualOptions() ? { visualConfig: visualOptions() } : {})
    }, controller.signal);
    if (epoch !== state.epoch) return;
    state.preview = preview;
    acceptVisualAvailable(preview);
    state.collapsed.clear();
  } catch (error) {
    if (epoch !== state.epoch || error.name === 'AbortError') return;
    state.error = error.message;
  } finally {
    if (epoch === state.epoch) { state.loading = false; state.controller = null; render(); }
  }
}

function setMode(mode) {
  if (state.mode === mode || visualLocked()) return;
  invalidate();
  state.mode = mode;
  $('#packagePath').value = state.paths[mode];
  $('#listQuery').value = '';
  refreshPreview();
}

$('#exportTab').onclick = () => setMode('export');
$('#importTab').onclick = () => setMode('import');
for (const mode of ['export', 'import']) $('#' + mode + 'Tab').onkeydown = event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  setMode(event.key === 'Home' ? 'export' : event.key === 'End' ? 'import' : mode === 'export' ? 'import' : 'export');
  $('#' + state.mode + 'Tab').focus();
};
$('#refreshPreview').onclick = refreshPreview;
function saveVisualOptions() {
  try {
    window.sessionStorage?.setItem('elderecho-transfer-visual', JSON.stringify(Object.fromEntries(['export', 'import'].map(mode => {
      const { gameDir, selections, actions, categories, packageDir } = state.visual[mode];
      return [mode, { gameDir, selections, actions, categories, packageDir }];
    }))));
  } catch { /* The current window retains options when browser storage is unavailable. */ }
}
try {
  const saved = JSON.parse(window.sessionStorage?.getItem('elderecho-transfer-visual') || 'null');
  for (const mode of ['export', 'import']) if (saved?.[mode] && typeof saved[mode].gameDir === 'string' && Array.isArray(saved[mode].selections)) {
    if (mode === 'import' && typeof saved.import.packageDir !== 'string') {
      state.visual.import.gameDir = saved.import.gameDir;
      continue;
    }
    Object.assign(state.visual[mode], saved[mode]);
  }
  state.paths.import = state.visual.import.packageDir;
} catch { /* Ignore an unreadable saved window preference. */ }
for (const [category, selector] of Object.entries(visualInputs)) $(selector).onchange = () => {
  if (visualLocked()) return;
  const visual = state.visual[state.mode], checked = $(selector).checked;
  visual.selections = visual.selections.filter(item => item.category !== category);
  visual.categories = visual.categories.filter(value => value !== category);
  if (checked) {
    visual.categories.push(category);
    visual.selections.push(...visual.candidates.filter(item => item.category === category &&
      (state.mode === 'export' || item.type !== 'directory' || !visual.candidates.some(other => other.path.startsWith(item.path.replace(/\/$/, '') + '/'))))
      .map(({ path, category }) => ({ path, category })));
  }
  invalidate(); saveVisualOptions(); render();
};
$('#visualGameDir').oninput = () => {
  if (visualLocked()) return;
  const visual = state.visual[state.mode];
  visual.gameDir = $('#visualGameDir').value;
  visual.request++;
  visual.candidates = [];
  visual.warnings = [];
  invalidate(); saveVisualOptions(); render();
};
$('#visualGameDir').onchange = async () => {
  if (visualLocked()) return;
  if (state.mode === 'export') await readVisualCandidates();
  saveVisualOptions();
  await refreshPreview();
};
$('#visualGameDir').onkeydown = event => { if (event.key === 'Enter') $('#visualGameDir').onchange(); };
$('#chooseVisualGame').onclick = async () => {
  if (visualLocked()) return;
  const mode = state.mode, visual = state.visual[mode];
  state.picking = true; render();
  try {
    const request = { kind: 'game', initialPath: visual.gameDir };
    const answer = window.elderEchoDesktop ? await window.elderEchoDesktop.pickFolder(request) : await api('/api/ui/browse', request);
    if (!answer.path || mode !== state.mode) return;
    visual.gameDir = answer.path;
    visual.request++;
    visual.candidates = [];
    visual.warnings = [];
    invalidate(); saveVisualOptions();
  } catch (error) { toast(error.message + '，也可直接粘贴目录路径'); }
  finally { state.picking = false; render(); }
  if (visual.gameDir && mode === state.mode) {
    if (mode === 'export') await readVisualCandidates();
    saveVisualOptions();
    await refreshPreview();
  }
};
$('#visualFiles').onclick = () => { if (!visualLocked()) showVisualFiles(); };
$('#packagePath').oninput = () => {
  const mode = state.mode, value = $('#packagePath').value;
  if (mode === 'import' && importPackageKey(value) === importPackageKey(state.paths.import)) return;
  state.paths[mode] = value;
  if (mode === 'import') { invalidate(); render(); }
};
$('#packagePath').onchange = () => { if (state.mode === 'import' && !state.preview) return refreshPreview(); };
$('#packagePath').onkeydown = event => { if (event.key === 'Enter') refreshPreview(); };
$('#choosePackage').onclick = async () => {
  if (visualLocked()) return;
  const mode = state.mode, button = $('#choosePackage');
  const epoch = state.epoch;
  state.picking = true;
  render();
  const previousTitle = document.title;
  document.title = 'ElderEcho · ' + (mode === 'export' ? '选择导出目录' : '选择导入目录');
  try {
    const request = { kind: mode, initialPath: state.paths[mode] };
    const answer = window.elderEchoDesktop ? await window.elderEchoDesktop.pickFolder(request) : await api('/api/ui/browse', request);
    if (epoch !== state.epoch || !answer.path) return;
    if (mode === 'import' && state.preview && importPackageKey(answer.path) === importPackageKey(state.paths.import)) return;
    state.paths[mode] = answer.path;
    $('#packagePath').value = answer.path;
    state.picking = false;
    await refreshPreview();
  } catch (error) { toast(error.message + '，也可直接粘贴目录路径'); }
  finally { state.picking = false; button.disabled = operationIsRunning(); document.title = previousTitle; render(); }
};
$('#listQuery').oninput = render;
$('#transferList').onclick = event => {
  const group = event.target.closest('[data-group]');
  if (group) {
    const index = Number(group.dataset.group);
    state.collapsed.has(index) ? state.collapsed.delete(index) : state.collapsed.add(index);
    render();
    $('#transferList').querySelector('[data-group="' + index + '"]')?.focus({ preventScroll: true });
    return;
  }
  const detail = event.target.closest('[data-mod-detail]');
  const mod = detail && state.preview?.groups.flatMap(group => group.mods)[Number(detail.dataset.modDetail)];
  if (mod) dialog('MOD 预览提示', '<p>' + technical(mod.name) + '</p><ul class="detail-list">' + mod.warnings.map(warning => '<li>' + escapeHtml(warning) + '</li>').join('') + '</ul>');
};
$('#profileFiles').onclick = () => {
  if (!state.preview) return;
  const rules = state.preview.projectRules;
  dialog('来源配置与项目规则', '<p>四份原始配置供后续整理时对照。程序导入时读取 modlist.txt 中的个人 MOD 分组与顺序。</p>' +
    (rules ? '<p><b>项目规则 AGENTS.md：</b>' + escapeHtml(rules.message || ('随包导出 ' + rules.source)) + '</p>' : '') +
    state.preview.profileFiles.map(file => '<div class="config-file">' + technical(file.name) + '<span>' + (file.present ? bytes(file.bytes) : '来源缺失') + '</span></div>').join(''));
};
$('#previewDetails').onclick = () => {
  if (!state.preview) return;
  const preview = state.preview, warnings = [...preview.warnings, ...(preview.visualConfig?.warnings || []).map(referenceText), ...preview.groups.flatMap(group => group.mods.flatMap(mod => mod.warnings.map(warning => mod.name + ' · ' + warning)))];
  dialog('预览提示', '<p>识别码问题可在导入后通过维护界面处理。文件统计不完整时会显示已读取的部分。</p><ul class="detail-list">' + warnings.map(warning => '<li>' + escapeHtml(warning) + '</li>').join('') + '</ul>');
};
$('#scopeHelp').onclick = () => dialog('个人 MOD 迁移', '<p>导出会复制个人前缀命中的 MOD、它们所属的分隔符，以及四份 Profile 原始配置。完成校验后生成 export.json，供导入页读取。</p><p>导入预览使用导出包清单中的范围，显示新名称、分组和禁用状态。目标重名会使用“_导入”及递增序号。导入会复制文件并写入 modlist，来源四份配置供后续整理。插件排序可在导入后使用 LOOT 整理。</p><p>展开画面配置区，可选择 ENB、ReShade 配置及关联资源。请明确选择来源或目标游戏目录，并在“查看文件”中核对相对路径。同名文件默认跳过，选择替换时会先保存目标副本。外部引用和缺失资源会列出提示，机器相关配置需核对后使用。</p><p>搜索用于查找列表条目，导出范围仍为完整个人 MOD 清单。复制期间可取消，发布时会短暂显示“正在完成导出”或“正在写入配置”。</p>');
function closeDialog() {
  state.importPlan = null;
  $('#transferDialog').close();
  render();
}
for (const id of ['closeModal', 'dismissModal', 'returnImport']) $('#' + id).onclick = closeDialog;
$('#transferDialog').oncancel = closeDialog;
if (channel) channel.onmessage = event => {
  if (['configuration', 'changed'].includes(event.data?.type) && !operationIsRunning()) refreshPreview();
};
window.addEventListener('focus', async () => {
  try {
    const epoch = state.epoch, ui = await api('/api/ui/state');
    const sourceChanged = ['instanceDir', 'modsDir', 'profilesDir', 'profile', 'res']
      .some(field => ui.source?.[field] !== state.source?.[field]);
    if (epoch === state.epoch && !operationIsRunning() && sourceChanged) refreshPreview();
  } catch { /* Refresh remains available after a disconnected service. */ }
});
function operationIsRunning() {
  return state.operationStarting || state.operationJob?.busy === true;
}

function synchronizeOperationBusy() {
  const busy = operationIsRunning();
  if (busy === operationBusy) return;
  operationBusy = busy;
  window.elderEchoDesktop?.setBusy(busy);
  channel?.postMessage({ type: 'busy', id: windowId, value: busy });
  clearInterval(operationPulse);
  if (busy) operationPulse = setInterval(() => channel?.postMessage({ type: 'busy', id: windowId, value: true }), 5000);
}

function renderOperationProgress() {
  const running = operationIsRunning(), job = state.operationStarting ? null : state.operationJob;
  const action = (job?.mode || state.mode) === 'import' ? '导入' : '导出';
  $('#transferStageNote').hidden = running;
  $('#exportProgress').hidden = !running;
  $('#cancelExport').hidden = !running;
  $('#cancelExport').disabled = state.operationCancelling || job?.state === 'publishing';
  $('#cancelExport').textContent = state.operationCancelling ? '正在取消…' : '取消' + action;
  $('#viewExportResult').hidden = !job || running;
  $('#viewExportResult').disabled = Boolean(state.importPlan);
  if (!running) return;
  const labels = { preparing: '正在准备' + action, copying: '正在复制', verifying: '正在校验', publishing: action === '导入' ? '正在写入配置' : '正在完成导出' };
  $('#exportPhase').textContent = state.operationConnectionError ? '连接中断，正在读取进度…' : state.operationCancelling ? '正在取消' + action + '…' : labels[job?.state] || '正在开始' + action;
  const done = job?.state === 'verifying' ? job.verifiedFiles : job?.filesDone;
  $('#exportCounts').textContent = job?.totalFiles ? (done || 0) + ' / ' + job.totalFiles + ' 文件 · ' + bytes(job.bytesDone || 0) + ' / ' + bytes(job.totalBytes) : '';
  const progress = $('#exportProgressBar');
  if (job?.totalFiles && job.state !== 'preparing') {
    if (job.state === 'verifying') {
      progress.max = job.totalFiles;
      progress.value = job.verifiedFiles || 0;
    } else if (job.state === 'publishing') {
      progress.max = 1;
      progress.value = 1;
    } else {
      progress.max = job.totalBytes || job.totalFiles;
      progress.value = job.totalBytes ? job.bytesDone : job.filesDone;
    }
    progress.setAttribute('aria-label', job.state === 'verifying' ? '校验进度' : '复制进度');
  } else progress.removeAttribute('value');
  $('#exportCurrentFile').textContent = job?.currentFile || job?.destination || state.paths[state.mode];
  $('#exportCurrentFile').title = $('#exportCurrentFile').textContent;
}

function operationResult() {
  const job = state.operationJob;
  if (!job || job.busy) return;
  const importing = job.mode === 'import', action = importing ? '导入' : '导出';
  const completed = job.state === 'completed', partial = job.state === 'partial';
  const title = action + (completed ? '已完成' : partial ? '部分完成' : job.state === 'cancelled' ? '已取消' : job.state === 'unknown' ? '状态需要核对' : '未完成');
  const warnings = [...new Set([...(job.warnings || []), ...(job.visualConfig?.warnings || [])].map(referenceText))];
  const message = job.message || job.error?.message || '';
  const messageHtml = message && message !== title && message !== '个人 MOD ' + action + '完成' ? '<p>' + escapeHtml(message) + '</p>' : '';
  dialog(title, messageHtml +
    (job.error?.message && job.error.message !== message ? '<p>具体原因</p><p>' + escapeHtml(job.error.message) + '</p>' : '') +
    '<p>' + (importing ? '目标 MOD 目录' : '导出目录') + '</p><p>' + technical(job.destination) + '</p>' +
    (importing ? '<p>' + (job.committed ? partial ? '配置已经提交，请查看具体原因与记录。' : '配置已经提交，导入的个人 MOD 全部禁用并置于最高优先级。' : '配置尚未提交。') + '</p>' : '') +
    (importing && job.counts ? '<p>' + job.counts.mods + ' 个 MOD · ' + job.counts.groups + ' 个分组</p>' : '') +
    (importing && job.recordPath ? '<p>导入记录</p><p>' + technical(job.recordPath) + '</p>' : '') +
    (job.error?.details?.path ? '<p>相关路径</p><p>' + technical(job.error.details.path) + '</p>' : '') +
    (job.error?.details?.reason ? '<p>' + escapeHtml(job.error.details.reason) + '</p>' : '') +
    (completed ? '<p>' + job.totalFiles + ' 个文件 · ' + bytes(job.totalBytes) + '，已完成校验。</p>' + (importing ? '' : '<p>可在导入页读取导出目录，核对分组与名称映射。</p>') : '') +
    visualResultHtml(job.visualConfig) +
    (job.residualPaths?.length ? '<p>保留的文件路径</p><ul class="detail-list">' + job.residualPaths.map(file => '<li>' + technical(file) + '</li>').join('') + '</ul>' : '') +
    (warnings.length ? '<ul class="detail-list">' + warnings.map(warning => '<li>' + escapeHtml(warning) + '</li>').join('') + '</ul>' : ''));
  $('#exportResultActions').hidden = importing || !completed;
  $('#importResultActions').hidden = !importing || !(completed || partial);
  $('#openImportFolder').disabled = !job.recordPath;
}

function visualResultHtml(visual) {
  if (!visual) return '';
  const statuses = { completed: '完成', copied: '完成', published: '完成', staged: '已暂存，未发布', skipped: '跳过', skip: '跳过', failed: '失败', rolledBack: '已回滚', 'rolled-back': '已回滚', restored: '已恢复', pending: '待处理', backedUp: '已保存副本', 'backed-up': '已保存副本', cancelled: '已取消' };
  return '<h3 class="visual-result-heading">画面配置处理记录</h3>' +
    (visual.state === 'rolled-back' ? '<p>本次画面修改已撤回。</p>' : '') +
    (visual.gameDir ? '<p>游戏目录 ' + technical(visual.gameDir) + '</p>' : '') +
    '<ul class="detail-list">' + (visual.files || []).map(file => '<li>' + technical(file.path) + ' · ' + escapeHtml(statuses[file.status] || file.status || (file.action === 'skip' ? '跳过' : visual.state === 'completed' ? '完成' : '请核对记录')) +
      (file.error ? ' · ' + escapeHtml(referenceText(file.error)) : '') + (file.backupPath ? '<br>目标副本 ' + technical(file.backupPath) : '') + '</li>').join('') + '</ul>' +
    (visual.backupDir ? '<p>目标副本目录</p><p>' + technical(visual.backupDir) + '</p>' : '') +
    (visual.residualPaths?.length ? '<p>画面配置保留路径</p><ul class="detail-list">' + visual.residualPaths.map(path => '<li>' + technical(path) + '</li>').join('') + '</ul>' : '');
}

function acceptOperationJob(job, showResult = false, mode = job?.mode || 'export') {
  if (job) job = { ...job, mode };
  const previous = state.operationJob;
  const sameJob = previous?.id === job?.id && previous?.mode === job?.mode;
  if (sameJob && !previous.busy && job?.busy) return;
  state.operationJob = job;
  state.operationStarting = false;
  state.operationConnectionError = false;
  if (job?.busy) {
    state.mode = mode;
    state.source = job.source;
    state.paths[mode] = mode === 'import' ? job.packageDir : job.destination;
    if (mode === 'import') bindImportVisual(job.packageDir);
    $('#packagePath').value = state.paths[mode];
  } else state.operationCancelling = false;
  if (job?.visualConfigOptions && (mode === 'export' || job.busy || (sameJob && previous.busy) || !state.paths.import)) {
    if (mode === 'import' && !state.paths.import) {
      state.paths.import = job.packageDir;
      bindImportVisual(job.packageDir);
    }
    const options = job.visualConfigOptions, visual = state.visual[mode];
    visual.gameDir = options.gameDir || '';
    visual.selections = options.selections || (options.selectedPaths || []).map(path => ({ path, category: visual.candidates.find(item => item.path === path)?.category || visual.selections.find(item => item.path === path)?.category || 'resources' }));
    visual.actions = options.actions || {};
    visual.categories = Object.keys(visualCategories).filter(category => visual.selections.some(item => item.category === category));
    saveVisualOptions();
  }
  if (job?.mode === 'import' && !job.busy && job.committed && (!sameJob || previous.busy)) {
    if (state.mode === 'import' && state.preview) state.preview.previewToken = null;
    channel?.postMessage({ type: 'changed', id: windowId, reason: 'transfer-import' });
  }
  synchronizeOperationBusy();
  render();
  clearTimeout(operationPollTimer);
  if (job?.busy) {
    operationPollTimer = setTimeout(pollOperation, 450);
  } else if (showResult && job) operationResult();
}

async function pollOperation() {
  const { id, mode } = state.operationJob || {};
  if (!id || !state.operationJob.busy) return;
  try {
    const job = await api('/api/transfer/' + mode + '/status', { id });
    if (state.operationJob?.id !== id || state.operationJob.mode !== mode) return;
    if (!job) throw Object.assign(new Error('暂时无法获取该任务的结果，请核对' + (mode === 'import' ? '目标目录与导入记录' : '导出目录') + '后再操作'), { code: 'TRANSFER_' + mode.toUpperCase() + '_NOT_FOUND' });
    acceptOperationJob(job, !job.busy, mode);
  } catch (error) {
    if (state.operationJob?.id !== id || state.operationJob.mode !== mode || !state.operationJob.busy) return;
    if (error.code === 'TRANSFER_' + mode.toUpperCase() + '_NOT_FOUND') {
      acceptOperationJob({ ...state.operationJob, state: 'unknown', busy: false, message: error.message }, true, mode);
      return;
    }
    state.operationConnectionError = true;
    renderOperationProgress();
    operationPollTimer = setTimeout(pollOperation, 2000);
  }
}

async function startOperation(mode, input) {
  state.operationStarting = true;
  state.operationCancelling = false;
  synchronizeOperationBusy();
  render();
  try {
    acceptOperationJob(await api('/api/transfer/' + mode + '/start', input), true, mode);
    if (state.operationCancelling && state.operationJob?.busy) await cancelOperationJob();
  }
  catch (error) {
    try {
      const job = await api('/api/transfer/' + mode + '/status', {});
      if (job?.busy) {
        acceptOperationJob(job, false, mode);
        if (state.operationCancelling) await cancelOperationJob();
        return;
      }
    } catch { /* Keep the start failure visible when the service cannot be reached. */ }
    state.operationStarting = false;
    state.operationCancelling = false;
    synchronizeOperationBusy();
    render();
    dialog((mode === 'import' ? '导入' : '导出') + '未开始', '<p>' + escapeHtml(error.message) + '</p>');
  }
}
$('#startExport').onclick = async () => {
  if (visualLocked() || !hasTransferContent() || state.mode !== 'export') return;
  const destination = $('#packagePath').value.trim();
  if (!destination) { toast('请先选择导出目录'); $('#packagePath').focus(); return; }
  state.paths.export = destination;
  await startOperation('export', { source: state.source, destination, ...(visualOptions() ? { visualConfig: visualOptions() } : {}) });
};
$('#startImport').onclick = () => {
  if (visualLocked() || !hasTransferContent() || !state.preview.previewToken || state.mode !== 'import') return;
  const preview = state.preview;
  const packageDir = state.paths.import.trim();
  if (!packageDir) return;
  state.importPlan = {
    source: JSON.parse(JSON.stringify(state.source)), packageDir,
    previewToken: preview.previewToken, visualToken: preview.visualConfig?.token,
    visualConfig: visualOptions(), epoch: state.epoch
  };
  dialog('核对导入', '<dl class="import-confirm-summary"><dt>当前 Profile</dt><dd>' + technical(state.importPlan.source.profile) + '</dd>' +
    '<dt>目标 MOD</dt><dd>' + technical(state.importPlan.source.modsDir) + '</dd><dt>包目录</dt><dd>' + technical(packageDir) + '</dd>' +
    (preview.projectRules ? '<dt>项目规则</dt><dd>' + escapeHtml(preview.projectRules.message) + '</dd>' : '') +
    '<dt>导入范围</dt><dd>' + preview.totals.mods + ' 个个人 MOD · ' + preview.totals.groups + ' 个分组</dd></dl>' +
    '<p>导入的个人 MOD 全部禁用，整体置于最高优先级。</p>' +
    (state.importPlan.visualConfig ? '<dl class="import-confirm-summary"><dt>目标游戏</dt><dd>' + technical(state.importPlan.visualConfig.gameDir) + '</dd><dt>画面配置</dt><dd>' + (preview.visualConfig?.files?.length || 0) + ' 文件 · ' + (preview.visualConfig?.files?.filter(file => file.action === 'replace').length || 0) + ' 个替换 · ' + (preview.visualConfig?.files?.filter(file => file.action === 'skip').length || 0) + ' 个跳过</dd></dl><p>每个替换文件会先保存目标副本，副本路径保留在导入记录中。</p>' : '') +
    (preview.totals.identityIssues ? '<p>有 ' + preview.totals.identityIssues + ' 个 MOD 存在识别码提示。重复 UUID 会保留，可在导入后通过维护界面处理。</p>' : ''));
  $('#importConfirmActions').hidden = false;
  $('#dismissModal').hidden = true;
  render();
};
$('#confirmImport').onclick = async () => {
  const plan = state.importPlan;
  if (!plan || operationIsRunning()) return;
  if (plan.epoch !== state.epoch || plan.previewToken !== state.preview?.previewToken ||
      plan.packageDir !== state.paths.import.trim() || JSON.stringify(plan.source) !== JSON.stringify(state.source) ||
      plan.visualToken !== state.preview?.visualConfig?.token || JSON.stringify(plan.visualConfig) !== JSON.stringify(visualOptions())) {
    invalidate();
    render();
    toast('导入配置已经变化，请刷新预览后重新确认');
    return;
  }
  state.importPlan = null;
  $('#transferDialog').close();
  await startOperation('import', { source: plan.source, packageDir: plan.packageDir, previewToken: plan.previewToken,
    ...(plan.visualConfig ? { visualConfig: plan.visualConfig } : {}) });
};
async function cancelOperationJob() {
  const { id, mode } = state.operationJob || {};
  if (!id || !state.operationJob.busy) return;
  try {
    const job = await api('/api/transfer/' + mode + '/cancel', { id });
    if (state.operationJob?.id !== id || state.operationJob.mode !== mode || !state.operationJob.busy) return;
    if (!job) throw new Error('暂时无法取消该任务，请等待进度更新');
    if (job.state === 'publishing') state.operationCancelling = false;
    acceptOperationJob(job, true, mode);
  }
  catch (error) {
    if (state.operationJob?.id !== id || state.operationJob.mode !== mode || !state.operationJob.busy) return;
    state.operationCancelling = false;
    renderOperationProgress();
    toast(error.message);
  }
}
$('#cancelExport').onclick = async () => {
  if (!operationIsRunning() || state.operationCancelling || (!state.operationStarting && state.operationJob?.state === 'publishing')) return;
  state.operationCancelling = true;
  renderOperationProgress();
  if (!state.operationStarting) await cancelOperationJob();
};
$('#viewExportResult').onclick = operationResult;
$('#openExportFolder').onclick = async () => {
  try { await api('/api/ui/open-data-folder', { kind: 'transfer-export', id: state.operationJob.id }); }
  catch (error) { toast(error.message); }
};
$('#previewExportedPackage').onclick = () => {
  $('#transferDialog').close();
  state.paths.import = state.operationJob.destination;
  setMode('import');
};
$('#openImportFolder').onclick = async () => {
  try { await api('/api/ui/open-data-folder', { kind: 'transfer-import', id: state.operationJob.id }); }
  catch (error) { toast(error.message); }
};
$('#viewImportedMods').onclick = () => {
  if (channel) channel.postMessage({ type: 'show-maintenance', id: windowId });
  else window.open('/maintenance', '_blank');
  $('#transferDialog').close();
  window.elderEchoDesktop?.focusWorkbench?.();
};

window.addEventListener('pagehide', () => {
  state.controller?.abort();
  clearTimeout(operationPollTimer);
  clearInterval(operationPulse);
  channel?.postMessage({ type: 'busy', id: windowId, value: false });
  channel?.close();
});
async function initializeTransfer() {
  const jobs = (await Promise.all(['export', 'import'].map(async mode => {
    try { const job = await api('/api/transfer/' + mode + '/status', {}); return job ? { ...job, mode } : null; }
    catch { return null; }
  }))).filter(Boolean);
  if (operationIsRunning()) return;
  const latest = jobs.find(job => job.busy) || jobs.sort((a, b) =>
    Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0))[0];
  if (latest && (jobs.length === 1 || latest.busy || latest.updatedAt || latest.createdAt)) {
    state.mode = latest.mode;
    acceptOperationJob(latest);
  }
  if (!operationIsRunning()) {
    $('#packagePath').value = state.paths[state.mode];
    refreshPreview();
  }
}
initializeTransfer();
