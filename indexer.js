'use strict';

const rawFetch = require('node-fetch');
const { limitedFetch } = require('./resource-limits');
const fetch = (url, options) => limitedFetch(rawFetch, url, options);
const { isGoGroup } = require('./sport-filter');
const { fetchEventGroups } = require('./yunbisai-groups');
const upstreamResponse = require('./yunbisai-response');
const {beginTask}=require('./task-journal');
const { fetchTextWithRetry } = require('./upstream-client');
const { createPublishedResultsClient } = require('./yunbisai-results');
const {
  queryEventsForIndex,
  publishEventIndex,
  upsertIndexedEvent,
  getPublishedGroupResult,
  savePublishedGroupResult,
} = require('./db');

const publishedResults = createPublishedResultsClient({ getCached: getPublishedGroupResult, saveCached: savePublishedGroupResult });

const EVENTPART_API = 'https://api.yunbisai.com/request/Group/Eventpart';
const REQUEST_TIMEOUT_MS = 15000;
const EVENT_CONCURRENCY = 4;
const GROUP_DELAY_MS = 80;

const delay = ms => new Promise(r => setTimeout(r, ms));
const activeControllers = new Set();

let state = {
  running: false,
  startedAt: null,
  totalEvents: 0,
  eventsIndexed: 0,
  eventsFailed: 0,
  eventsPartial: 0,
  groupsIndexed: 0,
  participantsIndexed: 0,
  currentEvent: null,
  lastError: null,
  stopRequested: false,
};

function getState() {
  return { ...state };
}

function stopIndex() {
  if (!state.running) return;
  state.stopRequested = true;
  for (const controller of activeControllers) controller.abort();
  console.log('[Indexer] Stop requested.');
}

function throwIfStopped() {
  if (state.stopRequested || !state.running) throw new Error('INDEX_STOPPED');
}

async function runIndex({ province = '', dateFrom, dateTo, force = false, limit = 0,
  retryOnly = false, respectRetrySchedule = false } = {}) {
  if (state.running) {
    console.log('[Indexer] Already running.');
    return;
  }

  state = {
    running: true,
    startedAt: Date.now(),
    totalEvents: 0,
    eventsIndexed: 0,
    eventsFailed: 0,
    eventsPartial: 0,
    groupsIndexed: 0,
    participantsIndexed: 0,
    currentEvent: null,
    lastError: null,
    stopRequested: false,
  };

  const journal=beginTask('index',()=>state);
  try {
    const events = await queryEventsForIndex({ province, dateFrom, dateTo, force, limit,
      retryOnly, respectRetrySchedule });
    state.totalEvents = events.length;
    console.log(`[Indexer] Start indexing ${events.length} events.`);

    const queue = [...events];
    async function worker() {
      while (queue.length) {
        throwIfStopped();
        const event = queue.shift();
        if (!event) break;
        state.currentEvent = `${event.event_id} ${event.title || ''}`.trim();
        try {
          const result = await indexEvent(event);
          if (result.status === 'success') state.eventsIndexed++;
          else {
            state[result.status === 'partial' ? 'eventsPartial' : 'eventsFailed']++;
            state.lastError = result.errors.join('; ');
          }
          state.groupsIndexed += result.groupCount;
          state.participantsIndexed += result.participantCount;
          journal.flush();
          if (state.eventsIndexed % 20 === 0 || !queue.length) {
            console.log(`[Indexer] ${state.eventsIndexed}/${state.totalEvents} events, ${state.participantsIndexed} participants.`);
          }
        } catch (err) {
          if (err.message === 'INDEX_STOPPED' || err.name === 'AbortError') throw err;
          state.eventsFailed++;
          state.lastError = err.message;
          await upsertIndexedEvent({
            event_id: event.event_id,
            group_count: 0,
            participant_count: 0,
            last_error: err.message,
          });
          console.warn(`[Indexer] event ${event.event_id} failed: ${err.message}`);
        }
      }
    }

    const workers = await Promise.allSettled(Array.from({ length: EVENT_CONCURRENCY }, worker));
    const failure = workers.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    console.log(`[Indexer] Done. Indexed ${state.eventsIndexed} events, ${state.participantsIndexed} participants.`);
  } catch (err) {
    if (err.message === 'INDEX_STOPPED' || err.name === 'AbortError') {
      console.log('[Indexer] Stopped before completion.');
    } else {
      state.lastError = err.message;
      console.error('[Indexer] Error:', err.message);
    }
  } finally {
    state.running = false;
    state.currentEvent = null;
    activeControllers.clear();
    await journal.finish();
  }
}

async function indexEvent(event) {
  throwIfStopped();
  const groups = await fetchEventGroups(event.event_id, { fetchText, eventTitle: event.title });
  const now = Date.now();
  const normalizedGroups = groups.filter(g => isGoGroup(event.title, g.groupname)).map(g => ({
    group_id: g.groupid,
    event_id: String(event.event_id),
    group_name: g.groupname || '',
    team_type: g.team || '0',
    pnumber: g.pnumber || 0,
    ends_at: g.et || '',
    updated_at: now,
  }));
  const groupResults = [];
  for (const group of normalizedGroups) {
    throwIfStopped();
    const participants = [];
    try {
      const rows = await fetchGroupParticipants(group.group_id);
      for (const row of rows) {
        const participantId = row.participantid || row.id || row.pid || '';
        const participantName = row.participantname || row.name || '';
        if (!participantId || !participantName) throw new Error('INVALID_PARTICIPANT');
        participants.push({
          event_id: String(event.event_id),
          group_id: group.group_id,
          group_name: group.group_name,
          participant_id: String(participantId),
          participant_name: participantName,
          org: row.teamname || row.othername || '',
          short_no: row.short || '',
          win: row.vicsum,
          lose: row.faisum,
          draw: row.deusum,
          score: row.integral,
          rank: row.compositor,
          updated_at: now,
        });
      }
      const final = await publishedResults(group.group_id, { fetchText, eventId: event.event_id, endedAt: group.ends_at,
        players: participants.map(row => ({ id: row.participant_id, name: row.participant_name,
          win: row.win, lose: row.lose, draw: row.draw })) });
      if (final.report) {
        const byId = new Map(final.report.players.map(player => [player.id, player]));
        for (const participant of participants) {
          const result = byId.get(participant.participant_id);
          Object.assign(participant, { win: result.win, lose: result.lose, draw: result.draw,
            score: result.score, rank: result.cloud_rank });
        }
      }
      groupResults.push({ group_id: group.group_id, rows: participants, warning: final.warning });
    } catch (error) {
      if (error.name === 'AbortError' || state.stopRequested) throw error;
      groupResults.push({ group_id: group.group_id, error: error.message });
    }
    await delay(GROUP_DELAY_MS);
  }
  throwIfStopped();
  return publishEventIndex({ event_id: event.event_id, groups: normalizedGroups, groupResults, indexed_at: now });
}

async function fetchGroupParticipants(groupId) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const params = new URLSearchParams({ groupid: String(groupId), callback: 'cb' });
    const text = await fetchText(`${EVENTPART_API}?${params}`, {
      headers: { Referer: 'https://www.yunbisai.com/' },
      timeout: REQUEST_TIMEOUT_MS,
    });
    const data = upstreamResponse.parseResponse(text);
    if (data.datArr === 'wait') {
      await delay(1000);
      continue;
    }
    return upstreamResponse.participants(data, groupId);
  }
  throw new Error(`participants wait timeout for group ${groupId}`);
}

async function fetchText(url, options) {
  const controller = new AbortController();
  activeControllers.add(controller);
  try {
    return await fetchTextWithRetry(fetch, url, { ...options, priority: 'background', signal: controller.signal }, 2);
  } finally {
    activeControllers.delete(controller);
  }
}

if (require.main === module) {
  const args = Object.fromEntries(process.argv.slice(2).map(arg => {
    const [k, v = 'true'] = arg.replace(/^--/, '').split('=');
    return [k, v];
  }));
  runIndex({
    province: args.province || '',
    dateFrom: args.dateFrom,
    dateTo: args.dateTo,
    force: args.force === 'true',
    limit: parseInt(args.limit) || 0,
    retryOnly: args['retry-only'] === 'true',
    respectRetrySchedule: true,
  }).then(() => process.exit(0), err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { runIndex, stopIndex, getState, indexEvent };
