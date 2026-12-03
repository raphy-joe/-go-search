'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buildHistoricalPriors,gameWinProbability,samplingInterval}=require('../prediction-model');
const {predictPlayerRank,computeCurrentRanking}=require('../prediction-engine');
const {isCompetitiveMatch}=require('../match-results');
const row=(id,date,group='5段组')=>({event_id:id,group_id:id,participant_id:id,participant_name:'甲',org:'棋院',
  title:'省围棋段位赛',group_name:group,provincename:'四川省',min_time:date,win:5,lose:2,draw:0});
test('historical priors pool exact names and exclude future, current-event and out-of-window data',()=>{
  const input={players:[{id:'10',name:'甲'},{id:'11',name:'丙'}],eventId:'10',eventDate:'2026-10-01',
    history:[row('1','2026-09-01'),{...row('2','2026-08-01','2段组'),provincename:'浙江省',org:'另一家棋院'},
      row('3','2026-10-02'),row('4','2025-01-01'),row('10','2026-09-01'),{...row('5','2026-09-01'),participant_name:'另一个人'}]};
  const priors=buildHistoricalPriors(input);
  assert.equal(priors['10'].events,2);assert.equal(priors['10'].rounds,14);
  assert.equal(priors['10'].source,'name-index');
  assert.equal(priors['11'],undefined);
  assert.deepEqual(buildHistoricalPriors({...input,history:[row('1','2026-09-01','3-4段混合组'),row('2','2026-08-01','3-4段组')]}),{});
});
test('experimental probabilities are symmetric, bounded and fall back to 50/50 without two priors',()=>{
  const priors={a:{rating:32},b:{rating:28}};
  assert.equal(gameWinProbability('a','b',priors),.5);
  assert.equal(gameWinProbability('a','unknown',priors,'indexed-performance'),.5);
  const p=gameWinProbability('a','b',priors,'indexed-performance');
  assert.ok(p>.5 && p<=.8);assert.ok(Math.abs(p+gameWinProbability('b','a',priors,'indexed-performance')-1)<1e-12);
  assert.ok(samplingInterval(500,1000).low<.5);assert.ok(samplingInterval(500,1000).high>.5);
});
test('forfeits, byes and unplayed boards are not competitive strength samples',()=>{
  const game={p1_id:'1',p2_id:'2',p1_result:'1',p2_result:'2',p1_score:2,p2_score:0};
  assert.equal(isCompetitiveMatch(game),true);
  for(const extra of [{p2_result:'4'},{p2_id:'0'},{p2_id:'__live_bye__'},{p1_result:'0',p2_result:'0',p1_score:0}])assert.equal(isCompetitiveMatch({...game,...extra}),false);
});
test('manual outcomes cannot move to a different round or opponent; non-Swiss schedules require actual pairings',()=>{
  const players=['1','2'].map(id=>({id,name:id,score:0,win:0,lose:0,draw:0}));
  const snapshot={players,matchData:{rows:[{bout:1,p1_id:'1',p2_id:'2',p1_result:'0',p2_result:'0',p1_score:0,p2_score:0}],completedRounds:0,knownPairingRounds:1,totalRounds:2}};
  const options={snapshot,groupId:'1',participantId:'1',simulations:100,nextResult:'win',nextBout:2,nextOpponentId:'2'};
  const result=predictPlayerRank(options);assert.equal(result.next_result,'');assert.equal(result.scenario_reset,true);
  assert.ok(result.model.seed.length<=160);assert.match(result.model.seed,/^[\w:.-]+$/);
  const priors=Object.fromEntries(Array.from({length:1000},(_,i)=>[String(i),{rating:30+i/1000}]));
  assert.ok(predictPlayerRank({...options,priors,winModel:'indexed-performance'}).model.seed.length<=160);
  assert.throws(()=>predictPlayerRank({...options,pairingSystem:'round-robin'}),e=>e.code==='INCOMPLETE_PREDICTION_DATA');
  const fixed=predictPlayerRank({...options,requestedTotalRounds:1,snapshot:{...snapshot,matchData:{...snapshot.matchData,totalRounds:1}},nextBout:1,nextOpponentId:'2'});
  assert.equal(fixed.next_result,'win');assert.equal(fixed.probabilities[0].rank,1);
});
test('opponent scores count every meeting rather than distinct opponents in repeat fixtures',()=>{
  const players=[{id:'1',name:'1',score:4},{id:'2',name:'2',score:2}];
  const rows=[1,2].map(bout=>({bout,p1_id:'1',p2_id:'2',p1_result:'1',p2_result:'2',p1_score:2,p2_score:0}));
  const ranking=computeCurrentRanking(players,rows,2,'score-opponent-score');
  assert.equal(ranking.find(p=>p.id==='1').opponent_score,4);
});
