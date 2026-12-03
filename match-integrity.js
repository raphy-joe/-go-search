'use strict';

const BYE='__live_bye__';
const { matchResultForSide } = require('./match-results');
const absent=id=>!id || id==='0' || id===BYE;
const forfeit=value=>['4','6'].includes(String(value));
function incomplete(reason) {
  return Object.assign(new Error(`INCOMPLETE_MATCH_COVERAGE: ${reason}`),{code:'INCOMPLETE_PREDICTION_DATA',status:422});
}

function validateRoundProvenance(rows) {
  const sheets = new Map(), ids = new Set(), signatures = new Map();
  for (const row of rows) {
    if (row.source_round && Number(row.source_round) !== row.bout) throw incomplete('source round mismatch');
    if (row.source_match_id) {
      if (ids.has(row.source_match_id)) throw incomplete('repeated upstream board');
      ids.add(row.source_match_id);
    }
    if (!sheets.has(row.bout)) sheets.set(row.bout, []);
    sheets.get(row.bout).push(row);
  }
  for (const sheet of sheets.values()) {
    const proven = sheet.every(row => row.source_match_id || row.source_round);
    const signature = JSON.stringify(sheet.map(r => JSON.stringify([r.p1_id,r.p2_id,r.p1_result,r.p2_result,r.p1_score,r.p2_score])).sort());
    if (signatures.has(signature) && !(signatures.get(signature) && proven)) throw incomplete('repeated round without provenance');
    signatures.set(signature, proven);
  }
}

function validateMatchHistory(rows, roster, rounds, { published = false, checkResults = false } = {}) {
  if (!published) validateRoundProvenance(rows);
  if (!Array.isArray(roster) || !roster.length) throw incomplete('missing roster');
  const players=new Map(roster.map(p=>[String(p.id ?? p.participant_id),p]));
  if(players.size!==roster.length) throw incomplete('duplicate roster identity');
  const history=new Map(),bouts=new Set(),results=new Map();
  for(const row of rows) {
    if(!Number.isInteger(row.bout) || row.bout<1 || row.bout>30) throw incomplete('invalid round');
    bouts.add(row.bout);
    for(const side of ['p1','p2']) {
      const id=String(row[`${side}_id`] || '');
      if(absent(id)) continue;
      if(!players.has(id)) throw incomplete('unknown player');
      if(!history.has(id)) history.set(id,new Map());
      if(history.get(id).has(row.bout)) throw incomplete('duplicate player in round');
      history.get(id).set(row.bout,String(row[`${side}_result`] ?? ''));
      const result = !forfeit(row[`${side}_result`]) && matchResultForSide(row, side);
      if (!results.has(id)) results.set(id, {win:0,lose:0,draw:0});
      if (result) results.get(id)[result]++;
    }
  }
  for(let bout=1;bout<=rounds;bout++) if(!bouts.has(bout)) throw incomplete('missing round');
  for(const [id,player] of players) {
    const recorded=Number(player.win || 0)+Number(player.lose || 0)+Number(player.draw || 0);
    const games=history.get(id);
    if(!games?.size) {if(recorded>0)throw incomplete('missing competing player');continue;}
    const tally = results.get(id);
    const settled = tally.win + tally.lose + tally.draw;
    if(recorded>settled) throw incomplete('missing recorded games');
    if (checkResults && recorded === settled && ['win','lose','draw'].some(key => tally[key] !== Number(player[key] || 0))) {
      throw incomplete('outcome totals disagree with roster');
    }
    const last=Math.max(...games.keys());
    let previous='';
    for(let bout=1;bout<=last;bout++) {
      if(games.has(bout)) previous=games.get(bout);
      else if(!forfeit(previous)) throw incomplete('unexplained interior appearance gap');
    }
  }
  return {players:players.size,rounds:bouts.size,boards:rows.length};
}

module.exports={validateMatchHistory,validateRoundProvenance};
