'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseGroupL,rowBase}=require('../strength-baseline');
test('mixed dan groups do not silently become the lower single-rank prior',()=>{
  for(const group of ['3段-4段组','3-4段组','3段4段组','5级-2段组','A组3段-4段']) {
    assert.equal(parseGroupL(group),null);
    assert.equal(rowBase({group_name:group,title:'全国围棋比赛',win:4,lose:3}),null);
  }
  assert.equal(parseGroupL('3段组'),28);
});
