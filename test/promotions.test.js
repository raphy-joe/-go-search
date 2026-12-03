'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePromotionSequence, promotionQuota, targetLabelBySteps, provincialLevelLadder, extractPromotionRule, decidePromotion } = require('./helpers/promotion-module');

test('promotion paths are unique and strictly increasing across kyu and dan ranks', () => {
  const path = normalizePromotionSequence([
    { date: '2024-01-01', event_id: '1', promotedTo: '10级' },
    { date: '2024-02-01', event_id: '2', promotedTo: '5级' },
    { date: '2024-03-01', event_id: '3', promotedTo: '5级' },
    { date: '2024-04-01', event_id: '4', promotedTo: '2级' },
    { date: '2024-05-01', event_id: '5', promotedTo: '1段' },
    { date: '2024-06-01', event_id: '6', promotedTo: '3级' },
    { date: '2024-07-01', event_id: '7', promotedTo: '1段' },
    { date: '2024-08-01', event_id: '8', promotedTo: '2段' },
  ]);

  assert.deepEqual(Array.from(path,item => item.promotedTo), ['10级', '5级', '2级', '1段', '2段']);
});

test('sparse event groups never substitute for a provincial level ladder',()=>{
  const context={province:'四川省',date:'2026-11-20',eventGroups:[{group_name:'10级组'},{group_name:'1级组'}]};
  assert.equal(targetLabelBySteps({kind:'level',current:10},1,context),'5级');
  assert.equal(targetLabelBySteps({kind:'level',current:10},2,context),'2级');
  assert.equal(targetLabelBySteps({kind:'level',current:10},1,{...context,province:'未知省'}),null);
  assert.equal(provincialLevelLadder({province:'河北省',date:'2016-01-01'}),null);
  assert.equal(targetLabelBySteps({kind:'level',current:7},1,{province:'河北省',date:'2026-11-20'}),'6级');
});

test('promotion quota rounds a fractional Sichuan quota upward', () => {
  assert.equal(promotionQuota(30, 7, 'ceil'), 3);
  assert.equal(promotionQuota(47, 15, 'ceil'), 8);
});

test('explicit prohibitions cannot qualify by rank and conflicts fail closed',()=>{
  const level={kind:'dan',current:3},row={group_name:'3段组',win:7};
  for (const notice of ['3段组前3名不升4段','3段组前3名升4段；本赛事不设升段名额']) {
    const rule=extractPromotionRule(notice,row.group_name,level);
    assert.equal(rule.prohibited,true);
    assert.equal(decidePromotion({row,level,rule,stats:{completed:true,rank:1,groupSize:30,totalRounds:7}}).promoted,false);
  }
});

test('perfect-score awards require a verified finished schedule, not one win or a short scorecard',()=>{
  const level={kind:'dan',current:3},row={group_name:'3段组',win:1};
  const rule=extractPromotionRule('3段组全胜升4段',row.group_name,level);
  const stats={rank:1,groupSize:30,totalRounds:7};
  assert.equal(decidePromotion({row,level,rule,stats}).promoted,false);
  assert.equal(decidePromotion({row,level,rule,stats:{...stats,completed:true}}).promoted,false);
  assert.equal(decidePromotion({row:{...row,win:7},level,rule,stats:{...stats,completed:true}}).promoted,true);
});
