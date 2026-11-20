'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {beginTask,readTasks}=require('../task-journal');
const {transition}=require('../scripts/monitor');
const {copyOffsite,backup,verify}=require('../scripts/backup');
const sqlite=require('sqlite3');const {run,close}=require('../scripts/sqlite-tools');
function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'go-search-ops-'));
  t.after(()=>{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('go-search-ops-'));fs.rmSync(dir,{recursive:true,force:true});});return dir;
}
test('task progress survives a fresh reader and abandoned heartbeats are distinguished from completion',async t=>{
  const dir=temp(t);let now=1;const state={totalEvents:5,eventsIndexed:2,running:true};
  const journal=beginTask('index',()=>state,{dir,clock:()=>now});t.after(()=>journal.finish());
  await journal.flush();assert.equal((await readTasks({dir,clock:()=>now}))[0].progress.eventsIndexed,2);
  now=100000;assert.equal((await readTasks({dir,clock:()=>now}))[0].status,'interrupted');
  state.eventsIndexed=5;await journal.finish();assert.equal((await readTasks({dir,clock:()=>now}))[0].status,'complete');
});
test('alerts deduplicate, repeat after cooldown and notify recovery without leaking request queries',()=>{
  const alerts=[{code:'REQUEST_ERRORS',severity:'critical',route:'/api/search'}];
  const first=transition({},alerts,100);assert.equal(first.send,true);
  const repeat=transition(first,alerts,200);assert.equal(repeat.send,false);
  assert.equal(transition(first,alerts,3600200).send,true);
  const recovery=transition(repeat,[],300);assert.equal(recovery.event,'recovery');assert.equal(recovery.send,true);
  assert.equal(transition(recovery,[],400).send,false);
});
test('new backup manifests include all application tables and offsite copies are verified exclusively',async t=>{
  const dir=temp(t),source=path.join(dir,'source.db'),db=new sqlite.Database(source);
  try {for(const name of ['events','published_group_results','result_quality_exclusions','index_retry_queue'])await run(db,`CREATE TABLE ${name}(id INTEGER)`);}finally{await close(db);}
  const local=path.join(dir,'backup'),remote=path.join(dir,'offsite');
  const manifest=await backup(source,local);assert.equal(manifest.format,2);assert.equal(manifest.counts.index_retry_queue,0);
  await copyOffsite(local,remote);assert.equal((await verify(remote)).sha256,manifest.sha256);
  await assert.rejects(copyOffsite(local,remote),/EEXIST/);
});
