import {buildModels,flattenRows,windowSlice,pairReason,toggleOrdered,validUuid,hasIncomplete,scanNotice,describeIssue,describeFailure,operationFields,maintenanceFilterChoices,normalizeMaintenanceFilter,linkedMaintenanceFilters,canLinkMaintenanceFilter,separatorAssociationName,maintenanceSearchChoices,normalizeMaintenanceSearch,maintenanceLinkChoices,maintenanceRows} from './ui-model.mjs';
import {shortUuidLabels} from './short-id.mjs';
import {createBatchSplitter} from './pane-layout.mjs';
const svgpaths={
 leaf:'<path d="M20 4C13 3 6 7 6 15c0 2 1 4 4 4 7 0 12-7 10-15z"/><path d="M5 21c3-7 7-10 13-14"/>',
 back:'<path d="m15 18-6-6 6-6"/><path d="M9 12h12"/>',
 database:'<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7"/>',
 folder:'<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v11H3z"/>',
 file:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>',
 more:'<circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
 down:'<path d="m6 9 6 6 6-6"/>',
 close:'<path d="m6 6 12 12M18 6 6 18"/>',
 right:'<path d="m9 6 6 6-6 6"/>',
 search:'<circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 list:'<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
 settings:'<circle cx="12" cy="12" r="3"/><path d="M10 2h4l.7 2.5 2 .8 2.3-1.3 2.7 2.8-1.4 2.2.8 2L24 12l-2.9 1-.8 2 1.4 2.2-2.7 2.8-2.3-1.3-2 .8L14 22h-4l-.7-2.5-2-.8L5 20l-2.7-2.8L3.7 15l-.8-2L0 12l2.9-1 .8-2-1.4-2.2L5 4l2.3 1.3 2-.8z"/>',
 refresh:'<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 8a8 8 0 0 1 13-1l1 5M4 12l1 5a8 8 0 0 0 13-1"/>',
 link:'<path d="M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/>',
 play:'<path d="M8 4v16l12-8z"/>',
 puzzle:'<path d="M9 3H4v7a3 3 0 1 1 0 4v7h7v-2a3 3 0 1 1 4 0v2h6v-7h-2a3 3 0 1 1 0-4h2V3h-7v2a3 3 0 1 1-4 0V3z"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7h.01"/>',
 copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
 cube:'<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="M3 7v10l9 5 9-5V7M12 12v10"/>',
 user:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2z"/>',
 swap:'<path d="M4 7h16l-4-4m4 4-4 4M20 17H4l4 4m-4-4 4-4"/>',
 shield:'<path d="M12 22s8-4 8-10V5L12 2 4 5v7c0 6 8 10 8 10z"/>',
 eye:'<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
 check:'<path d="m5 12 4 4L19 6"/>',
 alert:'<path d="m12 2 10 18H2z"/><path d="M12 8v5M12 17h.01"/>',
 layers:'<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
 wand:'<path d="m4 19 11-11 4 4L8 23M12 11l4 4M5 3v4M3 5h4M18 2v4M16 4h4"/>',
 notice:'<path d="M12 6v7"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/>'
};
function ic(n){return `<span class="ico" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${svgpaths[n]||svgpaths.file}</svg></span>`}
function icons(root=document){root.querySelectorAll('[data-icon]').forEach(el=>{el.outerHTML=ic(el.dataset.icon)})}

function buildMenu(items,x,y,origin=document.activeElement){closeMenu();const menu=$('#contextMenu');const actions=[];menu._origin=origin;
 menu.innerHTML=items.map(o=>{if(o.sep)return '<div class="menu-divider" role="separator"></div>';if(o.header)return `<div class="menu-group" role="presentation">${esc(o.header)}</div>`;const i=actions.push(o)-1;return `<button type="button" class="menu-item" role="menuitem" data-menu-action="${i}"${o.disabled?' disabled':''}${o.reason?` aria-describedby="menu-reason-${i}"`:''}>${ic(o.icon||'file')}<span class="menu-action-copy"><span class="menu-action-title">${esc(o.name)}</span></span></button>${o.reason?`<div class="menu-reason" id="menu-reason-${i}" role="note">${esc(o.reason)}</div>`:''}`}).join('');
 menu._actions=actions;menu.classList.add('visible');if(origin?.isConnected){origin.setAttribute('aria-expanded','true');origin.setAttribute('aria-controls','contextMenu')}
 const r=menu.getBoundingClientRect();menu.style.left=`${Math.max(7,Math.min(x,innerWidth-r.width-8))}px`;menu.style.top=`${Math.max(7,Math.min(y,innerHeight-r.height-8))}px`;
 menu.querySelectorAll('[data-menu-action]').forEach(b=>b.addEventListener('click',()=>{const action=actions[Number(b.dataset.menuAction)];if(!action||action.disabled)return;closeMenu(true);action.do()}));menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true})}

function showDialog(title,body,actions=[{label:'关闭',primary:false,callback:()=>hideDialog()}],options={}){
 closeMenu();closeBackupPicker();const shade=$('#dialogShade');if(!shade.classList.contains('open'))shade._origin=document.activeElement;
 const dialog=$('#dialogShade .dialog');
 for(const variant of ['inheritance','uuid','record'])dialog.classList.toggle(variant+'-dialog',options.variant===variant);
 dialog.classList.toggle('batch-review-dialog',!!options.batchReview);dialog.classList.toggle('record-details-dialog',!!options.recordDetails);
 dialog.classList.toggle('batch-result-dialog',!!options.batchResult);
 const titleIcon=options.titleIcon||({inheritance:'swap',uuid:'shield',record:'info'})[options.variant]||'info';
 $('#dialogTitle').innerHTML=titleIcon?`<span class="inheritance-title-icon">${ic(titleIcon)}</span><span>${esc(title)}</span>`:esc(title);
 $('#dialogBody').innerHTML=body;$('#dialogFoot').innerHTML='';
 if(options.footerNote){
  const note=document.createElement('div');note.className='dialogfoot-note';
  note.innerHTML=`${ic('shield')}<span>${esc(options.footerNote)}</span>${options.footerHelp?uuidHelp(options.footerHelp):''}`;
  $('#dialogFoot').appendChild(note);
 }
 actions.forEach(a=>{const b=document.createElement('button');b.type='button';b.className=a.primary?'primary':'toolbtn';
  if(a.icon)b.innerHTML=`${ic(a.icon)}<span>${esc(a.label)}</span>`;else b.textContent=a.label;
  b.onclick=a.callback;$('#dialogFoot').appendChild(b);
 });
 shade.classList.add('open');observeReferenceNames();$('#app').inert=true;
 ($('#dialogBody').querySelector('input,select,button')||$('#dialogFoot button')||$('#closeDialog')).focus({preventScroll:true});
}
function hideDialog(){if(S.identityProgress)return;referenceObserver?.disconnect();const shade=$('#dialogShade');shade.classList.remove('open');$('#app').inert=false;const origin=shade._origin;shade._origin=null;if(origin?.isConnected)origin.focus({preventScroll:true})}
function infoDialog(title,body){showDialog(title,body,[{label:'关闭',callback:hideDialog}])}

function keyHandler(ev){if(handleBackupPickerKey(ev))return;const menu=$('#contextMenu');if($('#dialogShade').classList.contains('open')){if(ev.key==='Escape'){ev.preventDefault();const disclosure=$$('#dialogShade details[open]').at(-1);if(disclosure){disclosure.open=false;disclosure.querySelector('summary')?.focus();return}hideDialog();return}if(ev.key==='Tab'){const controls=$$('#dialogShade button,#dialogShade input,#dialogShade select,#dialogShade a[href],#dialogShade summary').filter(el=>!el.disabled&&el.getClientRects().length);const first=controls[0],last=controls[controls.length-1];if(ev.shiftKey&&document.activeElement===first){ev.preventDefault();last?.focus()}else if(!ev.shiftKey&&document.activeElement===last){ev.preventDefault();first?.focus()}}return}
 if(menu.classList.contains('visible')){if(ev.key==='Escape'){ev.preventDefault();closeMenu(true);return}const buttons=Array.from(menu.querySelectorAll('button:not(:disabled)'));if(['ArrowDown','ArrowUp','Home','End'].includes(ev.key)){ev.preventDefault();const i=buttons.indexOf(document.activeElement),next=ev.key==='Home'?0:ev.key==='End'?buttons.length-1:(i+(ev.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();return}if(ev.key==='Tab'){ev.preventDefault();closeMenu(true);return}}
 if((ev.key==='Enter'||ev.key===' ')&&ev.target.matches('.mod-row')){ev.preventDefault();toggleSelection(ev.target.dataset.row)}
 if(ev.key==='ContextMenu'||(ev.shiftKey&&ev.key==='F10')){const row=ev.target.closest('[data-row]'),head=ev.target.closest('.grouphead');if(row){ev.preventDefault();const r=row.getBoundingClientRect();showModMenu(get(row.dataset.row),r.right-210,r.bottom,row)}else if(head){ev.preventDefault();const [side,id]=head.querySelector('[data-toggle]').dataset.toggle.split(':'),r=head.getBoundingClientRect();showGroupMenu(side,id,r.right-210,r.bottom,ev.target)}else if(ev.target.matches('#historyList,#currentList')){ev.preventDefault();const side=ev.target.id==='historyList'?'history':'current',r=ev.target.getBoundingClientRect();showListMenu(side,r.left+8,r.top+8,ev.target)}}}
const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s));
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sideText=m=>m.side==='history'?'历史MOD':'当前MOD';
const S={selected:[],selectionRevision:0,view:location.pathname==='/maintenance'?'maintenance':'home',collapsed:{history:new Set(),current:new Set()},query:{history:'',current:''},scroll:{history:0,current:0},ui:{source:null,preferences:{separatorStrategy:'A',modStrategy:'conservative',newModState:'preserve',restorePlugins:false,nameStrategy:'current'},selectedBackupId:null,associations:[]},scan:null,snapshot:null,backups:[],matches:false,status:null,busy:false,loading:false,configuring:false,plan:null,epoch:0,models:buildModels(null,null)};
S.filters={history:'all',current:'all'};S.filtersLinked=false;
S.searchFields={history:'all',current:'all'};S.searchLink=null;S.searchMode=null;
S.located={history:new Set(),current:new Set()};S.locatedGroups={history:new Set(),current:new Set()};S.hoverUuid=null;
S.setupDismissed=new Set();S.identityProgress=false;
S.batch={active:false,selected:{history:[],current:[]},records:new Map(),note:''};S.shortIds=new Map();
let batchSplitter=null;
const tabId=crypto.randomUUID(),channel=typeof BroadcastChannel==='function'?new BroadcastChannel('elderecho-ui'):null,remoteBusy=new Map(),locateMarks=new Map();
const get=id=>[...S.models.history.mods,...S.models.current.mods].find(m=>m.id===id);
const uuidOwners=uuid=>S.models.owners(uuid);
function toast(message){$('#toast').textContent=message;$('#toast').classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').classList.remove('show'),3800)}
function closeMenu(focus=false){const m=$('#contextMenu'),o=m._origin;m.classList.remove('visible');m.innerHTML='';m._origin=null;if(o?.isConnected){o.setAttribute('aria-expanded','false');if(focus)o.focus({preventScroll:true})}}
function discard(){closeBackupPicker();resetMaintenanceFilters();clearTemporaryLocations();setHoveredMod(null);if(S.batch.active){S.batch.selected={history:[],current:[]};S.batch.records.clear();S.batch.note='配置或 MOD备份已变化，请重新选择配对。'}S.epoch++;S.plan=null;S.selected=[];hideDialog();closeMenu();locateMarks.clear()}
function setView(v){if(S.view==='maintenance'&&!$('#maintenanceView').classList.contains('hidden'))for(const side of ['history','current'])S.scroll[side]=$('#'+side+'List').scrollTop;S.view=v;closeMenu();closeBackupPicker();for(const name of ['home','maintenance','settings'])$('#'+name+'View').classList.toggle('hidden',v!==name);const title=v==='maintenance'?'历史记录与维护':v==='settings'?'设置':'工作台';$('#windowTitle').textContent=title;updateDocumentTitle();$('#app').classList.toggle('home-width',v!=='maintenance');$$('.tab').forEach(b=>b.classList.toggle('active',b.dataset.nav===v));if(v==='maintenance'){renderLists();for(const side of ['history','current'])$('#'+side+'List').scrollTop=S.scroll[side];renderLists();batchSplitter?.refresh()}if(v==='settings')renderStorage()}
const revisionWrites=new Set(['/api/ui/state','/api/backups/rename','/api/backups/delete','/api/backup','/api/identity/execute','/api/identity/recover','/api/restore/mod','/api/restore/recover','/api/restore/plugins','/api/restore/plugins/recover','/api/restore/plugins/continue','/api/restore/plugins/end','/api/transfer/import/recover']);
function acceptRevision(revision,own=false){if(typeof revision!=='string'||!revision)return;const previous=S.uiRevision;if(previous===revision)return;const split=v=>v?.match(/^(.*):(\d+)$/),a=split(previous),b=split(revision);if(a&&b&&a[1]===b[1]&&Number(b[2])<Number(a[2]))return;S.uiRevision=revision;if(previous&&!own){S.epoch++;S.plan=null;closeMenu();hideDialog();S.pendingConfig=true;flushConfiguration()}}
async function api(url,body){let response;try{response=await fetch(url,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json','X-ElderEcho-Request':'1'},body:JSON.stringify(body)});}catch{throw new Error('无法连接 ElderEcho，请确认程序仍在运行后重试。')}let data;try{data=await response.json()}catch{throw new Error('ElderEcho 返回的数据无法读取，请重新打开程序后重试。')}if(!response.ok){const e=new Error(data.message||data.code||'请求失败');e.details=data;throw e}if(body!==undefined&&revisionWrites.has(url))acceptRevision(response.headers.get('X-ElderEcho-Revision'),true);return data}
function failure(error){const issue=describeFailure(error);result(issue.message,error.details||{code:error.code,message:error.message},true);toast(issue.message)}
function pending(value){return Array.isArray(value)?value.length>0:!!value}
function unresolved(){const t=S.status;return !!(t&&(t.transferImport||t.pendingIdentities||pending(t.recovery?.pending)||t.recovery?.errors?.length||pending(t.modRestoreRecovery?.pending)||t.modRestoreRecovery?.locked||pending(t.pluginRecovery?.pending)||t.pluginRecovery?.locked))}
function otherBusy(){for(const [id,time]of remoteBusy)if(Date.now()-time>20000)remoteBusy.delete(id);return remoteBusy.size>0}
function interactionLocked(){return S.busy||S.loading||S.configuring||otherBusy()||S.status?.busy}
function desktopBridge(){return typeof window==='undefined'?null:window.elderEchoDesktop}
function writingBlocked(){return interactionLocked()||unresolved()}
function updateControls(){if(interactionLocked())closeBackupPicker();updateBatchControls();const blocked=writingBlocked(),noSource=!S.ui.source||!S.scan;for(const id of ['createBackup','restoreMod','restorePlugins','initializeMissing'])$('#'+id).disabled=blocked||noSource||(id==='initializeMissing'&&S.batch.active)||(id==='createBackup'&&!S.scan?.canBackup)||(['restoreMod','restorePlugins'].includes(id)&&(!S.snapshot||!S.matches));for(const id of ['modsPath','profilesPath','profileSelect','backupMain','backupMaintenance','refreshProfiles','separatorPolicy','modPolicy','newModPolicy','pluginStates','nameStrategy','resSetting'])$('#'+id).disabled=interactionLocked();$$('[data-browse]').forEach(b=>b.disabled=interactionLocked());for(const id of ['backupMain','backupMaintenance'])$('#'+id+'Trigger').disabled=interactionLocked();$$('[data-backup-manage]').forEach(button=>button.disabled=interactionLocked()||!configured()||!S.backups.some(b=>b.id===S.ui.selectedBackupId&&b.valid));renderFolderControls();$('#refreshCurrent').disabled=interactionLocked();$('#newModPolicy').disabled=interactionLocked()||S.ui.preferences.modStrategy!=='aggressive';$('#maintenanceProfile').textContent=S.ui.source?S.ui.source.profile+' · '+S.ui.source.modsDir:'请先在工作台选择 MOD 文件夹、profiles 文件夹和当前配置';$('.mini-status').classList.toggle('has-issues',!S.loading&&S.scan?.canBackup===false);$('.mini-status').textContent=S.loading?'正在读取 MO2 配置…':S.scan?`${S.scan.inventory.filter(m=>m.role==='mod').length} 个当前MOD${S.scan.canBackup?' · 可备份':' · 需先处理问题'}`:'请选择文件夹和当前配置';$('.game-status').textContent=S.scan?`${S.scan.game||'未识别游戏'} │ ${S.ui.source?.profile||''}`:'尚未选择配置';}
async function status(){S.status=await api('/api/status');acceptRevision(S.status.uiRevision);updateControls();renderRecovery();renderImportNotice();renderStorage();return S.status}
function renderImportNotice(){
 const record=S.status?.transferImport;if(!record||S.status?.busy)return;
 $$('[data-recovery-actions]').forEach(container=>{
  if(container.querySelector('[data-import-notice]'))return;
  const button=document.createElement('button');button.className='toolbtn compact';button.dataset.importNotice='true';button.textContent='查看未完成的个人 MOD 导入';
  button.onclick=()=>infoDialog('个人 MOD 导入记录',`<p>${esc(record.message||'个人 MOD 导入留下了需要核对的记录。')}</p>${record.recordPath?`<p>记录文件</p><p class="uuid-guide">${esc(record.recordPath)}</p>`:''}<p>任务锁文件</p><p class="uuid-guide">${esc(record.lockPath||'')}</p><p>请先核对导入记录和当前文件，再继续维护或恢复操作。</p>`);
  container.append(button);
 });
}
function renderFolderControls(){
 const locked=interactionLocked(),ready=configured();
 for(const [id,available]of [['openModsDirectory',ready],['openProfileDirectory',ready]]){const button=$('#'+id);if(button)button.disabled=locked||!available}
}
function renderStorage(){renderFolderControls()}
async function copyText(value,label){try{await navigator.clipboard.writeText(value);toast(label+'已复制')}catch{toast('无法复制，请选中文本后手动复制。')}}
async function openDataDirectory(kind){
 if(interactionLocked()||!configured()||!['mods','profile','backup-folder'].includes(kind))return;
 const backup=kind==='backup-folder';if(backup&&!S.backups.some(b=>b.id===S.ui.selectedBackupId&&b.valid))return;
 const button=backup?null:$('#'+({mods:'openModsDirectory',profile:'openProfileDirectory'}[kind]));if(button)button.disabled=true;
 try{await api('/api/ui/open-data-folder',{kind,source:structuredClone(S.ui.source),...(backup?{id:S.ui.selectedBackupId}:{})})}
 catch(error){toast(error.message||'无法打开文件夹，请检查所选路径是否仍然存在。')}
 finally{renderFolderControls()}
}
function backupLabel(backup){return backup.valid?backup.name+' · '+new Date(backup.createdAt).toLocaleString():backup.id+' · MOD备份损坏'}
async function openModDirectory(mod){
 if(interactionLocked()||!configured())return;
 const history=mod.side==='history';
 if(history&&(!S.snapshot||!S.ui.selectedBackupId||!validUuid(mod.uuid)||!uuidOwners(mod.uuid).length))return;
 const request={kind:history?'historical-mod':'mod',source:structuredClone(S.ui.source),name:mod.name,...(history?{id:S.ui.selectedBackupId}:{})};
 try{
  const data=await api('/api/ui/open-data-folder',request);
  if(data.failed.length){const first=data.failed[0];toast(`已打开 ${data.opened.length} 个 MOD 文件夹，${data.failed.length} 个未能打开。${first.name}（${first.message}）`)}
  else toast(`已打开 ${data.opened.length} 个 MOD 文件夹`);
 }catch(error){toast('无法打开 MOD 文件夹。'+error.message)}
}
function showBackupMenu(origin){
 if(interactionLocked()||!configured()||!S.backups.some(b=>b.id===S.ui.selectedBackupId&&b.valid))return;
 closeBackupPicker();const rect=origin.getBoundingClientRect(),blocked=writingBlocked();
 buildMenu([
  {name:'打开备份文件夹',icon:'folder',do:()=>openDataDirectory('backup-folder')},
  {sep:true},
  {name:'重命名 MOD备份…',icon:'file',disabled:blocked,do:()=>manageBackupDialog('rename')},
  {name:'删除 MOD备份…',icon:'close',disabled:blocked,do:()=>manageBackupDialog('delete')}
 ],rect.right-230,rect.bottom,origin);
}
function manageBackupDialog(action){
 if(writingBlocked())return;
 const backup=S.backups.find(b=>b.id===S.ui.selectedBackupId&&b.valid);if(!backup)return;
 const context=operationContext(),source=structuredClone(S.ui.source),renaming=action==='rename';
 const apply=async()=>{
  if(!sameContext(context)){toast('当前配置或所选 MOD备份已变化，请重新操作');return}
  const name=renaming?$('#backupRenameName').value.trim():null;
  if(renaming&&(!name||name.length>200||/[\0\r\n]/.test(name))){toast('请填写 1–200 字符的备份名称');$('#backupRenameName').focus();return}
  hideDialog();
  try{await write(renaming?'重命名 MOD备份':'删除 MOD备份','/api/backups/'+action,{source,id:backup.id,digest:backup.digest,...(renaming?{name}:{confirmed:true})},{context})}
  catch(error){failure(error)}
 };
 showDialog(renaming?'重命名 MOD备份':'删除 MOD备份',renaming?`<label class="backup-name-field" for="backupRenameName">备份名称<input class="editable" id="backupRenameName" maxlength="200" value="${esc(backup.name)}" autocomplete="off"/></label>`:`<p>确定删除这份 MOD备份？</p><p class="backup-delete-name">${esc(backup.name)}</p><p>其中的 MOD列表和插件配置记录会一并删除，删除后无法恢复这份备份。</p><p>关联的待续恢复会一并结束。</p>`,[{label:'取消',callback:hideDialog},{label:renaming?'保存名称':'确认删除',primary:true,callback:apply}],{titleIcon:renaming?'file':'alert'});
 if(renaming){const field=$('#backupRenameName');field.select?.();field.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();void apply()}}}
}
function reflectBackupPicker(){const selected=S.backups.find(b=>b.id===S.ui.selectedBackupId);for(const id of ['backupMain','backupMaintenance']){const label=selected?backupLabel(selected):S.ui.source&&!S.backups.length?'当前配置还没有 MOD备份':'请选择一份 MOD备份';$('#'+id+'Label').textContent=label;$('#'+id+'Trigger').title=label}}
function backupPickerChoices(){return [{id:'',label:'请选择一份 MOD备份',valid:true},...S.backups.map(b=>({...b,label:backupLabel(b)}))]}
function closeBackupPicker(focus=false){if(!S.backupPicker)return;const {id}=S.backupPicker;S.backupPicker=null;$('#backupPickerList').hidden=true;$('#'+id+'Trigger').setAttribute('aria-expanded','false');if(focus)$('#'+id+'Trigger').focus({preventScroll:true})}
function renderBackupPicker(){const picker=S.backupPicker;if(!picker)return;const list=$('#backupPickerList');list.innerHTML=backupPickerChoices().map((b,i)=>`<button type="button" role="option" id="backup-option-${i}" data-backup-option="${i}" tabindex="-1" aria-selected="${b.id===(S.ui.selectedBackupId||'')}" class="backup-picker-option${i===picker.index?' active':''}"${b.valid?'':' disabled'} title="${esc(b.label)}">${esc(b.label)}</button>`).join('');list.setAttribute('aria-activedescendant','backup-option-'+picker.index);list.querySelector('.active')?.scrollIntoView({block:'nearest'});list.querySelectorAll('[data-backup-option]').forEach(button=>button.onclick=()=>chooseBackupPicker(Number(button.dataset.backupOption)))}
function openBackupPicker(id){if(interactionLocked())return;if(S.backupPicker?.id===id){closeBackupPicker(true);return}closeMenu();closeBackupPicker();S.backupPicker={id,index:Math.max(0,backupPickerChoices().findIndex(b=>b.id===(S.ui.selectedBackupId||'')))};const list=$('#backupPickerList'),trigger=$('#'+id+'Trigger');list.hidden=false;trigger.setAttribute('aria-expanded','true');renderBackupPicker();const rect=trigger.getBoundingClientRect(),width=Math.min(Math.max(rect.width,320),innerWidth-16),height=Math.min(280,Math.max(120,innerHeight-16));list.style.width=width+'px';list.style.maxHeight=height+'px';list.style.left=Math.max(8,Math.min(rect.left,innerWidth-width-8))+'px';const listHeight=Math.min(list.getBoundingClientRect().height,height);list.style.top=(rect.bottom+listHeight+8<=innerHeight?rect.bottom+4:Math.max(8,rect.top-listHeight-4))+'px';list.focus({preventScroll:true})}
function chooseBackupPicker(index){const picker=S.backupPicker,choice=backupPickerChoices()[index];if(!picker||!choice?.valid)return;const select=$('#'+picker.id);closeBackupPicker(true);select.value=choice.id;return select.onchange({target:select})}
function handleBackupPickerKey(event){if(!S.backupPicker){const trigger=event.target?.closest?.('[data-backup-trigger]');if(trigger&&['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();openBackupPicker(trigger.dataset.backupTrigger);return true}return false}if(['Escape','Tab'].includes(event.key)){if(event.key==='Escape')event.preventDefault();closeBackupPicker(true);return true}if(['Enter',' '].includes(event.key)){event.preventDefault();chooseBackupPicker(S.backupPicker.index);return true}if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();const choices=backupPickerChoices(),valid=choices.map((b,i)=>b.valid?i:-1).filter(i=>i>=0),at=valid.indexOf(S.backupPicker.index);S.backupPicker.index=event.key==='Home'?valid[0]:event.key==='End'?valid.at(-1):valid[(at+(event.key==='ArrowDown'?1:-1)+valid.length)%valid.length];renderBackupPicker();return true}return false}
function operationContext(){return {epoch:S.epoch,source:JSON.stringify(S.ui.source),backup:S.ui.selectedBackupId,revision:S.uiRevision}}
function sameContext(context,{revision=true}={}){return context.epoch===S.epoch&&context.source===JSON.stringify(S.ui.source)&&context.backup===S.ui.selectedBackupId&&(!revision||context.revision===undefined||context.revision===S.uiRevision)&&(context.selectionRevision===undefined||context.selectionRevision===S.selectionRevision)}
async function write(label,url,body,{recovery=false,context=operationContext(),run}={}){
 if(interactionLocked())throw new Error('正在读取或执行操作，请稍后重试');
 const request=structuredClone(body);
 S.busy=true;desktopBridge()?.setBusy(true);S.plan=null;closeMenu();channel?.postMessage({type:'busy',id:tabId,value:true});updateControls();renderRecovery();
 const pulse=setInterval(()=>channel?.postMessage({type:'busy',id:tabId,value:true}),5000);
 try{
  await status();
  if(!sameContext(context))throw new Error('当前配置或所选 MOD备份已变化，请重新操作');
  if(otherBusy())throw new Error('另一个 ElderEcho 窗口正在操作，请稍后重试');
  if(!recovery&&unresolved())throw new Error('还有未完成的操作，请先点击结果区的处理按钮');
  result(label+'：正在执行…');const data=await (run?run(request):api(url,request)),partial=hasIncomplete(data);
  result(label+(partial?'：未全部完成，请查看结果':'：已完成'),data,!!partial);channel?.postMessage({type:'changed',id:tabId});
  try{await reload({keep:true,configuration:true,duringWrite:true});result(label+(partial?'：未全部完成，请查看结果':'：已完成'),data,!!partial)}catch(error){result(label+(partial?'：未全部完成，请查看结果':'：已完成')+'；界面未刷新，请点击“刷新当前状态”重试',{...data,uiRefreshError:error.details||{code:error.code,message:error.message}},!!partial)}return data;
 }finally{
  await status().catch(()=>{});clearInterval(pulse);S.busy=false;desktopBridge()?.setBusy(false);channel?.postMessage({type:'busy',id:tabId,value:false});updateControls();renderRecovery();
  flushConfiguration();
 }
}
function result(message,data=null,error=false,kind='operation'){S.lastResult={message,data,error,kind};for(const id of ['mainResult','maintenanceResult']){const box=$('#'+id);box.classList.add('visible');const text=id==='mainResult'?$('#resultText'):$('#maintenanceResultText');text.className='runtime-result'+(error?' result-error':'');text.innerHTML=`<span title="${esc(message)}">${esc(message)}</span>${data?`<button class="toolbtn compact" data-result-detail>${kind==='scan'?'查看问题':'查看结果'}</button>`:''}<span data-recovery-actions></span>`;}$$('[data-result-detail]').forEach(b=>b.onclick=()=>showResultDetails(message,data,kind));renderRecovery()}
function feedbackObjects(issue){
 if(!issue.modName||!issue.pluginName)return `<p>${esc(issue.detail)}</p>`;
 return `<dl class="feedback-issue-object"><div class="issue-object-row"><dt class="issue-object-label">${ic('cube')}MOD</dt><dd class="issue-object-value">${esc(issue.modName)}</dd></div><div class="issue-object-row"><dt class="issue-object-label">${ic('file')}插件</dt><dd class="issue-object-value">${esc(issue.pluginName)}</dd></div><div class="issue-object-row"><dt class="issue-object-label">${ic('info')}启用/禁用</dt><dd class="issue-object-value"><span class="issue-plugin-state">未知</span></dd></div></dl>`
}
function batchResultSections(data){
 const pairs=data.batch.pairs,states={completed:['已完成','completed','check'],unchanged:['无需修改','unchanged','check'],'rolled-back':['已撤销','reverted','back'],pending:['待处理','pending','clock']};
 const pairing=`<section class="batch-result-section"><h3 aria-label="继承配对结果">${ic('layers')}<span>继承配对<br>结果</span></h3><ol class="batch-result-pairs">${pairs.map(p=>{const [label,state,icon]=states[p.outcome]||['待处理','pending','clock'];return `<li><span class="result-slot">${(p.slotIndex??p.index)+1}</span><span class="result-mod-name" title="${esc(p.historyName)}">${esc(p.historyName)}</span><span class="result-direction" aria-label="对应">→</span><span class="result-mod-name" title="${esc(p.targetName)}">${esc(p.targetName)}</span><span class="result-state ${state}">${ic(icon)}${label}</span></li>`}).join('')}</ol></section>`;
 const changed=Array.isArray(data.changed)?data.changed:[];
 return pairing+(changed.length?`<section class="batch-result-section"><h3 aria-label="已更换识别码的 MOD">${ic('link')}<span>已更换<br>识别码的<br>MOD</span></h3><ul class="batch-result-changes">${changed.map(m=>`<li>${ic('cube')}<span class="result-mod-name" title="${esc(m.name)}">${esc(m.name)}</span><span class="result-uuid"><code>${esc(m.uuid)}</code><button type="button" class="button-icon compact" data-copy-result-uuid="${esc(m.uuid)}" aria-label="复制 ${esc(m.name)} 的识别码" title="复制识别码">${ic('copy')}</button></span></li>`).join('')}</ul></section>`:'');
}
function showResultDetails(message,data,kind){
 const issues=kind==='scan'?data:Array.isArray(data?.details)&&data.details.every(i=>i?.severity)?data.details:null;
 const described=issues?issues.map(i=>describeIssue(i,S.scan?.inventory||[],{pluginConfigurationIssues:issues.some(item=>item.code==='PLUGIN_STATES_UNKNOWN')})).sort((a,b)=>(a.severity==='warning')-(b.severity==='warning')):[];
 const actions=[{label:'关闭',primary:true,callback:hideDialog}];
 const batchData=Array.isArray(data?.batch?.pairs)?data:Array.isArray(data?.details?.batch?.pairs)?data.details:null;
 const batchComplete=batchData&&data?.ok!==false&&!hasIncomplete(data)&&batchData.batch.pairs.every(p=>['completed','unchanged'].includes(p.outcome));
 let body=batchData?`<p class="batch-result-summary ${batchComplete?'completed':'pending'}">${ic(batchComplete?'check':'alert')}<strong>${esc(message)}</strong></p>${batchResultSections(batchData)}`:`<p class="feedback-summary">${esc(message)}</p>`;
 if(issues){
  body+=`<ul class="feedback-issues">${described.map((i,index)=>`<li><div class="feedback-issue-head"><span class="feedback-severity ${i.severity}">${i.severity==='warning'?'提示':'需处理'}</span><strong>${esc(i.title)}</strong>${i.modName?`<button class="toolbtn compact feedback-locate" data-issue-locate="${index}" aria-label="定位 MOD ${esc(i.modName)}">定位 MOD</button>`:''}</div>${feedbackObjects(i)}<p class="feedback-advice">${esc(i.advice)}</p></li>`).join('')}</ul>`;
  if(described.some(i=>i.maintenance)){actions[0].primary=false;actions.push({label:'去维护列表处理',primary:true,callback:()=>{hideDialog();setView('maintenance')}});}
 }else{
  const fields=operationFields(data).filter(f=>!batchData||!['批量配对结果','已更换识别码的 MOD'].includes(f.label));
  if(fields.length)body+=`<dl class="mod-record-table feedback-fields">${fields.map(field=>{
   const lines=field.lines.map(line=>`<span>${esc(line)}</span>`).join('');
   const content=field.collapsible?`<details class="feedback-plugin-list"><summary>${field.lines.length} 条记录，展开查看</summary><div>${lines}</div></details>`:lines;
   return `<div class="mod-record-row"><dt>${esc(field.label)}</dt><dd>${content}</dd></div>`;
  }).join('')}</dl>`;
 }
 showDialog(issues?'当前配置检查':'操作结果',body,actions,{variant:'record',batchResult:!!batchData});
 $$('[data-copy-result-uuid]').forEach(button=>button.onclick=()=>copyText(button.dataset.copyResultUuid,'识别码'));
 if(issues){
  $$('[data-issue-locate]').forEach(button=>button.onclick=()=>{
   const name=described[Number(button.dataset.issueLocate)]?.modName,mod=S.models.current.mods.find(m=>m.name===name);
   if(!mod){toast('该 MOD 已变化，请刷新后重试');return}
   hideDialog();setView('maintenance');locateRecords([mod.id]);
  });
 }
}
function renderScanNotice(){
 if(!S.scan)return;
 const notice=scanNotice(S.scan);
 if(S.scan.issues?.length||S.lastResult?.kind==='scan')result(notice.message,S.scan.issues?.length?S.scan.issues:null,notice.blocked,'scan');
}
function pendingAttachedTasks(tasks=S.status?.attachedTasks||[]){
 return tasks.filter(task=>task.invalid||['mod-running','mod-failed','plugin-pending','plugin-incomplete'].includes(task.phase));
}
function showAttachedTasks(tasks=pendingAttachedTasks()){
 if(interactionLocked())return;
 const intro=tasks.length?'<p>可以继续尚未完成的插件阶段，或结束后续插件恢复。</p>':'';
 const body=tasks.length?`<ul class="feedback-issues">${tasks.map(task=>{
  const name=S.backups.find(item=>item.id===task.snapshotId)?.name||task.snapshotId||'无法读取备份编号';
  const time=Number.isFinite(Date.parse(task.createdAt))?new Date(task.createdAt).toLocaleString():'创建时间未记录';
  return `<li><strong>${esc(name)}</strong><p>${esc(task.profile||'来源配置未记录')} · ${esc(time)}</p><p class="uuid-guide">${esc(task.id)}</p>${task.invalid?`<p>${esc(task.message||'任务记录无法读取，请保留记录供排查')}</p>`:`<p>${task.phase==='mod-running'?'MOD 阶段留下了待核对记录':'插件恢复尚未全部完成'}</p><button class="toolbtn compact" data-attached-continue="${esc(task.id)}">继续插件恢复</button> <button class="toolbtn compact" data-attached-end="${esc(task.id)}">结束后续恢复…</button>`}</li>`;
 }).join('')}</ul>`:'<p>待续插件恢复任务已处理完，可以重新操作 MOD备份。</p>';
 showDialog('待续插件恢复',intro+body,[{label:'关闭',primary:true,callback:hideDialog}],{variant:'record'});
 $$('[data-attached-continue]').forEach(button=>button.onclick=()=>{
  hideDialog();write('继续插件恢复','/api/restore/plugins/continue',{id:button.dataset.attachedContinue},{recovery:true}).catch(failure);
 });
 $$('[data-attached-end]').forEach(button=>button.onclick=()=>endAttachedDialog(tasks.find(task=>task.id===button.dataset.attachedEnd)));
}
function endAttachedDialog(task){
 if(!task||task.invalid||interactionLocked())return;
 const context=operationContext();
 showDialog('结束后续插件恢复',`<p>结束这次任务的后续插件恢复，并保留已执行的恢复结果与操作记录。</p><p class="uuid-guide">${esc(task.id)}</p>`,[
  {label:'取消',callback:()=>showAttachedTasks()},
  {label:'确认结束',primary:true,callback:async()=>{
   hideDialog();
   try{
    await write('结束后续插件恢复','/api/restore/plugins/end',{id:task.id,confirmed:true},{recovery:true,context});
    showAttachedTasks();
   }catch(error){failure(error)}
  }}
 ],{titleIcon:'alert'});
}
function renderRecovery(){const t=S.status;if(!t)return;const actions=[];
 if(t.transferImport&&!t.busy)actions.push(['恢复中断的个人 MOD 导入','/api/transfer/import/recover',t.transferImport.id?{id:t.transferImport.id}:{}]);
 if(t.pendingIdentities||pending(t.recovery?.pending)||t.recovery?.errors?.length)actions.push(['处理未完成的识别码修改','/api/identity/recover',{}]);if(pending(t.modRestoreRecovery?.pending)||t.modRestoreRecovery?.locked)actions.push(['处理未完成的 MOD恢复','/api/restore/recover',{}]);if(pending(t.pluginRecovery?.pending)||t.pluginRecovery?.locked)actions.push(['处理未完成的插件恢复','/api/restore/plugins/recover',{}]);
 if(pendingAttachedTasks().length)actions.push(['待续插件恢复（'+pendingAttachedTasks().length+'）',null,{}]);
 if(actions.length&&!S.lastResult){result('上次操作尚未结束，请查看结果并点击对应的处理按钮。',t,true);return}$$('[data-recovery-actions]').forEach(el=>{el.innerHTML='';for(const [label,url,body]of actions){const b=document.createElement('button');b.className='toolbtn compact';b.textContent=label;b.title=url?'程序会核对中断记录，完成提交或撤销修改，请以处理结果为准。':'查看任务来源、创建时间，并选择继续或结束后续插件恢复。';b.disabled=interactionLocked();b.onclick=url?()=>write(label,url,body,{recovery:true}).catch(failure):()=>showAttachedTasks();el.append(b)}})}
async function persist(value=S.ui){const context=operationContext(),saved=await api('/api/ui/state',structuredClone(value));if(sameContext(context,{revision:false}))S.ui=saved;else S.pendingConfig=true;channel?.postMessage({type:'configuration',id:tabId});}
function flushConfiguration(){if(S.pendingConfig&&!S.busy&&!S.loading&&!S.configuring){S.pendingConfig=false;queueMicrotask(()=>reload({configuration:true}).catch(failure))}}
async function configure(action){if(interactionLocked()){reflectUi();return}S.configuring=true;updateControls();try{return await action()}finally{S.configuring=false;reflectUi();updateControls();renderRecovery();flushConfiguration()}}
async function changePreferences(){return configure(async()=>{S.ui.preferences={separatorStrategy:$('#separatorPolicy').value,modStrategy:$('#modPolicy').value,newModState:S.ui.preferences.modStrategy==='aggressive'&&$('#modPolicy').value==='aggressive'?$('#newModPolicy').value:S.ui.preferences.newModState,restorePlugins:$('#pluginStates').checked,nameStrategy:$('#nameStrategy').value||S.ui.preferences.nameStrategy||'current'};$('#restoreExtra').classList.toggle('visible',$('#modPolicy').value==='aggressive');S.plan=null;await persist()})}
function configured(source=S.ui.source){return !!(source?.modsDir&&source?.profilesDir&&source?.profile)}
const validPersonalPrefix=value=>typeof value==='string'&&value.trim().length>0&&[...value].length<=64&&!/\p{Cc}/u.test(value);
function sourceInputs(){const modsDir=$('#modsPath').value.trim(),profilesDir=$('#profilesPath').value.trim();return modsDir||profilesDir?{modsDir,profilesDir,profile:$('#profileSelect').value||S.ui.source?.profile||'',res:$('#resSetting').value}:null}
function reflectUi(){const source=S.ui.source;$('#modsPath').value=source?.modsDir||'';$('#profilesPath').value=source?.profilesDir||'';$('#resSetting').value=source?.res||'368';$('#profileSelect').value=source?.profile||'';for(const id of ['backupMain','backupMaintenance'])$('#'+id).value=S.ui.selectedBackupId||'';reflectBackupPicker();const p=S.ui.preferences;$('#separatorPolicy').value=p.separatorStrategy;$('#modPolicy').value=p.modStrategy;$('#newModPolicy').value=p.modStrategy==='conservative'?'disable':p.newModState;$('#newModPolicy').title=p.modStrategy==='conservative'?'保守模式会全部禁用没有备份记录的当前 MOD，不能在此修改':'处理所选备份未记录的当前 MOD，选择保留当前启用状态或全部禁用';$('#pluginStates').checked=p.restorePlugins;$('#nameStrategy').value=p.nameStrategy||'current';$('#restoreExtra').classList.toggle('visible',p.modStrategy==='aggressive');}
async function profiles(source=S.ui.source,{restore=false}={}){
 if(!source?.profilesDir)return '';
 const context=operationContext(),request=structuredClone(source),r=await api('/api/profiles',{source:request});
 if(!sameContext(context))return null;
 const found=r.profiles.includes(source.profile),missing=restore&&source.profile&&!found;
 const placeholder=restore&&!source.profile?'<option value="">请选择当前配置</option>':'';
 $('#profileSelect').innerHTML=(missing?`<option value="${esc(source.profile)}" disabled>${esc(source.profile)}（配置不存在）</option>`:placeholder)+r.profiles.map(name=>`<option value="${esc(name)}">${esc(name)}</option>`).join('')||'<option value="">没有可用配置</option>';
 $('#profileSelect').value=restore?source.profile:(found?source.profile:(r.profiles[0]||''));
 if(missing)throw new Error(`上次使用的配置“${source.profile}”已不存在，请重新选择当前配置。`);
 return $('#profileSelect').value;
}
function announceClearedAssociations(){
 const message='手动分隔符关联已清除';
 if(S.lastResult?.kind==='association')result(message,null,false,'association');
 toast(message);
}
async function changeSource(){
 await configure(async()=>{
  const clearsAssociations=S.ui.associations.length>0;
  discard();S.scan=null;S.snapshot=null;S.matches=false;S.ui.associations=[];S.ui.source=sourceInputs();S.storage=null;renderStorage();
  const context=operationContext();
  if(S.ui.source?.profilesDir){
   try{
    const profile=await profiles(S.ui.source);if(!sameContext(context))return;S.ui.source.profile=profile;
   }catch(error){
    if(sameContext(context))await persist();renderModels();throw error;
   }
  }
  await persist();if(S.pendingConfig)return;
  if(clearsAssociations)announceClearedAssociations();
  await reload({keep:false,duringConfiguration:true});
 });
 offerIdentitySetup();
}
async function changeBackup(id){
 return configure(async()=>{
  const clearsAssociations=S.ui.associations.length>0;
  await persist({...S.ui,selectedBackupId:id||null,associations:[]});
  if(S.pendingConfig)return;
  if(clearsAssociations)announceClearedAssociations();
  discard();S.snapshot=null;S.matches=false;renderModels();await loadBackup();renderModels();
 });
}
async function loadBackup(){const context=operationContext(),source=structuredClone(S.ui.source);let backups=[],storage=null,snapshot=null,matches=false,view=null;if(configured(source)){[view,storage]=await Promise.all([api('/api/backups/list',{source,view:true,selectedId:S.ui.selectedBackupId}),api('/api/storage',{source})]);if(!sameContext(context))return;backups=Array.isArray(view)?view:view.backups}const selected=backups.some(b=>b.id===S.ui.selectedBackupId&&b.valid)?S.ui.selectedBackupId:null;if(selected&&!Array.isArray(view)){snapshot=view.snapshot;matches=view.matches}else if(selected){snapshot=await api('/api/backups/read',{source,id:selected});if(!sameContext(context))return;matches=(await api('/api/check-source',{source,id:snapshot.id})).matches;if(!sameContext(context))return}S.backups=backups;S.storage=storage;S.ui.selectedBackupId=selected;const options='<option value="">请选择一份 MOD备份</option>'+backups.map(b=>`<option value="${esc(b.id)}"${b.valid?'':' disabled'}>${esc(backupLabel(b))}</option>`).join('');for(const id of ['backupMain','backupMaintenance']){$('#'+id).innerHTML=options;$('#'+id).value=selected||''}reflectBackupPicker();renderStorage();S.snapshot=snapshot;S.matches=matches;}
async function reload({keep=true,configuration=false,duringWrite=false,duringConfiguration=false}={}){if((S.busy&&!duringWrite)||(S.configuring&&!duringConfiguration)){S.pendingConfig=true;return}if(S.loading){if(configuration)S.pendingConfig=true;return}S.loading=true;let restoreScroll=false;const oldSource=JSON.stringify(S.scan?.source),oldSelected=S.selected.map(id=>get(id)).filter(Boolean).map(m=>({id:m.id,signature:JSON.stringify([m.name,m.uuid,m.identity])}));S.plan=null;if($('#dialogShade').classList.contains('open'))hideDialog();updateControls();try{if(configuration){const previous=JSON.stringify([S.ui.source,S.ui.selectedBackupId]);S.ui=await api('/api/ui/state');if(previous!==JSON.stringify([S.ui.source,S.ui.selectedBackupId])){S.storage=null;renderStorage();discard();keep=false}reflectUi();if(S.ui.source?.profilesDir)await profiles(S.ui.source,{restore:true})};await loadBackup();S.scan=configured()?await api('/api/scan',{source:S.ui.source}):null;await status();rebuildModels();restoreScroll=restoreBrowse();S.selected=keep&&oldSource===JSON.stringify(S.scan?.source)?oldSelected.filter(item=>{const m=get(item.id);return m&&item.signature===JSON.stringify([m.name,m.uuid,m.identity])}).map(m=>m.id):[];renderScanNotice();}catch(error){S.scan=null;rebuildModels();throw error}finally{S.loading=false;renderLists();if(restoreScroll)restoreBrowseScroll();updateControls();flushConfiguration();}}
function rebuildModels(){S.models=buildModels(S.scan,S.snapshot);S.shortIds=shortUuidLabels([...S.models.history.mods,...S.models.current.mods].map(m=>m.uuid));S.selected=S.selected.filter(id=>get(id))}
function renderModels(){rebuildModels();renderLists();updateControls()}
// Presentation state only: never narrow inventory checks or rewrite fixed pair slots.
function renderFilterControls(){
 for(const side of ['history','current']){
  $('#filter'+(side==='history'?'History':'Current')).value=S.filters[side];
  const button=$('#'+(side==='history'?'linkFilters':'linkFiltersCurrent'));
  $('#filterLinkGroup'+(side==='history'?'History':'Current')).classList.toggle('active',S.filtersLinked);
  button.classList.toggle('active',S.filtersLinked);button.setAttribute('aria-pressed',String(S.filtersLinked));button.title=S.filtersLinked?'联动已开启：左右一起切换筛选':'联动已关闭：两侧分别筛选';
 }
}
function resetMaintenanceFilters(){S.filters={history:'all',current:'all'};S.searchLink=null;S.searchMode=null;for(const side of ['history','current']){S.scroll[side]=0;$('#'+side+'List').scrollTop=0}renderFilterControls();renderSearchControls()}
function changeMaintenanceFilter(side,value){
 clearTemporaryLocations();setHoveredMod(null);
 const filter=normalizeMaintenanceFilter(side,value),previous=S.filters,autoOff=S.filtersLinked&&!canLinkMaintenanceFilter(side,filter);
 if(autoOff)S.filtersLinked=false;
 S.filters=linkedMaintenanceFilters(previous,side,filter,S.filtersLinked);closeMenu();
 for(const name of ['history','current'])if(S.searchLink||previous[name]!==S.filters[name]){S.scroll[name]=0;$('#'+name+'List').scrollTop=0}
 renderLists();saveBrowse();
 if(autoOff){const label=maintenanceFilterChoices(side).find(choice=>choice.value===filter)?.label;toast(`“${label}”只用于当前MOD，已关闭联动。`)}
}
function toggleFilterLink(side='history'){
 clearTemporaryLocations();setHoveredMod(null);
 if(S.filtersLinked){S.filtersLinked=false;renderLists();saveBrowse();return}
 if(!canLinkMaintenanceFilter(side,S.filters[side])){toast('这个筛选只用于当前MOD，换一个筛选后可开启联动。');return}
 S.filtersLinked=true;changeMaintenanceFilter(side,S.filters[side]);
}
function renderSearchControls(){
 const linked=!!S.searchLink;
 for(const side of ['history','current']){
  const suffix=side==='history'?'History':'Current',input=$('#search'+suffix),field=$('#searchField'+suffix),button=$('#linkSearch'+suffix),mode=$('#searchMode'+suffix);
  const label=maintenanceSearchChoices().find(choice=>choice.value===S.searchFields[side])?.label||'全部字段';
  field.value=S.searchFields[side];field.disabled=false;input.disabled=false;
  if(input.value!==S.query[side])input.value=S.query[side];
  input.placeholder=`搜索${label==='全部字段'?'MOD、UUID 或分隔符':label}…`;input.title='';
  button.classList.toggle('active',linked);button.setAttribute('aria-pressed',String(linked));
  $('#searchLinkGroup'+suffix).classList.toggle('active',linked);
  button.disabled=!linked&&!S.query.history.trim()&&!S.query.current.trim();
  button.innerHTML=ic('link');
  button.title=linked?'关闭搜索联动':'开启搜索联动，按 UUID 显示另一侧的对应 MOD';
  button.setAttribute('aria-label',linked?'关闭搜索联动':`以${side==='history'?'历史':'当前'}搜索发起联动`);
  $('#searchModeRow'+suffix).hidden=!linked;
  mode.value=S.searchLink||S.searchMode||side;
  mode.title=maintenanceLinkChoices().find(choice=>choice.value===mode.value)?.label||'搜索联动方式';
 }
}
function changeMaintenanceSearch(side,{query,field}={}){
 clearTemporaryLocations();setHoveredMod(null);
 if(query!==undefined)S.query[side]=String(query);
 if(field!==undefined)S.searchFields[side]=normalizeMaintenanceSearch(field);
 const wasLinked=!!S.searchLink;
 if(!S.query.history.trim()&&!S.query.current.trim())S.searchLink=null;
 for(const name of wasLinked?['history','current']:[side]){S.scroll[name]=0;$('#'+name+'List').scrollTop=0}
 renderLists();saveBrowse();
 if(wasLinked&&!S.searchLink)toast('两侧关键词已清空，搜索联动已关闭。');
}
function toggleSearchLink(side){
 clearTemporaryLocations();setHoveredMod(null);
 if(S.searchLink)S.searchLink=null;
 else if(S.query.history.trim()||S.query.current.trim())S.searchLink=S.searchMode||(S.query[side].trim()?side:(side==='history'?'current':'history'));
 else return;
 for(const name of ['history','current']){S.scroll[name]=0;$('#'+name+'List').scrollTop=0}
 renderLists();saveBrowse();
}
function changeSearchMode(value){
 if(!S.searchLink||!maintenanceLinkChoices().some(choice=>choice.value===value))return;
 S.searchMode=value;
 clearTemporaryLocations();setHoveredMod(null);S.searchLink=value;
 for(const side of ['history','current']){S.scroll[side]=0;$('#'+side+'List').scrollTop=0}
 renderLists();saveBrowse();
}
function saveBrowse(){try{sessionStorage.setItem('elderecho-browse',JSON.stringify({context:JSON.stringify([S.ui.source,S.ui.selectedBackupId]),query:S.query,searchFields:S.searchFields,searchLink:S.searchLink,searchMode:S.searchMode,filters:S.filters,filtersLinked:S.filtersLinked,collapsed:{history:[...S.collapsed.history],current:[...S.collapsed.current]},scroll:S.scroll}))}catch{}}
function restoreBrowse(){
 if(S.browseRestored)return;S.browseRestored=true;
 try{
  const saved=JSON.parse(sessionStorage.getItem('elderecho-browse'));if(saved?.context!==JSON.stringify([S.ui.source,S.ui.selectedBackupId]))return;
  S.filters={history:normalizeMaintenanceFilter('history',saved.filters?.history),current:normalizeMaintenanceFilter('current',saved.filters?.current)};
  S.filtersLinked=saved.filtersLinked===true&&canLinkMaintenanceFilter('history',S.filters.history)&&S.filters.history===S.filters.current;
  for(const side of ['history','current']){
   S.query[side]=typeof saved.query?.[side]==='string'?saved.query[side]:'';S.searchFields[side]=normalizeMaintenanceSearch(saved.searchFields?.[side]);
   S.collapsed[side]=new Set(Array.isArray(saved.collapsed?.[side])?saved.collapsed[side]:[]);S.scroll[side]=Number.isFinite(saved.scroll?.[side])?saved.scroll[side]:0;
  }
  S.searchLink=maintenanceLinkChoices().some(choice=>choice.value===saved.searchLink)&&(S.query.history.trim()||S.query.current.trim())?saved.searchLink:null;
  S.searchMode=maintenanceLinkChoices().some(choice=>choice.value===saved.searchMode)?saved.searchMode:null;
  return true;
 }catch{}
}
function restoreBrowseScroll(){
 for(const side of ['history','current']){const list=$('#'+side+'List'),before=list.scrollTop;list.scrollTop=S.scroll[side];if(list.scrollTop!==before)renderPane(side)}
}
function renderLists(){renderFilterControls();renderSearchControls();for(const side of ['history','current'])renderPane(side);renderSelection()}
function paneRows(side){return maintenanceRows(S.models,side,{query:S.query,fields:S.searchFields,collapsed:S.collapsed,filters:S.filters,associations:S.ui.associations,searchLink:S.searchLink,located:S.located,locatedGroups:S.locatedGroups})}
function searchLinkEmpty(linked){
 if(linked.mode==='intersection')return '两侧搜索没有共同 UUID，或结果被本侧状态筛选隐藏。';
 if(linked.mode==='union')return '没有符合两侧搜索和本侧状态筛选的 MOD。';
 if(!linked.sourceMatched)return '另一侧没有符合关键词的 MOD。请调整搜索条件。';
 if(!linked.uuidCount)return '命中的 MOD 没有有效 UUID，无法找到对应项。';
 if(!linked.counterpartCount)return '未找到对应 UUID 的 MOD。';
 return `找到 ${linked.counterpartCount} 个对应 MOD，当前被本侧搜索或状态筛选隐藏。`;
}
function renderPane(side){
 const list=$('#'+side+'List'),flat=paneRows(side),slice=windowSlice(flat.rows,list.scrollTop,list.clientHeight||341);
 const suffix=side==='history'?'History':'Current';$('#locateNotice'+suffix).hidden=!S.located[side].size&&!S.locatedGroups[side].size;
 const groupFilter=['associated','unassociated'].includes(S.filters[side]),count=groupFilter?`${flat.matchedGroups} 个分隔符 · ${flat.matched} 个 MOD`:`${flat.matched} 个匹配`;
 $('#'+side+'Shown').textContent=(flat.linked&&['history','current'].includes(S.searchLink)?`${flat.matched} 个对应`:count)+(S.batch.active?` · 已选 ${batchCount(side)}`:'');
 if(!flat.rows.length){
  const missingSource=!S.ui.source||!S.scan,missingBackup=side==='history'&&!S.snapshot;
  const message=S.loading?'正在读取 MO2 配置…':missingSource?'请先在工作台选择 MOD 文件夹、profiles 文件夹和当前配置':missingBackup?(!S.backups.length?'当前配置还没有 MOD备份，请回到工作台创建。':'请选择一份 MOD备份'):flat.linked?searchLinkEmpty(flat.linked):S.query[side]?'没有符合搜索与筛选的 MOD 或分隔符，请调整搜索或筛选条件。':S.filters[side]!=='all'?'没有符合筛选的项目，可切换为“全部”。':side==='history'?'这份备份没有历史MOD记录。':'所选 MOD 文件夹中没有当前MOD，请核对工作台路径。';
  list.innerHTML=`<div class="empty-list">${message}</div>`;return;
 }
 list.innerHTML=`<div class="list-virtual" style="height:${slice.height}px">${slice.rows.map((row,i)=>row.type==='group'?`<div class="grouphead virtual-line${locateMarks.has('separator:'+side+':'+row.group.id)?' located':''}" style="top:${(slice.start+i)*32}px" data-head="${side}:${row.group.id}" tabindex="0"><button class="groupfold" data-toggle="${side}:${row.group.id}" aria-label="折叠或展开 ${esc(row.group.name)}">${ic(S.collapsed[side].has(row.group.id)&&!flat.expanded?'right':'down')}</button><span class="groupname" title="${esc(row.group.name)}">${esc(row.group.name.replace(/_separator$/i,''))}</span><span class="group-count">${row.count}</span>${separatorAssociationMark(side,row.group)}<span class="spacer"></span><button class="row-more" data-groupmenu="${side}:${row.group.id}" aria-label="${esc(row.group.name)} 菜单">${ic('more')}</button></div>`:renderRow(row.mod,(slice.start+i)*32)).join('')}</div>`;
}
function groupAssociation(side,group){
 const name=separatorAssociationName(side,group,S.ui.associations);if(!name)return null;
 const targetSide=side==='history'?'current':'history',target=S.models[targetSide].groups.find(g=>g.kind==='separator'&&g.name.toLowerCase()===name.toLowerCase());
 return {side:targetSide,name,group:target||null};
}
function separatorAssociationMark(side,group){
 const association=groupAssociation(side,group);if(!association)return '';
 const label=`已手动关联的${association.side==='current'?'当前MOD':'历史MOD'}分隔符：${association.name}${association.group?'；点击定位':'；已不存在，请重新关联'}`;
 return `<button type="button" class="separator-association${association.group?'':' unavailable'}" data-locate-associated-group="${side}:${group.id}" title="${esc(label)}" aria-label="${esc(label)}">${ic('link')}<span>关联：${esc(association.name.replace(/_separator$/i,''))}</span></button>`;
}
function locateAssociatedGroup(side,id){
 const source=S.models[side]?.groups.find(g=>g.id===id),association=groupAssociation(side,source);
 if(!association){toast('这个分隔符还没有手动关联。');return}
 if(!association.group){toast(`关联的${association.side==='current'?'当前MOD':'历史MOD'}分隔符已不存在，请重新关联。`);return}
 const targetSide=association.side,group=association.group,list=$('#'+targetSide+'List');
 closeMenu();S.locatedGroups[targetSide].add(group.id);S.collapsed[targetSide].delete(group.id);
 const key='separator:'+targetSide+':'+group.id,mark=Symbol();locateMarks.set(key,mark);renderPane(targetSide);
 const flat=paneRows(targetSide),index=flat.rows.findIndex(row=>row.type==='group'&&row.group.id===group.id);
 list.scrollTop=Math.max(0,index*32-80);S.scroll[targetSide]=list.scrollTop;renderPane(targetSide);saveBrowse();
 $$('[data-head]').find(el=>el.dataset.head===targetSide+':'+group.id)?.focus({preventScroll:true});
 toast('已临时显示关联分隔符，可点击“返回搜索结果”恢复列表。');
 setTimeout(()=>{if(locateMarks.get(key)===mark){locateMarks.delete(key);renderPane(targetSide)}},1800);
}
function renderRow(m,top){const n=(S.batch.active?S.batch.selected[m.side]:S.selected).indexOf(m.id)+1;return `<div class="mod-row virtual-line${n?' selected':''}${locateMarks.has(m.id)?' located':''}${S.hoverUuid&&validUuid(m.uuid)&&m.uuid.toLowerCase()===S.hoverUuid?' uuid-hover':''}" style="top:${top}px" data-row="${esc(m.id)}" tabindex="0" role="button" aria-pressed="${!!n}" title="${esc(m.name+'\n'+(m.uuid||shortId(m.uuid,m.identity)))}"><span class="slot-checkbox">${n||''}</span><span class="state-mark${m.enabled?'':' off'}">${m.enabled?'✓':'–'}</span><span class="mod-name">${esc(m.name)}</span>${validUuid(m.uuid)?`<span class="mod-short-id" title="${esc(m.uuid)}">${esc(shortId(m.uuid,m.identity))}</span>`:''}${m.status?`<span class="status${m.identity!=='valid'?' warn':''}">${esc(m.status)}</span>`:''}<button class="row-more" data-rowmenu="${esc(m.id)}" aria-label="${esc(m.name)} 右键菜单">${ic('more')}</button></div>`}
function renderSelection(){if(S.batch.active){renderBatch();return}$('#selectedCount').textContent=`已选择 ${S.selected.length} / 2`;$('#selectionCards').innerHTML=[0,1].map(i=>{const m=get(S.selected[i]);const content=`<span class="number-circle">${i+1}</span><span class="selection-text"><strong>${m?`<span class="selection-side">${sideText(m)}</span><span class="selection-name">${esc(m.name)}</span>`:`选择 ${i+1}`}</strong><small class="${m?'selecteduuid':''}">${m?esc(shortId(m.uuid,m.identity)):'单击 MOD 选择；再次单击取消选择'}</small></span>`;return `<div class="select-card ${m?'filled':''}">${m?`<button class="selection-locate" title="${esc(m.name+'\n'+(m.uuid||shortId(m.uuid,m.identity)))}" data-locate-mod="${esc(m.id)}" aria-label="定位 ${esc(m.name)}">${content}</button><button class="toolbtn compact selection-cancel" data-cancel-selection="${esc(m.id)}" aria-label="取消选择 ${esc(m.name)}">取消选择</button>`:content}</div>`}).join('')}

function toggleSelection(id){if(S.batch.active){toggleBatchSelection(id);return}if(!get(id))return;closeMenu();const next=toggleOrdered(S.selected,id);if(next===S.selected){toast('全窗口最多选择两个 MOD，请先取消一个已选项。');return}S.selected=next;S.selectionRevision++;S.plan=null;renderLists()}
function locateRecords(ids){
 const records=ids.map(get).filter(Boolean);if(!records.length)return;closeMenu();
 const sides=new Set(records.map(m=>m.side));
 for(const m of records){S.located[m.side].add(m.id);S.collapsed[m.side].delete(m.group);locateMarks.set(m.id,true)}
 for(const side of sides){renderPane(side);const first=records.find(m=>m.side===side);const flat=paneRows(side),idx=flat.rows.findIndex(r=>r.mod?.id===first.id);$('#'+side+'List').scrollTop=Math.max(0,idx*32-140);S.scroll[side]=$('#'+side+'List').scrollTop;renderPane(side)}
 toast('已临时显示定位项，可点击“返回搜索结果”恢复列表。');
 const first=$$('[data-row]').find(e=>e.dataset.row===records[0].id);first?.focus({preventScroll:true});setTimeout(()=>{for(const m of records)locateMarks.delete(m.id);renderLists()},1800)
}
function clearTemporaryLocations(side){
 for(const name of side?[side]:['history','current']){S.located[name].clear();S.locatedGroups[name].clear()}
}
function returnToSearch(side){
 clearTemporaryLocations(side);S.scroll[side]=0;$('#'+side+'List').scrollTop=0;renderPane(side);saveBrowse();
}
function setHoveredMod(id){
 const mod=get(id),uuid=validUuid(mod?.uuid)?mod.uuid.toLowerCase():null;
 if(S.hoverUuid===uuid)return;
 S.hoverUuid=uuid;
 for(const row of $$('[data-row]')){const item=get(row.dataset.row);row.classList.toggle('uuid-hover',!!uuid&&validUuid(item?.uuid)&&item.uuid.toLowerCase()===uuid)}
}
function bindPaneInteractions(side){
 const suffix=side==='history'?'History':'Current',list=$('#'+side+'List');
 $('#searchMode'+suffix).innerHTML=maintenanceLinkChoices().map(choice=>`<option value="${choice.value}">${esc(choice.label.split(' · ')[0])}</option>`).join('');
 $('#searchMode'+suffix).onchange=event=>changeSearchMode(event.target.value);
 $('#returnSearch'+suffix).onclick=()=>returnToSearch(side);
 list.addEventListener('pointerover',event=>setHoveredMod(event.target.closest('[data-row]')?.dataset.row));
 list.addEventListener('pointerleave',()=>setHoveredMod(null));
 list.addEventListener('focusin',event=>setHoveredMod(event.target.closest('[data-row]')?.dataset.row));
 list.addEventListener('focusout',event=>{if(!list.contains(event.relatedTarget))setHoveredMod(null)});
 list.addEventListener('scroll',()=>setHoveredMod(null));
}
function locateSelected(id){locateRecords([id])}
function shortId(uuid,identity){return identity==='invalid'?'识别码无效':validUuid(uuid)?S.shortIds.get(uuid.toLowerCase())||uuid.replaceAll('-','').slice(0,8):'缺少识别码'}
function batchCount(side){return S.batch.selected[side].filter(Boolean).length}
function batchProblem(){
 const h=S.batch.selected.history,c=S.batch.selected.current,hn=batchCount('history'),cn=batchCount('current');
 if(!hn&&!cn)return '分别选择历史MOD和当前MOD，相同编号组成一对。';
 if(hn!==cn)return (hn>cn?'当前MOD':'历史MOD')+'还需选择 '+Math.abs(hn-cn)+' 项';
 for(let i=0;i<Math.max(h.length,c.length);i++)if(!!h[i]!==!!c[i])return `第 ${i+1} 号还未选择${h[i]?'当前MOD':'历史MOD'}`;
 const available=new Set([...S.models.history.mods,...S.models.current.mods].map(m=>m.id));
 if([...h,...c].some(id=>id&&!available.has(id)))return '有已选 MOD 发生变化，请取消后重新选择。';
 if(!S.matches)return '请选择与当前配置对应的 MOD备份。';
 return '';
}
function updateBatchControls(){
 const button=$('#batchInheritance');button.textContent=S.batch.active?'退出批量':'批量继承';
 button.disabled=interactionLocked()||(!S.batch.active&&(!S.scan||!S.snapshot||!S.matches));
 button.title=S.batch.active?'退出批量选择':S.matches?'按顺序为多个当前MOD认领历史记录':'请先选择与当前配置对应的 MOD备份';
 $('#batchReview').disabled=!!batchProblem()||writingBlocked()||!!S.batch.preparing;
 $('#batchClear').disabled=interactionLocked()||(!S.batch.selected.history.length&&!S.batch.selected.current.length);
}
function toggleBatchMode(){
 if(interactionLocked())return;
 if(!S.batch.active&&(!S.scan||!S.snapshot||!S.matches))return;
 S.batch.active=!S.batch.active;S.selectionRevision++;S.batch.selected={history:[],current:[]};S.batch.records.clear();S.batch.drag=null;S.batch.note='';S.plan=null;
 $('#maintenanceView').classList.toggle('batch-active',S.batch.active);
 $('#selectionCards').classList.toggle('hidden',S.batch.active);$('#batchPanel').classList.toggle('hidden',!S.batch.active);
 batchSplitter?.setActive(S.batch.active);
 renderLists();updateControls();
}
function clearBatch(){S.batch.selected={history:[],current:[]};S.batch.records.clear();S.batch.drag=null;S.batch.note='';S.plan=null;renderLists()}
function toggleBatchSelection(id){
 if(interactionLocked())return;const m=get(id)||S.batch.records.get(id);if(!m)return;
 closeMenu();const selected=S.batch.selected[m.side],index=selected.indexOf(id);
 if(index<0){if(!get(id))return;const empty=selected.indexOf(null);if(empty<0)selected.push(id);else selected[empty]=id;S.batch.records.set(id,{...m})}else{selected[index]=null;S.batch.records.delete(id)}
 S.batch.note=index>=0?'已移除，其他编号保持不变。':'配对已变化，请重新核对。';S.plan=null;renderLists();
}
function batchRow(index){return {index,history:get(S.batch.selected.history[index])||S.batch.records.get(S.batch.selected.history[index]),current:get(S.batch.selected.current[index])||S.batch.records.get(S.batch.selected.current[index])}}
function renderBatch(){
 $('#selectedCount').textContent=`历史 ${batchCount('history')} · 当前 ${batchCount('current')}`;
 const count=batchCount('history');
 $('#batchTitle').textContent='继承配对'+(count?'（'+count+' 对）':'');
 $('#batchNote').textContent=batchProblem()||S.batch.note||'同号配对；拖动同一侧的 MOD 可交换位置。';
 $('#batchReview').textContent=S.batch.preparing?'正在核对…':'核对'+(count?' '+count+' 对':'配对');
 renderBatchRows();updateBatchControls();
}
function renderBatchRows(){
 if(!S.batch.active)return;
 const list=$('#batchRows'),count=Math.max(S.batch.selected.history.length,S.batch.selected.current.length),slice=windowSlice(Array.from({length:count},(_,i)=>i),list.scrollTop,list.clientHeight||112,32);
 const cell=(m,side,index)=>`<div class="batch-object${m?'':' empty'}" data-batch-side="${side}" data-batch-slot="${index}"${m?' draggable="true"':''}><span class="slot-checkbox batch-number">${index+1}</span>${m?`<button class="batch-name-button" data-batch-locate="${esc(m.id)}" title="${esc(m.name+'\n'+(m.uuid||shortId(m.uuid,m.identity)))}"><span class="mod-name batch-mod-name">${esc(m.name)}</span><span class="mod-short-id">${esc(shortId(m.uuid,m.identity))}</span>${!get(m.id)?'<span class="status warn">已变化</span>':''}</button><button class="row-more batch-remove" data-batch-remove="${side}:${index}" aria-label="移除第 ${index+1} 号${side==='history'?'历史MOD':'当前MOD'}" title="移除">${ic('close')}</button>`:'<span class="batch-unselected">尚未选择</span>'}</div>`;
 list.innerHTML=count?`<div class="batch-virtual" style="height:${count*32}px">${slice.rows.map(index=>{
  const row=batchRow(index);
  return `<div class="batch-pair-row" style="top:${index*32}px">${cell(row.history,'history',index)}${cell(row.current,'current',index)}</div>`
 }).join('')}</div>`:'<p class="batch-empty">从上方两侧列表选择 MOD，按相同编号配对。</p>';
}
function handleBatchClick(event){
 if(interactionLocked())return;const remove=event.target.closest('[data-batch-remove]'),locate=event.target.closest('[data-batch-locate]');
 if(locate){locateRecords([locate.dataset.batchLocate]);return}
 if(!remove)return;const [side,value]=remove.dataset.batchRemove.split(':'),index=Number(value);
 if(!['history','current'].includes(side)||!Number.isInteger(index)||index<0)return;
 const id=S.batch.selected[side][index];if(id)toggleBatchSelection(id);
}
function handleBatchContext(event){
 const cell=event.target.closest('[data-batch-side]');if(!cell)return;
 const id=S.batch.selected[cell.dataset.batchSide]?.[Number(cell.dataset.batchSlot)],m=get(id)||S.batch.records.get(id);if(!m)return;
 event.preventDefault();showModMenu(m,event.clientX,event.clientY,cell);
}
function handleBatchDragStart(event){
 const cell=event.target.closest('[data-batch-side]');if(!cell||interactionLocked()||!S.batch.active){event.preventDefault();return}
 const side=cell.dataset.batchSide,index=Number(cell.dataset.batchSlot),id=S.batch.selected[side]?.[index];
 if(!id||!get(id)){event.preventDefault();return}
 S.batch.drag={side,index,id};event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain','ElderEcho MOD');
}
function handleBatchDragOver(event){
 const cell=event.target.closest('[data-batch-side]'),drag=S.batch.drag;if(!drag||!cell||cell.dataset.batchSide!==drag.side||interactionLocked())return;
 event.preventDefault();event.dataTransfer.dropEffect='move';$$('.batch-object.drag-target').forEach(el=>el.classList.remove('drag-target'));cell.classList.add('drag-target');
}
function handleBatchDragEnd(){S.batch.drag=null;$$('.batch-object.drag-target').forEach(el=>el.classList.remove('drag-target'))}
function handleBatchDrop(event){
 const cell=event.target.closest('[data-batch-side]'),drag=S.batch.drag;
 handleBatchDragEnd();if(!cell||!drag||!S.batch.active||interactionLocked()||cell.dataset.batchSide!==drag.side)return;
 const index=Number(cell.dataset.batchSlot),ids=S.batch.selected[drag.side],count=Math.max(S.batch.selected.history.length,S.batch.selected.current.length);
 if(!Number.isInteger(index)||index<0||index>=count||ids[drag.index]!==drag.id||index===drag.index)return;
 event.preventDefault();while(ids.length<=index)ids.push(null);[ids[drag.index],ids[index]]=[ids[index],ids[drag.index]];
 S.batch.note='配对已变化，请重新核对。';S.plan=null;renderLists();
}
function inheritanceReviewBody(plan){
 const reviewCard=(name,uuid,label,historical,unchanged=false)=>`<div class="batch-review-card ${historical?'historical':'current'}"><span class="batch-review-icon">${ic(historical?'cube':'folder')}</span><div class="batch-review-content">${referenceName(name,label)}<div class="batch-review-identity"><span class="sr-only">${historical?'识别码':'当前识别码'}</span><code title="${esc(uuid||'无有效识别码')}">${esc(uuid||'无有效识别码')}</code>${unchanged?`<span class="record-state enabled">${ic('check')}无需修改</span>`:''}</div>${!historical&&!unchanged?'<span class="sr-only">将使用左侧历史MOD的识别码</span>':''}</div></div>`;
 const records=plan.batch.pairs.map(p=>`<li><span class="number-circle">${(p.slotIndex??p.index)+1}</span><div class="batch-review-names">${reviewCard(p.historyName,p.newUuid,'历史MOD',true)}<span class="batch-review-arrow" aria-hidden="true">${ic('back')}</span>${reviewCard(p.targetName,p.oldUuid,'当前MOD',false,p.targetUnchanged??p.unchanged)}</div></li>`).join('');
 const holders=plan.changes.filter(c=>c.issueNew).map(c=>`<li><span title="${esc(c.name)}">${esc(c.name)}</span><small>将生成新识别码；原识别码：${esc(c.oldUuid||'无有效识别码')}</small></li>`).join('');
 return `<p class="feedback-summary">确认后，当前MOD会使用对应历史MOD的识别码。</p><div class="batch-review-columns"><span>${ic('database')}历史MOD</span><span></span><span>${ic('folder')}当前MOD</span></div><ol class="batch-review-list">${records}</ol>${holders?`<div class="batch-holder-note"><div class="batch-holder-heading">${ic('notice')}<strong>以下当前MOD正在使用本次要继承的识别码</strong></div><p>确认后会为它们生成新识别码，把原识别码交给上方对应的当前MOD。</p><ul>${holders}</ul></div>`:''}${plan.batch.recoveryTarget==='after'?'<p class="feedback-advice">本次涉及重复识别码。发生错误时，程序会尝试完成已确认的修改；请以操作结果为准。</p>':''}`;
}
async function prepareBatch(){
 if(batchProblem()||writingBlocked()||S.batch.preparing)return;
 const context=operationContext(),signature=JSON.stringify(S.batch.selected);
 const pairs=S.batch.selected.history.flatMap((id,index)=>id?[{historyIndex:S.models.history.mods.findIndex(m=>m.id===id),targetName:get(S.batch.selected.current[index]).name,slotIndex:index}]:[]);
 S.batch.preparing=true;renderBatch();
 try{
  const plan=await api('/api/identity/prepare',{source:structuredClone(S.ui.source),operation:{action:'inherit-batch',backupId:S.ui.selectedBackupId,pairs}});
  if(!sameContext(context)||!S.batch.active||signature!==JSON.stringify(S.batch.selected)||writingBlocked())return;
  S.plan=plan.planId;
  const body=inheritanceReviewBody(plan);
  const actions=[{label:'返回调整',callback:()=>{S.plan=null;hideDialog()}}];
  if(!plan.noop)actions.push({label:'确认继承',primary:true,callback:()=>{
   if(S.plan!==plan.planId||!sameContext(context)||signature!==JSON.stringify(S.batch.selected)){toast('配对或配置已变化，请重新核对。');hideDialog();return}
   hideDialog();write('批量继承历史MOD','/api/identity/execute',{planId:plan.planId,confirmed:true},{context}).then(data=>{if(data?.ok){clearBatch();S.batch.note='本批继承已完成，可继续选择下一批。';renderBatch()}}).catch(failure);
  }});
  showDialog(plan.noop?'这些 MOD 已经对应，无需修改':'核对批量继承',body,actions,{variant:'uuid',batchReview:true,titleIcon:'layers'});
 }catch(error){failure(error)}finally{S.batch.preparing=false;if(S.batch.active)renderBatch()}
}
function recordState(text,kind='quiet'){return `<span class="record-state ${kind}">${esc(text)}</span>`}
function detail(m){
 const fields=[
  ['folder','来源',recordState(sideText(m),'source')],
  ['file','名称',referenceName(m.name,'MOD')],
  ['shield','识别码（UUID）',`<code class="record-uuid">${esc(m.uuid||shortId(m.uuid,m.identity))}</code>`],
  ['info','识别码状态',recordState(m.status||'正常',m.status&&m.status!=='正常'?'warning':'enabled')],
  ['layers','MOD分隔符',esc(S.models[m.side].groups.find(g=>g.id===m.group)?.name||'Top')],
  ['play','启用状态',recordState(m.enabled===null?'未列入当前 Profile':m.enabled?'启用':'禁用',m.enabled?'enabled':'quiet')],
  ['settings','MOD 分类',esc(m.nameClass==='RES'?'个人 MOD':m.nameClass==='NRES'?'其他 MOD':m.nameClass||'其他 MOD')]
 ];
 const plugins=m.plugins?.length?`<section class="record-plugins" aria-label="附属插件"><div class="record-plugins-heading">${ic('puzzle')}<strong>附属插件</strong><span class="record-plugin-count">${m.plugins.length}</span><details class="uuid-help policy-help record-plugins-help"><summary aria-label="附属插件状态说明" title="附属插件状态说明">${ic('info')}</summary><div class="uuid-help-content"><p>列出这个 MOD 文件夹中的插件。历史MOD显示备份记录的状态，当前MOD显示所选配置记录的状态。</p><p>“未知”表示该记录无法确认插件的启用/禁用状态，请在 MO2 中核对。</p></div></details></div><ul class="record-plugin-list">${m.plugins.map(p=>{const type=/\.(esp|esm|esl)$/i.exec(p.name)?.[1].toUpperCase();return `<li>${ic('file')}${referenceName(p.name,'插件')}<span class="record-plugin-type">${esc(type||'文件')}</span>${recordState(p.enabled==null?'未知':p.enabled?'启用':'禁用',p.enabled?'enabled':'quiet')}</li>`}).join('')}</ul></section>`:'';
 showDialog('MOD 记录详情',`<dl class="mod-record-table">${fields.map(([icon,label,value])=>`<div class="mod-record-row"><dt>${ic(icon)}<span>${esc(label)}</span></dt><dd>${value}</dd></div>`).join('')}</dl>${plugins}`,[{label:'关闭',primary:true,callback:hideDialog}],{variant:'record',recordDetails:true,titleIcon:'info'});
}
function menuActions(m){
 const history=m.side==='history';
 let folderReason='';
 if(interactionLocked())folderReason='正在读取或执行操作，请稍后再试';
 else if(!configured()||(history&&(!S.snapshot||!S.ui.selectedBackupId)))folderReason='请先选择 MO2 配置和 MOD备份';
 else if(history&&(!validUuid(m.uuid)||!uuidOwners(m.uuid).length))folderReason='未找到对应的当前 MOD';
 const own=[{name:'查看详情',icon:'info',do:()=>detail(m)},{name:history?'打开此 MOD 对应的当前 MOD 文件夹':'打开此 MOD 文件夹',icon:'folder',disabled:!!folderReason,reason:folderReason,do:()=>openModDirectory(m)}],pair=[],identityIssue=S.scan?.issues?.some(i=>['MOD_LINK_UNSUPPORTED','IDENTITY_READ_FAILED','MOD_DIRECTORY_UNREADABLE'].includes(i.code)),blocked=writingBlocked()||!S.scan||identityIssue||S.batch.active,blockedReason=S.batch.active?'请先退出批量选择，再进行单项识别码操作':identityIssue?'列表中有 MOD 出现问题，请先处理后再操作':blocked?'有操作正在进行或未完成，请稍后再试':'';const add=(name,operation,reason='')=>own.push({name,icon:'settings',disabled:blocked||!!reason,reason:blockedReason||reason,do:()=>prepareIdentity(operation,name)});if(m.side==='history'){const owners=uuidOwners(m.uuid);if(owners.length)own.push({name:'找到使用此识别码的 MOD',icon:'eye',do:()=>locateRecords(owners.map(x=>x.id))});}else{if(m.identity==='missing')add('生成识别码（UUID）…',{action:'initialize',names:[m.name]});else add(m.identity==='invalid'?'修复识别码（UUID）…':'更换识别码（UUID）…',{action:'reassign',name:m.name});if(m.identity==='duplicate'){add('保留此 MOD 的识别码…',{action:'resolve-duplicate',keeper:m.name});own.push({name:'找到冲突的 MOD',icon:'eye',do:()=>locateRecords(uuidOwners(m.uuid).map(x=>x.id))});}}
 if(!S.batch.active&&S.selected.length===2&&S.selected.includes(m.id)){let [a,b]=S.selected.map(get);const addPair=(kind,label,source,target)=>{const reason=blockedReason||(kind==='inherit'&&!S.matches?'所选 MOD备份与当前配置不匹配，无法操作':pairReason(kind,source,target,uuidOwners));pair.push({name:label,icon:'swap',disabled:!!reason,reason,do:()=>kind==='inherit'?chooseInheritance(source,target):prepareIdentity({action:kind==='swap'?'swap':'transfer',names:[source.name,target.name]},label)});};if(a.side==='current'&&b.side==='current'){addPair('transfer','把识别码转给另一个 MOD…',a,b);addPair('swap','两个 MOD 互换识别码…',a,b)}else if(a.side!==b.side){const h=a.side==='history'?a:b,c=a.side==='current'?a:b;addPair('inherit','让当前 MOD 认领这份历史记录…',h,c)}const conflicts=[...new Set([a,b].filter(x=>validUuid(x.uuid)&&uuidOwners(x.uuid).length>1).flatMap(x=>uuidOwners(x.uuid).map(y=>y.id)))];if(conflicts.length)pair.push({name:'找到冲突的 MOD',icon:'eye',do:()=>locateRecords(conflicts)})}return {own,pair}}
function listMenuActions(side){return [{header:side==='history'?'历史MOD列表':'当前MOD列表'},...[[false,'展开全部','down'],[true,'折叠全部','right']].map(([collapsed,name,icon])=>({name,icon,do:()=>{S.collapsed[side]=new Set(collapsed?S.models[side].groups.map(g=>g.id):[]);S.scroll[side]=0;$('#'+side+'List').scrollTop=0;renderPane(side);saveBrowse();if(collapsed&&(S.query[side]||S.searchLink||S.filters[side]!=='all'))toast('已折叠全部分组；搜索或筛选结果仍展开显示，清除后可见折叠状态。')}}))]}
function showListMenu(side,x,y,origin){buildMenu(listMenuActions(side),x,y,origin)}
function showModMenu(m,x,y,origin){if(!m)return;const {own,pair}=menuActions(m);buildMenu([{header:'此 MOD'},...own,...(pair.length?[{sep:true},{header:'对这两个 MOD 操作'},...pair]:[]),{sep:true},...listMenuActions(m.side)],x,y,origin)}
// These are GUI labels only; internal identity and snapshot terms are unchanged.
const guiTerms=new Set(['MOD备份','历史MOD','当前MOD','UUID','选中的历史MOD','选中的当前MOD','MOD恢复','占用方','占用该 UUID 的当前MOD']);
function guiText(text){
 return String(text).split(/(【[^】]+】)/g).map(part=>{
  const term=part.startsWith('【')&&part.endsWith('】')?part.slice(1,-1):null;
  return term&&guiTerms.has(term)?`<span class="gui-term">${esc(term)}</span>`:esc(part);
 }).join('');
}
function referenceName(name,label){return `<div class="mod-reference-info"><strong class="reference-name-preview" title="${esc(name)}">${esc(name)}</strong><details class="reference-name"><summary aria-label="展开或收起${esc(label)}的完整名称"><span class="reference-name-action">${ic('down')}</span></summary><div class="reference-full-name">${esc(name)}</div></details></div>`}
function modReference(label,m,note='',uuidLabel='识别码（UUID）'){
 const historical=m.side==='history';
 const role=String(label).match(/^(.*?)（(.*?)）$/),roleCopy=role?`<span>${esc(role[1])}</span><small>（${esc(role[2])}）</small>`:esc(label);
 return `<div class="mod-reference"><div class="mod-reference-role"><span class="reference-role-icon ${historical?'historical':'current'}">${ic(historical?'cube':'folder')}</span><span class="reference-role-copy">${roleCopy}</span></div><div class="mod-reference-info"><strong class="reference-name-preview">${esc(m.name)}</strong><details class="reference-name"><summary aria-label="展开或收起${esc(label)}的完整名称"><span class="reference-name-action">${ic('down')}</span></summary><div class="reference-full-name">${esc(m.name)}</div></details><div class="mod-reference-uuid"><span>${esc(uuidLabel)}</span>${uuidHelp('about')}<code>${esc(m.uuid||'无有效识别码')}</code></div>${note?`<small class="mod-reference-note">${esc(note)}</small>`:''}</div></div>`
}
function uuidGuide(){return `<h3>关于 MOD 识别码（UUID）</h3>
<p>识别码（UUID）保存在 MOD 文件夹的 <code>meta.ini</code> 中。程序按识别码匹配备份中的记录，MOD 改名后仍能找到对应的历史记录。</p>
<h3>关联备份的方式</h3>
<p>程序用识别码来判断：当前的哪个 MOD，对应备份里的哪条历史记录。只要识别码相同，程序就能把正确的历史记录还给正确的 MOD。</p>
<h3>如果识别码换了……</h3>
<p>更换识别码 = 在程序眼中，这个 MOD 变成了"新面孔"。原来的对应关系会断开，需要重新建立。</p>
<p><strong>更换时会更新 meta.ini 中的识别码字段，并改变这个 MOD 对应的历史记录。</strong></p>
<h3>两种更换方式</h3>
<ul><li><strong>自动生成新的</strong>：程序分配一串全新的码，MOD 从此与原历史记录脱钩。</li>
<li><strong>使用历史记录的识别码</strong>：让当前 MOD 认领那份历史记录，以后恢复备份时，程序会把那份记录还给它。</li></ul>
<h3>如果遇到冲突</h3>
<p>要认领的识别码可能已经被别的 MOD 占用了。遇到这种情况，程序会提示你怎么处理，二选一就好。</p>`}
const uuidHelpCopy={
 "about": [
  "识别码是什么？",
  "识别码（UUID）用于匹配 MOD 与备份中的历史记录。它保存在 MOD 文件夹的 meta.ini 中，MOD 改名后仍可按这串码查找。"
 ],
 "inherit": [
  "关联后有什么用？",
  "关联之后，以后恢复备份时，程序就知道要把这份历史记录还给当前的这个 MOD。"
 ],
 "conflict": [
  "为什么要先处理另一个 MOD？",
  "这个识别码已经被别的 MOD 用了。同一个码只能给一个 MOD，所以得先给那个 MOD 换一个。"
 ],
 "new": [
  "给它新码后会怎样？",
  "那个 MOD 会得到一个全新识别码，和原来的历史记录脱钩；你选中的当前 MOD 顺利拿到目标识别码。"
 ],
 "replace": [
  "互换后会怎样？",
  "两个 MOD 交换识别码，各自匹配对方原来对应的历史记录。"
 ],
 "reassign": [
  "更换识别码会影响什么？",
  "<p>新识别码会写入 MOD 文件夹的 meta.ini；以后会按新识别码查找对应的历史记录。</p>"
 ],
 "initialize": [
  "会自动生成，不用手动输入",
  "<p>程序会自动为这个 MOD 生成一串新的识别码，不需要你做任何事。</p>"
 ],
 "transfer": [
  "转移是单向的",
  "<p>「MOD 1」是先选中的 MOD，「MOD 2」是后选中的 MOD。「MOD 1」的识别码转给「MOD 2」；「MOD 1」获得一个全新识别码。「MOD 2」原来的识别码不会给任何人。</p>"
 ],
 "swap": [
  "互换是双向的",
  "<p>「MOD 1」是先选中的 MOD，「MOD 2」是后选中的 MOD。两个 MOD 把各自的识别码交换，之后各自匹配对方原来的历史记录。</p>"
 ],
 "resolve-duplicate": [
  "你选中的 MOD 不受影响",
  "<p>你右键的这个 MOD 保留它的识别码；其他使用同一识别码的 MOD 各自获得新的。</p>"
 ],
 "effects": [
  "识别码保存在哪里？",
  "本次会更新 MOD 文件夹 meta.ini 中的识别码字段，用于确定哪份历史记录对应这个 MOD。"
 ]
};
function uuidHelp(action){
 const [label,body]=uuidHelpCopy[action]||uuidHelpCopy.about;
 return `<details class="uuid-help"><summary aria-label="${esc(label)}" title="${esc(label)}">${ic('info')}</summary><div class="uuid-help-content">${body.startsWith('<')?body:`<p>${guiText(body)}</p>`}</div></details>`
}
function fitReferenceNames(){
 $$('#dialogBody .mod-reference-info').forEach(info=>{
  const details=info.querySelector('.reference-name'),preview=info.querySelector('.reference-name-preview');
  if(details.open)return;
  info.classList.remove('name-truncated');
  info.classList.toggle('name-truncated',preview.scrollHeight>preview.clientHeight+1);
 });
}
let referenceObserver;
function observeReferenceNames(){
 referenceObserver?.disconnect();
 if(typeof ResizeObserver==='undefined')return;
 referenceObserver=new ResizeObserver(fitReferenceNames);
 $$('#dialogBody .mod-reference-info').forEach(info=>{
  referenceObserver.observe(info);
  info.querySelector('.reference-name').addEventListener('toggle',fitReferenceNames);
 });
 fitReferenceNames();
}
function uuidIntro(text,action){return `<div class="uuid-intro"><p>${guiText(text)}</p>${uuidHelp(action)}</div>`}

function inheritanceNeedsBatch(history,target){
 return ['duplicate','invalid'].includes(target.identity)||uuidOwners(history.uuid).length>1;
}
async function prepareSingleInheritance(history,target,context){
 const selected=JSON.stringify(S.selected);
 const current=()=>sameContext(context)&&selected===JSON.stringify(S.selected)&&get(history.id)?.side==='history'&&get(target.id)?.side==='current';
 if(!current()||writingBlocked()||S.batch.active||!S.matches)return;
 if(S.scan?.issues?.some(issue=>['MOD_LINK_UNSUPPORTED','IDENTITY_READ_FAILED','MOD_DIRECTORY_UNREADABLE'].includes(issue.code))){toast('有 MOD 文件夹无法可靠读取，请先处理后再认领。');return}
 const historyIndex=S.models.history.mods.findIndex(mod=>mod.id===history.id);
 const operation={action:'inherit-batch',backupId:context.backup,pairs:[{historyIndex,targetName:target.name,slotIndex:0}]};
 try{
  toast('正在核对认领关系，请稍候…');
  const plan=await api('/api/identity/prepare',{source:structuredClone(S.ui.source),operation});
  if(!current()||writingBlocked()||S.batch.active)return;
  S.plan=plan.planId;
  const actions=[{label:plan.noop?'关闭':'取消',callback:()=>{S.plan=null;hideDialog()}}];
  if(!plan.noop)actions.push({label:'确认关联',primary:true,callback:()=>{
   if(S.plan!==plan.planId||!current()||writingBlocked()||S.batch.active){toast('所选 MOD 或配置已变化，请重新核对。');hideDialog();return}
   hideDialog();return write('认领历史记录','/api/identity/execute',{planId:plan.planId,confirmed:true},{context}).catch(failure);
  }});
  showDialog(plan.noop?'这两个 MOD 已经对应，无需修改':'核对历史记录认领',inheritanceReviewBody(plan),actions,{variant:'uuid',batchReview:true,titleIcon:'layers'});
 }catch(error){failure(error)}
}
function chooseInheritance(history,target=null){
 const owners=uuidOwners(history.uuid);if(!S.matches)return;
 const context={...operationContext(),selectionRevision:S.selectionRevision};
 if(target&&inheritanceNeedsBatch(history,target))return prepareSingleInheritance(history,target,context);
 if(owners.length>1)return;
 if(target&&owners.length===1&&owners[0].id===target.id){infoDialog('认领历史记录',`<p>这两个 MOD 已经关联好了，不需要再做任何操作。</p>${modReference('当前 MOD（MO2 里的）',target)}`);return}
 const candidates=S.models.current.mods.filter(m=>['valid','missing','duplicate','invalid'].includes(m.identity));
 const records=`<div class="operation-records">${modReference('历史记录（备份里的）',history)}${target?modReference('当前 MOD（MO2 里的）',target):'<label for="inheritTarget">输入当前 MOD 的名称</label><input id="inheritTarget" class="editable" list="currentModNames" autocomplete="off"><datalist id="currentModNames">'+candidates.map(m=>`<option value="${esc(m.name)}"></option>`).join('')+'</datalist>'}</div>`;
 const holder=owners.length?`<section class="uuid-conflict" aria-label="UUID 冲突处理"><div class="conflict-heading"><span class="conflict-alert">${ic('alert')}</span><div class="holder-intro">${guiText('识别码被另一个 MOD 占用了')}${uuidHelp('conflict')}</div></div><div class="conflict-body"><p class="conflict-summary">${guiText('同一个识别码只能给一个 MOD 用。你需要先给那个 MOD 换一个新的识别码。')}</p>${modReference('占用识别码的 MOD',owners[0])}<fieldset class="inheritance-options"><legend>那个 MOD 的识别码怎么处理？</legend><div class="inheritance-option-row"><label class="inheritance-choice"><input type="radio" name="holderPlan" value="new" checked>${ic('wand')}<span><strong>给它自动分配一个新识别码</strong></span></label>${uuidHelp('new')}</div><div class="inheritance-option-row"><label class="inheritance-choice"><input type="radio" name="holderPlan" value="replace" id="replaceHolder">${ic('swap')}<span><strong>和我选中的当前 MOD 互换识别码</strong><small id="replaceReason"></small></span></label>${uuidHelp('replace')}</div></fieldset></div></section>`:'';
 showDialog('认领历史记录',`${uuidIntro('把这两个 MOD 关联起来：以后恢复备份时，程序会把历史记录还给对应的当前 MOD。','inherit')}${records}${holder}`,[{label:'取消',callback:hideDialog},{label:'确认关联',icon:'check',primary:true,callback:()=>{
  if(!sameContext(context)||!get(history.id)||(target&&!get(target.id))){toast('所选 MOD 或配置已变化，请重新核对。');hideDialog();return}
  const actual=target||S.models.current.mods.find(m=>m.name===$('#inheritTarget').value.trim());if(!actual){toast('请输入一个有效的 MOD 名称');return}
  const reason=pairReason('inherit',history,actual,uuidOwners);if(reason){toast(reason);return}
  if(inheritanceNeedsBatch(history,actual))return prepareSingleInheritance(history,actual,context);
  const holderMode=$('input[name="holderPlan"]:checked')?.value||'new';prepareIdentity({action:'inherit',backupId:S.snapshot.id,historyUuid:history.uuid,target:actual.name,holderMode},'认领历史记录')
 }}],{variant:'inheritance',footerNote:'识别码写入 meta.ini，用于匹配备份记录。',footerHelp:'effects'});
 const check=()=>{
  if(!owners.length)return;const actual=target||S.models.current.mods.find(m=>m.name===$('#inheritTarget')?.value.trim());
  const enabled=owners[0].id!==actual?.id&&actual?.identity==='valid'&&uuidOwners(actual.uuid).length===1;
  $('#replaceHolder').disabled=!enabled;
  $('#replaceReason').textContent=enabled?'':!actual?'请先选择当前 MOD':actual.identity==='missing'?'所选 MOD 没有识别码，无法互换':owners[0].id===actual.id?'所选 MOD 已经使用了这个识别码':'所选 MOD 的识别码异常，无法互换';
  if(!enabled)$('input[name="holderPlan"][value="new"]').checked=true
 };$('#inheritTarget')?.addEventListener('input',check);check()
}
function identityNotice(action){return {initialize:'程序会自动生成识别码，你不需要做任何输入。',reassign:'更换后，这个 MOD 不再匹配原来的历史记录。',transfer:'「MOD 2」将获得「MOD 1」的旧识别码；「MOD 1」获得全新识别码。',swap:'两个 MOD 互换识别码，各自匹配对方原来的历史记录。',inherit:'操作完成后，当前 MOD 将与这份历史记录关联。','resolve-duplicate':'你选中的 MOD 保留识别码；冲突的其他 MOD 各自获得新识别码。'}[action]||'请确认以上变更。'}
function offerIdentitySetup(){
 const setup=S.scan?.identitySetup;
 if(!setup||setup.completed||S.setupDismissed.has(setup.key)||writingBlocked())return;
 const context=operationContext();
 const counts=[['已有有效识别码',setup.valid],['缺少识别码',setup.missing],['识别码重复的 MOD',setup.duplicate],['识别码无效的 MOD',setup.invalid]];
 showDialog('首次识别码初始化',`<p>为这份整合包建立识别码（UUID）记录，用于匹配 MOD 与备份中的历史记录。</p><dl class="identity-setup-summary">${counts.map(([name,count])=>`<div><dt>${esc(name)}</dt><dd>${count||0}</dd></div>`).join('')}</dl><p>已有识别码会登记到识别码记录中，缺少识别码的 MOD 会自动获得新识别码。</p>${setup.duplicate||setup.invalid?'<p class="warnnote">重复或无效的识别码需要在维护页单独处理。</p>':''}`,[
  {label:'稍后处理',callback:()=>{S.setupDismissed.add(setup.key);hideDialog()}},
  {label:'开始初始化',primary:true,callback:()=>startIdentitySetup(context)}
 ],{variant:'uuid',titleIcon:'shield'});
}
function updateIdentityProgress(progress={}){
 const labels={preparing:'正在核对 MOD 与识别码',issuing:'正在生成识别码',writing:'正在写入识别码',verifying:'正在核对初始化结果',completed:'识别码初始化已完成'};
 $('#identityProgressLabel').textContent=labels[progress.stage]||labels.preparing;
 const bar=$('#identityProgressBar');
 if(Number.isFinite(progress.total)&&progress.total>0){bar.max=progress.total;bar.value=Math.min(progress.completed||0,progress.total)}
 else bar.removeAttribute('value');
 $('#identityProgressDetail').textContent=Number.isFinite(progress.total)&&progress.total>0?`${progress.completed||0} / ${progress.total}${progress.name?' · '+progress.name:''}`:(progress.name||'请稍候…');
}
async function executeIdentityProgress(planId){
 const response=await fetch('/api/identity/execute',{method:'POST',headers:{'Content-Type':'application/json','X-ElderEcho-Request':'1'},body:JSON.stringify({planId,confirmed:true,progress:true})});
 if(!response.ok){const data=await response.json();const error=new Error(data.message||'识别码初始化未完成');error.details=data;throw error}
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',result;
 const readFrame=line=>{
  if(!line.trim())return;
  const frame=JSON.parse(line);
  if(frame.type==='progress')updateIdentityProgress(frame);
  if(frame.type==='error'){const error=new Error(frame.message||'识别码初始化未完成');error.details=frame;throw error}
  if(frame.type==='result'){result=frame.data;acceptRevision(frame.uiRevision,true)}
 };
 try{
  while(true){const chunk=await reader.read();buffer+=decoder.decode(chunk.value,{stream:!chunk.done});let end;while((end=buffer.indexOf('\n'))>=0){readFrame(buffer.slice(0,end));buffer=buffer.slice(end+1)}if(chunk.done)break}
  if(buffer.trim())readFrame(buffer);
 }finally{reader.releaseLock()}
 if(!result)throw new Error('初始化连接已中断，请刷新当前状态并核对结果。');
 return result;
}
async function startIdentitySetup(context){
 if(!sameContext(context)||writingBlocked()){hideDialog();toast('配置状态已变化，请重新选择来源。');return}
 S.identityProgress=true;
 showDialog('首次识别码初始化','<div class="identity-progress"><p id="identityProgressLabel" role="status" aria-live="polite">正在核对 MOD 与识别码</p><progress id="identityProgressBar" aria-label="识别码初始化进度"></progress><p id="identityProgressDetail" class="progress-detail">请稍候…</p></div>',[],{variant:'uuid',titleIcon:'shield'});
 $('#closeDialog').disabled=true;
 try{
  const data=await write('首次识别码初始化','/api/identity/execute',{}, {context,run:async()=>{
   const plan=await api('/api/identity/prepare',{source:structuredClone(S.ui.source),operation:{action:'initialize'}});
   if(!sameContext(context))throw new Error('配置状态已变化，请重新开始初始化。');
   return executeIdentityProgress(plan.planId);
  }});
  S.identityProgress=false;$('#closeDialog').disabled=false;
  showDialog('识别码初始化已完成',`<p>已为 ${data.changed?.length||0} 个 MOD 生成识别码，已有识别码已登记。</p><p>以后新增的 MOD 可以在维护页点击“补全识别码”。</p>`,[{label:'完成',primary:true,callback:hideDialog}],{variant:'uuid',titleIcon:'check'});
 }catch(error){
  S.identityProgress=false;$('#closeDialog').disabled=false;failure(error);
  showDialog('识别码初始化未完成',`<p>${esc(error.message)}</p><p>请刷新当前状态，核对结果后重新初始化。</p>`,[{label:'关闭',callback:hideDialog}],{variant:'uuid',titleIcon:'alert'});
 }
}
async function prepareIdentity(operation,label='修改识别码'){
 try{
  if(writingBlocked())throw new Error('请先完成或恢复正在进行的操作');if(S.scan?.issues?.some(i=>['MOD_LINK_UNSUPPORTED','IDENTITY_READ_FAILED','MOD_DIRECTORY_UNREADABLE'].includes(i.code)))throw new Error('列表中有 MOD 出现问题，请先处理后再操作');
  const context={...operationContext(),selectionRevision:S.selectionRevision},request=structuredClone({source:S.ui.source,operation});toast('正在核对，请稍候…');const plan=await api('/api/identity/prepare',request);if(!sameContext(context)||writingBlocked())return;
  if(plan.noop){infoDialog(label,`<p>${esc('无需修改：'+plan.noop.replace(/身份/g,'UUID'))}</p>`);return}
  S.plan=plan.planId;
  const records=plan.changes.map(c=>{
   const role=c.unchanged?'识别码不变':operation.names?.includes(c.name)?'MOD '+(operation.names.indexOf(c.name)+1):operation.action==='inherit'?(c.name===operation.target?'当前 MOD':'占用识别码的 MOD'):'当前 MOD';
   return modReference(role,{name:c.name,uuid:c.oldUuid},c.unchanged?'操作后：不变':c.issueNew?'操作后：自动生成新的':'操作后：'+c.newUuid,'当前识别码')
  }).join('');
  showDialog(label.replace(/…$/,''),`${uuidIntro('确认后将做以下修改，请核对：',operation.action)}<div class="mod-reference-list">${records}</div><div class="operation-notice"><span class="notice-symbol">!</span><span>${esc(identityNotice(operation.action))}</span></div>`,[{label:'取消',callback:()=>{S.plan=null;hideDialog()}},{label:operation.action==='transfer'?'确认转移':operation.action==='swap'?'确认互换':'确认修改',primary:true,callback:()=>{
   if(S.plan!==plan.planId||!sameContext(context)){toast('状态已更新，请重新发起操作');return}hideDialog();write(label,'/api/identity/execute',{planId:plan.planId,confirmed:true},{context}).catch(failure)
  }}],{variant:'uuid'})
 }catch(error){failure(error)}
}
const associationLifetime='切换或重新选择 MOD备份、切换 MO2 来源或当前配置后，手动关联会清除。';
function separatorDetail(side,group){
 const association=groupAssociation(side,group),fields=[['folder','来源',side==='history'?'历史MOD列表':'当前MOD列表'],['layers','完整名称',group.name],['list','所属 MOD 数量',String(S.models[side].mods.filter(m=>m.group===group.id).length)]];
 if(group.kind==='separator'){fields.push(['link','手动关联',association?(association.group?'已关联':'关联对象已不存在'):'未手动关联']);if(association)fields.push(['layers',association.side==='current'?'关联的当前分隔符':'关联的历史分隔符',association.name]);}
 const note=group.kind==='separator'?`<details class="separator-lifetime"><summary>手动关联何时清除？</summary><p>${associationLifetime}</p><p>关闭后重开程序、切换页面、搜索、筛选或刷新列表会保留有效关联。</p></details>`:'<p class="warnnote">Top 是本程序显示在列表顶部的虚拟分组，汇总没有实际分隔符归属的 MOD。</p>';
 showDialog('MOD分隔符信息',`<dl class="mod-record-table">${fields.map(([icon,label,value])=>`<div class="mod-record-row"><dt>${ic(icon)}<span>${esc(label)}</span></dt><dd>${esc(value)}</dd></div>`).join('')}</dl>${note}`,[{label:'关闭',primary:true,callback:hideDialog}],{variant:'record',recordDetails:true,titleIcon:'layers'});
}
function showGroupMenu(side,id,x,y,origin){
 const group=S.models[side].groups.find(g=>g.id===id);if(!group)return;
 const items=[{name:'查看分隔符信息',icon:'info',do:()=>separatorDetail(side,group)}];
 if(side==='history'&&group.kind==='separator')items.unshift({name:'关联／取消关联当前MOD分隔符…',icon:'link',disabled:writingBlocked()||!S.matches,reason:!S.matches?'所选 MOD备份与当前配置不匹配，无法操作':'',do:()=>separatorDialog(group)});
 if(groupAssociation(side,group))items.push({name:side==='history'?'定位关联的当前MOD分隔符':'定位关联的历史MOD分隔符',icon:'eye',do:()=>locateAssociatedGroup(side,id)});
 items.push({name:S.collapsed[side].has(id)?'展开此组':'折叠此组',icon:S.collapsed[side].has(id)?'down':'right',do:()=>{S.collapsed[side].has(id)?S.collapsed[side].delete(id):S.collapsed[side].add(id);renderPane(side);saveBrowse()}},{sep:true},...listMenuActions(side));buildMenu(items,x,y,origin);
}
function separatorDialog(group){
 const context=operationContext(),current=S.models.current.groups.filter(g=>g.kind==='separator'&&S.scan.inventory.some(m=>m.role==='separator'&&m.name===g.name)),existing=separatorAssociationName('history',group,S.ui.associations);
 showDialog('关联 MOD分隔符',`<p>MOD备份中的 MOD分隔符：<strong>${esc(group.name)}</strong></p><label for="separatorTarget">当前MOD分隔符</label><select id="separatorTarget" class="selectfield"><option value="">取消关联</option>${current.map(g=>`<option value="${esc(g.name)}">${esc(g.name)}</option>`).join('')}</select><p class="warnnote">选择与这个历史分隔符对应的当前分隔符，恢复 MOD 时会按此关联还原分组。</p><details class="separator-lifetime"><summary>手动关联何时清除？</summary><p>${associationLifetime}</p><p>关闭后重开程序或刷新列表会保留有效关联。</p></details>`,[{label:'取消',callback:hideDialog},{label:'保存关联',primary:true,callback:()=>configure(async()=>{
  if(!sameContext(context)||!S.matches){toast('配置或 MOD备份已变化，请重新打开关联窗口');return}
  const value=$('#separatorTarget').value;
  if(value&&S.ui.associations.some(a=>a.current.toLowerCase()===value.toLowerCase()&&a.historical.toLowerCase()!==group.name.toLowerCase())){toast('这个当前分隔符已与另一个历史分隔符关联，请先取消原来的关联');return}
  const associations=S.ui.associations.filter(a=>a.historical.toLowerCase()!==group.name.toLowerCase());if(value)associations.push({historical:group.name,current:value});
  try{await persist({...S.ui,associations});if(!sameContext(context,{revision:false}))return;renderLists();hideDialog();result(value?'MOD分隔符已关联；切换或重新选择 MOD备份后会清除':'已取消 MOD分隔符关联',null,false,'association')}catch(error){failure(error)}
 })}]);$('#separatorTarget').value=current.find(g=>g.name.toLowerCase()===existing?.toLowerCase())?.name||'';
}
function handleMaintClick(ev){const association=ev.target.closest('[data-locate-associated-group]');if(association){const [side,id]=association.dataset.locateAssociatedGroup.split(':');locateAssociatedGroup(side,id);return}const more=ev.target.closest('[data-rowmenu]');if(more){const r=more.getBoundingClientRect();showModMenu(get(more.dataset.rowmenu),r.right-215,r.bottom,more);return}const group=ev.target.closest('[data-groupmenu]');if(group){const [side,id]=group.dataset.groupmenu.split(':'),r=group.getBoundingClientRect();showGroupMenu(side,id,r.right-215,r.bottom,group);return}const fold=ev.target.closest('[data-toggle]');if(fold){const [side,id]=fold.dataset.toggle.split(':');S.collapsed[side].has(id)?S.collapsed[side].delete(id):S.collapsed[side].add(id);renderLists();saveBrowse();return}const row=ev.target.closest('[data-row]');if(row)toggleSelection(row.dataset.row)}
function handleMaintContext(ev){const row=ev.target.closest('[data-row]'),head=ev.target.closest('.grouphead');if(row){ev.preventDefault();showModMenu(get(row.dataset.row),ev.clientX,ev.clientY,row)}else if(head){ev.preventDefault();const [side,id]=head.dataset.head.split(':');showGroupMenu(side,id,ev.clientX,ev.clientY,head)}else{const side=ev.currentTarget?.id==='historyList'?'history':ev.currentTarget?.id==='currentList'?'current':null;if(side){ev.preventDefault();showListMenu(side,ev.clientX,ev.clientY,ev.currentTarget)}}}
function updateDocumentTitle(){const view=S.view==='maintenance'?'历史记录与维护':S.view==='settings'?'设置':'工作台';document.title='ElderEcho · '+(S.folderPickKind?'选择 '+(S.folderPickKind==='mods'?'MOD':'profiles')+' 文件夹':view)}
async function browse(kind){if(interactionLocked())return;if(S.folderPickKind){toast('目录选择窗口已经打开，请切回 ElderEcho 窗口处理');return}const context=operationContext();S.folderPickKind=kind;updateDocumentTitle();try{const request={kind,initialPath:$('#'+(kind==='mods'?'modsPath':'profilesPath')).value};const r=desktopBridge()?await desktopBridge().pickFolder(request):await api('/api/ui/browse',request);if(r.path&&sameContext(context)&&!interactionLocked()){$('#'+(kind==='mods'?'modsPath':'profilesPath')).value=r.path;await changeSource()}}catch(error){failure(error);toast('无法选择文件夹；可直接在工作台粘贴完整路径。')}finally{S.folderPickKind=null;updateDocumentTitle()}}
function receiveWindowMessage(event){const m=event.data;if(!m||m.id===tabId)return;if(m.type==='show-maintenance'){setView('maintenance');reload({keep:true,configuration:true}).catch(failure);return}if(m.type==='busy'){m.value?remoteBusy.set(m.id,Date.now()):remoteBusy.delete(m.id);S.plan=null;closeMenu();if(m.value)hideDialog();updateControls();renderRecovery();if(!m.value)status().catch(()=>{})}else if(['configuration','changed'].includes(m.type)){S.epoch++;S.plan=null;if(S.busy||S.loading||S.configuring){S.pendingConfig=true;return}reload({keep:m.type==='changed',configuration:true}).catch(failure)}}
function openTransferWindow(){
 if(S.busy||S.loading||S.configuring)return;
 const bridge=desktopBridge();
 if(bridge){bridge.openTransfer();return}
 const transfer=window.open('/transfer','elderecho-personal-mod-transfer','width=1000,height=644,resizable=yes');
 if(transfer)transfer.focus();else toast('迁移窗口未能打开，请允许本地页面打开弹出窗口后重试。');
}
function initBatchSplitter(){
 batchSplitter=createBatchSplitter({view:$('#maintenanceView'),upper:$('#maintenanceLists'),panel:$('#batchPanel'),handle:$('#batchSplitter'),lists:[$('#historyList'),$('#currentList'),$('#batchRows')],
  refreshRows:()=>{if(S.view==='maintenance'){for(const side of ['history','current'])renderPane(side);renderBatchRows()}},
  onStart:()=>{closeMenu();closeBackupPicker()},
  save:async layout=>{try{await api('/api/ui/layout',layout)}catch(error){toast('列表高度暂未保存，重新打开后会使用上次的高度。');throw error}}});
 api('/api/ui/layout').then(layout=>batchSplitter.restore(layout)).catch(()=>{});
}
function init(){icons();$$('[data-backup-manage]').forEach(button=>button.onclick=()=>showBackupMenu(button));$('#appIcon').innerHTML=ic('leaf');$$('[data-nav]').forEach(b=>b.onclick=()=>setView(b.dataset.nav));$('#gotoMaintenance').onclick=()=>setView('maintenance');$('#backHome').onclick=()=>setView('home');for(const id of ['backupMain','backupMaintenance'])$('#'+id).onchange=e=>changeBackup(e.target.value).catch(failure);for(const id of ['modsPath','profilesPath'])$('#'+id).onchange=()=>changeSource().catch(failure);$('#profileSelect').onchange=()=>changeSource().catch(failure);$('#refreshProfiles').onclick=()=>changeSource().catch(failure);$$('[data-browse]').forEach(b=>b.onclick=()=>browse(b.dataset.browse));$('#resSetting').onchange=()=>{if(!validPersonalPrefix($('#resSetting').value)){toast('个人 MOD 名称前缀须为 1–64 个字符，不能全为空白或包含控制字符');reflectUi();return}changeSource().catch(failure)};
 for(const id of ['backupMain','backupMaintenance'])$('#'+id+'Trigger').onclick=()=>openBackupPicker(id);for(const [id,kind]of [['openModsDirectory','mods'],['openProfileDirectory','profile']])$('#'+id).onclick=()=>openDataDirectory(kind);
 for(const id of ['separatorPolicy','modPolicy','newModPolicy','pluginStates','nameStrategy'])$('#'+id).onchange=()=>changePreferences().catch(failure);
 for(const side of ['history','current']){const filter=$('#filter'+(side==='history'?'History':'Current'));filter.innerHTML=maintenanceFilterChoices(side).map(o=>`<option value="${o.value}">${esc(o.label)}</option>`).join('');filter.onchange=e=>changeMaintenanceFilter(side,e.target.value);$('#'+(side==='history'?'linkFilters':'linkFiltersCurrent')).onclick=()=>toggleFilterLink(side);const suffix=side==='history'?'History':'Current',field=$('#searchField'+suffix);field.innerHTML=maintenanceSearchChoices().map(o=>`<option value="${o.value}">${esc(o.label)}</option>`).join('');field.onchange=e=>changeMaintenanceSearch(side,{field:e.target.value});$('#linkSearch'+suffix).onclick=()=>toggleSearchLink(side);bindPaneInteractions(side);const list=$('#'+side+'List');$('#search'+suffix).oninput=e=>changeMaintenanceSearch(side,{query:e.target.value});list.addEventListener('scroll',()=>{if(S.view!=='maintenance')return;S.scroll[side]=list.scrollTop;saveBrowse();cancelAnimationFrame(list._frame);list._frame=requestAnimationFrame(()=>renderPane(side))});list.addEventListener('click',handleMaintClick);list.addEventListener('contextmenu',handleMaintContext)}renderFilterControls();$('#selectionCards').onclick=e=>{const cancel=e.target.closest('[data-cancel-selection]');if(cancel){if(S.selected.includes(cancel.dataset.cancelSelection))toggleSelection(cancel.dataset.cancelSelection);return}const b=e.target.closest('[data-locate-mod]');if(b)locateSelected(b.dataset.locateMod)};$('#refreshCurrent').onclick=()=>reload().catch(failure);$('#batchInheritance').onclick=toggleBatchMode;$('#batchReview').onclick=prepareBatch;$('#batchClear').onclick=clearBatch;$('#batchRows').addEventListener('click',handleBatchClick);$('#batchRows').addEventListener('scroll',renderBatchRows);$('#batchRows').addEventListener('contextmenu',handleBatchContext);$('#batchRows').addEventListener('dragstart',handleBatchDragStart);$('#batchRows').addEventListener('dragover',handleBatchDragOver);$('#batchRows').addEventListener('drop',handleBatchDrop);$('#batchRows').addEventListener('dragend',handleBatchDragEnd);$('#initializeMissing').onclick=()=>prepareIdentity({action:'initialize'},'补全识别码');$('#createBackup').onclick=()=>{const name=$('#backupName').value.trim();if(!name){toast('请先填写 MOD备份名称');return}write('创建 MOD备份','/api/backup',{source:S.ui.source,name}).then(async data=>{if(data?.id)try{await changeBackup(data.id)}catch(error){result('创建 MOD备份：已完成；请刷新后重新选择 MOD备份',{...data,uiRefreshError:error.details||{code:error.code,message:error.message}})}}).catch(failure)};$('#restoreMod').onclick=()=>write('MOD恢复','/api/restore/mod',{source:S.ui.source,id:S.ui.selectedBackupId,options:{...S.ui.preferences,associations:S.ui.associations}}).catch(failure);$('#restorePlugins').onclick=()=>write('插件恢复','/api/restore/plugins',{source:S.ui.source,id:S.ui.selectedBackupId}).catch(failure);
 $('#chromeMenu').onclick=e=>{const b=e.currentTarget,r=b.getBoundingClientRect();buildMenu([{name:'返回工作台',icon:'back',do:()=>setView('home')},{name:'历史记录与维护',icon:'list',do:()=>setView('maintenance')},{name:'设置',icon:'settings',do:()=>setView('settings')},{name:'个人 MOD 迁移…',icon:'folder',disabled:S.busy||S.loading||S.configuring,do:()=>openTransferWindow()},{name:'关于 ElderEcho',icon:'info',do:()=>infoDialog('关于 ElderEcho',`<div class="uuid-guide">${uuidGuide()}</div>`)}],r.right-215,r.bottom,b)};$('#closeDialog').onclick=()=>{S.plan=null;hideDialog()};$('#dialogShade').onclick=e=>{if(e.target===$('#dialogShade')){S.plan=null;hideDialog()}};document.addEventListener('keydown',keyHandler);document.addEventListener('pointerdown',e=>{if(!e.target.closest('#backupPickerList,[data-backup-trigger]'))closeBackupPicker();$$('.uuid-help[open]').forEach(help=>{if(!help.contains(e.target))help.open=false});if(!e.target.closest('#contextMenu,[data-rowmenu],[data-groupmenu],#chromeMenu'))closeMenu()});document.addEventListener('scroll',e=>{if(!$('#contextMenu').contains(e.target))closeMenu();if(!$('#backupPickerList').contains(e.target))closeBackupPicker()},true);window.addEventListener('resize',()=>{closeMenu();closeBackupPicker();renderLists()});window.addEventListener('beforeunload',()=>{saveBrowse();channel?.postMessage({type:'busy',id:tabId,value:false})});
 if(channel)channel.onmessage=receiveWindowMessage;initBatchSplitter();setView(S.view);renderModels();reload({configuration:true}).then(offerIdentitySetup).catch(failure);setInterval(()=>{if(!S.busy&&!S.loading)status().catch(()=>{});},6000)}
init();
