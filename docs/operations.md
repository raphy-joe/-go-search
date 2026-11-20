# Go-Search Operations

## Scope

These commands are local tools, not enabled production services. No webhook,
offsite destination, scheduler, server account, domain or TLS configuration is
created automatically. Load environment variables through the service manager
or shell; `.env.example` is documentation, not an automatic dotenv loader.

## Persistent Tasks

Crawler/indexer runs write atomic snapshots into `DATA_DIR/tasks`. Each run has
its own ID, counters and a ten-second heartbeat. Administrative operations status
reports the last 30 runs. A running snapshot older than 90 seconds is reported as
interrupted, not completed. Retry eligibility remains in SQLite; restarting does
not blindly replay a previously completed publication. Interrupted task records
are evidence of the interruption, not a guarantee of exact-page resumption.
Progress-file errors are logged once per run; do not ignore disk-full messages.

## Monitoring

Run `npm run ops:monitor` every minute from an independent host scheduler. Set
`OPS_ORIGIN` and the existing `ADMIN_TOKEN`. Public origins must use HTTPS; for
the current IP-only deployment use a loopback SSH tunnel. The monitor does not
weaken this existing restriction. `OPS_ALERT_WEBHOOK` is optional and HTTPS-only.
Its JSON contains only service alert codes, severity and route names, never
player names or search queries. Identical alerts are suppressed for an hour;
changes and recovery are notified immediately. Failed delivery is retried on the
next invocation because the notification state is not committed on failure.
Keep scheduler invocations serial, for example with Linux `flock`.

The monitor itself must be supervised: an alert script that never runs cannot
detect its own host disappearing. Test alert delivery and recovery before relying
on it. Configure disk-space/host-availability alerts in the host monitor as well.

## Backups and Restore Drills

Run `npm run ops:maintenance` daily, outside the HTTP process. `BACKUP_ROOT` holds
timestamped, exclusive directories. SQLite `VACUUM INTO` creates a consistent
online copy; SHA-256, integrity, full schema and all application table counts are
verified. Format-1 backups remain readable. New manifests include formal results,
retry queues and quality exclusions rather than a fixed subset of tables.

Set `BACKUP_OFFSITE_ROOT` to an explicitly mounted destination on another host or
storage service. A different directory on the same disk is NOT an offsite backup.
Copies are rehashed and inspected before success is reported. No cloud upload
credentials or provider is assumed. Set `BACKUP_DRILL_ROOT` to a separate directory
to restore every backup into a new, exclusive test directory and verify it again.
The maintenance script never overwrites the live database and never deletes old
backups. Configure retention and capacity alerts externally after selecting an
appropriate retention policy; keep independently retained offsite copies.

Manual commands:

```sh
node scripts/backup.js backup /shared/data/yunbisai.db /backups/NEW_BACKUP
node scripts/backup.js verify /backups/NEW_BACKUP
node scripts/backup.js offsite /backups/NEW_BACKUP /offsite/NEW_BACKUP
node scripts/backup.js restore /backups/NEW_BACKUP /restore-drills/NEW_DRILL
```

Task journals, environment files, PM2 settings and manual rule JSON are outside
SQLite. Retain them separately with the tested Git commit and deployment config.
To restore production: stop the app, verify a backup, restore into a fresh
directory, point `DATA_DIR` at it, start, run the smoke test, and verify actual
queries. Never replace an open SQLite file or copy only its main file while WAL
writers are active.

## Reproducible Releases and Rollback

`scripts/release.sh` is a Linux operator tool. It has NOT been executed against
production by this change. It requires Git, tar, realpath, Node >=22, npm, PM2,
curl and a working C++ build toolchain for sqlite3 when prebuilt binaries do not
match the installed runtime. Do not install native modules on Windows and copy
them to Linux. It uses the lockfile via `npm ci`, backend tests, isolated smoke,
an online database backup, atomic current-release symlink switching, health checks
and a code rollback trap. Readiness must return the expected full release SHA,
so an older process answering the same port cannot satisfy deployment readiness.
Keep the Node interpreter consistent across PM2 and npm.

Use a dedicated release root such as `/opt/go-search-releases` containing
`releases/<full-sha>` and `current`. Do not point it at the existing flat checkout,
`/`, the source checkout or the shared data directory. Set `SOURCE_REPO` to a
local checkout containing the tested commit and `DATA_DIR` to the shared database
directory outside every release. The current `/opt/go-search` installation needs
a planned one-time PM2 migration to `ecosystem.config.cjs`; do not silently run
this tool over its existing process configuration. Preserve its environment,
port and admin token. First activation has no prior symlink to auto-restore, so
retain the old PM2 configuration and rehearse its recovery command beforehand.

```sh
export RELEASE_ROOT=/opt/go-search-releases
export SOURCE_REPO=/srv/go-search-source
export DATA_DIR=/srv/go-search-data
export PORT=3000
bash scripts/release.sh deploy FULL_TESTED_COMMIT
bash scripts/release.sh rollback FULL_PREVIOUS_RELEASE_SHA
```

Rollback restores code, NOT database contents. Current changes are additive or
read-path changes, but any future destructive schema migration needs a separate
compatibility/recovery plan. Retain at least the previous two complete releases.
Do not reuse a partially installed release directory after installation failure.

## Verification

```sh
npm test
npm run test:browser
npm run test:smoke -- --local
npm run test:load
npm run ops:upstream -- --output=work/upstream-report.json
node scripts/backtest.js data/yunbisai.db work/NEW_BACKTEST.json
```

`test:load` starts an isolated server with synthetic data, concurrent real HTTP
searches and a separate SQLite writer. It never load-tests production or the
upstream. Its latency is not a commercial capacity promise; repeat with realistic
data and query mixes in staging before raising limits. SIGTERM/SIGINT drains HTTP,
stops crawl/index requests, flushes task state and closes SQLite, with a 20-second
deadline. PM2 should allow more than 20 seconds before forced termination.
