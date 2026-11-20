'use strict';
const {partitionPlayerRows,selectIdentity,recordKey}=require('./player-identity');
const {rowBase}=require('./strength-baseline');

function buildHistoricalPriors({players,anchors,history,notices=new Map(),eventDate,eventId}) {
  const end=Date.parse(String(eventDate || '').slice(0,10));
  if(!Number.isFinite(end))return {};
  const result={};
  for(const player of players) {
    const raw=anchors.find(row=>String(row.participant_id)===String(player.id) && row.participant_name===player.name);
    if(!raw)continue;
    const anchor={...raw,win:player.win,lose:player.lose,draw:player.draw};
    const candidates=history.filter(row=>row.participant_name===player.name && String(row.event_id)!==String(eventId)
      && Date.parse(String(row.min_time).slice(0,10))<end && end-Date.parse(String(row.min_time).slice(0,10))<=180*86400000);
    const selected=selectIdentity(partitionPlayerRows([...candidates,anchor],notices),recordKey(anchor));
    const rows=(selected?.rows || []).filter(row=>String(row.event_id)!==String(eventId)).map(row=>({row,base:rowBase(row)})).filter(p=>p.base);
    const events=new Set(rows.map(p=>String(p.row.event_id))).size;
    const rounds=rows.reduce((n,p)=>n+Number(p.row.win||0)+Number(p.row.lose||0)+Number(p.row.draw||0),0);
    if(events<2 || rounds<8)continue;
    const weighted=rows.map(p=>({rating:p.base.base,weight:Math.min(12,Number(p.row.win||0)+Number(p.row.lose||0)+Number(p.row.draw||0))}));
    result[String(player.id)]={rating:weighted.reduce((sum,p)=>sum+p.rating*p.weight,0)/weighted.reduce((sum,p)=>sum+p.weight,0),
      events,rounds,window_days:180,source:'identity-anchored-index',cutoff:String(eventDate).slice(0,10)};
  }
  return result;
}

function gameWinProbability(a,b,priors={},model='equal-strength',scale=0.65) {
  if(model!=='indexed-performance' || !priors[a] || !priors[b])return 0.5;
  return Math.max(0.2,Math.min(0.8,1/(1+Math.exp(-Math.max(-4,Math.min(4,priors[a].rating-priors[b].rating))*scale))));
}

function samplingInterval(count,total) {
  if(!total)return {low:0,high:1};
  const p=count/total,z=1.959963984540054,z2=z*z,den=1+z2/total;
  const center=(p+z2/(2*total))/den,half=z*Math.sqrt(p*(1-p)/total+z2/(4*total*total))/den;
  return {low:count===0?0:Math.max(0,center-half),high:count===total?1:Math.min(1,center+half)};
}
module.exports={buildHistoricalPriors,gameWinProbability,samplingInterval};
