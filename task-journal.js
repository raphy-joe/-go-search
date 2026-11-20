'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const directory=()=>path.join(process.env.DATA_DIR || path.join(__dirname,'data'),'tasks');
const counters=['totalEvents','eventsIndexed','eventsFailed','eventsPartial','groupsIndexed','participantsIndexed','pagesLoaded','totalPages','eventsStored'];

function beginTask(type,getState,{dir=directory(),clock=Date.now,interval=10000,log=console.warn}={}) {
  const id=`${clock()}-${randomUUID()}`,file=path.join(dir,`${id}.json`);
  const startedAt=clock();let chain=Promise.resolve(),failed=false,finished=false;
  function flush(status='running') {
    const state=getState();
    const record={id,type,pid:process.pid,started_at:startedAt,heartbeat_at:clock(),status,
      progress:Object.fromEntries(counters.filter(key=>key in state).map(key=>[key,Number(state[key])||0])),
      stop_requested:Boolean(state.stopRequested)};
    chain=chain.then(async()=>{
      await fs.mkdir(dir,{recursive:true});
      await fs.writeFile(`${file}.tmp`,JSON.stringify(record));
      await fs.rename(`${file}.tmp`,file);
    }).catch(error=>{if(!failed)log(`[TaskJournal] Progress persistence unavailable: ${error.code || error.message}`);failed=true;});
    return chain;
  }
  flush();
  const timer=setInterval(()=>flush(),interval);timer.unref();
  return {id,flush,async finish() {
    if(finished)return chain;finished=true;clearInterval(timer);
    const state=getState();
    const errors=Number(state.eventsFailed||0)+Number(state.eventsPartial||0)+(state.failedPages?.length||0);
    return flush(state.stopRequested?'stopped':state.lastError || errors?'partial':'complete');
  }};
}
async function readTasks({dir=directory(),clock=Date.now,limit=30}={}) {
  let names;
  try {names=await fs.readdir(dir);}catch(error){if(error.code==='ENOENT')return [];throw error;}
  const rows=[];
  for(const name of names.filter(name=>/^\d+-[\da-f-]+\.json$/.test(name)).sort().reverse().slice(0,limit)) {
    try {
      const row=JSON.parse(await fs.readFile(path.join(dir,name),'utf8'));
      if(row.status==='running' && clock()-row.heartbeat_at>90000)row.status='interrupted';
      rows.push(row);
    }catch(error){rows.push({id:name,status:'unreadable',code:error.code || 'INVALID_JOURNAL'});}
  }
  return rows;
}
module.exports={beginTask,readTasks};
