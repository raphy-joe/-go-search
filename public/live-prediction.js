'use strict';

const liveProvinceSelect = document.getElementById('liveProvince');
const loadLiveEventsBtn = document.getElementById('loadLiveEventsBtn');
const liveEventsSection = document.getElementById('liveEventsSection');
const liveEventCount = document.getElementById('liveEventCount');
const liveEventsList = document.getElementById('liveEventsList');
const liveGroupSection = document.getElementById('liveGroupSection');
const selectedEventTitle = document.getElementById('selectedEventTitle');
const selectedEventMeta = document.getElementById('selectedEventMeta');
const selectedEventLink = document.getElementById('selectedEventLink');
const liveGroupSelect = document.getElementById('liveGroupSelect');
const refreshLiveGroupBtn = document.getElementById('refreshLiveGroupBtn');
const livePlayersPanel = document.getElementById('livePlayersPanel');
const livePredictionSection = document.getElementById('livePredictionSection');
const livePredictionPanel = document.getElementById('livePredictionPanel');
const backToLiveList = document.getElementById('backToLiveList');
const liveToolbar = document.querySelector('.live-toolbar');

let selectedEvent = null;
let selectedGroup = null;
let groupRequestSeq = 0;
let predictionRequestSeq = 0;
let predictionOnlyPage = false;
let selectedTotalRounds = 0;
let hasManualTotalRounds = false;
let selectedNextResult = normalizeNextResult(new URLSearchParams(window.location.search).get('next_result'));
let eventsRequestSeq = 0;
let eventsController = null;
let groupController = null;
let predictionController = null;
let eventController = null;
let selectedRankingRule = new URLSearchParams(window.location.search).get('ranking_rule') || '';
if (!['','cloud-total-score','score-opponent-score'].includes(selectedRankingRule)) selectedRankingRule='';
let predictionSeed = new URLSearchParams(window.location.search).get('seed') || '';
let currentPredictionId = '';
let selectedTopN = 7;
let playerQuery = new URLSearchParams(window.location.search).get('player_q') || '';
let activeGroupId='';
let configuredEventRounds=0;
let scenarioBout=Number(new URLSearchParams(window.location.search).get('next_bout'))||0;
let scenarioOpponent=new URLSearchParams(window.location.search).get('next_opponent_id')||'';
if(selectedNextResult && (!scenarioBout || !scenarioOpponent))selectedNextResult='';
let selectedWinModel=new URLSearchParams(window.location.search).get('win_model')==='indexed-performance'?'indexed-performance':'equal-strength';
let selectedPairingSystem=new URLSearchParams(window.location.search).get('pairing_system')||'swiss';
if(!['swiss','round-robin','published-only'].includes(selectedPairingSystem))selectedPairingSystem='swiss';
let lastSnapshotAt=0;
let refreshInProgress=false;
let finalResults=false;
let nextAutoRefresh=Date.now()+45000;

function roundStorageKey(eventId,groupId='') { return eventId?`goSearch.liveTotalRounds.${eventId}${groupId?`.group.${groupId}`:''}`:''; }
function restoreGroupRounds(groupId) {
  let stored=0;
  try {stored=normalizeTotalRounds(window.localStorage.getItem(roundStorageKey(selectedEvent?.event_id,groupId)));}catch(_){}
  const url=new URLSearchParams(window.location.search);
  const linked=url.get('group_id')===String(groupId)?normalizeTotalRounds(url.get('total_rounds')):0;
  selectedTotalRounds=Math.max(configuredEventRounds,stored || readStoredEventTotalRounds(selectedEvent?.event_id) || linked);
  hasManualTotalRounds=selectedTotalRounds>0;
}
function freshnessLabel() {
  const age=lastSnapshotAt?Math.max(0,Math.floor((Date.now()-lastSnapshotAt)/1000)):0;
  return `<span data-live-freshness class="live-freshness${age>90?' is-stale':''}" role="status">${age>90?'数据待刷新':'数据已同步'} · ${age} 秒前</span>`;
}
function rememberSnapshot(data) {
  lastSnapshotAt=Number(data.snapshot_at)||Date.now();finalResults=Boolean(data.results_final);
  nextAutoRefresh=Date.now()+45000;
}

function scoreText(value) { return window.PageView?.score(value) ?? (value ?? '--'); }

function renderRuleEditor() {
  return `<label class="rule-editor">排名口径<select id="liveRankingRule">
    <option value="">未核实：暂按总得分</option><option value="cloud-total-score">假设：总得分、大分</option>
    <option value="score-opponent-score">假设：大分、对手分</option></select></label>
    <label class="rule-editor">胜率模型<select id="liveWinModel"><option value="equal-strength">等棋力 50/50</option><option value="indexed-performance">历史表现（实验）</option></select></label>
    <label class="rule-editor">编排赛制<select id="livePairingSystem"><option value="swiss">积分编排</option><option value="round-robin">循环赛</option><option value="published-only">仅使用已公布对阵</option></select></label>`;
}
function bindRuleEditor() {
  const select=document.getElementById('liveRankingRule');
  if(!select) return;
  select.value=selectedRankingRule;
  select.addEventListener('change',()=>{
    selectedRankingRule=select.value;
    window.PageView?.update({ranking_rule:selectedRankingRule});
    loadGroup(liveGroupSelect.value,{predictionOnly:predictionOnlyPage,autoPredictId:predictionOnlyPage?currentPredictionId:''});
  });
  for(const [id,value,change] of [['liveWinModel',selectedWinModel,v=>selectedWinModel=v],['livePairingSystem',selectedPairingSystem,v=>selectedPairingSystem=v]]) {
    const editor=document.getElementById(id);if(!editor)continue;editor.value=value;
    editor.addEventListener('change',()=>{change(editor.value);window.PageView?.update({win_model:selectedWinModel,pairing_system:selectedPairingSystem});
      loadGroup(liveGroupSelect.value,{predictionOnly:predictionOnlyPage,autoPredictId:predictionOnlyPage?currentPredictionId:''});});
  }
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function pct(value) {
  const number = Math.max(0, Math.min(1, Number(value) || 0));
  if (number > 0 && number < 0.001) return '<0.1%';
  if (number < 1 && number > 0.999) return '>99.9%';
  return `${Math.round(number * 1000) / 10}%`;
}

function formatSnapshotTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function normalizeTotalRounds(value) {
  const parsed = parseInt(value, 10);
  return parsed > 0 ? Math.min(parsed, 30) : 0;
}

function totalRoundsSourceLabel(source) {
  if (source === 'published-results') return '正式成绩';
  if (source === 'event-config') return '赛事确认';
  if (source === 'cloud') return '接口设置，需确认';
  if (source === 'inferred') return '推测，需确认';
  return '手动设置';
}

function eventTotalRoundsStorageKey(eventId) {
  return eventId ? `goSearch.liveTotalRounds.${eventId}` : '';
}

function readStoredEventTotalRounds(eventId) {
  const key = eventTotalRoundsStorageKey(eventId);
  if (!key) return 0;
  try {
    return normalizeTotalRounds(window.localStorage.getItem(key));
  } catch (_) {
    return 0;
  }
}

function persistEventTotalRounds(value) {
  const all=document.getElementById('liveRoundScope')?.checked;
  const key = roundStorageKey(selectedEvent?.event_id,all?'':activeGroupId);
  if (!key) return;
  try {
    window.localStorage.setItem(key, String(value));
    if(all) {
      const prefix=`${eventTotalRoundsStorageKey(selectedEvent?.event_id)}.group.`;
      for(const storedKey of Object.keys(window.localStorage))if(storedKey.startsWith(prefix))window.localStorage.removeItem(storedKey);
    }
  } catch (_) {
    // The URL still carries the setting when browser storage is unavailable.
  }
}

function syncTotalRoundsInCurrentUrl(value) {
  const params = new URLSearchParams(window.location.search);
  if (!params.get('event_id')) return;
  params.set('total_rounds', String(value));
  window.history.replaceState(null, '', `${window.location.pathname}?${params}${window.location.hash}`);
}

function initializeEventTotalRounds(event) {
  const linkedRounds = normalizeTotalRounds(event?.total_rounds);
  const storedRounds = readStoredEventTotalRounds(event?.event_id);
  selectedTotalRounds = Math.max(linkedRounds, storedRounds);
  hasManualTotalRounds = selectedTotalRounds > 0;
  if (selectedEvent && selectedTotalRounds) selectedEvent.total_rounds = selectedTotalRounds;
}

function applyConfiguredEventTotalRounds(value) {
  const configuredRounds = normalizeTotalRounds(value);
  configuredEventRounds=configuredRounds;
  if (!configuredRounds || configuredRounds <= selectedTotalRounds) return;
  selectedTotalRounds = configuredRounds;
  hasManualTotalRounds = true;
  if (selectedEvent) selectedEvent.total_rounds = selectedTotalRounds;
  syncTotalRoundsInCurrentUrl(selectedTotalRounds);
}

function showMessage(target, message) {
  target.innerHTML = `<div class="state-msg">${esc(message)}</div>`;
}

async function loadLiveEvents() {
  const province = liveProvinceSelect.value;
  if (!province) {
    liveProvinceSelect.setCustomValidity('请选择省份');
    liveProvinceSelect.reportValidity();
    liveProvinceSelect.focus();
    return;
  }
  liveProvinceSelect.setCustomValidity('');
  window.PageView?.update({province});
  window.history.replaceState({...window.history.state,liveSearched:true},'',window.location.href);
  const seq = ++eventsRequestSeq;
  eventsController?.abort();
  const controller = new AbortController();
  eventsController = controller;
  groupController?.abort();
  predictionController?.abort();
  groupRequestSeq++;
  predictionRequestSeq++;
  selectedEvent = null;
  selectedGroup = null;
  liveGroupSection.style.display = 'none';
  livePredictionSection.style.display = 'none';
  liveEventsSection.style.display = 'block';
  liveEventCount.textContent = '...';
  showMessage(liveEventsList, '正在同步查询正在进行的比赛');
  loadLiveEventsBtn.disabled = true;

  try {
    const params = new URLSearchParams({ province });
    const data = await requestJson(`/api/live-events?${params}`, { cache:'no-store', signal:controller.signal });
    if (seq !== eventsRequestSeq || controller.signal.aborted) return;
    renderLiveEvents(data.events || [], data.warning || '');
  } catch (err) {
    if (seq !== eventsRequestSeq || err.name === 'AbortError') return;
    liveEventCount.textContent = '--';
    showMessage(liveEventsList, `查询失败：${err.message}`);
  } finally {
    if (seq === eventsRequestSeq) loadLiveEventsBtn.disabled = false;
  }
}

function renderLiveEvents(events, warning = '') {
  liveEventCount.textContent = String(events.length);
  if (!events.length) {
    liveEventsList.innerHTML=warning
      ? `<div class="state-msg" role="status">暂未找到赛事，当前目录核验不完整，不能确认本省没有正在进行的比赛。</div><div class="state-msg">${esc(warning)}</div>`
      : '<div class="state-msg">当前省份暂未发现可预测比赛</div>';
    return;
  }

  liveEventsList.innerHTML = (warning ? `<div class="state-msg" role="status">${esc(warning)}</div>` : '') + events.map(event => `
    <button type="button" class="live-event-item" data-event-id="${esc(event.event_id)}">
      <span class="live-event-main">
        <b><span class="live-status live-status-${esc(event.status || 'unknown')}">${esc(event.status_label || '可查询')}</span>${esc(event.title)}</b>
        <span>${esc(event.date || '')} · ${esc(event.province || '')} ${esc(event.city || '')} · ${esc(event.organizer || '')}</span>
      </span>
      <span class="live-event-side">${event.live_group_count || 0}/${event.group_count || 0} 组进行中</span>
    </button>
  `).join('');

  liveEventsList.querySelectorAll('.live-event-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const event = events.find(e => String(e.event_id) === btn.dataset.eventId);
      if (event) window.open(buildEventDetailUrl(event), '_blank', 'noopener');
    });
  });
}

function buildEventDetailUrl(event) {
  const params = new URLSearchParams({
    event_id: event.event_id,
    title: event.title || '',
    date: event.date || '',
    province: event.province || '',
    city: event.city || '',
    organizer: event.organizer || '',
    detail_url: event.detail_url || '',
  });
  const totalRounds = normalizeTotalRounds(event.total_rounds);
  if (totalRounds) params.set('total_rounds', String(totalRounds));
  return `live-prediction.html?${params}`;
}

async function selectEvent(event, options = {}) {
  eventController?.abort();
  const controller = new AbortController();
  eventController = controller;
  selectedEvent = event;
  initializeEventTotalRounds(event);
  selectedGroup = null;
  livePredictionSection.style.display = 'none';
  liveGroupSection.style.display = 'block';
  selectedEventTitle.textContent = event.title || '';
  selectedEventTitle.title=event.title || '';
  selectedEventMeta.textContent = `${event.date || ''} · ${event.province || ''} ${event.city || ''}`;
  selectedEventLink.href = `https://m.yunbisai.com/event/${encodeURIComponent(event.event_id)}`;
  liveGroupSelect.innerHTML = '<option>正在同步组别...</option>';
  showMessage(livePlayersPanel, '请选择组别后查看选手');

  try {
    const params = new URLSearchParams({ event_id: event.event_id });
    const data = await requestJson(`/api/live-event?${params}`, { cache:'no-store', signal:controller.signal });
    if (controller.signal.aborted) return;
    applyConfiguredEventTotalRounds(data.total_rounds);
    renderGroups(data.groups || [], options);
  } catch (err) {
    if (err.name === 'AbortError') return;
    liveGroupSelect.innerHTML = '<option>组别加载失败</option>';
    showMessage(livePlayersPanel, `组别加载失败：${err.message}`);
  }
}

function renderGroups(groups, options = {}) {
  if (!groups.length) {
    liveGroupSelect.innerHTML = '<option>暂无组别</option>';
    showMessage(livePlayersPanel, '这个比赛暂未读到组别');
    return;
  }

  const ordered = [...groups].sort((a, b) => Number(b.live) - Number(a.live) || String(a.group_name).localeCompare(String(b.group_name), 'zh-CN'));
  liveGroupSelect.innerHTML = ordered.map(g => `
    <option value="${esc(g.group_id)}">${esc(g.group_name || g.group_id)} · ${g.pnumber || 0}人${g.live ? '' : ' · 非进行中'}</option>
  `).join('');
  if(options.groupId && !ordered.some(g=>String(g.group_id)===String(options.groupId))) {
    showMessage(livePlayersPanel,'链接中的组别已不存在，请重新选择组别');livePlayersPanel.style.display='block';
    window.PageView?.update({group_id:'',participant_id:'',player_name:'',next_result:'',next_bout:'',next_opponent_id:'',seed:''});
    return;
  }
  selectedGroup = ordered.find(g => String(g.group_id) === String(options.groupId)) || ordered[0];
  liveGroupSelect.value = selectedGroup.group_id;
  loadGroup(selectedGroup.group_id, {
    autoPredictId: options.participantId,
    predictionOnly: Boolean(options.participantId),
  });
}

async function loadGroup(groupId = liveGroupSelect.value, options = {}) {
  if (!groupId) return;
  if(activeGroupId!==String(groupId)) {
    if(activeGroupId) { selectedNextResult='';scenarioBout=0;scenarioOpponent='';predictionSeed=''; }
    activeGroupId=String(groupId);restoreGroupRounds(groupId);
  }
  predictionOnlyPage=Boolean(options.predictionOnly && options.autoPredictId);
  currentPredictionId=predictionOnlyPage?options.autoPredictId:'';
  document.body?.classList.toggle('prediction-view',predictionOnlyPage);
  if(predictionOnlyPage) {
    const copyRow=document.querySelector('.query-link-row');
    document.querySelector('.live-heading-actions')?.append?.(copyRow);
  }
  window.PageView?.update({group_id:groupId,total_rounds:selectedTotalRounds||'',...(!predictionOnlyPage?{participant_id:'',player_name:'',next_result:'',next_bout:'',next_opponent_id:'',seed:''}: {})});
  if(!predictionOnlyPage)document.title=`${selectedEvent?.title||'赛事'} · 组别名次`;
  const seq = ++groupRequestSeq;
  groupController?.abort();
  predictionController?.abort();
  predictionRequestSeq++;
  const controller = new AbortController();
  groupController = controller;
  livePredictionSection.style.display = 'none';
  selectedGroup = { group_id: groupId, group_name: liveGroupSelect.options[liveGroupSelect.selectedIndex]?.textContent || '' };
  livePlayersPanel.style.display = options.predictionOnly ? 'none' : 'block';
  if (!options.predictionOnly) showMessage(livePlayersPanel, '正在同步本组选手和对阵表');
  refreshLiveGroupBtn.disabled = true;

  try {
    const params = new URLSearchParams({ group_id: groupId });
    if(selectedRankingRule) params.set('ranking_rule',selectedRankingRule);
    if (selectedTotalRounds) params.set('total_rounds', String(selectedTotalRounds));
    const data = await requestJson(`/api/live-group?${params}`, { cache:'no-store', signal:controller.signal });
    if (seq !== groupRequestSeq) return;
    rememberSnapshot(data);
    renderGroupPlayers(data, options);
  } catch (err) {
    if (seq === groupRequestSeq && err.name !== 'AbortError') {
      livePlayersPanel.style.display = 'block';
      showMessage(livePlayersPanel, err.code === 'GROUP_DATA_UNPUBLISHED' ? err.message : `本组加载失败：${err.message}`);
    }
  } finally {
    if (seq === groupRequestSeq) refreshLiveGroupBtn.disabled = false;
  }
}

function getMinimumTotalRounds(data) {
  return Math.max(
    Number(data.completed_rounds) || 0,
    Number(data.known_pairing_rounds) || 0,
    data.total_rounds_source==='event-config'?Number(data.total_rounds)||0:configuredEventRounds,
    1,
  );
}

function applyTotalRoundsValue(rawValue, minimumRounds, manual = true) {
  const parsed = parseInt(rawValue, 10);
  selectedTotalRounds = Math.min(Math.max(parsed || minimumRounds, minimumRounds), 30);
  if (manual) {
    hasManualTotalRounds = true;
    if (selectedEvent) selectedEvent.total_rounds = selectedTotalRounds;
    persistEventTotalRounds(selectedTotalRounds);
    syncTotalRoundsInCurrentUrl(selectedTotalRounds);
  }
  return selectedTotalRounds;
}

function prepareTotalRounds(data) {
  const minimumRounds = getMinimumTotalRounds(data);
  if (hasManualTotalRounds) {
    applyTotalRoundsValue(selectedTotalRounds, minimumRounds, false);
  } else {
    applyTotalRoundsValue(data.total_rounds, minimumRounds, false);
  }
  return minimumRounds;
}

function renderTotalRoundsEditor(id, minimumRounds) {
  return `
    <label class="live-round-editor" for="${id}">
      <span>总轮次</span>
      <input id="${id}" class="live-round-input" type="number" inputmode="numeric" min="${minimumRounds}" max="30" step="1" value="${selectedTotalRounds}" aria-label="总轮次">
    </label><label class="round-scope"><input id="liveRoundScope" type="checkbox">应用到全部组</label>`;
}

function bindTotalRoundsEditor(id, minimumRounds) {
  const input = document.getElementById(id);
  if (!input) return null;
  const boundGroup=activeGroupId;
  const update = () => {
    if(boundGroup!==activeGroupId || !input.isConnected)return;
    input.value = String(applyTotalRoundsValue(input.value, minimumRounds));
  };
  input.addEventListener('change', update);
  document.getElementById('liveRoundScope')?.addEventListener('change',update);
  return input;
}

function readSelectedTotalRounds() {
  const input = document.getElementById('liveTotalRoundsInput')
    || document.getElementById('livePredictionTotalRoundsInput');
  if (input) {
    const minimumRounds = parseInt(input.min, 10) || 1;
    return applyTotalRoundsValue(input.value, minimumRounds,normalizeTotalRounds(input.value)!==selectedTotalRounds);
  }
  return selectedTotalRounds || 0;
}

function renderGroupPlayers(data, options = {}) {
  const players = data.players || [];
  if (!players.length) {
    livePlayersPanel.style.display = 'block';
    showMessage(livePlayersPanel, '本组暂未读到选手');
    return;
  }

  const minimumRounds = data.results_final ? getMinimumTotalRounds(data) : prepareTotalRounds(data);
  if (data.results_final) applyTotalRoundsValue(data.total_rounds, minimumRounds, false);
  const snapshotLabel = formatSnapshotTime(data.snapshot_at);
  if (options.predictionOnly && options.autoPredictId) {
    startPrediction(options.autoPredictId);
    return;
  }

  const rows = players.map(p => `
    <tr>
      <td>${p.display_rank || p.cloud_rank || p.rank || ''}</td>
      <td><button type="button" class="live-player-link" data-player-id="${esc(p.id)}" data-player-name="${esc(p.name)}">${esc(p.name)}</button><div class="opponent-org">${esc(p.org || '')}</div></td>
      <td>${scoreText(p.score)}</td>
      <td class="secondary-column">${scoreText(p.opponent_score)}</td>
      <td class="secondary-column">${scoreText(p.total_score)}</td>
      <td class="secondary-column">${p.win || 0}-${p.lose || 0}${p.draw ? `-${p.draw}` : ''}</td>
      <td class="mobile-only"><button type="button" class="icon-button" data-player-detail="${esc(p.id)}" aria-label="展开${esc(p.name)}的积分详情" title="积分详情" aria-expanded="false" aria-controls="player-detail-${esc(p.id)}"><img src="icons/chevron-down.svg" alt=""></button></td>
    </tr><tr id="player-detail-${esc(p.id)}" class="ranking-detail mobile-only" hidden><td colspan="4">小分 ${scoreText(p.opponent_score)} · 总得分 ${scoreText(p.total_score)} · ${p.win||0}胜${p.lose||0}负${p.draw||0}和<br>${esc(p.org||'')}</td></tr>
  `).join('');

  livePlayersPanel.innerHTML = `
    <div class="live-panel-heading">
      <div>
        <div class="live-panel-title">${data.results_final ? '正式名次' : '当前名次'}</div>${freshnessLabel()}
        <div class="live-round-summary">
          <div class="live-muted">已完成 ${data.completed_rounds || 0} 轮 · 已知对阵至第 ${data.known_pairing_rounds || 0} 轮${data.score_updates_applied ? ` · 积分已按第 ${data.score_updated_through_round || data.completed_rounds} 轮赛果更新` : ''}${snapshotLabel ? ` · 数据 ${snapshotLabel}` : ''}</div>
          ${data.results_final ? '' : renderTotalRoundsEditor('liveTotalRoundsInput', minimumRounds)}
        </div>
      </div>
    </div>
    ${data.data_warning ? `<div class="live-note" role="status">${esc(data.data_warning)}</div>` : ''}
    <div class="table-toolbar"><label>定位棋手<input id="livePlayerQuery" type="search" placeholder="姓名或单位" maxlength="64" value="${esc(playerQuery)}"></label>${data.results_final ? '' : renderRuleEditor()}<span id="livePlayerCount" role="status"></span></div>
    <div class="live-note">${data.results_final ? `比赛已结束，名次取自官方正式成绩${data.published_result?.published_at ? ` · 发布 ${esc(data.published_result.published_at)}` : ''}` : `排名规则未核实；当前计算采用${selectedRankingRule==='score-opponent-score'?'大分、对手分':'总得分、大分'}。总轮次来源：${totalRoundsSourceLabel(data.total_rounds_source)}。`}</div>
    <div class="ranking-scroll" tabindex="0" aria-label="选手排名表"><table class="live-table">
      <thead><tr><th scope="col">名次</th><th scope="col">选手</th><th scope="col">大分</th><th scope="col" class="secondary-column">小分</th><th scope="col" class="secondary-column">总得分</th><th scope="col" class="secondary-column">胜负</th><th class="mobile-only" scope="col">详情</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;

  bindRuleEditor();
  const applyPlayerQuery=()=>{
    playerQuery=document.getElementById('livePlayerQuery').value;
    let count=0;
    for(const button of livePlayersPanel.querySelectorAll('.live-player-link')) {
      const row=button.closest('tr');
      row.hidden=!row.textContent.toLocaleLowerCase().includes(playerQuery.trim().toLocaleLowerCase());
      if(!row.hidden) count++;
      const detail=document.getElementById(`player-detail-${button.dataset.playerId}`);
      detail.hidden=row.hidden || row.querySelector('[data-player-detail]').getAttribute('aria-expanded')!=='true';
    }
    document.getElementById('livePlayerCount').textContent=`${count} / ${players.length} 人`;
    window.PageView?.update({player_q:playerQuery});
  };
  document.getElementById('livePlayerQuery').addEventListener('input',applyPlayerQuery);
  document.getElementById('livePlayerQuery').addEventListener('keydown',event=>{
    if(event.key==='Enter') {
      event.preventDefault();
      livePlayersPanel.querySelector('tr:not([hidden]) .live-player-link')?.focus();
    }
  });
  livePlayersPanel.querySelectorAll('[data-player-detail]').forEach(button=>button.addEventListener('click',()=>{
    const open=button.getAttribute('aria-expanded')!=='true';
    button.setAttribute('aria-expanded',String(open));
    document.getElementById(button.getAttribute('aria-controls')).hidden=!open;
  }));
  applyPlayerQuery();
  window.PageView?.restoreScroll();

  bindTotalRoundsEditor('liveTotalRoundsInput', minimumRounds);
  livePlayersPanel.querySelectorAll('.live-player-link').forEach(btn => {
    btn.addEventListener('click', () => {
      readSelectedTotalRounds();
      window.open(buildPredictionUrl(btn.dataset.playerId, btn.dataset.playerName || ''), '_blank', 'noopener');
    });
  });
}

function buildPredictionUrl(participantId, playerName = '') {
  const params = new URLSearchParams({
    event_id: selectedEvent?.event_id || '',
    title: selectedEvent?.title || '',
    date: selectedEvent?.date || '',
    province: selectedEvent?.province || '',
    city: selectedEvent?.city || '',
    organizer: selectedEvent?.organizer || '',
    detail_url: selectedEvent?.detail_url || '',
    group_id: liveGroupSelect.value || selectedGroup?.group_id || '',
    participant_id: participantId,
    player_name: playerName,
    total_rounds: readSelectedTotalRounds(),
  });
  if(selectedRankingRule) params.set('ranking_rule',selectedRankingRule);
  params.set('win_model',selectedWinModel);params.set('pairing_system',selectedPairingSystem);
  return `live-prediction.html?${params}`;
}

function normalizeNextResult(value) {
  return ['win', 'loss'].includes(value) ? value : '';
}

function setPredictionBusy(isBusy, message = '') {
  livePredictionPanel.classList.toggle('is-updating', isBusy);
  livePredictionPanel.querySelectorAll('button, input').forEach(control => {
    control.disabled = isBusy;
  });
  const status = document.getElementById('liveScenarioStatus');
  if (status && message) status.textContent = message;
}

async function startPrediction(participantId, nextResult = selectedNextResult, options = {}) {
  currentPredictionId=participantId;
  const seq = ++predictionRequestSeq;
  predictionController?.abort();
  const controller = new AbortController();
  predictionController = controller;
  const previousNextResult = selectedNextResult;
  const normalizedResult = normalizeNextResult(nextResult);
  const minimumRounds = Number(document.getElementById('livePredictionTotalRoundsInput')?.min) || configuredEventRounds || 1;
  selectedNextResult = normalizedResult;
  livePredictionSection.style.display = 'block';
  const preservePanel = Boolean(options.preserve && livePredictionPanel.querySelector('.live-next-opponent'));
  if (preservePanel) {
    const label = normalizedResult === 'win' ? '本局胜' : normalizedResult === 'loss' ? '本局负' : '未设定赛果';
    setPredictionBusy(true, `正在按${label}重新计算...`);
  } else {
    showMessage(livePredictionPanel, '正在同步下一轮对阵并计算名次概率');
  }

  try {
    const params = new URLSearchParams({
      group_id: liveGroupSelect.value,
      participant_id: participantId,
      simulations: '3000',
    });
    const totalRounds = readSelectedTotalRounds();
    if (totalRounds) params.set('total_rounds', String(totalRounds));
    if (normalizedResult) params.set('next_result', normalizedResult);
    if(normalizedResult && scenarioBout)params.set('next_bout',scenarioBout);
    if(normalizedResult && scenarioOpponent)params.set('next_opponent_id',scenarioOpponent);
    params.set('win_model',selectedWinModel);params.set('pairing_system',selectedPairingSystem);
    if(selectedRankingRule) params.set('ranking_rule',selectedRankingRule);
    if(predictionSeed) params.set('seed',predictionSeed);
    const data = await requestJson(`/api/live-prediction?${params}`, { cache:'no-store', signal:controller.signal });
    if (seq !== predictionRequestSeq || controller.signal.aborted) return;
    rememberSnapshot(data);
    const focusId=document.activeElement?.id;
    const focusResult=document.activeElement?.dataset?.nextResult;
    renderPrediction(data);
    if(focusId)document.getElementById(focusId)?.focus({preventScroll:true});
    else if(focusResult!==undefined)livePredictionPanel.querySelector(`[data-next-result="${focusResult}"]`)?.focus({preventScroll:true});
  } catch (err) {
    if (seq !== predictionRequestSeq || err.name === 'AbortError') return;
    if (preservePanel && err.code !== 'INCOMPLETE_PREDICTION_DATA') {
      selectedNextResult = previousNextResult;
      setPredictionBusy(false, `更新失败：${err.message}`);
    } else {
      const failedGroup = liveGroupSelect.value;
      showMessage(livePredictionPanel, `预测失败：${err.message}`);
      const settings = document.createElement('details');
      settings.open = true;
      settings.innerHTML = `<summary>比赛设置</summary><div class="prediction-rule-bar">${renderTotalRoundsEditor('livePredictionTotalRoundsInput', minimumRounds)}${renderRuleEditor()}</div>`;
      livePredictionPanel.appendChild(settings);
      bindRuleEditor();
      bindTotalRoundsEditor('livePredictionTotalRoundsInput', minimumRounds);
      const reset = document.createElement('button');
      reset.type = 'button'; reset.className = 'btn-secondary'; reset.textContent = '恢复默认预测设置';
      reset.addEventListener('click', () => {
        selectedWinModel='equal-strength';selectedPairingSystem='swiss';selectedRankingRule='';
        selectedNextResult='';scenarioBout=0;scenarioOpponent='';predictionSeed='';
        window.PageView?.update({win_model:'',pairing_system:'',ranking_rule:'',next_result:'',next_bout:'',next_opponent_id:'',seed:''});
        loadGroup(failedGroup,{predictionOnly:true,autoPredictId:participantId});
      });
      livePredictionPanel.appendChild(reset);
      const retry = document.createElement('button');
      retry.type = 'button'; retry.className = 'btn-secondary'; retry.textContent = '重试';
      retry.addEventListener('click', () => startPrediction(participantId, normalizedResult));
      livePredictionPanel.appendChild(retry);
    }
  } finally {
    if (seq === predictionRequestSeq) setPredictionBusy(false);
  }
}

function renderPrediction(data) {
  scenarioBout=data.next_opponent?.bout || 0;scenarioOpponent=data.next_opponent?.id || '';
  document.title=`${data.player?.name||'棋手'} · 名次概率预测`;
  window.PageView?.update({participant_id:data.player?.id,player_name:data.player?.name,next_result:data.next_result||'',next_bout:data.next_result?scenarioBout:'',next_opponent_id:data.next_result?scenarioOpponent:''});
  if (data.results_final) {
    selectedNextResult = '';
    applyTotalRoundsValue(data.total_rounds, getMinimumTotalRounds(data), false);
    const current = data.current || {};
    livePredictionPanel.innerHTML = `<div class="live-panel-heading"><div>
      <div class="live-panel-title">${esc(data.player?.name || '')} 的正式成绩</div>
      <div class="live-muted">第 ${current.display_rank || current.cloud_rank || current.rank || '-'} 名 · 大分 ${scoreText(current.score)} · ${current.win || 0}胜${current.lose || 0}负${current.draw ? `${current.draw}和` : ''}</div>
      <div class="live-muted">已完成 ${data.total_rounds} 轮${data.published_result?.published_at ? ` · 发布 ${esc(data.published_result.published_at)}` : ''}</div>
      </div><button id="refreshFinalResultBtn" type="button" class="btn-secondary">刷新</button></div>
      ${data.data_warning ? `<div class="live-note" role="status">${esc(data.data_warning)}</div>` : ''}`;
    document.getElementById('refreshFinalResultBtn')?.addEventListener('click', () => startPrediction(data.player.id, ''));
    return;
  }
  if(data.model?.seed) predictionSeed=data.model.seed;
  window.PageView?.update({ranking_rule:selectedRankingRule,seed:predictionSeed,next_result:data.next_result||''});
  const items = data.rank_intervals || data.probabilities || [];
  const rows = items.map(item => {
    const probability = Math.max(0, Math.min(1, Number(item.probability) || 0));
    const barWidth = probability > 0 ? Math.max(2, probability * 100) : 0;
    const rankLabel = item.rank_max > item.rank ? `第 ${item.rank}-${item.rank_max} 名` : `第 ${item.rank} 名`;
    return `
      <div class="live-probability-row" aria-label="${rankLabel}，概率 ${pct(probability)}，模拟 ${item.count}/${data.simulations} 次">
        <span class="live-probability-rank">${rankLabel}</span>
        <span class="live-probability-track" aria-hidden="true"><span class="live-probability-fill" style="width:${barWidth}%"></span></span>
        <span class="live-probability-value">${pct(probability)}</span>
      </div>`;
  }).join('');
  const current = data.current || {};
  const minimumRounds = getMinimumTotalRounds(data);
  applyTotalRoundsValue(data.total_rounds, minimumRounds, false);
  selectedNextResult = normalizeNextResult(data.next_result);
  const snapshotLabel = formatSnapshotTime(data.snapshot_at);
  const manualPairingRounds = (data.manual_pairing_rounds || []).map(Number);
  const nextPairingIsManual = Boolean(data.next_opponent) && manualPairingRounds.includes(Number(data.next_opponent.bout));
  const nextPairingSource = nextPairingIsManual ? '人工录入对阵' : '云比赛公布';
  const nextOpponent = data.next_opponent;
  const isBye = Boolean(nextOpponent?.is_bye);
  const nextRoundLabel = nextOpponent?.bout || data.next_bout;
  const opponentMeta = nextOpponent && !isBye ? [
    nextOpponent.org && nextOpponent.org !== '--' ? nextOpponent.org : '',
    nextOpponent.current_rank ? `当前第 ${nextOpponent.current_rank} 名` : '',
    `${nextOpponent.win || 0}胜${nextOpponent.lose || 0}负${nextOpponent.draw ? `${nextOpponent.draw}和` : ''}`,
    nextOpponent.score !== null && nextOpponent.score !== undefined ? `大分 ${nextOpponent.score}` : '',
  ].filter(Boolean).join(' · ') : '';
  const resultLabel = selectedNextResult === 'win' ? '本局胜' : selectedNextResult === 'loss' ? '本局负' : '未设定';
  const resultStatus = isBye
    ? '本轮轮空，已自动按胜局计入概率计算'
    : selectedNextResult
      ? `已固定 ${data.player?.name || '当前棋手'} ${resultLabel}，下方概率已更新`
      : '选择本局结果后，下方概率会自动更新';

  const resultOptions = [
    { value: '', label: '未设定' },
    { value: 'win', label: '本局胜' },
    { value: 'loss', label: '本局负' },
  ].map(option => `
    <button type="button" class="live-result-option ${selectedNextResult === option.value ? 'is-active' : ''} ${option.value ? `is-${option.value}` : ''}" data-next-result="${option.value}" aria-pressed="${selectedNextResult === option.value}">${option.label}</button>`).join('');

  const nextOpponentHtml = nextOpponent ? `
    <section class="live-next-opponent">
      <div class="live-next-label">下一轮对手 · ${nextPairingSource}</div>
      <div class="live-next-main">
        <span class="live-next-round">第 ${nextOpponent.bout} 轮</span>
        <strong>${esc(nextOpponent.name || '未知棋手')}</strong>
        ${nextOpponent.seat ? `<span class="live-next-seat">第 ${nextOpponent.seat} 台</span>` : ''}
      </div>
      ${opponentMeta ? `<div class="live-next-meta">${esc(opponentMeta)}</div>` : ''}
      ${isBye ? `
        <div id="liveScenarioStatus" class="live-scenario-status" aria-live="polite">${esc(resultStatus)}</div>
      ` : `
        <div class="live-result-scenario">
          <div class="live-result-copy">
            <span class="live-result-label">设定本局结果</span>
            <span class="live-muted">以 ${esc(data.player?.name || '当前棋手')} 为视角</span>
          </div>
          <div class="live-result-segment" role="group" aria-label="设定下一轮胜负结果">${resultOptions}</div>
          <div id="liveScenarioStatus" class="live-scenario-status" aria-live="polite">${esc(resultStatus)}</div>
        </div>
      `}
    </section>` : `
    <section class="live-next-opponent">
      <div class="live-next-label">下一轮对手</div>
      <div class="live-next-empty">${nextRoundLabel ? `云比赛暂未公布第 ${nextRoundLabel} 轮对阵` : '比赛已完成或暂无后续轮次'}${nextRoundLabel ? '，该轮将按瑞士制模拟配对。' : ''}</div>
    </section>`;

  const probabilityTitle = selectedNextResult ? `${resultLabel}后的最终名次模拟概率` : '最终名次模拟概率';
  livePredictionPanel.innerHTML = `
    <div class="prediction-overview">
    <div class="live-panel-heading live-prediction-heading">
      <div>
        <div class="live-panel-title">${esc(data.player?.name || '')} 的名次预测</div>
        <div class="live-muted">当前第 ${current.display_rank || current.cloud_rank || current.rank || '-'} 名 · 大分 ${scoreText(current.score)} · 小分 ${scoreText(current.opponent_score)} · 总得分 ${scoreText(current.total_score)}${data.score_updates_applied ? ` · 已按第 ${data.score_updated_through_round || data.completed_rounds} 轮赛果更新` : ''}${snapshotLabel ? ` · 数据 ${snapshotLabel}` : ''}</div>${freshnessLabel()}
      </div>
      <div class="live-round-actions">
        ${renderTotalRoundsEditor('livePredictionTotalRoundsInput', minimumRounds)}
        <button id="recalculatePredictionBtn" type="button" class="icon-button" aria-label="重新计算" title="重新计算"><img src="icons/refresh-cw.svg" alt=""></button>
      </div>
    </div>
    ${nextOpponentHtml}
    </div>
    ${data.scenario_reset?'<div class="live-note" role="status">对阵已变化，已清除旧的胜负设定。</div>':''}
    ${data.data_warning ? `<div class="live-note" role="status">${esc(data.data_warning)}</div>` : ''}
    <div class="live-probability-heading">
      <div class="live-panel-title">${probabilityTitle}</div>
      <div class="live-muted">${data.simulations} 次模拟</div>
    </div>
    ${data.top_n?.length ? `<div class="prediction-rule-bar prediction-target"><label class="live-round-editor" for="liveTopN"><span>前</span><input id="liveTopN" class="live-round-input" type="number" inputmode="numeric" min="1" max="${data.top_n.length}" step="1" value="${Math.min(selectedTopN,data.top_n.length)}" aria-label="目标前N名"><span>名</span></label><strong id="liveTopNProbability" role="status" aria-live="polite"></strong></div>` : ''}
    <div class="live-probability-list">${rows}</div>
    <details class="prediction-settings"><summary>比赛设置 · ${data.completed_rounds}/${data.total_rounds} 轮 · ${totalRoundsSourceLabel(data.total_rounds_source)} · ${selectedWinModel==='indexed-performance'?'历史表现（未校准）':'等棋力模拟'}</summary><div class="prediction-rule-bar">${renderRuleEditor()}<span class="live-muted">排名规则未核实</span></div></details>
    ${data.freshness ? `<div class="live-muted">读取时间 ${esc(formatSnapshotTime(data.freshness.fetched_at))} · 已完成轮次复核 ${esc(formatSnapshotTime(data.freshness.history_checked_at))}${data.freshness.results_changed_at ? ` · 本地检测到赛果变化 ${esc(formatSnapshotTime(data.freshness.results_changed_at))}` : ''} · 上游未提供赛果更新时间</div>` : ''}
    <details class="model-details"><summary>计算假设与误差</summary><div class="live-note">${esc(data.assumptions?.note||'排名细则未核实，结果为假设情景。')}已公布对阵按真实配对模拟；未公布轮次仅在概率计算中按简化瑞士制配对。${selectedWinModel==='indexed-performance'?`历史表现模型未校准，${data.model?.prior_players||0} 位棋手有180天历史样本，未知对手仍按50/50。`:'单盘按等棋力50/50估计。'}蒙特卡洛抽样区间不代表模型准确率，排名规则和未来编排仍有不确定性。<span id="liveSamplingError"></span></div></details>
    ${data.model?.version?`<details class="model-details"><summary>计算版本</summary><div>${esc(data.model.version)}</div><div>数据标识 ${esc(data.model.snapshot_fingerprint)}</div><div>随机种子 ${esc(data.model.seed)}</div></details>`:''}`;
  bindRuleEditor();
  const topNInput = document.getElementById('liveTopN');
  const updateTopN = () => {
    const n = Math.max(1, Math.min(data.top_n.length, Number(topNInput.value) || 1));
    topNInput.value = String(Math.trunc(n));
    selectedTopN = Math.trunc(n);
    const bounds = data.top_n[Math.trunc(n) - 1];
    document.getElementById('liveTopNProbability').textContent = bounds.probability_min === bounds.probability_max
      ? pct(bounds.probability_min) : `${pct(bounds.probability_min)} - ${pct(bounds.probability_max)}（同分名额待定）`;
    if(document.getElementById('liveSamplingError') && bounds.sampling_min!==undefined)document.getElementById('liveSamplingError').textContent=`当前前${selectedTopN}名的95%抽样区间：${pct(bounds.sampling_min)} - ${pct(bounds.sampling_max)}。`;
  };
  if (topNInput) { topNInput.addEventListener('change', updateTopN); updateTopN(); }

  const roundInput = bindTotalRoundsEditor('livePredictionTotalRoundsInput', minimumRounds);
  const recalculateBtn = document.getElementById('recalculatePredictionBtn');
  const recalculate = () => {
    if (roundInput) applyTotalRoundsValue(roundInput.value, minimumRounds);
    startPrediction(data.player.id, selectedNextResult, { preserve: true });
  };
  recalculateBtn?.addEventListener('click', recalculate);
  roundInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      recalculate();
    }
  });
  livePredictionPanel.querySelectorAll('[data-next-result]').forEach(button => {
    button.addEventListener('click', () => {
      const result = normalizeNextResult(button.dataset.nextResult);
      if (result === selectedNextResult) return;
      startPrediction(data.player.id, result, { preserve: true });
    });
  });
}

loadLiveEventsBtn.addEventListener('click', loadLiveEvents);
liveGroupSelect.addEventListener('change',()=>loadGroup(liveGroupSelect.value));
refreshLiveGroupBtn.addEventListener('click',()=>loadGroup(liveGroupSelect.value,{predictionOnly:predictionOnlyPage,autoPredictId:currentPredictionId}));
window.addEventListener?.('storage',event=>{
  if(event.key!==roundStorageKey(selectedEvent?.event_id,activeGroupId) && event.key!==roundStorageKey(selectedEvent?.event_id))return;
  if(!selectedGroup)return;
  restoreGroupRounds(activeGroupId);
  nextAutoRefresh=0;
});
async function refreshVisiblePage() {
  if(document.hidden || finalResults || refreshInProgress || !selectedGroup || Date.now()<nextAutoRefresh || refreshLiveGroupBtn.disabled)return;
  if(['INPUT','SELECT'].includes(document.activeElement?.tagName) || livePredictionPanel.classList.contains('is-updating'))return;
  refreshInProgress=true;nextAutoRefresh=Date.now()+60000;
  try {
    if(predictionOnlyPage && currentPredictionId)await startPrediction(currentPredictionId,selectedNextResult,{preserve:true});
    else await loadGroup(activeGroupId);
  } finally {refreshInProgress=false;}
}
if(typeof window.setInterval==='function')window.setInterval(()=>{
  const badge=document.querySelector('[data-live-freshness]');
  if(badge && lastSnapshotAt) { const age=Math.max(0,Math.floor((Date.now()-lastSnapshotAt)/1000));badge.textContent=`${age>90?'数据待刷新':'数据已同步'} · ${age} 秒前`;badge.classList.toggle('is-stale',age>90); }
  refreshVisiblePage();
},5000);
document.addEventListener?.('visibilitychange',()=>{if(!document.hidden)refreshVisiblePage();});
window.addEventListener?.('focus',refreshVisiblePage);
liveProvinceSelect.addEventListener('change', () => liveProvinceSelect.setCustomValidity(''));

function initFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const eventId = params.get('event_id');
  if (!eventId) {
    const province=params.get('province');
    if(province) liveProvinceSelect.value=province;
    liveEventsSection.style.display = 'none';
    if(province && window.history.state?.liveSearched) loadLiveEvents();
    return;
  }

  if (liveToolbar) liveToolbar.style.display = 'none';
  liveEventsSection.style.display = 'none';
  if (backToLiveList) backToLiveList.style.display = 'inline-flex';
  const groupId = params.get('group_id') || '';
  const participantId = params.get('participant_id') || '';
  const totalRoundsParam = normalizeTotalRounds(params.get('total_rounds'));
  predictionOnlyPage = Boolean(groupId && participantId);
  const event = {
    event_id: eventId,
    title: params.get('title') || `比赛 ${eventId}`,
    date: params.get('date') || '',
    province: params.get('province') || '',
    city: params.get('city') || '',
    organizer: params.get('organizer') || '',
    detail_url: params.get('detail_url') || `https://www.yunbisai.com/tpl/eventFeatures/eventDetail-${eventId}.html`,
    total_rounds: totalRoundsParam,
  };
  if (predictionOnlyPage) {
    document.title = `${params.get('player_name') || '选手'} · 名次概率预测`;
  }
  selectEvent(event, { groupId, participantId });
}

initFromUrl();
