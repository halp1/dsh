import {editDesktopCompaction,isPendingCompactionConflict} from './compaction-profile.js';

export function isCompactionEntry(item){
  return Boolean(item && typeof item==='object' && (item.id==='compaction-basic'||item.name==='@deepseek-ai/dsh-compaction-basic') && !item.group);
}

export function collectNestedCompactionRatios(entries,out=[]){
  if(!Array.isArray(entries))return out;
  for(const item of entries){
    if(!item || typeof item!=='object')continue;
    if(isCompactionEntry(item)){
      const ratio=item.config?.thresholdRatio??0.8;
      if(typeof ratio==='number' && Number.isFinite(ratio))out.push(ratio);
      continue;
    }
    if(Array.isArray(item.config))collectNestedCompactionRatios(item.config,out);
    if(Array.isArray(item.plugins))collectNestedCompactionRatios(item.plugins,out);
  }
  return out;
}

export function patchNestedCompaction(entries,ratio){
  if(!Array.isArray(entries))return {changed:false,entries};
  let changed=false;
  const next=entries.map(item=>{
    if(!item || typeof item!=='object')return item;
    if(isCompactionEntry(item)){
      changed=true;
      return {...item,config:{...(item.config&&!Array.isArray(item.config)?item.config:{}),thresholdRatio:ratio}};
    }
    let updated=item;
    if(Array.isArray(item.config)){
      const sub=patchNestedCompaction(item.config,ratio);
      if(sub.changed){changed=true;updated={...updated,config:sub.entries};}
    }
    if(Array.isArray(item.plugins)){
      const sub=patchNestedCompaction(item.plugins,ratio);
      if(sub.changed){changed=true;updated={...updated,plugins:sub.entries};}
    }
    return updated;
  });
  return {changed,entries:changed?next:entries};
}

// Ordinary (non-volatile) native configuration must go through ConfigEditor, not SettingsForms.
export function compactionSettings(editor, root) {
  const locate=()=>editor?.configuration().find(row=>row.entry.options.id==='compaction-basic');
  const presetRows=()=>(editor?.configuration()??[]).filter(row=>{
    const config={...row.inherited,...row.override};
    return Array.isArray(config.plugins) && collectNestedCompactionRatios(config.plugins).length>0;
  });
  function get(){
    const row=locate();
    if(!row)return {available:false,error:'Native DSH compaction settings are unavailable.'};
    const config={...row.inherited,...row.override};
    const threshold=config.thresholdRatio??0.8;
    if(typeof threshold!=='number'||!Number.isFinite(threshold))return {available:false,error:'The compaction threshold is set dynamically and cannot be edited here.'};
    const presetMismatch=presetRows().some(preset=>{
      const cfg={...preset.inherited,...preset.override};
      return collectNestedCompactionRatios(cfg.plugins).some(ratio=>ratio!==threshold);
    });
    return {available:true,thresholdRatio:threshold,...(presetMismatch?{presetMismatch:true}:{})};
  }
  async function set(ratio){
    if(!Number.isFinite(ratio)||ratio<=0||ratio>1)return {available:false,error:'Enter a ratio greater than 0 and at most 1.'};
    const row=locate();
    if(!row)return {available:false,error:'Native DSH compaction settings are unavailable.'};
    try{
      await editor.edit(row.entry,current=>({...current,thresholdRatio:ratio}));
      for(const preset of presetRows()){
        await editor.edit(preset.entry,current=>{
          const base=current?.plugins?current:{...preset.inherited,...preset.override,...current};
          const patched=patchNestedCompaction(base.plugins,ratio);
          return patched.changed?{...base,plugins:patched.entries}:base;
        });
      }
      return get();
    }catch(error){
      if(root&&isPendingCompactionConflict(error)){
        try{
          await editDesktopCompaction(editor,root,ratio);
          return get();
        }catch(error){return {...get(),error:saveError(error)};}
      }
      return {...get(),error:saveError(error)};
    }
  }
  return {get,set};
}

function saveError(error){
  const message=String(error?.message??'');
  if(/retainRatio \([\d.]+\) must be less than the resolved thresholdRatio/.test(message))return 'The compaction threshold must be higher than the current retain ratio.';
  if(/waiting for the writer lock/.test(message))return 'DSH settings are being changed. Try again shortly.';
  if(/profile changed during save/.test(message))return 'DSH settings just changed. Reopen Settings and try again.';
  if(/another configuration|overridden by a home patch/.test(message))return 'Another configuration layer overrides the auto-compaction threshold.';
  return 'DSH could not save the compaction threshold. Reopen Settings and try again.';
}
