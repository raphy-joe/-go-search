'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {check,validateOrigin}=require('./ops-check');

function transition(previous,alerts,now,cooldown=3600000) {
  const signature=JSON.stringify(alerts.map(a=>`${a.code}:${a.route||''}:${a.severity}`).sort());
  const active=alerts.length>0;
  const send=signature!==previous.signature || (active && now-(previous.notified_at||0)>=cooldown);
  return {signature,active,notified_at:send?now:previous.notified_at||0,send,
    event:active?'alert':previous.active?'recovery':'healthy'};
}
async function monitor({origin,token,webhook,stateFile,now=Date.now(),fetchImpl=fetch}) {
  validateOrigin(origin,token);
  if(webhook && new URL(webhook).protocol!=='https:')throw new Error('Alert webhook requires HTTPS');
  let previous={};
  try{previous=JSON.parse(await fs.readFile(stateFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  let report;
  try{report=await check(origin,token);}catch(_){report={checked_at:now,alerts:[{code:'SERVICE_UNREACHABLE',severity:'critical'}]};}
  const next=transition(previous,report.alerts,now);
  if(webhook && next.send && next.event!=='healthy') {
    const response=await fetchImpl(webhook,{method:'POST',headers:{'content-type':'application/json'},redirect:'error',
      body:JSON.stringify({service:'go-search',event:next.event,checked_at:report.checked_at,alerts:report.alerts}),signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error(`Alert delivery failed: HTTP ${response.status}`);
  }
  await fs.mkdir(path.dirname(stateFile),{recursive:true});
  await fs.writeFile(`${stateFile}.tmp`,JSON.stringify(next));await fs.rename(`${stateFile}.tmp`,stateFile);
  return {...report,notification:!webhook?'not-configured':next.send?next.event:'deduplicated'};
}
if(require.main===module)monitor({origin:process.env.OPS_ORIGIN||'http://127.0.0.1:3000',token:process.env.ADMIN_TOKEN,
  webhook:process.env.OPS_ALERT_WEBHOOK,stateFile:path.resolve(process.env.DATA_DIR||'data','monitor-state.json')})
  .then(report=>{console.log(JSON.stringify(report));process.exitCode=report.alerts.some(a=>a.severity==='critical')?2:0;})
  .catch(error=>{console.error(error.message);process.exitCode=2;});
module.exports={transition,monitor};
