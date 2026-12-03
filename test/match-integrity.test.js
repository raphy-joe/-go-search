'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateMatchHistory}=require('../match-integrity');
const roster=Array.from({length:100},(_,i)=>({id:String(i+1),win:3,lose:4}));
const thin=Array.from({length:7},(_,i)=>({bout:i+1,source_round:i+1,p1_id:'1',p2_id:'2',p1_result:'1',p2_result:'2'}));
test('a cold seven-round response cannot omit 98 of 100 active players',()=>{
  assert.throws(()=>validateMatchHistory(thin,roster,7),/missing competing player/);
});
test('all boards, unique appearances, byes and explicit withdrawal gaps are validated',()=>{
  const players=[{id:'1',win:2},{id:'2',lose:1}];
  assert.doesNotThrow(()=>validateMatchHistory(thin,players,7));
  assert.throws(()=>validateMatchHistory([...thin,thin[0]],players,7),/duplicate player/);
  assert.throws(()=>validateMatchHistory(thin.filter(r=>r.bout!==2),players,7),/missing round/);
  const gap=[{bout:1,p1_id:'1',p2_id:'2',p1_result:'6',p2_result:'1'},
    {bout:2,p1_id:'2',p2_id:'0',p1_result:'1'},
    {bout:3,p1_id:'1',p2_id:'2',p1_result:'1',p2_result:'2'}];
  const returning=[{id:'1',win:1},{id:'2',win:2,lose:1}];
  assert.doesNotThrow(()=>validateMatchHistory(gap,returning,3));
  assert.throws(()=>validateMatchHistory(gap.map(r=>r.bout===1?{...r,p1_result:'2'}:r),returning,3),/interior/);
});

test('an unresolved board cannot satisfy a recorded completed game',()=>{
  const pending = {...thin[0],p1_result:'0',p2_result:'0',p1_score:0,p2_score:0};
  assert.throws(()=>validateMatchHistory([pending],[{id:'1',win:1},{id:'2',lose:1}],1),/missing recorded games/);
  assert.throws(()=>validateMatchHistory([thin[0]],[{id:'1',lose:1},{id:'2',win:1}],1,{checkResults:true}),/outcome totals/);
});
