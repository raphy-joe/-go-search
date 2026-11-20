'use strict';
const path=require('node:path');
const cwd=process.env.GO_SEARCH_CURRENT;
if(!cwd || !process.env.DATA_DIR)throw new Error('GO_SEARCH_CURRENT and shared DATA_DIR are required');
module.exports={apps:[{name:'go-search',cwd,script:path.join(cwd,'server.js'),instances:1,exec_mode:'fork',
  kill_timeout:25000,autorestart:true,max_memory_restart:'768M',
  env:{NODE_ENV:'production',PORT:process.env.PORT || '3000',DATA_DIR:process.env.DATA_DIR,APP_RELEASE:process.env.APP_RELEASE || ''}}]};
