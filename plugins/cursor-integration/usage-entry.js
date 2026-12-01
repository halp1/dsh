import React from 'react';
import {Icon} from './client/icons.js';
import {Menu, IconChevronDownOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives';
import {remoteInfo} from './src/usage/remote.js';
import {createUsageStore} from './src/usage/ui-store.js';
import {styles} from './src/usage/styles.js';
import {ContextPill} from './client/context.js';
import {selectDockQuotas} from './src/usage/dock-model.js';
const h = React.createElement;
const money = n => n === null || n === undefined ? 'Not provided' : '$' + n.toFixed(2);
const number = n => typeof n === 'number' ? n.toLocaleString('en-US') : '-';
const percent = n => typeof n === 'number' ? n.toFixed(1).replace(/\.0$/, '') + '%' : '-';
const date = value => value ? new Date(value).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : '-';
const quotaNames = {auto:'Cursor models',api:'External models',onDemand:'On-demand'};
const tone = (key, value) => typeof value === 'number' && value >= 95 ? 'danger' : typeof value === 'number' && value >= 80 ? 'warn' : key;
const heading=(name,label)=>h('h3',null,h(Icon,{name}),label);
function Ring({item, size=14}) {
  const used=item?.percent, value=typeof used==='number'?Math.max(0,Math.min(100,used)):0;
  return h('svg',{width:size,height:size,viewBox:'0 0 16 16',className:'cu-ring cu-tone-'+tone(item?.key,used),'aria-hidden':true},
    h('circle',{cx:8,cy:8,r:5.5,fill:'none',stroke:'var(--dsw-alias-bg-skeleton)',strokeWidth:1.5}),
    value>0?h('circle',{cx:8,cy:8,r:5.5,fill:'none',stroke:'currentColor',strokeWidth:1.5,strokeLinecap:'round',pathLength:100,strokeDasharray:`${value} 100`,transform:'rotate(-90 8 8)'}):null);
}

/** Account meters and the category label the composer pill shows for one model. */
export function creditReading(meters, model) {
  const view = selectDockQuotas(meters, model);
  if (typeof view.active?.percent !== 'number') return null;
  const summary = (meters ?? []).filter(m => typeof m.percent === 'number')
    .map(m => (quotaNames[m.key] ?? m.label) + ': ' + percent(m.percent) + ' used');
  return {item: view.active, text: quotaNames[view.activeKey] + ' ' + percent(view.active.percent), summary};
}

/**
 * Provider the session's next request uses: the running request while busy, otherwise the
 * composer's pick, then the session's recorded selection, then the last request.
 */
export function sessionProvider({running, route, selection, input}) {
  if (running) return route?.provider ?? null;
  return input ?? selection?.provider ?? route?.provider ?? null;
}

export const inject = ['slots', 'remote', 'sessions'];
export async function apply(ctx) {
  await ctx.remote.$mount(remoteInfo);
  let store, api;
  const useUsage = () => React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  function Dock({useProjection,useSession,useInput,sessionId} = {}) {
    const running=useSession?.(s=>s.running)??false;
    const inputModel=useInput?.(s=>typeof s.model==='string'?s.model:s.model?.id??s.model?.model);
    const inputProvider=useInput?.(s=>typeof s.model==='object'?s.model?.provider:undefined);
    const selection=useProjection?.('modelSelection')?.next;
    const modelRoute=useProjection?.('cursorContextRoute');
    const cursor=sessionProvider({running,route:modelRoute,selection,input:inputProvider})==='cursor';
    const breakdown=useProjection?.('contextBreakdown');
    const [display,setDisplay]=React.useState(null);
    const model=(running?modelRoute?.model:inputModel||selection?.model||modelRoute?.model)?.split('@')[0];
    React.useEffect(()=>{
      if(!cursor){setDisplay(null);return;}
      let alive=true,timer;
      async function read(){
        try{const r=await api.getDisplayState(sessionId??'');if(alive&&r.ok)setDisplay(r.value);}
        finally{if(alive)timer=setTimeout(()=>{read().catch(()=>{});},running?3000:30000);}
      }
      read().catch(()=>{});return ()=>{alive=false;clearTimeout(timer);};
    },[sessionId,model,running,cursor]);
    const ref=running ? (Number.isFinite(modelRoute?.started) && display?.session?.time>=modelRoute.started && display.session.model===model?display.session.ref:modelRoute?.accountRef) : display?.defaults?.[model]??display?.fallback;
    const account=display?.keys.find(row=>row.id===ref)?.account;
    const reading=cursor?creditReading(account?.data?.meters,model):null;
    const title=reading&&[...reading.summary,
      account.data.periodEnd?'Billing cycle ends '+date(account.data.periodEnd):'',
      account.error?'May be out of date: '+account.error:''].filter(Boolean).join('\n');
    return h(React.Fragment,null,h('style',null,styles),
      reading?h('span',{className:'cu-credit',title,'aria-label':reading.text+' of credits used'},h(Ring,{item:reading.item}),h('span',{className:'cu-credit-text'},reading.text)):null,
      h(ContextPill,{route:modelRoute,breakdown}));
  }
  function Panel() {
    const {data, busy, error} = useUsage();
    const [range, setRange] = React.useState('cycle');
    const [menuOpen, setMenuOpen] = React.useState(false);
    const selectorRef = React.useRef(null);
    const [all, setAll] = React.useState(null);
    const [allBusy, setAllBusy] = React.useState(false);
    const [allError, setAllError] = React.useState('');
    const [checks,setChecks]=React.useState(null);
    const [checkError,setCheckError]=React.useState('');
    React.useEffect(()=>{
      let alive=true,timer;
      const poll=async()=>{try{const response=await api.getRouteChecks();if(alive&&response.ok){setChecks(response.value);if(response.value.running)timer=setTimeout(poll,1500);else store.refresh();}}catch{if(alive)setCheckError('Could not read route check progress');}};
      void poll();return ()=>{alive=false;clearTimeout(timer);};
    },[checks?.running]);
    async function toggleChecks(){try{setCheckError('');const reply=checks?.running?await api.stopRouteChecks():await api.startRouteChecks();if(reply.ok)setChecks(reply.value);else setCheckError('Route check failed');}catch{setCheckError('Route checks are unavailable right now');}}
    const refreshAll = async()=>{
      if (allBusy) return;
      setAllBusy(true);setAllError('');
      try {
        const result = await api.getAllSnapshots();
        if (result.ok) {setAll(result.value);void Promise.resolve(store.refresh()).finally(()=>setAll(null));}
        else setAllError('Could not refresh every key. Try again.');
      } catch {setAllError('DSH connection is unavailable. Try again.');}
      finally {setAllBusy(false);}
    };
    const refresh = store.refresh;
    const account = data?.account, local = data?.local, usage = local?.[range];
    const allAccounts = all?.accounts ?? data?.keys ?? [];
    const rangeLabel = id => id==='today'?'Today':id==='all'?'All time':local?.cycleSource==='calendar'?'This month':'This billing cycle';
    const pending = new Set(['Pending','Checking','Stopped']);
    const stat = (label, value, hint) => h('div', {className: 'cu-stat'}, h('span', null, label), h('strong', null, value), hint ? h('small', null, hint) : null);
    const meter = item => h('div',{key:item.key,className:'cu-quota',title:item.key==='api'?'Quota pool for Claude, GPT, Gemini and other external models':item.key==='auto'?'Quota pool for Auto, Composer and other Cursor models':'On-demand spend as a share of its limit'},
      h('span',{className:'cu-quota-name'},quotaNames[item.key]??item.label),
      h('div',{className:'cu-quota-ring',role:'img','aria-label':(quotaNames[item.key]??item.label)+' '+percent(item.percent)+' used'},h(Ring,{item,size:64}),
        h('span',{className:'cu-quota-percent'},percent(item.percent))),
      h('span',{className:'cu-quota-remaining'},(item.unit==='percent'?percent(item.remaining):money(item.remaining))+' left'),
      item.unit==='usd'?h('span',{className:'cu-sub'},money(item.used)+' / '+money(item.limit)):null);
    const staleNote = ' Showing the last successful data.';
    return h('section', {className: 'cu-root'}, h('style', null, styles),
      h('header', {className: 'cu-line'}, h('h2', null, 'Cursor usage'),
        h('button', {type: 'button', onClick: refresh, disabled: busy},h(Icon,{name:'refresh'}),busy ? 'Refreshing…' : 'Refresh')),
      error ? h('p', {role: 'alert', className: 'cu-notice'},h(Icon,{name:'warning'}),error) : null,
      h('article',{className:'cu-card'},heading('chart','Account pool'),
        h('div',{className:'cu-quotas'},...(data?.totals??[]).map(item=>h('div',{key:item.key,className:'cu-quota'},
          h('span',{className:'cu-quota-name'},quotaNames[item.key]),
          h('div',{className:'cu-quota-ring'},h(Ring,{item,size:64}),h('span',{className:'cu-quota-percent'},percent(item.percent))),
          item.money?h(React.Fragment,null,
            h('span',{className:'cu-quota-remaining'},money(item.money.used)+' used'),
            h('span',{className:'cu-sub'},money(item.money.remaining)+' of '+money(item.money.limit)+' left'),
            item.money.count<item.money.total?h('span',{className:'cu-sub'},'Amounts from '+item.money.count+' of '+item.money.total+' accounts'):null):
            h('span',{className:'cu-sub'},'No amount reported'),
          h('small',{className:'cu-sub'},(item.weighted?'Quota-weighted':'Account average')+', '+item.count+' of '+item.total+' accounts')))),
        data?.pool && h('p',{className:'cu-sub'},(data.pool.manual?'Manual':'Auto-select account')+', day '+data.pool.cycle.elapsed+' of '+data.pool.cycle.days+', on-demand soft limit '+percent(data.pool.cycle.percent)),
        data?.pool?.warning && h('p',{className:'cu-notice',role:'status'},data.pool.warning)),
      h('article',{className:'cu-card'},h('div',{className:'cu-line'},heading('network','Model routes'),h('button',{type:'button',className:'cu-button',onClick:toggleChecks},h(Icon,{name:'network'}),checks?.running?'Stop':'Check all routes')),
        h('p',{className:'cu-sub'},'Sends one short request per configured model, direct and through the proxy. This uses account quota. Models that succeed directly prefer direct on the next turn.'),
        (checkError||checks?.error)&&h('p',{role:'status'},checkError||checks.error),
        checks?.rows?.length>0 && h('details',{open:true},h('summary',null,checks.rows.filter(row=>![row.direct,row.proxy].some(value=>pending.has(value))).length+' of '+checks.rows.length+' done'),
        h('div',{style:{maxHeight:280,overflow:'auto'}},h('table',null,h('thead',null,h('tr',null,...['Model','Direct','Proxy','Preferred'].map(name=>h('th',{key:name},name)))),h('tbody',null,...checks.rows.map(row=>h('tr',{key:row.id,title:row.label},h('td',null,row.id),h('td',null,row.direct),h('td',null,row.proxy),h('td',null,row.preferred==='direct'?'Direct':'Proxy')))))))),
      h('article',{className:'cu-card'},
        h('div',{className:'cu-line'},h('div',null,heading('key','Active key'),
          h('p',{className:'cu-sub'},data?.active ? data.active.label + ' (' + data.active.keyHint + ')' : 'Loading…')),
          h('span',{className:'cu-active-badge'},'In use')),
        h('p',{className:'cu-sub'},'Switch or add keys in Settings > Cursor integration. Only the last four characters are shown here.')),
      h('article',{className:'cu-card'},
        h('div',{className:'cu-line'},heading('account','All keys'),
          h('button',{type:'button',onClick:refreshAll,disabled:allBusy,'aria-busy':allBusy},h(Icon,{name:'refresh'}),allBusy ? 'Refreshing all…' : 'Refresh all keys')),
        h('p',{className:'cu-sub'},'Shows each key\'s cached quota for the current billing cycle. Refreshing does not switch keys. Keys on the same Cursor account share one quota.'),
        allError ? h('p',{className:'cu-notice',role:'alert'},allError) : null,
        !allAccounts.length ? h('p',{className:'cu-sub'},busy ? 'Loading key usage…' : 'No cached key usage yet.') :
          allAccounts.map(row=>h('section',{key:row.id,className:'cu-account-row'},
            h('div',{className:'cu-line'},h('h3',null,row.label,' ',h('span',{className:'cu-sub'},row.keyHint)),
              row.id===data?.active?.id ? h('span',{className:'cu-active-badge'},'In use') : null),
            row.account?.error ? h('p',{className:'cu-notice',role:'status'},row.account.error,row.account?.data ? staleNote : '') : null,
            h('div',{className:'cu-quotas'},...['auto','api','onDemand'].map(key=>meter(row.account?.data?.meters.find(item=>item.key===key) ?? {key,label:quotaNames[key],percent:null,remaining:null,unit:'percent'}))),
            row.account?.data ? h('p',{className:'cu-sub'},'Billing cycle ',date(row.account.data.periodStart),' to ',date(row.account.data.periodEnd)) : null,
            h('p',{className:'cu-sub'},'Updated ',date(row.account?.fetchedAt))))),
      h('article', {className: 'cu-card'}, h('div', {className: 'cu-line'}, heading('account','Plan'), h('span', {className: 'cu-tag'}, ({enterprise:'Team',pro:'Pro',pro_plus:'Pro+',ultra:'Ultra',free:'Free'})[account?.data?.membership]??account?.data?.membership??'Loading')),
        account?.error ? h('p', {className: 'cu-notice', role: 'status'}, account.error, account.data ? staleNote : '') : null,
        account?.data ? h(React.Fragment, null,
          h('p', {className: 'cu-sub'}, 'Billing cycle ', date(account.data.periodStart), ' to ', date(account.data.periodEnd)),
          h('div',{className:'cu-quotas'},...account.data.meters.map(meter)),
          h('p', {className: 'cu-sub'}, 'Updated ', date(account.fetchedAt), '. Includes usage from other Cursor clients.'))
          : h('p', {className: 'cu-sub'}, busy ? 'Loading usage from Cursor…' : 'No account usage')),
      h('article', {className: 'cu-card'}, h('div', {className: 'cu-line'}, heading('chart','DSH calls'),
        h(Menu,{open:menuOpen,onClose:()=>setMenuOpen(false),items:['today','cycle','all'].map(id=>({id,label:rangeLabel(id)})),selectedId:range,
          onSelect:id=>{selectorRef.current?.focus({preventScroll:true});setMenuOpen(false);setRange(id);},align:'end',portal:true,
          anchor:h('button',{ref:selectorRef,type:'button',className:'cu-range','aria-label':'Range','aria-haspopup':'menu','aria-expanded':menuOpen,onClick:()=>setMenuOpen(!menuOpen)},
            rangeLabel(range),h(IconChevronDownOutlineRegular,{'aria-hidden':true}))})),
        local?.scanning ? h('p', {className: 'cu-sub'}, usage ? 'Updating local session stats. Showing cached results…' : 'Scanning local sessions…') : null,
        local?.error ? h('p', {className: 'cu-notice'}, local.error) : null,
        h('div', {className: 'cu-grid'}, stat('DSH steps', number(usage?.calls), usage ? number(usage.failed)+' failed or interrupted' : null),
          stat('Total tokens', number(usage?.totalTokens), usage ? usage.reportedCalls+' with usage records' : null),
          stat('Input / output', usage ? number(usage.inputTokens) + ' / ' + number(usage.outputTokens) : '-'),
          stat('Cache read / write', usage ? number(usage.cacheReadTokens) + ' / ' + number(usage.cacheWriteTokens) : '-')),
        h('div',{className:'cu-grid'},
          stat('SDK sends',number(usage?.sdkSends)),stat('SDK creates / rebuilds',number(usage?.sdkCreates)),
          stat('Checkpoint resumes',number(usage?.sdkResumes)),stat('DSH retries',number(usage?.hostRetries)),
          stat('SDK internal retries','Not tracked')),
        usage?.uncalibratedRecords?h('p',{className:'cu-sub'},number(usage.uncalibratedRecords)+' older usage records have an unknown format and are excluded from the token total.'):null,
        range === 'cycle' && local?.models?.length ? h('div', {className: 'cu-models'}, ...local.models.map(item => h('div', {key: item.model, className: 'cu-line'},
          h('span', null, item.model), h('span', {className: 'cu-sub'}, number(item.calls)+' steps, '+number(item.totalTokens)+' tokens')))) : null,
        h('p',{className:'cu-sub'},'Counted from local sessions across every key. DSH steps are not the same as Cursor billing events.'),
        local?.skippedSessions ? h('p', {className:'cu-sub'}, local.skippedSessions+' sessions could not be read, so stats may be incomplete.') : null),
      h('footer', {className: 'cu-sub cu-line'}, h('span',null,'Refreshes every '+(data?.pool?.refreshMinutes??5)+' min'), h('a', {href: 'https://cursor.com/dashboard?tab=usage', target: '_blank', rel: 'noopener noreferrer'}, 'Cursor dashboard ↗')));
  }
  ctx.inject(['remote.cursorIntegrationUsage'], child => {
    api = child.remote.cursorIntegrationUsage;
    store = createUsageStore(api);
    child.effect(() => () => store.dispose());
    child.slots.inject('settings.section', () => child.slots.register({name: 'settings.section', id: 'cursor-integration-usage', order: 25, label: () => 'Cursor usage'}, Panel));
    child.slots.inject('settings.section.icon', () => child.slots.register({name: 'settings.section.icon', id: 'cursor-integration-usage'}, ({size}) => h(Icon,{name:'chart',size})));
    child.slots.inject('conversation.composer.dock', () => child.slots.register({name:'conversation.composer.dock', id:'cursor-integration-usage', order:10}, Dock));
  });
}
