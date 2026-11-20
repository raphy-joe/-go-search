'use strict';

const cancelled=()=>Object.assign(new Error('请求已取消'),{name:'AbortError',code:'ABORTED',status:499});

function createSharedTasks({context,maxPending=32}={}) {
  const pending=new Map();
  function run(key, task, {signal=context?.getStore()}={}) {
    if(signal?.aborted) return Promise.reject(cancelled());
    let entry=pending.get(key);
    if(!entry) {
      if(pending.size>=maxPending) return Promise.reject(Object.assign(new Error('服务繁忙，请稍后重试'),{code:'BUSY',status:503}));
      entry={controller:new AbortController(),subscribers:new Set()};
      pending.set(key,entry);
      const finish=(error,value)=>{
        if(pending.get(key)===entry) pending.delete(key);
        for(const subscriber of [...entry.subscribers]) subscriber.finish(error,value);
      };
      Promise.resolve().then(()=>{
        if(entry.controller.signal.aborted) throw cancelled();
        return context ? context.run(entry.controller.signal,()=>task(entry.controller.signal)) : task(entry.controller.signal);
      }).then(value=>finish(null,value),error=>finish(error));
    }
    return new Promise((resolve,reject)=>{
      let done=false;
      const subscriber={finish(error,value){
        if(done)return;done=true;
        signal?.removeEventListener('abort',abort);
        entry.subscribers.delete(subscriber);
        error?reject(error):resolve(value);
      }};
      const abort=()=>{
        subscriber.finish(cancelled());
        if(!entry.subscribers.size) {
          if(pending.get(key)===entry) pending.delete(key);
          entry.controller.abort();
        }
      };
      entry.subscribers.add(subscriber);
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
    });
  }
  return {run,get size(){return pending.size;}};
}
module.exports={createSharedTasks};
