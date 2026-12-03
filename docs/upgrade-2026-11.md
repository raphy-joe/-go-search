# Review Items 1-11

Historical release notes. The name-disambiguation behavior in items 4, 9 and
10 was later removed. See [Player Queries](application-hardening.md#player-queries)
for current behavior.

## Implemented

1. Historical cold fetches validate indexed/fresh rosters, every required round,
   duplicate appearances, missing recorded games and unexplained interior gaps
   before publishing a cache. A severely truncated response cannot create the
   first trusted cache. Explicit forfeits and withdrawals remain supported.
2. Refresh eligibility and quality quarantine use event end dates. Active events
   remain eligible even when they started more than 45 days ago. The bounded
   hourly pass includes due ordinary refreshes as well as scheduled retries.
3. Equal-game-count disagreements between summary wins/losses and round results
   trigger one forced refetch of both feeds. Unresolved disagreement disables
   probability calculation rather than overwriting a fresh summary from old
   cached results. Additional newly completed games can still advance a summary.
4. Same-province contemporary strength conflicts with distinct unit/city evidence
   are separated. Ordinary progress and supported national-open travel retain the
   existing identity behavior; uncertain profiles still require user selection.
5. Sparse event group offerings no longer define provincial kyu ladders. Ladders
   have provenance and applicable dates; unknown ladders cannot manufacture a
   one-step promotion. Sichuan's ladder is the project owner's explicitly provided
   setting and is honestly marked as awaiting primary-source reverification.
   Hebei's historical ladder is sourced to its published 2017 provincial document;
   unlisted levels and current legal applicability are not inferred.
6. Shared historical fetches, live snapshots and prediction work use independent
   subscriber cancellation. One disconnect cannot cancel another user; shared work
   is aborted when its final subscriber leaves. Pending work remains bounded.
7. Empty live-event results preserve incomplete-directory warnings and do not
   assert that a province has no ongoing competitions after a partial failure.
8. Mixed dan groups are not assigned the lower dan number as a strength baseline.
   Byes, forfeits and unresolved boards do not count as competitive graph samples.
9. Strength sample sufficiency includes competitive coverage, distinct opponents,
   freshness and multiple events, and is not called statistical confidence.
   Predictions expose Monte Carlo sampling error separately from unresolved tie
   bounds. Equal strength remains the default. An explicitly experimental historical
   prior mode uses identity-anchored, pre-event 180-day records, requires two events
   and eight games, and falls back to 50/50 without two usable player priors.
   Non-Swiss options require published future pairings. Repeated meetings contribute
   repeatedly to opponent scores. The backtest compares both models on identical
   hidden final rounds, uses event-date holdout cohorts and reports tie-aware top-N
   Brier bounds and reliability bins. It does not claim calibration or improved
   accuracy from a small convenience sample.
10. Search/H2H have all-history and custom-date ranges. Full promotion history is
    a fresh identity check, not an automatic name-only merge. Group changes update
    URLs/titles and clear stale player/scenario state. Manual total rounds are
    group-scoped by default with an explicit all-group option; confirmed event
    rounds remain a lower bound. Manual outcomes bind to bout/opponent. Visible
    tabs refresh selected data and show age, pause during editing/in the background,
    and never initiate an unconfirmed province search. Prediction pages collapse
    secondary settings and prioritize player, actual opponent and top-N results.
    Native autocomplete and new-tab navigation remain unchanged.
11. Task journals, optional monitor/webhook delivery, verified offsite-copy and
    restore-drill commands, reproducible release/rollback tooling, graceful shutdown
    and a local mixed read/write load smoke are implemented. See operations.md for
    configuration and the production migration caveats. No scheduler, offsite
    provider or notification destination is silently activated.

## Boundaries

- No server deployment, Git push, domain/TLS/server-account changes in this task.
- Strength still uses 180 days; no nineteen-road source is reintroduced.
- Unpublished pairings exist only inside probability simulation, not the opponent UI.
- Promotion results show the path only, not derivations/confidence.
- Unknown provincial rules are left unknown; association rules are not invented.
- Archived source copies and expanded official-rule verification remain necessary
  before treating every province/date as fully supported.
