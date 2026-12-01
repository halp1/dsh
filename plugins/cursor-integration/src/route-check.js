// Probe scopes are isolated SDK runs with no DSH tools or conversation input.
export function createRouteChecks({list, select, probe, proxyEnabled, load=()=>({}), save=()=>{}}) {
  const saved=load()??{};
  const results = new Map(Array.isArray(saved.results)?saved.results:[]);
  let rows = Array.isArray(saved.rows)?saved.rows:[], controller, running = false, error = '';
  const fallback = proxyEnabled ? 'proxy' : 'direct';
  function preferred(ref, model) {
    return results.get(JSON.stringify([ref,model.split('@')[0]]))?.direct === 'OK' ? 'direct' : fallback;
  }
  function status() {return {running,error,rows:rows.map(row=>({...row})),fallback};}
  async function run(signal) {
    const models = await list(signal);
    rows = [...new Set(models)].map(id=>({id,direct:'Pending',proxy:proxyEnabled?'Pending':'Not configured',preferred:fallback}));
    for (const row of rows) {
      if (signal.aborted) break;
      try {
        const account = await select(row.id,signal);
        row.label=account.label;
        for (const mode of (proxyEnabled?['direct','proxy']:['direct'])) {
          if (signal.aborted) return;
          row[mode]='Checking';
          try {
            await probe(mode,row.id,account,AbortSignal.any([signal,AbortSignal.timeout(45000)]));
            row[mode]='OK';
          } catch (failure) {row[mode]=signal.aborted?'Stopped':failure.name==='TimeoutError'?'Timed out':'Failed';}
        }
        if(!signal.aborted){results.set(JSON.stringify([account.ref,row.id]),{direct:row.direct,proxy:row.proxy});row.preferred=preferred(account.ref,row.id);}
      } catch {row.direct='No account';if(proxyEnabled) row.proxy='Not checked';}
    }
  }
  function start() {
    if (!running) {
      running=true;error='';rows=[];controller=new AbortController();
      void run(controller.signal).catch(()=>{error='Could not load the model catalog. Check your account and network.';}).finally(()=>{
        running=false;for(const row of rows) for(const mode of ['direct','proxy']) if(['Pending','Checking'].includes(row[mode]))row[mode]='Stopped';
        try {save({rows,results:[...results]});} catch {error='Could not save check results. They apply to this run only.';}
      });
    }
    return status();
  }
  function stop(){controller?.abort();return status();}
  return {preferred,status,start,stop,fallback};
}
