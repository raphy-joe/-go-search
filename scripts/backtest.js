'use strict';
const fs = require('node:fs');
const {open,all,close} = require('./sqlite-tools');
const {predictPlayerRank,reconcileLivePlayers,validatePredictionSnapshot,computeCurrentRanking} = require('../prediction-engine');
const {isPlayedMatch} = require('../match-results');
const versions = require('../model-versions');
const {buildHistoricalPriors}=require('../prediction-model');

function evaluateForecast(prediction,rank,n=7) {
  const bound=prediction.top_n[Math.min(n,prediction.top_n.length)-1];
  const actual=rank<=bound.n?1:0;
  const low=bound.probability_min,high=bound.probability_max;
  return {top_n:bound.n,top_n_actual:actual,probability_min:low,probability_max:high,
    brier_min:actual?(1-high)**2:low**2,brier_max:actual?(1-low)**2:high**2,
    leading_interval_covers_actual:prediction.rank_intervals.slice(0,5).some(r=>r.rank<=rank && r.rank_max>=rank)};
}

function holdOutFinalRound(players,rows) {
  const rounds=Math.max(...rows.map(r=>r.bout),0);
  if(rounds<3 || rows.some(r=>!isPlayedMatch(r))) throw new Error('Need a completed group with at least three rounds');
  const zero=players.map(p=>({...p,score:0,win:0,lose:0,draw:0,cloud_rank:0}));
  const finalStats=reconcileLivePlayers(zero,rows).players;
  if(players.some(p=>{
    const calculated=finalStats.find(x=>x.id===p.id);
    return !(p.cloud_rank>0) || p.win+p.lose+p.draw!==rounds ||
      p.win!==calculated.win || p.lose!==calculated.lose || p.draw!==calculated.draw || Number(p.score)!==calculated.score;
  })) throw new Error('Final official standings and complete round results must agree');
  const history=rows.filter(r=>r.bout<rounds);
  const before=reconcileLivePlayers(zero,history).players.map(p=>({...p,cloud_rank:0,score_reconciled:false}));
  const hidden=rows.map(r=>r.bout===rounds ? {...r,p1_result:'',p2_result:'',p1_score:0,p2_score:0} : {...r});
  const snapshot={players:before,matchData:{rows:hidden,totalRounds:rounds,totalRoundsSource:'historical-final-round',
    completedRounds:rounds-1,knownPairingRounds:rounds},snapshotAt:0};
  validatePredictionSnapshot(snapshot);
  return snapshot;
}
async function backtest(file,{groupLimit=5,playersPerGroup=5,simulations=1000,rule=''}={}) {
  const db=await open(file);
  try {
    const groups=await all(db,`SELECT DISTINCT p.group_id,p.event_id,e.min_time FROM go_participant_index p
      JOIN events e ON p.event_id=e.event_id JOIN group_match_cache c ON c.group_id=p.group_id
      WHERE date(e.min_time)<date('now') ORDER BY e.min_time DESC,p.group_id LIMIT 100`);
    groups.sort((a,b)=>String(a.min_time).localeCompare(String(b.min_time)));
    const results=[],skipped=[];
    for(const group of groups) {
      if(new Set(results.map(r=>r.group_id)).size>=groupLimit) break;
      const anchors=await all(db,`SELECT p.*,e.min_time,e.title,e.provincename,e.city_name,e.cname FROM go_participant_index p
        JOIN events e ON e.event_id=p.event_id WHERE p.group_id=?`,[group.group_id]);
      const players=anchors.map(p=>({
        id:p.participant_id,name:p.participant_name,short_no:p.short_no,score:Number(p.score),win:p.win,lose:p.lose,draw:p.draw,cloud_rank:p.rank}));
      const rows=await all(db,'SELECT * FROM group_match_cache WHERE group_id=? ORDER BY bout,p1_id',[group.group_id]);
      let snapshot;
      try {snapshot=holdOutFinalRound(players,rows);} catch(e) {skipped.push({group_id:group.group_id,reason:e.message});continue;}
      const history=[];
      const names=[...new Set(players.map(p=>p.name))];
      for(let start=0;start<names.length;start+=300) {
        const batch=names.slice(start,start+300);
        history.push(...await all(db,`SELECT p.*,e.min_time,e.title,e.provincename,e.city_name,e.cname FROM go_participant_index p
          JOIN events e ON e.event_id=p.event_id WHERE p.participant_name IN (${batch.map(()=>'?').join(',')})
          AND date(e.min_time)<date(?) AND date(e.min_time)>=date(?,'-180 days') AND p.event_id<>?`,
          [...batch,group.min_time,group.min_time,group.event_id]));
      }
      const priors=buildHistoricalPriors({players:snapshot.players,anchors,history,eventDate:group.min_time,eventId:group.event_id});
      const ordered=[...players].sort((a,b)=>a.cloud_rank-b.cloud_rank || a.id.localeCompare(b.id));
      const sample=ordered.length<=playersPerGroup ? ordered : Array.from({length:playersPerGroup},(_,i)=>ordered[Math.round(i*(ordered.length-1)/(playersPerGroup-1))]);
      const reproduced=computeCurrentRanking(players,rows,snapshot.matchData.totalRounds,rule);
      for(const p of sample) for(const winModel of ['equal-strength','indexed-performance']) {
        const prediction=predictPlayerRank({snapshot,groupId:group.group_id,participantId:p.id,simulations,
          rankingRuleId:rule,includeDistribution:true,winModel,priors,seed:`backtest-v2:${group.group_id}:${p.id}`});
        const outcomes=prediction.probabilities;
        const actual=outcomes.find(r=>r.rank===p.cloud_rank)?.probability||0;
        const brier=outcomes.reduce((sum,r)=>sum+(r.probability-(r.rank===p.cloud_rank?1:0))**2,0)+(actual===0?1:0);
        results.push({group_id:group.group_id,date:group.min_time,win_model:winModel,participant_id:p.id,actual_rank:p.cloud_rank,top_rank:outcomes[0].rank,
          top1:outcomes[0].rank===p.cloud_rank,top5:outcomes.slice(0,5).some(r=>r.rank===p.cloud_rank),
          actual_probability:actual,brier,final_rule_agrees:reproduced.find(r=>r.id===p.id).rank===p.cloud_rank,
          ...evaluateForecast(prediction,p.cloud_rank),model:prediction.model});
      }
    }
    const mean=key=>results.length ? results.reduce((sum,r)=>sum+Number(r[key]),0)/results.length : null;
    const dates=[...new Set(results.map(r=>String(r.date).slice(0,10)))].sort();
    const cutoff=dates[Math.max(0,Math.ceil(dates.length*.7)-1)];
    const comparison=[];
    for(const model of ['equal-strength','indexed-performance'])for(const cohort of ['exploratory','chronological-holdout']) {
      const subset=results.filter(row=>row.win_model===model && (cohort==='exploratory'?String(row.date).slice(0,10)<=cutoff:String(row.date).slice(0,10)>cutoff));
      const avg=key=>subset.length?subset.reduce((n,row)=>n+Number(row[key]),0)/subset.length:null;
      comparison.push({model,cohort,samples:subset.length,brier_min:avg('brier_min'),brier_max:avg('brier_max'),interval_top5_coverage:avg('leading_interval_covers_actual'),
        reliability:Array.from({length:10},(_,bin)=>{
          const bucket=subset.filter(r=>Math.min(9,Math.floor((r.probability_min+r.probability_max)*5))===bin);
          return {bin,samples:bucket.length,observed:bucket.length?bucket.reduce((sum,r)=>sum+r.top_n_actual,0)/bucket.length:null};
        })});
    }
    return {created_at:new Date().toISOString(),versions,method:'Known final pairings; all final results and standings removed from model input; stratified by final rank for evaluation only',
      limitations:'Convenience sample of complete cached groups. Chronological holdout is separated by event date; priors use only previous 180 days and exclude this event. No calibration fitted; legacy exact-rank Brier is exploratory and tie-sensitive. Compare tie-aware top-N Brier bounds instead.',
      calibrated:false,chronological_cutoff:cutoff||null,comparison,
      ranking_rule:rule||'unverified-default',samples:results.length,groups:new Set(results.map(r=>r.group_id)).size,
      metrics:{top1:mean('top1'),top5:mean('top5'),brier:mean('brier'),final_rule_agreement:mean('final_rule_agrees')},results,skipped};
  } finally {await close(db);}
}
if(require.main===module) {
  const [db,output]=process.argv.slice(2);
  if(!db || !output) {console.error('Usage: node scripts/backtest.js DB NEW_REPORT.json');process.exitCode=1;}
  else backtest(db).then(report=>{
    fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
    console.log(JSON.stringify({samples:report.samples,groups:report.groups,metrics:report.metrics,skipped:report.skipped.length,output},null,2));
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={holdOutFinalRound,backtest,evaluateForecast};
