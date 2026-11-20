'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {databaseFixture}=require('./helpers/database');
test('a long-running event stays refreshable and cannot be quarantined before its end',async t=>{
  const db=await databaseFixture(t);
  const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
  await db.upsertEvents([{event_id:'1',title:'围棋联赛',min_time:day(-60),max_time:day(30),play_num:2,updated_at:Date.now()}]);
  await db.publishEventIndex({event_id:'1',groups:[{group_id:'2',group_name:'3段组',pnumber:1}],
    groupResults:[{group_id:'2',rows:[{event_id:'1',group_id:'2',participant_id:'1',participant_name:'A',win:1,lose:0,draw:0}]}],indexed_at:Date.now()-86400000});
  assert.equal((await db.queryEventsForIndex({})).length,1);
  assert.equal((await db.getIndexCoverage({})).staleEventCount,1);
  const result=await db.updateGroupResultQuality('2',[{bout:1,p1_id:'1',p2_id:'2',p1_result:'0',p2_result:'0'}]);
  assert.equal(result.eligible,true);
  assert.equal((await db.queryParticipants({name:'A'})).length,1);
  assert.equal((await db.all('SELECT * FROM result_quality_exclusions')).length,0);
});
