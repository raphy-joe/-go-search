'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createSharedTasks}=require('../shared-work');
test('one cancelled subscriber does not cancel another subscriber or inherit the first request signal',async()=>{
  const context=new AsyncLocalStorage(),shared=createSharedTasks({context});
  const a=new AbortController(),b=new AbortController();let release,calls=0,owner;
  const work=signal=>{calls++;owner=context.getStore();return new Promise(resolve=>release=resolve);};
  const first=context.run(a.signal,()=>shared.run('same',work));
  const second=context.run(b.signal,()=>shared.run('same',work));
  const rejected=assert.rejects(first,e=>e.name==='AbortError');
  await new Promise(resolve=>setImmediate(resolve));a.abort();await rejected;
  assert.notEqual(owner,a.signal);assert.equal(owner.aborted,false);assert.equal(b.signal.aborted,false);
  release(42);assert.equal(await second,42);assert.equal(calls,1);assert.equal(shared.size,0);
});
test('the last subscriber leaving cancels shared work and a new query starts independently',async()=>{
  const shared=createSharedTasks();const a=new AbortController();let owner;
  const p=shared.run('same',signal=>{owner=signal;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true}));},{signal:a.signal});
  const rejected=assert.rejects(p,e=>e.name==='AbortError');
  await new Promise(resolve=>setImmediate(resolve));a.abort();await rejected;
  assert.equal(owner.aborted,true);assert.equal(await shared.run('same',async()=>7),7);
});
