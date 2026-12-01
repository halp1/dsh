export async function selectSavedKey({settings,credentials}, id, fallbackRef) {
  const document = settings.describe().find(row=>row.ns === 'cursor-integration');
  const profile = document?.value?.providers?.cursor;
  const activeId = profile?.apiKeyEnv || fallbackRef;
  const known = profile?.accounts?.some(row=>row.apiKeyEnv === id) || id === activeId;
  if (!document || !settings.writable || typeof id !== 'string' || !known) return {ok:false,error:'This key cannot be selected. Check it in Cursor API settings.'};
  let saved;
  try {saved = await credentials.resolve(id);} catch {}
  if (!saved?.value) return {ok:false,error:'This key is not saved. Add it in Cursor API settings first.'};
  if (id !== activeId) {
    try {await settings.mutate(document.ns,[{op:'set',path:['providers','cursor','apiKeyEnv'],value:id}],document.revision);}
    catch {return {ok:false,error:'Switch failed. The configuration may have changed. Refresh and retry.'};}
  }
  return {ok:true};
}

// StoredEntry lifts store out of options; options only retain nav metadata.
export function openUsagePage(slots) {
  const entry = slots.entries('sidebar.settings').find(row=>row.store);
  const actions = entry?.store.create().actions;
  if (typeof actions?.openSection !== 'function') return false;
  actions.openSection('cursor-integration-usage');
  return true;
}
