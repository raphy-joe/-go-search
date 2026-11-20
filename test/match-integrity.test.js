'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateMatchHistory}=require('../match-integrity');
const roster=Array.from({length:100},(_,i)=>({id:String(i+1),win:3,lose:4}));
const thin=Array.from({length:7},(_,i)=>({bout:i+1,p1_id:'1',p2_id:'2',p1_result:'1',p2_result:'2'}));
test('a cold seven-round response cannot omit 98 of 100 active players',()=>{
  assert.throws(()=>validateMatchHistory(thin,roster,7),/missing competing player/);
});
test('all boards, unique appearances, byes and explicit withdrawal gaps are validated',()=>{
  const players=[{id:'1',win:2},{id:'2',win:1}];
  assert.doesNotThrow(()=>validateMatchHistory(thin,players,7));
  assert.throws(()=>validateMatchHistory([...thin,thin[0]],players,7),/duplicate player/);
  assert.throws(()=>validateMatchHistory(thin.filter(r=>r.bout!==2),players,7),/missing round/);
  const gap=[{bout:1,p1_id:'1',p2_id:'2',p1_result:'6',p2_result:'1'},
    {bout:2,p1_id:'2',p2_id:'0',p1_result:'1'},
    {bout:3,p1_id:'1',p2_id:'2',p1_result:'1',p2_result:'2'}];
  assert.doesNotThrow(()=>validateMatchHistory(gap,players,3));
  assert.throws(()=>validateMatchHistory(gap.map(r=>r.bout===1?{...r,p1_result:'2'}:r),players,3),/interior/);
});
