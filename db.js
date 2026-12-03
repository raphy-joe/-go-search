'use strict';

/**
 * db.js — SQLite 数据库层
 *
 * 赛事、选手索引和对局缓存；索引刷新按组验证后原子发布。
 */

const sqlite3 = require('sqlite3').verbose();
const path    = require('path');
const fs      = require('fs');
const { sportSql } = require('./sport-filter');
const { assessYunMatches } = require('./result-quality');
const { isPlayedMatch } = require('./match-results');
const { validateRoundProvenance } = require('./match-integrity');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new sqlite3.Database(path.join(DATA_DIR, 'yunbisai.db'));
db.configure('busyTimeout', 10000);

// ── Promise wrappers ──────────────────────────────────────────────────────────
function run(sql, params = []) {
  return new Promise((res, rej) =>
    db.run(sql, params, function (err) { err ? rej(err) : res(this); })
  );
}
function all(sql, params = []) {
  return new Promise((res, rej) =>
    db.all(sql, params, (err, rows) => err ? rej(err) : res(rows))
  );
}
function get(sql, params = []) {
  return new Promise((res, rej) =>
    db.get(sql, params, (err, row) => err ? rej(err) : res(row))
  );
}

let writeLock = Promise.resolve();
function withWriteLock(fn) {
  const next = writeLock.then(fn, fn);
  writeLock = next.catch(() => {});
  return next;
}

function envNonNegativeInt(name, fallback) {
  const value = parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const INDEX_REFRESH_PAST_DAYS = envNonNegativeInt('INDEX_REFRESH_PAST_DAYS', 45);
const INDEX_REFRESH_FUTURE_DAYS = envNonNegativeInt('INDEX_REFRESH_FUTURE_DAYS', 14);
const RECENT_EVENT_REFRESH_COND = `(
  date(COALESCE(NULLIF(e.max_time,''),e.min_time)) >= date('now', '-${INDEX_REFRESH_PAST_DAYS} days')
  AND date(e.min_time) <= date('now', '+${INDEX_REFRESH_FUTURE_DAYS} days')
  AND (e.updated_at > COALESCE(ie.last_success_at, 0)
    OR (date(e.min_time)<=date('now')
      AND date(COALESCE(NULLIF(e.max_time,''),e.min_time))>=date('now')
      AND COALESCE(ie.last_success_at,0)<CAST(strftime('%s','now') AS INTEGER)*1000-3600000))
)`;

const NEEDS_INDEX_COND = `(
  ie.event_id IS NULL
  OR ${RECENT_EVENT_REFRESH_COND}
  OR COALESCE(ie.last_error, '') <> ''
  OR COALESCE(ie.status, 'pending') <> 'success'
)`;

// ── Schema ────────────────────────────────────────────────────────────────────
const initPromise = new Promise((res, rej) =>
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous  = NORMAL;

    CREATE TABLE IF NOT EXISTS events (
      event_id     TEXT    PRIMARY KEY,
      title        TEXT    NOT NULL DEFAULT '',
      min_time     TEXT    NOT NULL DEFAULT '',
      max_time     TEXT    NOT NULL DEFAULT '',
      provincename TEXT    NOT NULL DEFAULT '',
      city_name    TEXT    NOT NULL DEFAULT '',
      cname        TEXT    NOT NULL DEFAULT '',
      play_num     INTEGER NOT NULL DEFAULT 0,
      updated_at   INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_events_province ON events (provincename);
    CREATE INDEX IF NOT EXISTS idx_events_time     ON events (min_time);
    CREATE INDEX IF NOT EXISTS idx_events_filter_province ON events (provincename, min_time, play_num);
    CREATE INDEX IF NOT EXISTS idx_events_filter_time     ON events (min_time, play_num);
    CREATE INDEX IF NOT EXISTS idx_events_play_time_event ON events (play_num, min_time, event_id);
    CREATE INDEX IF NOT EXISTS idx_events_province_play_time_event ON events (provincename, play_num, min_time, event_id);

    CREATE TABLE IF NOT EXISTS event_groups (
      group_id     TEXT PRIMARY KEY,
      event_id     TEXT NOT NULL DEFAULT '',
      group_name   TEXT NOT NULL DEFAULT '',
      team_type    TEXT NOT NULL DEFAULT '0',
      pnumber      INTEGER NOT NULL DEFAULT 0,
      updated_at   INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_event_groups_event ON event_groups (event_id);

    CREATE TABLE IF NOT EXISTS participant_index (
      event_id         TEXT NOT NULL DEFAULT '',
      group_id         TEXT NOT NULL DEFAULT '',
      group_name       TEXT NOT NULL DEFAULT '',
      participant_id   TEXT NOT NULL DEFAULT '',
      participant_name TEXT NOT NULL DEFAULT '',
      org              TEXT NOT NULL DEFAULT '',
      short_no         TEXT NOT NULL DEFAULT '',
      win              INTEGER NOT NULL DEFAULT 0,
      lose             INTEGER NOT NULL DEFAULT 0,
      draw             INTEGER NOT NULL DEFAULT 0,
      score            TEXT NOT NULL DEFAULT '',
      rank             INTEGER NOT NULL DEFAULT 0,
      updated_at       INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (event_id, group_id, participant_id)
    );

    CREATE INDEX IF NOT EXISTS idx_participant_index_name  ON participant_index (participant_name);
    CREATE INDEX IF NOT EXISTS idx_participant_index_name_event ON participant_index (participant_name, event_id);
    CREATE INDEX IF NOT EXISTS idx_participant_index_name_event_group ON participant_index (participant_name, event_id, group_id, participant_id);
    CREATE INDEX IF NOT EXISTS idx_participant_index_event ON participant_index (event_id);
    CREATE INDEX IF NOT EXISTS idx_participant_index_group ON participant_index (group_id);

    CREATE TABLE IF NOT EXISTS indexed_events (
      event_id           TEXT PRIMARY KEY,
      indexed_at         INTEGER NOT NULL DEFAULT 0,
      group_count        INTEGER NOT NULL DEFAULT 0,
      participant_count  INTEGER NOT NULL DEFAULT 0,
      last_error         TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_indexed_events_error_event ON indexed_events (last_error, event_id);

    CREATE TABLE IF NOT EXISTS group_match_cache (
      group_id      TEXT NOT NULL DEFAULT '',
      bout          INTEGER NOT NULL DEFAULT 0,
      p1_id         TEXT NOT NULL DEFAULT '',
      p2_id         TEXT NOT NULL DEFAULT '',
      p1_name       TEXT NOT NULL DEFAULT '',
      p2_name       TEXT NOT NULL DEFAULT '',
      p1_org        TEXT NOT NULL DEFAULT '',
      p2_org        TEXT NOT NULL DEFAULT '',
      p1_result     TEXT NOT NULL DEFAULT '',
      p2_result     TEXT NOT NULL DEFAULT '',
      p1_score      REAL NOT NULL DEFAULT 0,
      p2_score      REAL NOT NULL DEFAULT 0,
      updated_at    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (group_id, bout, p1_id, p2_id)
    );

    CREATE INDEX IF NOT EXISTS idx_group_match_cache_group ON group_match_cache (group_id, bout);
    CREATE INDEX IF NOT EXISTS idx_group_match_cache_p1 ON group_match_cache (p1_name, p2_name);
    CREATE INDEX IF NOT EXISTS idx_group_match_cache_p2 ON group_match_cache (p2_name, p1_name);

    CREATE TABLE IF NOT EXISTS group_match_cache_status (
      group_id      TEXT PRIMARY KEY,
      rounds        INTEGER NOT NULL DEFAULT 0,
      updated_at    INTEGER NOT NULL DEFAULT 0,
      last_error    TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS live_pairing_overrides (
      group_id      TEXT NOT NULL DEFAULT '',
      bout          INTEGER NOT NULL DEFAULT 0,
      seat          INTEGER NOT NULL DEFAULT 0,
      p1_id         TEXT NOT NULL DEFAULT '',
      p2_id         TEXT NOT NULL DEFAULT '',
      p1_name       TEXT NOT NULL DEFAULT '',
      p2_name       TEXT NOT NULL DEFAULT '',
      p1_org        TEXT NOT NULL DEFAULT '',
      p2_org        TEXT NOT NULL DEFAULT '',
      p1_short_no   TEXT NOT NULL DEFAULT '',
      p2_short_no   TEXT NOT NULL DEFAULT '',
      source        TEXT NOT NULL DEFAULT '',
      updated_at    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (group_id, bout, seat)
    );

    CREATE INDEX IF NOT EXISTS idx_live_pairing_overrides_group
      ON live_pairing_overrides (group_id, bout, seat);

    CREATE TABLE IF NOT EXISTS event_notice_cache (
      event_id      TEXT PRIMARY KEY,
      notice_text   TEXT NOT NULL DEFAULT '',
      updated_at    INTEGER NOT NULL DEFAULT 0,
      last_error    TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS published_group_results (
      group_id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL,
      published_at TEXT NOT NULL DEFAULT '',
      rounds INTEGER NOT NULL,
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `, err => err ? rej(err) : res())
).then(ensureEventEndColumn).then(ensureParticipantRankColumn).then(ensureIndexStatusColumns).then(ensureMatchProvenance).then(ensureGoViews);

async function ensureMatchProvenance() {
  const columns = new Set((await all('PRAGMA table_info(group_match_cache)')).map(column => column.name));
  if (!columns.has('source_match_id')) await run("ALTER TABLE group_match_cache ADD COLUMN source_match_id TEXT NOT NULL DEFAULT ''");
  if (!columns.has('source_round')) await run('ALTER TABLE group_match_cache ADD COLUMN source_round INTEGER NOT NULL DEFAULT 0');
}

async function ensureEventEndColumn() {
  const columns = await all('PRAGMA table_info(events)');
  if (!columns.some(column => column.name === 'max_time')) {
    await run("ALTER TABLE events ADD COLUMN max_time TEXT NOT NULL DEFAULT ''");
  }
}

async function ensureIndexStatusColumns() {
  const cols = new Set((await all('PRAGMA table_info(indexed_events)')).map(c => c.name));
  for (const [name, type] of Object.entries({
    status: "TEXT NOT NULL DEFAULT 'pending'",
    last_attempt_at: 'INTEGER NOT NULL DEFAULT 0',
    last_success_at: 'INTEGER NOT NULL DEFAULT 0',
  })) {
    if (!cols.has(name)) await run(`ALTER TABLE indexed_events ADD COLUMN ${name} ${type}`);
  }
  if (!cols.has('status')) {
    await run(`UPDATE indexed_events SET last_attempt_at=indexed_at,
      last_success_at=CASE WHEN last_error='' THEN indexed_at ELSE 0 END,
      status=CASE WHEN last_error='' THEN 'success' ELSE 'failed' END`);
  }
  await run(`CREATE TABLE IF NOT EXISTS index_retry_queue (
    event_id TEXT PRIMARY KEY, reason TEXT NOT NULL, attempts INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  await run('CREATE INDEX IF NOT EXISTS idx_index_retry_due ON index_retry_queue(next_attempt_at)');
  await run(`INSERT OR IGNORE INTO index_retry_queue(event_id,reason,attempts,next_attempt_at,updated_at)
    SELECT event_id,'unclassified',0,0,last_attempt_at FROM indexed_events WHERE status IN ('partial','failed')`);
}

async function ensureGoViews() {
  await run('BEGIN IMMEDIATE');
  try {
  await run(`CREATE TABLE IF NOT EXISTS result_quality_exclusions (
    group_id TEXT PRIMARY KEY, reason TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
  await run('DROP VIEW IF EXISTS go_participant_index');
  await run('DROP VIEW IF EXISTS go_event_groups');
  await run('DROP VIEW IF EXISTS go_events');
  await run(`CREATE VIEW IF NOT EXISTS go_events AS SELECT * FROM events WHERE ${sportSql('title')}`);
  await run(`CREATE VIEW IF NOT EXISTS go_participant_index AS
    SELECT p.* FROM participant_index p JOIN events e ON e.event_id=p.event_id
    WHERE ${sportSql('e.title', 'p.group_name')}
      AND (p.win+p.lose+p.draw)>0
      AND NOT EXISTS (SELECT 1 FROM result_quality_exclusions q WHERE q.group_id=p.group_id)`);
  await run(`CREATE VIEW IF NOT EXISTS go_event_groups AS
    SELECT g.* FROM event_groups g JOIN events e ON e.event_id=g.event_id
    WHERE ${sportSql('e.title', 'g.group_name')}
      AND NOT EXISTS (SELECT 1 FROM result_quality_exclusions q WHERE q.group_id=g.group_id)`);
    await run('COMMIT');
  } catch (error) {
    await run('ROLLBACK');
    throw error;
  }
}

async function ensureParticipantRankColumn() {
  const cols = await all('PRAGMA table_info(participant_index)');
  if (cols.some(c => c.name === 'rank')) return;
  await run('ALTER TABLE participant_index ADD COLUMN rank INTEGER NOT NULL DEFAULT 0');
}

// ── Queries ───────────────────────────────────────────────────────────────────

/** 批量 upsert 赛事（单事务） */
async function upsertEvents(events) {
  return withWriteLock(async () => {
    await initPromise;
    const sql = `
      INSERT INTO events
        (event_id, title, min_time, max_time, provincename, city_name, cname, play_num, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET title=excluded.title,min_time=excluded.min_time,
        max_time=COALESCE(NULLIF(excluded.max_time,''),events.max_time),
        provincename=excluded.provincename,city_name=excluded.city_name,cname=excluded.cname,
        play_num=excluded.play_num,updated_at=excluded.updated_at
    `;
    await run('BEGIN IMMEDIATE');
    try {
      for (const e of events) {
        await run(sql, [
          e.event_id, e.title || '', e.min_time || '', e.max_time || '',
          e.provincename || '', e.city_name || '', e.cname || '',
          Number(e.play_num) || 0, e.updated_at || Date.now(),
        ]);
      }
      await run('COMMIT');
    } catch (err) {
      await run('ROLLBACK');
      throw err;
    }
  });
}

async function queryLiveEventCandidates({ province = '', dateFrom, dateTo, limit = 500 }) {
  await initPromise;
  const conditions = ["COALESCE(NULLIF(max_time,''),min_time)>=?", 'min_time<=?'];
  const params = [dateFrom, `${dateTo} 23:59:59`];
  if (province) { conditions.push('provincename=?'); params.push(province); }
  params.push(Math.min(Math.max(Number(limit) || 500, 1), 1000));
  return all(`SELECT event_id,title,min_time,max_time,provincename,city_name,cname,play_num
    FROM go_events WHERE ${conditions.join(' AND ')} ORDER BY min_time DESC LIMIT ?`, params);
}

async function getPublishedGroupResult(groupId) {
  await initPromise;
  const row = await get('SELECT payload FROM published_group_results WHERE group_id=?', [String(groupId)]);
  return row ? JSON.parse(row.payload) : null;
}

async function getGroupResultContext(groupId) {
  await initPromise;
  return get(`SELECT e.event_id,e.min_time,e.max_time,e.title,e.provincename,e.city_name,e.cname FROM events e JOIN event_groups g ON g.event_id=e.event_id
    WHERE g.group_id=?`, [String(groupId)]);
}

async function savePublishedGroupResult(report) {
  return withWriteLock(async () => {
    await initPromise;
    await run('BEGIN IMMEDIATE');
    try {
      const previous = await getPublishedGroupResult(report.group_id);
      if (previous && (previous.published_at > report.published_at
        || (previous.published_at === report.published_at && Number(previous.report_id) > Number(report.report_id))
        || previous.rounds > report.rounds
        || previous.players.some(player => !report.players.some(next => next.id === player.id)))) {
        await run('COMMIT');
        return false;
      }
      if (previous?.verified_final && previous.report_id === report.report_id && previous.rounds === report.rounds) {
        report = { ...report, verified_final: true };
      }
      await run(`INSERT INTO published_group_results(group_id,report_id,published_at,rounds,payload,updated_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(group_id) DO UPDATE SET report_id=excluded.report_id,
        published_at=excluded.published_at,rounds=excluded.rounds,payload=excluded.payload,updated_at=excluded.updated_at`,
      [report.group_id,report.report_id,report.published_at,report.rounds,JSON.stringify(report),Date.now()]);
      await run('COMMIT');
      return true;
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }
  });
}

/**
 * 查询符合条件的赛事（用于搜索时过滤）
 * @returns {Promise<Array>}
 */
async function queryEvents({ province, dateFrom, dateTo }) {
  await initPromise;
  const params = [];
  const conds  = ['play_num > 0'];

  if (province) { conds.push('provincename = ?'); params.push(province); }
  if (dateFrom) { conds.push('min_time >= ?');     params.push(dateFrom); }
  if (dateTo)   { conds.push('min_time <= ?');     params.push(dateTo); }

  return all(
    `SELECT event_id, title, min_time, provincename, city_name, cname
     FROM go_events WHERE ${conds.join(' AND ')} ORDER BY min_time DESC`,
    params
  );
}

async function queryEventsForIndex({ province = '', dateFrom, dateTo, force = false, limit = 0,
  retryOnly = false, respectRetrySchedule = false, now = Date.now() }) {
  await initPromise;
  const params = [];
  const conds  = ['e.play_num > 0'];

  if (province) { conds.push('e.provincename = ?'); params.push(province); }
  if (dateFrom) { conds.push('e.min_time >= ?');     params.push(dateFrom); }
  if (dateTo)   { conds.push('e.min_time <= ?');     params.push(dateTo); }
  if (!force) conds.push(NEEDS_INDEX_COND);
  if (retryOnly) { conds.push('rq.event_id IS NOT NULL AND rq.next_attempt_at <= ?'); params.push(now); }
  else if (respectRetrySchedule && !force) { conds.push('(rq.event_id IS NULL OR rq.next_attempt_at <= ?)'); params.push(now); }

  const limitClause = limit ? ' LIMIT ?' : '';
  if (limit) params.push(limit);

  return all(
    `SELECT e.event_id, e.title, e.min_time, e.provincename, e.city_name, e.cname
     FROM go_events e
     LEFT JOIN indexed_events ie ON ie.event_id = e.event_id
     LEFT JOIN index_retry_queue rq ON rq.event_id = e.event_id
     WHERE ${conds.join(' AND ')} ORDER BY ${retryOnly ? 'rq.next_attempt_at ASC,' : ''} e.min_time DESC${limitClause}`,
    params
  );
}

async function queryUnindexedEvents({ province, dateFrom, dateTo }) {
  return queryEventsForIndex({ province, dateFrom, dateTo, force: false });
}

async function getIndexCoverage({ province = '', dateFrom, dateTo }) {
  await initPromise;
  const params = [];
  const conds = ['e.play_num > 0'];

  if (province) { conds.push('e.provincename = ?'); params.push(province); }
  if (dateFrom) { conds.push('e.min_time >= ?'); params.push(dateFrom); }
  if (dateTo) { conds.push('e.min_time <= ?'); params.push(dateTo); }

  return get(
    `SELECT
       COUNT(*) AS eventCount,
       SUM(CASE WHEN ${NEEDS_INDEX_COND} THEN 0 ELSE 1 END) AS indexedEventCount,
       SUM(CASE WHEN ${NEEDS_INDEX_COND} THEN 1 ELSE 0 END) AS unindexedEventCount,
       SUM(CASE WHEN ie.status='failed' THEN 1 ELSE 0 END) AS failedEventCount,
       SUM(CASE WHEN ie.status='partial' THEN 1 ELSE 0 END) AS partialEventCount,
       SUM(CASE WHEN ie.status='success' AND ${RECENT_EVENT_REFRESH_COND} THEN 1 ELSE 0 END) AS staleEventCount,
       MAX(ie.last_success_at) AS lastSuccessAt,
       MAX(ie.last_attempt_at) AS lastAttemptAt
     FROM go_events e
     LEFT JOIN indexed_events ie ON ie.event_id = e.event_id
     WHERE ${conds.join(' AND ')}`,
    params
  );
}

async function queryParticipants({ name, province = '', dateFrom, dateTo }) {
  await initPromise;
  const params = [name];
  const conds = ['p.participant_name = ?'];

  if (province) { conds.push('e.provincename = ?'); params.push(province); }
  if (dateFrom) { conds.push('e.min_time >= ?'); params.push(dateFrom); }
  if (dateTo) { conds.push('e.min_time <= ?'); params.push(dateTo); }

  return all(
    `SELECT
       e.event_id, e.title, e.min_time, e.provincename, e.city_name, e.cname,
       p.group_id, p.group_name, p.participant_id, p.participant_name,
       p.org, p.win, p.lose, p.draw, p.score, p.rank
     FROM go_participant_index p
     JOIN go_events e ON e.event_id = p.event_id
     WHERE ${conds.join(' AND ')} ORDER BY e.min_time DESC`,
    params
  );
}

async function queryParticipantsForGroups(groupIds) {
  await initPromise;
  const ids = [...new Set((groupIds || []).map(String).filter(Boolean))];
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');

  return all(
    `SELECT
       e.event_id, e.title, e.min_time, e.provincename, e.city_name, e.cname,
       p.group_id, p.group_name, p.participant_id, p.participant_name,
       p.org, p.win, p.lose, p.draw, p.score, p.rank
     FROM go_participant_index p
     JOIN go_events e ON e.event_id = p.event_id
     WHERE p.group_id IN (${placeholders})`,
    ids
  );
}

async function getGroupRoster(groupId) {
  await initPromise;
  return all(`SELECT participant_id AS id,participant_name AS name,org,short_no,
    win,lose,draw,CAST(score AS REAL) AS score,rank AS cloud_rank
    FROM participant_index WHERE group_id=?`, [String(groupId)]);
}

async function queryPredictionHistory({names,eventDate,eventId}) {
  await initPromise;
  const ids=[...new Set(names)].filter(Boolean),result=[];
  const end=String(eventDate || '').slice(0,10),start=new Date(Date.parse(end)-180*86400000);
  if(!Number.isFinite(start.getTime()))return [];
  for(let offset=0;offset<ids.length;offset+=300) {
    const batch=ids.slice(offset,offset+300);
    result.push(...await all(`SELECT p.*,e.title,e.min_time,e.provincename,e.city_name,e.cname
      FROM go_participant_index p JOIN events e USING(event_id)
      WHERE p.participant_name IN (${batch.map(()=>'?').join(',')}) AND p.event_id<>?
        AND e.min_time>=? AND e.min_time<? ORDER BY e.min_time`,[...batch,String(eventId),start.toISOString().slice(0,10),end]));
  }
  return result;
}

async function queryHeadToHeadCandidates({ playerA, playerB, province = '', dateFrom, dateTo, limit = 250 }) {
  await initPromise;
  const params = [playerA, playerB];
  const conds = [
    'p1.participant_name = ?',
    'p2.participant_name = ?',
    'p1.participant_id <> p2.participant_id',
  ];

  if (province) { conds.push('e.provincename = ?'); params.push(province); }
  if (dateFrom) { conds.push('e.min_time >= ?'); params.push(dateFrom); }
  if (dateTo) { conds.push('e.min_time <= ?'); params.push(dateTo); }

  params.push(limit);

  return all(
    `SELECT
       e.event_id, e.title, e.min_time, e.provincename, e.city_name, e.cname,
       p1.group_id, p1.group_name,
       p1.participant_id AS player_a_id, p1.participant_name AS player_a_name, p1.org AS player_a_org,
       p2.participant_id AS player_b_id, p2.participant_name AS player_b_name, p2.org AS player_b_org,
       (p1.win + p1.lose + p1.draw) AS player_a_rounds,
       (p2.win + p2.lose + p2.draw) AS player_b_rounds
     FROM go_participant_index p1
     JOIN go_participant_index p2
       ON p2.event_id = p1.event_id
      AND p2.group_id = p1.group_id
     JOIN go_events e ON e.event_id = p1.event_id
     WHERE ${conds.join(' AND ')}
     ORDER BY e.min_time DESC
     LIMIT ?`,
    params
  );
}

async function queryEventGroups(eventId) {
  await initPromise;
  return all(
    `SELECT group_id, event_id, group_name, team_type, pnumber
     FROM go_event_groups
     WHERE event_id = ?
     ORDER BY CAST(group_id AS INTEGER) ASC`,
    [String(eventId)]
  );
}

async function queryPromotionCandidates({ name, province = '', dateFrom, dateTo }) {
  await initPromise;
  const params = [name];
  const conds = ['p.participant_name = ?'];

  if (province) { conds.push('e.provincename = ?'); params.push(province); }
  if (dateFrom) { conds.push('e.min_time >= ?'); params.push(dateFrom); }
  if (dateTo) { conds.push('e.min_time <= ?'); params.push(dateTo); }

  return all(
    `SELECT
       e.event_id, e.title, e.min_time, e.max_time, e.provincename, e.city_name, e.cname,
       p.group_id, p.group_name, p.participant_id, p.participant_name,
       p.org, p.win, p.lose, p.draw, p.score, p.rank,
       eg.pnumber AS group_size,
       (SELECT COUNT(*) FROM go_participant_index px WHERE px.group_id = p.group_id) AS indexed_group_size
     FROM go_participant_index p
     JOIN go_events e ON e.event_id = p.event_id
     LEFT JOIN go_event_groups eg ON eg.group_id = p.group_id
     WHERE ${conds.join(' AND ')}
     ORDER BY e.min_time DESC`,
    params
  );
}

async function getGroupMatchCache(group_id) {
  await initPromise;
  const [status, rows] = await Promise.all([
    get(`SELECT group_id, rounds, updated_at, last_error FROM group_match_cache_status WHERE group_id = ?`, [String(group_id)]),
    all(`SELECT * FROM group_match_cache WHERE group_id = ? ORDER BY bout ASC`, [String(group_id)]),
  ]);
  return { status: status || null, rows };
}

async function getLivePairingOverrides(group_id) {
  await initPromise;
  return all(
    `SELECT * FROM live_pairing_overrides
     WHERE group_id = ?
     ORDER BY bout ASC, seat ASC`,
    [String(group_id)]
  );
}

async function replaceLivePairingOverrides({
  group_id,
  bout,
  rows,
  source = '',
  updated_at = Date.now(),
}) {
  return withWriteLock(async () => {
    await initPromise;
    const groupId = String(group_id);
    const round = parseInt(bout) || 0;
    const sql = `
      INSERT INTO live_pairing_overrides
        (group_id, bout, seat, p1_id, p2_id, p1_name, p2_name,
         p1_org, p2_org, p1_short_no, p2_short_no, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    await run('BEGIN IMMEDIATE');
    try {
      await run(
        'DELETE FROM live_pairing_overrides WHERE group_id = ? AND bout = ?',
        [groupId, round]
      );
      for (const row of rows) {
        await run(sql, [
          groupId, round, parseInt(row.seat) || 0,
          String(row.p1_id || ''), String(row.p2_id || ''),
          row.p1_name || '', row.p2_name || '', row.p1_org || '', row.p2_org || '',
          String(row.p1_short_no || ''), String(row.p2_short_no || ''),
          row.source || source || '', updated_at,
        ]);
      }
      await run('COMMIT');
    } catch (err) {
      await run('ROLLBACK');
      throw err;
    }
  });
}

async function getEventNoticeCache(event_id) {
  await initPromise;
  return get(
    `SELECT event_id, notice_text, updated_at, last_error
     FROM event_notice_cache WHERE event_id = ?`,
    [String(event_id)]
  );
}

async function replaceEventNoticeCache({ event_id, notice_text = '', last_error = '', updated_at = Date.now() }) {
  return withWriteLock(async () => {
    await initPromise;
    return run(
      `INSERT OR REPLACE INTO event_notice_cache
         (event_id, notice_text, updated_at, last_error)
       VALUES (?, ?, ?, ?)`,
      [String(event_id), notice_text || '', updated_at, last_error || '']
    );
  });
}

async function replaceGroupMatchCache({ group_id, rounds, rows, last_error = '', updated_at = Date.now(), preserveCoverage = false }) {
  return withWriteLock(async () => {
    await initPromise;
    const sql = `
      INSERT OR REPLACE INTO group_match_cache
        (group_id, bout, p1_id, p2_id, p1_name, p2_name, p1_org, p2_org, p1_result, p2_result, p1_score, p2_score, updated_at, source_match_id, source_round)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    await run('BEGIN IMMEDIATE');
    try {
      if (preserveCoverage) {
        // Check inside the transaction so a shorter concurrent refresh cannot win last.
        const previous = await all('SELECT * FROM group_match_cache WHERE group_id = ?', [String(group_id)]);
        const status = await get('SELECT rounds FROM group_match_cache_status WHERE group_id = ?', [String(group_id)]);
        const previousCounts = new Map();
        const incomingCounts = new Map();
        const incomingByGame = new Map();
        const key = row => `${row.bout}:${row.p1_id}:${row.p2_id}`;
        for (const row of previous) previousCounts.set(row.bout, (previousCounts.get(row.bout) || 0) + 1);
        for (const row of rows) {
          incomingCounts.set(row.bout, (incomingCounts.get(row.bout) || 0) + 1);
          incomingByGame.set(key(row), row);
        }
        const fewerRounds = Number(status?.rounds || 0) > Number(rounds);
        const fewerGames = [...previousCounts].some(([bout, count]) => (incomingCounts.get(bout) || 0) < count);
        const lostResults = previous.some(row => {
          const incoming = incomingByGame.get(key(row));
          return incoming && isPlayedMatch(row) && !isPlayedMatch(incoming);
        });
        let previousTrusted = true;
        if (fewerRounds || fewerGames || lostResults) {
          try { validateRoundProvenance(previous); } catch (_) { previousTrusted = false; }
        }
        if (previousTrusted && (fewerRounds || fewerGames || lostResults)) {
          await run('COMMIT');
          return false;
        }
      }
      await run('DELETE FROM group_match_cache WHERE group_id = ?', [String(group_id)]);
      for (const r of rows) {
        await run(sql, [
          String(group_id), parseInt(r.bout) || 0,
          String(r.p1_id || ''), String(r.p2_id || ''),
          r.p1_name || '', r.p2_name || '', r.p1_org || '', r.p2_org || '',
          String(r.p1_result ?? ''), String(r.p2_result ?? ''),
          parseFloat(r.p1_score) || 0, parseFloat(r.p2_score) || 0,
          updated_at, String(r.source_match_id || ''), Number(r.source_round) || 0,
        ]);
      }
      await run(
        `INSERT OR REPLACE INTO group_match_cache_status
          (group_id, rounds, updated_at, last_error)
         VALUES (?, ?, ?, ?)`,
        [String(group_id), parseInt(rounds) || 0, updated_at, last_error || '']
      );
      await run('COMMIT');
      return true;
    } catch (err) {
      await run('ROLLBACK');
      throw err;
    }
  });
}

async function upsertIndexedEvent({ event_id, group_count = 0, participant_count = 0, last_error = '', indexed_at = Date.now() }) {
  return withWriteLock(async () => {
    await initPromise;
    await run('BEGIN IMMEDIATE');
    try {
    await run(
      `INSERT INTO indexed_events
         (event_id, indexed_at, group_count, participant_count, last_error, status, last_attempt_at, last_success_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_id) DO UPDATE SET
         last_error=excluded.last_error, status=excluded.status, last_attempt_at=excluded.last_attempt_at,
         indexed_at=CASE WHEN excluded.last_error='' THEN excluded.indexed_at ELSE indexed_events.indexed_at END,
         last_success_at=CASE WHEN excluded.last_error='' THEN excluded.last_success_at ELSE indexed_events.last_success_at END,
         group_count=CASE WHEN excluded.last_error='' THEN excluded.group_count ELSE indexed_events.group_count END,
         participant_count=CASE WHEN excluded.last_error='' THEN excluded.participant_count ELSE indexed_events.participant_count END`,
      [String(event_id), last_error ? 0 : indexed_at, group_count, participant_count, last_error,
        last_error ? 'failed' : 'success', indexed_at, last_error ? 0 : indexed_at]
    );
    await recordIndexRetry(event_id, last_error, indexed_at);
    await run('COMMIT');
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }
  });
}

async function recordIndexRetry(eventId, error, now) {
  if (!error) return run('DELETE FROM index_retry_queue WHERE event_id=?', [String(eventId)]);
  const old = await get('SELECT attempts FROM index_retry_queue WHERE event_id=?', [String(eventId)]);
  const attempts = (old?.attempts || 0) + 1;
  const { reason, nextAttemptAt } = require('./index-retry').retrySchedule(error, attempts, now);
  await run(`INSERT OR REPLACE INTO index_retry_queue(event_id,reason,attempts,next_attempt_at,updated_at) VALUES(?,?,?,?,?)`,
    [String(eventId),reason,attempts,nextAttemptAt,now]);
}

async function getIndexRetryHealth() {
  await initPromise;
  return all(`SELECT reason,COUNT(*) AS count,SUM(CASE WHEN next_attempt_at<=? THEN 1 ELSE 0 END) AS due,
    MIN(next_attempt_at) AS next_attempt_at FROM index_retry_queue GROUP BY reason`, [Date.now()]);
}

async function upsertEventGroups(groups) {
  return withWriteLock(async () => {
    await initPromise;
    const sql = `
      INSERT OR REPLACE INTO event_groups
        (group_id, event_id, group_name, team_type, pnumber, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `;
    await run('BEGIN IMMEDIATE');
    try {
      for (const g of groups) {
        await run(sql, [
          String(g.group_id), String(g.event_id), g.group_name || '',
          String(g.team_type ?? '0'), parseInt(g.pnumber) || 0, g.updated_at || Date.now(),
        ]);
      }
      await run('COMMIT');
    } catch (err) {
      await run('ROLLBACK');
      throw err;
    }
  });
}

async function replaceParticipantsForEvent(event_id, participants) {
  return withWriteLock(async () => {
    await initPromise;
    const sql = `
      INSERT OR REPLACE INTO participant_index
        (event_id, group_id, group_name, participant_id, participant_name, org, short_no, win, lose, draw, score, rank, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    await run('BEGIN IMMEDIATE');
    try {
      const previous = await all('SELECT * FROM participant_index WHERE event_id=?', [String(event_id)]);
      assertParticipantCoverage(participants, previous);
      await run('DELETE FROM participant_index WHERE event_id = ?', [String(event_id)]);
      for (const p of participants) {
        await run(sql, [
          String(p.event_id), String(p.group_id), p.group_name || '',
          String(p.participant_id), p.participant_name || '', p.org || '', p.short_no || '',
          parseInt(p.win) || 0, parseInt(p.lose) || 0, parseInt(p.draw) || 0,
          String(p.score ?? ''), parseInt(p.rank) || 0, p.updated_at || Date.now(),
        ]);
      }
      await run('COMMIT');
    } catch (err) {
      await run('ROLLBACK');
      throw err;
    }
  });
}

async function getIdentityNotices(eventIds) {
  await initPromise;
  const ids = [...new Set(eventIds.map(String))];
  const notices = new Map();
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);
    const rows = await all(`SELECT event_id,notice_text FROM event_notice_cache
      WHERE last_error='' AND event_id IN (${batch.map(() => '?').join(',')})`, batch);
    for (const row of rows) notices.set(row.event_id, row.notice_text);
  }
  return notices;
}

async function getOperationalCacheHealth() {
  await initPromise;
  const result = await get(`WITH coverage AS (
    SELECT group_id,COUNT(DISTINCT bout) AS count,MIN(bout) AS first,MAX(bout) AS last FROM group_match_cache GROUP BY group_id
  ), ids AS (SELECT group_id FROM group_match_cache_status UNION SELECT group_id FROM coverage)
  SELECT COUNT(*) AS cached_groups,
    COALESCE(SUM(CASE WHEN COALESCE(c.first,0)<>1 OR COALESCE(c.count,0)<MAX(COALESCE(s.rounds,0),COALESCE(c.last,0)) THEN 1 ELSE 0 END),0) AS missing_round_groups,
    MIN(s.updated_at) AS oldest_cached_at
  FROM ids LEFT JOIN coverage c USING(group_id) LEFT JOIN group_match_cache_status s USING(group_id)`);
  return {...result,missing_round_rate:result.cached_groups ? result.missing_round_groups/result.cached_groups : 0};
}

function assertParticipantCoverage(incoming, previous = [], expected = 0) {
  if (!Array.isArray(incoming) || incoming.length < expected) throw new Error('INCOMPLETE_PARTICIPANTS');
  const key = p => `${p.group_id}:${p.participant_id}`;
  const map = new Map();
  const rounds = p => Number(p.win || 0) + Number(p.lose || 0) + Number(p.draw || 0);
  for (const p of incoming) {
    if (!p.participant_id || !p.participant_name || map.has(key(p))
      || ['win','lose','draw'].some(key => !Number.isInteger(Number(p[key] || 0)) || Number(p[key] || 0) < 0)) throw new Error('INVALID_PARTICIPANTS');
    map.set(key(p), p);
  }
  if (previous.some(p => !map.has(key(p)) || rounds(map.get(key(p))) < rounds(p))) {
    throw new Error('PARTICIPANT_COVERAGE_REGRESSION');
  }
}

async function publishEventIndex({ event_id, groups, groupResults, indexed_at = Date.now() }) {
  return withWriteLock(async () => {
    await initPromise;
    const eventId = String(event_id);
    const errors = [];
    let groupCount = 0, participantCount = 0;
    await run('BEGIN IMMEDIATE');
    try {
      const existingGroups = await all('SELECT group_id FROM event_groups WHERE event_id=?', [eventId]);
      const incomingIds = new Set(groups.map(g => String(g.group_id)));
      for (const old of existingGroups) {
        if (!incomingIds.has(old.group_id)) errors.push(`${old.group_id}: MISSING_GROUP`);
      }
      if (!groups.length) errors.push('EMPTY_GROUPS');
      for (const group of groups) {
        const gid = String(group.group_id);
        const result = groupResults.find(g => String(g.group_id) === gid);
        const owner = await get('SELECT event_id FROM event_groups WHERE group_id=?', [gid]);
        if (owner && owner.event_id !== eventId) throw new Error('GROUP_EVENT_MISMATCH');
        try {
          if (!result || result.error) throw new Error(result?.error || 'MISSING_PARTICIPANTS');
          if (result.rows.some(p => String(p.event_id) !== eventId || String(p.group_id) !== gid)) {
            throw new Error('PARTICIPANT_EVENT_MISMATCH');
          }
          const previous = await all('SELECT * FROM participant_index WHERE event_id=? AND group_id=?', [eventId, gid]);
          assertParticipantCoverage(result.rows, previous, Number(group.pnumber) || 0);
        } catch (error) {
          errors.push(`${gid}: ${error.message}`);
          continue;
        }
        await run(`INSERT OR REPLACE INTO event_groups
          (group_id,event_id,group_name,team_type,pnumber,updated_at) VALUES(?,?,?,?,?,?)`,
        [gid,eventId,group.group_name || '',String(group.team_type || '0'),Number(group.pnumber) || 0,indexed_at]);
        await run('DELETE FROM participant_index WHERE event_id=? AND group_id=?', [eventId,gid]);
        for (const p of result.rows) {
          await run(`INSERT INTO participant_index
            (event_id,group_id,group_name,participant_id,participant_name,org,short_no,win,lose,draw,score,rank,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [eventId,gid,group.group_name || '',String(p.participant_id),p.participant_name,p.org || '',p.short_no || '',
            Number(p.win) || 0,Number(p.lose) || 0,Number(p.draw) || 0,String(p.score ?? ''),Number(p.rank) || 0,indexed_at]);
        }
        groupCount++;
        participantCount += result.rows.length;
        if (result.warning) errors.push(`${gid}: ${result.warning}`);
      }
      const status = errors.length ? (groupCount ? 'partial' : 'failed') : 'success';
      const count = await get('SELECT COUNT(*) AS n FROM participant_index WHERE event_id=?', [eventId]);
      const old = await get('SELECT * FROM indexed_events WHERE event_id=?', [eventId]);
      const successAt = status === 'success' ? indexed_at : old?.last_success_at || 0;
      await run(`INSERT OR REPLACE INTO indexed_events
        (event_id,indexed_at,group_count,participant_count,last_error,status,last_attempt_at,last_success_at)
        VALUES(?,?,?,?,?,?,?,?)`,
      [eventId,successAt,new Set([...existingGroups.map(g => g.group_id),...incomingIds]).size,count.n,
        errors.join('; ').slice(0,2000),status,indexed_at,successAt]);
      await recordIndexRetry(eventId, errors.join('; '), indexed_at);
      await run('COMMIT');
      return { status, errors, groupCount, participantCount };
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }
  });
}

async function updateGroupResultQuality(groupId, rows) {
  await initPromise;
  const event = await get(`SELECT e.min_time,e.max_time FROM events e JOIN event_groups g ON g.event_id=e.event_id WHERE g.group_id=?`, [String(groupId)]);
  // Historical result quality must not hide ongoing or recently finishing events.
  const date = (event?.max_time || event?.min_time)?.slice(0, 10);
  if (!date || date >= new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10)) return { eligible: true };
  const quality = assessYunMatches(rows);
  await withWriteLock(async () => {
    if (quality.eligible) await run('DELETE FROM result_quality_exclusions WHERE group_id=?', [String(groupId)]);
    else await run('INSERT OR REPLACE INTO result_quality_exclusions(group_id,reason,updated_at) VALUES(?,?,?)',
      [String(groupId), JSON.stringify(quality), Date.now()]);
  });
  return quality;
}

async function queryExcludedResultGroups(limit = 10) {
  await initPromise;
  return all(`SELECT q.group_id,c.rounds FROM result_quality_exclusions q
    JOIN group_match_cache_status c ON c.group_id=q.group_id
    ORDER BY q.updated_at LIMIT ?`, [limit]);
}

/** 获取 DB 中赛事总数和更新时间 */
let statsSnapshot = null;
let statsInFlight = null;

async function getStats() {
  await initPromise;
  if (statsSnapshot && statsSnapshot.expiresAt > Date.now()) return { ...statsSnapshot.value };
  if (!statsInFlight) {
    statsInFlight = (async () => {
      // Storage counters use raw tables; search and coverage enforce Go-only filtering.
      // Scanning filtered participant views here starves I/O on multi-million-row databases.
      const [cnt, ts, pcnt, icnt, pts] = await Promise.all([
        get(`SELECT COUNT(*) AS c FROM events`),
        get(`SELECT MAX(updated_at) AS t FROM events`),
        get(`SELECT COUNT(*) AS c FROM participant_index`),
        get(`SELECT COUNT(*) AS c FROM indexed_events WHERE last_error = ''`),
        get(`SELECT MAX(updated_at) AS t FROM participant_index`),
      ]);
      const value = {
        eventCount: cnt.c,
        lastUpdated: ts.t,
        participantCount: pcnt.c,
        indexedEventCount: icnt.c,
        participantLastUpdated: pts.t,
      };
      statsSnapshot = { value, expiresAt: Date.now() + 30000 };
      return value;
    })().finally(() => { statsInFlight = null; });
  }
  return { ...await statsInFlight };
}

module.exports = {
  closeDatabase:async()=>{await initPromise;await writeLock;await new Promise((resolve,reject)=>db.close(error=>error?reject(error):resolve()));},
  initPromise,
  updateGroupResultQuality,
  queryExcludedResultGroups,
  upsertEvents,
  queryEvents,
  queryLiveEventCandidates,
  getPublishedGroupResult,
  getGroupResultContext,
  savePublishedGroupResult,
  queryEventsForIndex,
  getIndexRetryHealth,
  queryUnindexedEvents,
  getIndexCoverage,
  queryParticipants,
  queryParticipantsForGroups,
  getGroupRoster,
  queryPredictionHistory,
  queryEventGroups,
  queryPromotionCandidates,
  queryHeadToHeadCandidates,
  getGroupMatchCache,
  replaceGroupMatchCache,
  getLivePairingOverrides,
  replaceLivePairingOverrides,
  getEventNoticeCache,
  getIdentityNotices,
  getOperationalCacheHealth,
  replaceEventNoticeCache,
  upsertIndexedEvent,
  upsertEventGroups,
  replaceParticipantsForEvent,
  publishEventIndex,
  getStats,
};
