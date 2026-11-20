'use strict';
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const context={module:{exports:{}},process:{env:{}},console,setTimeout,clearTimeout,
  require:name=>name==='./db'?{}:require(name.startsWith('.')?path.join(root,name):name)};
vm.runInNewContext(fs.readFileSync(path.join(root,'promotions.js'),'utf8'),context);
module.exports=context.module.exports;
