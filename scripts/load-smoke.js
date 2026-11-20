'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const net=require('node:net');
const sqlite=require('sqlite3');
const {run,close}=require('./sqlite-tools');

async function loadSmoke() {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'go-search-load-'));
  const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
  const origin=`http://127.0.0.1:${port}`;
  const child=spawn(process.execPath,['server.js'],{cwd:path.resolve(__dirname,'..'),windowsHide:true,stdio:'ignore',
    env:{...process.env,PORT:String(port),DATA_DIR:directory,BACKGROUND_TASKS_DISABLED:'1',SEARCH_AUTO_BACKFILL:'0'}});
  const exited=once(child,'exit');let writer,background=Promise.resolve();
  try {
    let ready=false;
    for(let i=0;i<100;i++) {
      if(child.exitCode!==null)throw new Error('Test server exited');
      try{ready=(await fetch(`${origin}/healthz`,{signal:AbortSignal.timeout(1000)})).ok;}catch(_){}
      if(ready)break;await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(ready,'local server readiness');
    writer=await new Promise((resolve,reject)=>{const db=new sqlite.Database(path.join(directory,'yunbisai.db'),error=>error?reject(error):resolve(db));});
    writer.configure('busyTimeout',10000);
    await run(writer,`INSERT INTO events(event_id,title,min_time,max_time,provincename,play_num) VALUES('1','Go test','2026-01-01','2026-01-01','test',1)`);
    background=(async()=>{
      for(let i=0;i<100;i++) {
        await run(writer,'INSERT OR REPLACE INTO participant_index(event_id,group_id,participant_id,participant_name,win,lose) VALUES(?,?,?,?,4,3)',['1','1',String(i),'LoadFixture']);
        await new Promise(resolve=>setTimeout(resolve,5));
      }
    })();
    background.catch(()=>{});
    const timings=[];
    for(let wave=0;wave<8;wave++)await Promise.all(Array.from({length:4},async()=>{
      const started=performance.now();
      const response=await fetch(`${origin}/api/search?name=LoadFixture&province=__ALL__&dateFrom=2020-01-01&dateTo=2030-01-01`,{signal:AbortSignal.timeout(10000)});
      assert.equal(response.status,200);assert.match(await response.text(),/"type":"done"/);
      timings.push(performance.now()-started);
    }));
    await background;
    timings.sort((a,b)=>a-b);
    return {scope:'isolated synthetic SQLite + real HTTP; no upstream calls or production traffic',requests:timings.length,
      concurrent:4,background_writes:100,p95_ms:Math.round(timings[Math.ceil(timings.length*.95)-1]),max_ms:Math.round(timings.at(-1))};
  } finally {
    await background.catch(()=>{});
    if(writer)await close(writer);
    if(child.exitCode===null)child.kill();await exited;
    if(path.dirname(path.resolve(directory))!==path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('go-search-load-'))throw new Error('Unsafe temporary cleanup path');
    fs.rmSync(directory,{recursive:true,force:true});
  }
}
if(require.main===module)loadSmoke().then(report=>console.log(JSON.stringify(report,null,2))).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={loadSmoke};
