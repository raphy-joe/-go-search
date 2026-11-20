'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {backup,restore,copyOffsite}=require('./backup');
async function maintenance({source,backupRoot,offsiteRoot,drillRoot}) {
  const name=`backup-${new Date().toISOString().replace(/[:.]/g,'-')}`;
  const target=path.resolve(backupRoot,name);
  fs.mkdirSync(path.resolve(backupRoot),{recursive:true});
  const manifest=await backup(source,target);
  const result={backup:target,sha256:manifest.sha256,offsite:'not-configured',drill:'not-configured'};
  if(offsiteRoot) {fs.mkdirSync(path.resolve(offsiteRoot),{recursive:true});result.offsite=await copyOffsite(target,path.resolve(offsiteRoot,name));}
  if(drillRoot) {fs.mkdirSync(path.resolve(drillRoot),{recursive:true});result.drill=await restore(target,path.resolve(drillRoot,name));}
  return result;
}
if(require.main===module) {
  const data=path.resolve(process.env.DATA_DIR||'data');
  maintenance({source:path.join(data,'yunbisai.db'),backupRoot:process.env.BACKUP_ROOT||path.join(data,'backups'),
    offsiteRoot:process.env.BACKUP_OFFSITE_ROOT,drillRoot:process.env.BACKUP_DRILL_ROOT})
    .then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={maintenance};
