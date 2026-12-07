export const validUuid=v=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v||'');
const key=v=>String(v??'').toLowerCase();
const maintenanceFilters={
 history:[{value:'all',label:'全部'},{value:'unmatched',label:'未找到对应当前MOD'},{value:'duplicate',label:'识别码重复'},{value:'associated',label:'已手动关联的分隔符'},{value:'unassociated',label:'未手动关联的分隔符'}],
 current:[{value:'all',label:'全部'},{value:'unmatched',label:'未找到对应历史MOD'},{value:'duplicate',label:'识别码重复'},{value:'missing',label:'缺少识别码'},{value:'invalid',label:'识别码无效'},{value:'associated',label:'已手动关联的分隔符'},{value:'unassociated',label:'未手动关联的分隔符'}]
};
export function maintenanceFilterChoices(side){return (Object.hasOwn(maintenanceFilters,side)?maintenanceFilters[side]:maintenanceFilters.history.slice(0,1)).map(choice=>({...choice}));}
export function normalizeMaintenanceFilter(side,value){return Object.hasOwn(maintenanceFilters,side)&&maintenanceFilters[side].some(choice=>choice.value===value)?value:'all';}
export function canLinkMaintenanceFilter(side,value){return Object.hasOwn(maintenanceFilters,side)&&maintenanceFilters.history.some(choice=>choice.value===value)&&maintenanceFilters.current.some(choice=>choice.value===value);}
export function linkedMaintenanceFilters(filters,side,value,linked){
 const next={history:normalizeMaintenanceFilter('history',filters?.history),current:normalizeMaintenanceFilter('current',filters?.current)};
 if(!Object.hasOwn(maintenanceFilters,side))return next;
 const filter=normalizeMaintenanceFilter(side,value);
 next[side]=filter;
 if(linked&&canLinkMaintenanceFilter(side,filter))next.history=next.current=filter;
 return next;
}
export function buildModels(scan,snapshot){
 const inventory=(scan?.inventory||[]).filter(m=>m.role==='mod');
 const make=(side,config,items)=>{
  const groups=(config?.groups||[]).map((g,i)=>({id:'g'+i,name:g.name,kind:'separator'}));
  groups.push({id:'top',name:'Top',kind:'virtual-top'});
  const byGroup=new Map(groups.filter(g=>g.kind==='separator').map(g=>[key(g.name),g.id]));
  const mods=items.map((m,i)=>({...m,side,id:side[0]+':'+encodeURIComponent(m.name)+':'+(m.uuid||'')+':'+(side==='history'?i:''),group:m.separator===null||m.separator===undefined?'top':byGroup.get(key(m.separator))||'top',uuid:m.uuid||''}));
  return {side,groups,mods};
 };
 const participating=new Map((scan?.mods||[]).map(m=>[key(m.name),m]));
 const current=make('current',scan,inventory.map(m=>({...participating.get(key(m.name)),...m,unlisted:!participating.has(key(m.name)),enabled:participating.get(key(m.name))?.enabled??null,separator:participating.get(key(m.name))?.separator??null})));
 const currentByUuid=new Map(),historyByUuid=new Map();
 for(const mod of current.mods)if(mod.uuid){const uuid=key(mod.uuid);if(!currentByUuid.has(uuid))currentByUuid.set(uuid,[]);currentByUuid.get(uuid).push(mod);}
 const owners=uuid=>uuid?[...(currentByUuid.get(key(uuid))||[])]:[];
 const history=make('history',snapshot?.modConfig,(snapshot?.modConfig?.mods||[]).map(m=>({...m,identity:'valid'})));
 for(const mod of history.mods)if(validUuid(mod.uuid)){const uuid=key(mod.uuid);historyByUuid.set(uuid,(historyByUuid.get(uuid)||0)+1);}
 for(const m of history.mods){m.holderCount=m.uuid?(currentByUuid.get(key(m.uuid))?.length||0):0;m.matchCount=validUuid(m.uuid)?m.holderCount:0;m.status=m.matchCount?'':'未找到对应 MOD';}
 for(const m of current.mods){m.holderCount=m.uuid?(currentByUuid.get(key(m.uuid))?.length||0):0;m.matchCount=validUuid(m.uuid)?historyByUuid.get(key(m.uuid))||0:0;m.status=m.identity!=='valid'?({missing:'缺少识别码',invalid:'识别码无效',duplicate:'识别码重复'}[m.identity]||'识别码需要处理'):m.unlisted?'不在当前配置中':'';}
 return {history,current,owners};
}
export function toggleOrdered(selected,id){if(selected.includes(id))return selected.filter(x=>x!==id);return selected.length>=2?selected:[...selected,id];}
export function pairReason(kind,a,b,owners){
 if(!a||!b||a.id===b.id)return '需要选择两个不同 MOD';
 if(kind==='inherit') {
  if(a.side!=='history'||b.side!=='current')return '请选择一个历史MOD和一个当前MOD';
  if(!validUuid(a.uuid))return '这份历史记录的识别码无效，无法认领';
  if(!['valid','missing','duplicate','invalid'].includes(b.identity))return '选中的当前MOD识别码无法读取，请先处理文件问题';
  if(b.identity==='valid'&&owners(b.uuid).length!==1)return '选中的当前MOD的识别码持有者已变化，请刷新后重新选择';
  return '';
 }
 else {if(a.side!=='current'||b.side!=='current')return '请在当前MOD 列表中选择两个对象';if(a.identity!=='valid'||owners(a.uuid).length!==1)return 'MOD 1 的识别码缺失、无效或重复，无法操作';}
 const target=kind==='inherit'?'选中的当前MOD':'MOD 2';
 if(!['valid','missing'].includes(b.identity))return target+'的识别码无效或重复，请先修复';
 if(b.identity==='valid'&&owners(b.uuid).length!==1)return target+'的识别码被多个 MOD 重复使用，请先处理冲突';
 if(kind==='swap'&&b.identity!=='valid')return 'MOD 2 缺少识别码，无法互换';
 return '';
}
export function separatorAssociationName(side,group,associations=[]){
 if(!['history','current'].includes(side)||group?.kind!=='separator'||typeof group.name!=='string'||!group.name.trim()||!Array.isArray(associations))return null;
 const source=side==='history'?'historical':'current',target=side==='history'?'current':'historical';
 const association=associations.find(item=>item&&typeof item.historical==='string'&&item.historical.trim()&&typeof item.current==='string'&&item.current.trim()&&key(item[source])===key(group.name));
 return association?association[target]:null;
}
export function maintenanceSearchChoices(){
 return [
  {value:'all',label:'全部字段'},
  {value:'name',label:'名称'},
  {value:'uuid',label:'UUID'},
  {value:'separator',label:'分隔符'}
 ];
}
export function normalizeMaintenanceSearch(value){
 return maintenanceSearchChoices().some(choice=>choice.value===value)?value:'all';
}
export function maintenanceLinkChoices(){
 return [
  {value:'history',label:'历史 → 当前'},
  {value:'current',label:'当前 → 历史'},
  {value:'intersection',label:'交集 · 两侧都匹配'},
  {value:'union',label:'并集 · 任一侧匹配'}
 ];
}
export function flattenRows(model,query,collapsed,filter='all',associations=[],options={}){
 const side=model.side||model.mods[0]?.side,q=key(query).trim(),field=normalizeMaintenanceSearch(options.field),uuids=options.uuids??null,ids=options.ids??null,includeIds=options.includeIds||new Set(),includeGroups=options.includeGroups||new Set(),active=normalizeMaintenanceFilter(side,filter),groupFilter=active==='associated'||active==='unassociated',expanded=!!q||active!=='all'||uuids!==null||ids!==null||includeIds.size>0||includeGroups.size>0,rows=[],byGroup=new Map(),matchingMods=[];
 const matchingGroups=new Set(model.groups.filter(group=>q&&['all','separator'].includes(field)&&(key(group.name).includes(q)||key(group.displayName??String(group.name??'').replace(/_separator$/i,'')).includes(q))).map(group=>group.id));
 const allowedGroups=new Set(model.groups.filter(group=>group.kind==='separator'&&(!!separatorAssociationName(side,group,associations)===(active==='associated'))).map(group=>group.id));
 for(const mod of model.mods){
  const matches=active==='all'||groupFilter&&allowedGroups.has(mod.group)||active==='unmatched'&&mod.matchCount===0||active==='duplicate'&&(mod.holderCount>1||mod.side==='current'&&mod.identity==='duplicate')||active==='missing'&&mod.identity==='missing'||active==='invalid'&&mod.identity==='invalid';
  const nameMatch=['all','name'].includes(field)&&key(mod.name).includes(q);
  const uuidMatch=['all','uuid'].includes(field)&&(key(mod.uuid).includes(q)||validUuid(mod.uuid)&&key(mod.uuid).replaceAll('-','').startsWith(q.replaceAll('-','')));
  const textMatch=!q||matchingGroups.has(mod.group)||nameMatch||uuidMatch;
  const linkedMatch=uuids===null||validUuid(mod.uuid)&&uuids.has(key(mod.uuid));
  const located=includeIds.has(mod.id)||includeGroups.has(mod.group);
  if(!located&&(!matches||!textMatch||!linkedMatch||ids!==null&&!ids.has(mod.id)))continue;
  matchingMods.push(mod);
  if(!byGroup.has(mod.group))byGroup.set(mod.group,[]);
  byGroup.get(mod.group).push(mod);
 }
 let matched=0,matchedGroups=0;
 // Source groups run from highest to lowest priority; MO2 displays ascending priority.
 for(const group of [...model.groups].reverse()){
  const mods=byGroup.get(group.id)||[];
  mods.sort((a,b)=>
   Number(Boolean(a.unlisted))-Number(Boolean(b.unlisted)) ||
   (b.orderInGroup??0)-(a.orderInGroup??0));
  const showEmpty=includeGroups.has(group.id)||ids===null&&uuids===null&&group.kind==='separator'&&(groupFilter?allowedGroups.has(group.id)&&(!q||matchingGroups.has(group.id)):active==='all'&&(!q||matchingGroups.has(group.id)));
  if(!mods.length&&!showEmpty)continue;
  if(group.kind==='separator')matchedGroups++;
  matched+=mods.length;rows.push({type:'group',group,count:mods.length});
  if(expanded||!collapsed.has(group.id))for(const mod of mods)rows.push({type:'mod',mod});
 }
 return {rows,matched,matchedGroups,matchingMods,expanded};
}
// Always derive both raw searches before combining. State filters and temporary
// locations apply afterward and never feed back into the opposite UUID set.
export function maintenanceRows(models,side,{query={},fields={},collapsed={},filters={},associations=[],searchLink=null,located={},locatedGroups={}}={}){
 const other=side==='history'?'current':'history';
 const raw=name=>flattenRows(models[name],query[name]||'',new Set(),'all',associations,{field:fields[name]});
 const finish=(text,extra={})=>flattenRows(models[side],text,collapsed[side]||new Set(),filters[side],associations,{
  field:fields[side],includeIds:located[side],includeGroups:locatedGroups[side],...extra
 });
 const active=name=>!!String(query[name]||'').trim();
 const linked=maintenanceLinkChoices().some(choice=>choice.value===searchLink)&&(active(side)||active(other));
 if(!linked||searchLink===side||!active(other)||['history','current'].includes(searchLink)&&!active(searchLink))return finish(query[side]||'');
 const local=raw(side),origin=raw(other),uuids=new Set(origin.matchingMods.filter(mod=>validUuid(mod.uuid)).map(mod=>key(mod.uuid)));
 const counterpartIds=new Set(active(other)?models[side].mods.filter(mod=>validUuid(mod.uuid)&&uuids.has(key(mod.uuid))).map(mod=>mod.id):[]);
 const localIds=new Set(local.matchingMods.map(mod=>mod.id));
 let ids;
 if(!active(other))ids=localIds;
 else if(!active(side))ids=counterpartIds;
 else if(searchLink==='union')ids=new Set([...localIds,...counterpartIds]);
 else ids=new Set([...localIds].filter(id=>counterpartIds.has(id)));
 return {...finish('',{ids}),linked:{source:other,mode:searchLink,sourceMatched:origin.matched,uuidCount:uuids.size,counterpartCount:counterpartIds.size}};
}
export function windowSlice(rows,scrollTop,height,rowHeight=32){const start=Math.max(0,Math.floor(scrollTop/rowHeight)-5),end=Math.min(rows.length,Math.ceil((scrollTop+height)/rowHeight)+5);return {start,end,rows:rows.slice(start,end),height:rows.length*rowHeight};}

export function hasIncomplete(data){return data?.ok===false||[data?.errors,data?.unfinished,data?.pending].some(value=>Array.isArray(value)?value.length>0:!!value)||(Array.isArray(data?.recovered)&&data.recovered.some(item=>item.recovered==='partial'));}

// Presentation only: backend issue severity and write eligibility remain authoritative.
export function scanNotice(scan){
 const issues=scan?.issues||[],errors=issues.filter(i=>i.severity==='error').length,warnings=issues.length-errors;
 const blocked=scan?.canBackup===false;
 return {blocked,message:blocked?`暂时不能创建 MOD备份${errors?' · '+errors+' 项问题':''}${warnings?'，'+warnings+' 条提示':''}`:warnings?`可以创建 MOD备份 · ${warnings} 条提示`:'可以创建 MOD备份'};
}
export function describeIssue(item,inventory=[],context={}){
 const descriptions={
  IDENTITY_UNRESOLVED:['MOD 的识别码需要处理','点击“定位 MOD”找到它，再从右键菜单生成、修复或处理重复的识别码。'],
  PLUGIN_STATE_UNKNOWN:['无法确定插件是否启用','找到了这个插件，但无法确定它目前是否启用。可以创建 MOD备份，但这个插件的开关会记为“未知”。'],
  PLUGIN_STATES_UNKNOWN:['未能完整读取插件设置','请在 MO2 中检查插件列表，再点击“刷新当前状态”。可以创建 MOD备份，无法确认的插件开关会记为“未知”。'],
  UNKNOWN_MODLIST_LINE:['MOD 配置中有无法识别的行','请在 MO2 中检查当前配置的 MOD 列表，再点击“刷新当前状态”。'],
  DUPLICATE_MODLIST_ROW:['MOD 配置中有重复记录','请在 MO2 中检查重复的 MOD 条目，再点击“刷新当前状态”。'],
  MISSING_SEPARATOR:['分隔符文件夹不存在','请检查 MOD 文件夹路径是否正确，再到 MO2 中核对这个分隔符。'],
  GAME_ADAPTER_UNSUPPORTED:['暂不支持当前游戏','目前支持 Skyrim Special Edition，请检查所选配置对应的游戏。'],
  MOD_LINK_UNSUPPORTED:['无法确认链接指向的 MOD','请检查这个 MOD 文件夹的链接和访问权限，处理后点击“刷新当前状态”。'],
  IDENTITY_READ_FAILED:['无法读取 MOD 的识别码','请检查这个 MOD 的 meta.ini 是否可以读取，再点击“刷新当前状态”。'],
  MOD_DIRECTORY_UNREADABLE:['无法读取 MOD 文件夹','请检查 MOD 文件夹是否存在、能否打开，再点击“刷新当前状态”。'],
  REGISTRY_UNAVAILABLE:['识别码记录暂时不可用','请检查 ElderEcho 的数据文件夹是否可以访问，再点击“刷新当前状态”。']
 };
 let [title,advice]=descriptions[item.code]||['需要留意的情况','请根据上面的说明检查后重试。'];
 let detail=item.message||item.name||'未提供具体说明';
 const mod=inventory.reduce((best,m)=>m.role!=='separator'&&(detail.startsWith(m.name+'：')||item.code==='PLUGIN_STATE_UNKNOWN'&&detail.startsWith(m.name+' / '))&&(!best||m.name.length>best.name.length)?m:best,null);
 if(item.code==='PLUGIN_STATE_UNKNOWN'&&context.pluginConfigurationIssues===false){
  title='当前配置未记录插件开关';
  advice='该MOD含有这个插件，但是MO2似乎没有记录它，也许你应该刷新一下MO2？您可以创建 MOD备份，但是这个插件的开关会被记为“未知”。';
 }
 if(item.code==='IDENTITY_UNRESOLVED'){
  const status={missing:'缺少识别码',duplicate:'识别码重复',invalid:'识别码无效'}[mod?.identity];
  if(status)detail=mod.name+'：'+status+(mod.reason?'（'+mod.reason+'）':'');
  else detail=detail.replace(/：(missing|duplicate|invalid)$/u,(_,v)=>'：'+({missing:'缺少识别码',duplicate:'识别码重复',invalid:'识别码无效'}[v]));
 }
 const pluginName=item.code==='PLUGIN_STATE_UNKNOWN'&&mod?detail.slice(mod.name.length+3).match(/^(.+\.(?:esp|esm|esl))：状态未知$/iu)?.[1]||null:null;
 return {title,detail,advice,severity:item.severity==='warning'?'warning':'error',maintenance:item.code==='IDENTITY_UNRESOLVED',modName:mod?.name||null,pluginName};
}

// Display copy only. Error codes, eligibility and recovery decisions stay in the backend.
const failureCopy=Object.fromEntries([
 [['BATCH_INHERITANCE_INVALID'], '本批配对需要调整', '请检查下方指出的配对：历史MOD和当前MOD不能重复选择，每个历史识别码只能交给一个当前MOD。无法读取的 MOD 需先处理文件问题。'],
 [['SOURCE_MISMATCH'], '这份 MOD备份与当前配置不对应', '请在工作台选择创建这份 MOD备份时使用的 MOD 文件夹、profiles 文件夹和当前配置。'],
 [['SOURCE_CHANGED','IDENTITY_STALE'], '操作期间，MOD 或配置发生了变化', '请点击“刷新当前状态”，检查所选 MOD 和配置后重新操作。如出现未完成操作的处理按钮，请先处理。'],
 [['SOURCE_REQUIRED','MODLIST_MISSING'], '无法读取所选的 MO2 配置', '请检查工作台的两个文件夹路径和当前配置，确认该配置中的 modlist.txt 存在且可以读取。'],
 [['SOURCE_ID_UNAVAILABLE','SOURCE_ID_UNSUPPORTED'], '无法确认所选文件夹', '请查看下方具体原因，确认路径可访问且位于本机 NTFS 磁盘，再重新选择文件夹。'],
 [['MODLIST_INVALID'], '当前配置的 MOD 列表有异常', '请在 MO2 中检查重复或无法识别的 MOD 条目，处理后点击“刷新当前状态”。'],
 [['MOD_NAME_CONFLICT'], '历史 MOD 名称已被其他对象占用', '请先在 MO2 中处理下方名称占用，或选择“沿用当前名称”后恢复。'],
 [['MOD_NAME_INVALID'], '历史 MOD 名称无法用于文件夹', '请选择“沿用当前名称”后恢复，并查看下方涉及的名称。'],
 [['MOD_NAME_PROFILE_INVALID'], '其他配置的名称引用需要先处理', '请按下方原因检查对应 Profile 的 MOD 列表或目录。处理后可重试，也可以选择“沿用当前名称”。'],
 [['BACKUP_BLOCKED'], '当前配置有问题，暂时不能创建 MOD备份', '请查看问题列表，处理标为“需处理”的项目后再创建 MOD备份。'],
 [['BACKUP_NAME_INVALID'], 'MOD备份名称不符合要求', '请填写 1–200 个字符的 MOD备份名称。'],
 [['ATTACHED_TASK_RUNNING'], '插件恢复或备份管理正在执行', '请等待本次操作结束，再继续管理任务或 MOD备份。'],
 [['ATTACHED_TASK_ENDED'], '这次插件恢复已经结束', '如需再次恢复，请选择 MOD备份并发起新的恢复。'],
 [['BACKUP_DIRECTORY_UNSAFE'], 'MOD备份的保存文件夹不可用', '请检查当前配置文件夹里的 ElderEcho 是否为普通文件夹。若是链接或同名文件，请先处理，再重试。'],
 [['BACKUP_ID_INVALID','SNAPSHOT_INVALID'], '无法读取这份 MOD备份', '请重新选择一份可用的 MOD备份。若仍无法读取，请保留这份 MOD备份，供排查使用。'],
 [['IDENTITY_PLAN_EXPIRED'], '这次识别码修改已失效', '请重新打开该 MOD 的右键菜单，核对要修改的 MOD 后再操作。'],
 [['IDENTITY_INELIGIBLE','IDENTITY_INVALID','MOD_IDENTITY_BLOCKED','ATTACHED_IDENTITY_BLOCKED','UUID_INVALID'], 'MOD 的识别码需要先处理', '请到“历史记录与维护”中定位相关 MOD，查看右键菜单中的识别码修复或重复处理功能。'],
 [['REGISTRY_UNAVAILABLE'], '暂时无法生成新的识别码', '请检查 ElderEcho 的数据文件夹能否访问，再点击“刷新当前状态”。若仍失败，请保留数据文件夹供排查。'],
 [['IDENTITY_PENDING'], '还有未完成的识别码修改', '请先点击结果区的“处理未完成的识别码修改”，再进行其他操作。'],
 [['MOD_RESTORE_PENDING'], '还有未完成的 MOD恢复', '请先点击结果区的“处理未完成的 MOD恢复”，再进行其他操作。'],
 [['PLUGIN_RESTORE_PENDING'], '还有未完成的插件恢复', '请先查看结果区的处理按钮，处理未完成的插件恢复后再操作。'],
 [['IDENTITY_BUSY','MOD_RESTORE_BUSY'], '已有操作正在执行或等待处理', '请等待正在执行的操作结束。若结果区出现未完成操作的处理按钮，请先处理。'],
 [['RECOVERY_REQUIRED'], '未完成的识别码修改还不能处理完毕', '请查看下方原因。处理原因后，再点击结果区的识别码处理按钮；仍失败时，请保留数据文件夹供排查。'],
 [['RESTORE_RECOVERY_REQUIRED'], '未完成的 MOD恢复还不能处理完毕', '请查看下方原因。处理原因后，再点击结果区的 MOD恢复处理按钮；仍失败时，请保留数据文件夹供排查。'],
 [['PLUGIN_RECOVERY_REQUIRED'], '未完成的插件恢复还不能处理完毕', '请查看下方原因。处理原因后，再点击结果区的插件恢复处理按钮；仍失败时，请保留数据文件夹供排查。'],
 [['PLUGIN_BACKUP_INCOMPLETE','PLUGIN_BACKUP_INCONSISTENT'], '这份 MOD备份的插件记录不完整或不一致', '请查看涉及的配置文件，改选一份插件记录完整的 MOD备份。'],
 [['MOD_STAGE_NOT_COMPLETED'], 'MOD恢复尚未完成，暂时不能继续恢复插件', '请先查看 MOD恢复的结果，并处理未完成的 MOD恢复。'],
 [['MOD_STAGE_CHANGED','PLUGIN_STAGE_CHANGED','ATTACHED_QUALIFICATION_CHANGED'], 'MOD 或插件配置已变化，插件恢复已暂停', '请刷新当前状态并核对配置，再查看未完成的插件恢复结果。已经完成的 MOD恢复不会自动重做。'],
 [['ATTACHED_MOD_NOT_ENABLED'], '需要恢复插件的 MOD 尚未启用', '请检查 MOD恢复的结果和相关 MOD 的启用状态，再处理未完成的插件恢复。'],
 [['ATTACHED_SNAPSHOT_CONFLICT'], '历史MOD对同名插件记录了不同的开关', '请检查所选 MOD备份中的插件记录，或改选另一份 MOD备份，再进行插件恢复。'],
 [['ATTACHED_PLUGINS_MISSING'], '当前配置缺少 plugins.txt', '请在 MO2 中检查并保存当前配置的插件列表，再刷新当前状态。'],
 [['ATTACHED_DUPLICATE_PLUGIN'], '插件列表中有重复名称', '请在 MO2 中检查下方插件的重复记录，处理后刷新当前状态。'],
 [['PLUGIN_ADAPTER_UNSUPPORTED','PLUGIN_AVAILABILITY_UNKNOWN','GAME_ADAPTER_UNSUPPORTED','ENCODING','ATTACHED_FORMAT_UNSUPPORTED','META_LINK_UNSUPPORTED'], '暂时无法按当前文件或配置完成操作', '请查看具体原因，确认所选游戏、MO2 配置及文件格式受支持。当前无法支持的格式需要适配后才能处理。'],
 [['SEPARATOR_ASSOCIATION_INVALID'], '分隔符关联有问题', '请到“历史记录与维护”检查分隔符关联：每个历史分隔符只能对应一个当前分隔符，且两侧分隔符都应存在。'],
 [['SEPARATOR_NAME_CONFLICT'], '要创建的分隔符名称已被占用', '请在 MO2 中检查下方同名文件夹，确认它的用途并处理名称冲突后，再刷新当前状态。'],
 [['MOD_LAYOUT_INVALID','MOD_LAYOUT_PRESERVATION'], '当前 MOD 列表无法按所选方式恢复', '请检查下方提到的 MOD 或分隔符，在 MO2 中处理异常条目后刷新当前状态。'],
 [['MOD_LAYOUT_MISMATCH','MOD_RESTORE_VERIFY_FAILED','IDENTITY_VERIFY_FAILED','ATTACHED_OUTPUT_MISMATCH'], '修改后的检查未通过', '请查看操作结果和未完成操作的处理按钮，确认是否已撤销修改。若仍无法处理，请保留数据文件夹和下方原因。'],
 [['MOD_RESTORE_WRITE_FAILED','IDENTITY_WRITE_FAILED'], '保存修改时出现问题', '请查看下方处理结果，确认修改是已保存还是已撤销。若仍有未完成的操作，请先点击结果区的处理按钮。'],
 [['ATTACHED_TASK_INVALID','RESTORE_ID_INVALID','PLUGIN_TRANSACTION_INVALID'], '无法读取这项未完成的操作', '请刷新当前状态后重新查看。若仍失败，请保留 ElderEcho 的数据文件夹供排查。'],
 [['DATA_DIR_INVALID','DATA_DIR_INSIDE_SOURCE'], 'ElderEcho 的数据保存位置不可用', '请使用可访问的数据文件夹，并将它放在 MO2 的 MOD 和配置文件夹之外，再启动 ElderEcho。'],
 [['FOLDER_DIALOG_BUSY'], '文件夹选择窗口已经打开', '请切回 ElderEcho，先选择文件夹或取消该窗口。'],
 [['FOLDER_DIALOG_UNAVAILABLE','FOLDER_DIALOG_NATIVE_ERROR'], '无法打开文件夹选择窗口', '可以直接在工作台的路径框中粘贴完整文件夹路径。'],
 [['LOCAL_REQUEST_REQUIRED'], '当前页面无法连接这次操作', '请从 ElderEcho 的正常启动入口重新打开界面后再操作。'],
 [['NOT_FOUND'], '没有找到这个操作入口或 MOD备份', '请重新打开 ElderEcho，并重新选择 MOD备份后再操作。'],
 [['INVALID_RES'], '个人 MOD 名称前缀不符合要求', '请填写 1–64 个字符，可使用中文、字母、数字和符号；不能全为空白或包含控制字符。'],
 [['CONFIRMATION_REQUIRED','IDENTITY_ACTION_INVALID','INVALID_ARGUMENT','INVALID_JSON','UI_STATE_INVALID','INVALID_NAME','REQUEST_TOO_LARGE'], '无法提交这次操作', '请重新选择配置或 MOD 后再操作。若仍失败，请保留下方原因供排查。'],
 [['IO_ERROR','ENOENT','ENOTDIR','EACCES','EPERM','EBUSY','ENOSPC','EIO','EEXIST','ENAMETOOLONG'], '文件读取或保存失败', '请检查下方路径是否存在、能否访问、是否被其他程序占用，以及磁盘剩余空间，再重试。']
].flatMap(([codes,message,advice])=>codes.map(code=>[code,{message,advice}])));
export function describeFailure(error={}){
 const response=error.details?.ok===false?error.details:error,code=response.code||error.code;
 const original=typeof error.message==='string'?error.message:typeof response.message==='string'?response.message:'';
 const copy=failureCopy[code];
 return {message:copy?.message||(code?'这次操作未能完成':original||'这次操作未能完成'),advice:copy?.advice||'请查看具体原因。若仍无法处理，请保留原因供排查。',original};
}

const pluginReportCodes = new Set([
 'PLUGIN_STATE_UNKNOWN', 'PLUGIN_AVAILABILITY_UNKNOWN', 'PLUGIN_FILE_MISSING',
 'PLUGIN_FORCED_ENABLED', 'PLUGIN_ORDER_SOURCE_CONFLICT', 'PLUGIN_MANAGED_BY_MO2',
 'HISTORICAL_MOD_DISABLED', 'HISTORICAL_MOD_MISSING', 'PLUGIN_NOT_RECORDED', 'NEW_MOD'
]);

export function operationFields(data){
 const fields=[],stage={completed:'已完成','already-matches':'与 MOD备份一致，无需修改','not-selected':'本次未选择','not-started':'尚未开始','not-completed':'未完成',partial:'部分完成','rolled-back':'本次修改已撤销',prepared:'已准备，尚未完成',committed:'修改已保存','plugin-pending':'等待恢复插件','plugin-incomplete':'插件恢复未完成','mod-running':'正在恢复 MOD','mod-failed':'MOD恢复未完成'};
 const text=value=>{
  if(typeof value==='string')return stage[value]||value;
  if(typeof value==='number')return String(value);
  if(typeof value==='boolean')return value?'是':'否';
  if(!value||typeof value!=='object')return '';
  if(value.name && pluginReportCodes.has(value.code))return [value.name,value.message].filter(Boolean).join(' · ');
  if(value.code&&value.severity)return describeIssue(value).detail;
  if(value.code){const issue=describeFailure(value);return [value.name||value.id||value.taskId,issue.message,issue.advice,issue.original!==issue.message?issue.original:''].filter(Boolean).join(' · ')}
  return [value.name||value.id||value.taskId,value.message||stage[value.recovered]||stage[value.phase]||value.uuid].filter(Boolean).join(' · ');
 };
 const add=(label,value,collapsible=false)=>{
  const lines=(Array.isArray(value)?value:[value]).map(text).filter(Boolean);
  if(lines.length)fields.push({label,lines,...(collapsible?{collapsible:true}:{})});
 };
 const visit=(value,prefix='')=>{
  if(!value||typeof value!=='object')return;
  if(value.pluginStage==='already-matches' && value.managed?.length){
   value={...value,pluginStage:'已核对，本次无需修改插件配置'};
  }
  if(Number.isInteger(value.pairIndex))add(prefix+'涉及的配对',value.pairIndex+1);
  if(value.batch?.pairs)add(prefix+'批量配对结果',value.batch.pairs.map(p=>`${(p.slotIndex??p.index)+1}. ${p.historyName} → ${p.targetName} · ${{completed:'已完成',unchanged:'无需修改','rolled-back':'已撤销',pending:'待处理'}[p.outcome]||'待处理'}`));
  if(value.renamedMods?.length)add(prefix+'已恢复历史名称的 MOD',value.renamedMods.map(mod=>`${mod.from} → ${mod.to}`));
  if(value.renamedProfiles?.length)add(prefix+'已同步名称引用的配置',value.renamedProfiles);
  if(Array.isArray(value.recovered)){
   const records=value.recovered.map(item=>item.recordPath).filter(Boolean);
   if(records.length)add(prefix+'导入记录文件',records);
  }
  if(value.code){const issue=describeFailure(value);add(prefix+'问题',issue.message);add(prefix+'处理方法',issue.advice);if(issue.original!==issue.message)add(prefix+'具体原因',issue.original)}
  for(const [key,label] of Object.entries({name:value.modConfig?'MOD备份名称':'名称',id:'记录编号',createdAt:'创建时间',modStage:'MOD恢复',pluginStage:'插件恢复',taskId:'操作编号',transactionId:'插件恢复编号',backupPath:'修改前的配置副本',refresh:'下一步',noop:'说明',message:'说明',cause:'原因',reason:'具体原因',path:'涉及的路径',file:'涉及的文件',modName:'当前MOD',holders:'使用同一识别码的当前MOD',recoveryError:'恢复时遇到的问题',changedFiles:'已更新的配置文件',createdDirectories:'已创建的分隔符',missingMods:'未能恢复的历史MOD',notes:'处理说明',changed:'已更换识别码的 MOD',recovered:'已处理的中断操作',pending:'待处理的中断操作',pendingIdentities:'待处理的识别码修改数量',attachedTasks:'附带插件恢复',unfinished:'未完成的插件',skipped:'已跳过的项目',errors:'遇到的问题'}))if(key!=='message'||!value.code)add(prefix+label,value[key]);
  if(value.modConfig?.mods)add('历史MOD数量',value.modConfig.mods.length);
  if(value.pluginConfig?.files)add('插件配置文件',Object.entries(value.pluginConfig.files).map(([name,file])=>name+(file.present?' · 已保存':' · 备份时不存在')));
  if(Array.isArray(value.actions)){
   add(prefix+'实际修改插件数量',value.actions.filter(action=>['update','append'].includes(action.kind)).length);
   add(prefix+'原本一致的插件数量',value.actions.filter(action=>action.kind==='unchanged').length);
  }
  add(prefix+'MO2 自动启用的插件',value.managed,true);
  add(prefix+'正常跳过的插件',value.notParticipating,true);
  if(value.warnings?.length)add('备份提示',value.warnings.map(i=>describeIssue(i).detail));
  for(const key of ['error','details','modResult','modRestoreRecovery','pluginRecovery','uiRefreshError'])if(value[key]&&typeof value[key]==='object'){
   const heading={modResult:'MOD恢复 · ',modRestoreRecovery:'MOD恢复 · ',pluginRecovery:'插件恢复 · ',uiRefreshError:'界面刷新 · '}[key]||'';
   if(Array.isArray(value[key]))add('问题说明',value[key]);
   else {
    let nested=value[key];
    if(key==='modResult')nested={...nested,modStage:undefined,pluginStage:undefined};
    visit(nested,heading);
   }
  }
  if(typeof value.details==='string')add(prefix+'补充原因',value.details);
  if(value.recovery){if(typeof value.recovery==='object'){if(value.recovery.id)add('自动恢复结果',text(value.recovery));else visit(value.recovery,'识别码修改 · ')}else add('恢复说明',value.recovery)}
 };
 if(Array.isArray(data))add('说明',data);else visit(data);
 return fields;
}
