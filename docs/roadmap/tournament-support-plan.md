# Tournament support implementation plan

Phases 1–6 are implemented. The entry and recovery rehearsal uses synthetic staging data. CT World Cup 2027 is the first acceptance scenario. Admins will enter the event details and supplied logo in Database Manager during the release rehearsal.

## Design decision

A tournament belongs to a host league for discovery, branding defaults and track eligibility. Its tournament ID owns its registrations, schedule, results and statistics. A CTC-wide query must exclude even completed CTC tournaments. A player can race for a club in CTC, a regional team in CTWC and another team in a second tournament at the same time.

Preserve global player and team IDs, friend codes, aliases, tracks and the entire match scoring chain. Generalize the existing participation rows to support either a division or a tournament. This keeps one path from race to match to team and player. Creating a synthetic season would expose the event to season selectors, league totals and maintenance jobs. Separate tournament result tables would duplicate scoring, corrections and analytics.

The first release composes a round robin and a seeded single-elimination bracket. Allow either stage alone. Use typed settings, round overrides and explicit slot sources. Add new stage types when an actual format needs them. Keep CTWC out of application conditionals.

## CTWC 2027 rehearsal

Create a CTC tournament, set the field to eight, register eight entries, then generate or enter the official schedule. Build the bracket first. The preview below uses the default fixed paths. The builder offers reseeding for the semifinals.

| Round | Pairings | Resolution |
| --- | --- | --- |
| Round robin | Each pair meets once, all fixtures labeled M1 | 28 matches, seven per team, scheduled independently |
| Quarterfinal A | Seed 4 vs seed 5 | First to two wins |
| Quarterfinal B | Seed 3 vs seed 6 | First to two wins |
| Semifinal A | Seed 1 vs winner of QF A | First to two wins |
| Semifinal B | Seed 2 vs winner of QF B | First to two wins |
| Final | Winners of SF A and SF B | First to two wins |

Seeds 1 and 2 advance directly to the semifinals. Seeds 7 and 8 finish after round robin. If seeds 4 and 6 win, fixed paths give 1 vs 4 and 2 vs 6. Reseeding gives 1 vs 6 and 2 vs 4. Five series produce 10–15 playoff matches, or **38–43 matches overall** assuming decisive playoff matches and no placement series. A bye creates zero matches, wins or player appearances. A 2–0 ends the series immediately.

### CTWC rules and setup defaults

- **Group standings** — Reuse the league table and its general ranking path. Apply league standings points (3 win, 2 draw, 1 for a loss by 20 or fewer, otherwise 0), then wins, draws, fewer losses, head-to-head among tied teams and overall score differential. Use the same configured points for the head-to-head calculation. Enable the confirmed 20-point close-loss bonus for CTWC. Keep the threshold configurable for other tournaments. Check the preview against official standings before confirming seeds. If a tie survives all criteria, keep the shared rank and require a recorded admin decision before assigning affected seeds. Alphabetical display order cannot settle qualification.
- **Draw** — Preview the proposed quarterfinal slots, semifinal feeds and optional third-place series as editable settings. Default the placement series off. When enabled, feed the two semifinal losers into a separately dated series with its own best-of. Keep the championship final as the only source of the champion.
- **Official results** — Use the existing league handling for group draws. CTWC playoff matches require a winner. After 12 races a tie extends the same match by one four-race GP at a time until decided. Accept the complete official document once, with all GPs, one series win and one match number. Include every recorded race in role totals and averages. Only official results are uploaded. Leave replay scheduling, track policing and adjudication of unofficial attempts to the organizers.
- **Rosters** — CTWC requires registration. Admins control additions, removals and corrections. Default to one active regional entry per player within the event. Check membership as of the fixture so later edits preserve previous appearances. Keep league roster registration optional.
- **Calendar** — Reuse the circle method in `schedule_format.py` to enumerate pairs and repeat for a second meeting when configured. The division validator currently accepts single round robin only for historical schedules. Preserve league validation. Let admins assign host, away and time independently in a matrix or dated list. Permit multiple simultaneous fixtures and uneven daily loads. Flag a team booked twice at the same time. Show per-team and overall counts by date or selected window. Check coverage and repeated meetings. Allow bulk round dates, pairing overrides and optional start times per series match. Record the event zone and store exact times in UTC. Rescheduling keeps the fixture ID.
- **Indivs** — Open on Round robin. Offer each configured round (Round robin, QF, SF, Finals and any placement round) and Total. Reuse league scoring and the two-thirds participation threshold per role against that team's actual races in the selected scope. Include extra GPs, exclude byes and unplayed matches, and recompute combined averages from race totals. Keep thresholds configurable.

### Fixture identity and numbering

Round robin is one competition round. M1 means the first meeting of a particular pair, M2 their second meeting in a double round robin. Every CTWC 2027 group fixture is M1, including all seven England fixtures. A team can play several M1s on the same day. The official fixture assigns the meeting number before upload. Rescheduling and out-of-order entry preserve it. Use the stable fixture ID and enforce uniqueness by event, stage, unordered entry pair and meeting number. Swapping host and away preserves this identity.

In QF, SF and Finals, restart at M1 for each series. Allow M2 and a deciding M3 for Bo3. Resolve the series from its stable pairing ID and validate the two entries. A group meeting has no effect on playoff numbering. Keep generation passes and calendar grouping internal. The existing league match-number occupancy check would reject multiple M1s for one team, so use tournament pairing validation for this path.

## 1. League isolation and baselines

Phase 1 is implemented against the existing season-owned schema. The public URL, editor, review, archive and administrator paths reject explicit tournament selection before league defaults take effect. The league selector keeps its existing CTC API default and the site's stored league preference. A legacy match link can omit its host. Any supplied league, season and division must match the requested result. Active league links pass the host. The browser blocks ambiguous competition links before mounting a league page.

### Read and write audit

| Path | Ownership and behavior |
| --- | --- |
| Division statistics, regular and playoff lists, standings, indivs, audit, schedule and editor rosters | `stats_queries._get_scope` resolves a season under its league and a division under that season. It retains the host on the resolved scope. Existing division queries use the resulting IDs. The editor catalog resolves team entries through the season and division. |
| Career, role and track dashboards, head-to-head, streaks and aggregate-only results | `competition_scope.league_match_filter` requires the match's season to belong to the selected league for all-season and filtered queries. Track analytics also checks the catalog owner. Secondary race and penalty queries use the already selected match IDs. |
| Profile IDs, directories, branding and naming | Dashboard IDs require a registration in the league. Unplayed registrations stay out of statistical directories and appearances. Season logos respect the host, while global default logos, canonical identities, friend-code registration and admin identity lookup stay shared. Alias fallbacks use the last observed match's league or an unscoped catalog name. |
| Direct match links, management, manifests, edits and deletion | Match ownership follows the season join. Check explicit host selectors, protect the edit against reassignment across leagues and recheck deletion under lock. Management lists join seasons and can intentionally span both leagues for admins. |
| Setup, submission, approval and replay | Reject tournament fields and conflicting hosts in league documents and envelopes. Check the entire historical JSON array against its host folder before creating records. Existing source hashes, review fingerprints, accepted objects and duplicate checks retain their league paths. |
| Admin reports, exports, health and maintenance | Catalog identity lookups and database integrity checks intentionally span the database. Database health's raw match/team, race count and review-status queries count global records. Archive reconciliation and repair work by source ID and storage key. The schedule backfill uses divisions joined to seasons. Preserve these distinctions when adding event ownership. |
| Browser state | URL-based cache keys include the league for competition queries. Match history sends the host on detail and recovery reads, and cancels stale detail requests. Unsupported event links stop before opening the league editor or loading its draft. |

### Verification record

The local PostgreSQL development database contained 250 CTC matches and no GSC matches. Compared 33 successful CTC requests with the pre-change revision using read-only transactions. The default, all-season and explicit S2/D1 responses matched byte for byte after stable JSON key ordering. Captured complete responses, counts, timings and PostgreSQL EXPLAIN plans privately using [the capture script](../../backend/scripts/capture_league_baseline.py). The recorded SELECT count across those requests changed from 250 to 223. Canonically named players skip redundant fallback queries. [Reproduction instructions](../../backend/scripts/README.md#league-regression-snapshots)

An isolated PostgreSQL fixture reused the same S1/D1 codes, teams and players in CTC and GSC. All 33 synthetic GSC responses and 32 of 33 synthetic CTC responses matched. The one deliberate change removed eight GSC races from the CTC career track report when the fixture referenced the wrong league's track. The four CTC races remained. Tests also cover IDs, roster history, mixed uploads and URLs.

### Schema migration gate

**Phase 3 implemented.** [Revision 0023](../../backend/migrations/versions/20261226_0023_tournaments.py) adds the tournament, revision and pairing tables. It validates existing season and division keys before allowing tournament ownership. League reads require null tournament ownership. The private editor resolves host and slug under admin authentication and scopes its transaction to the resolved tournament ID. The editor saves a versioned snapshot and audit record under a revision lock. In Database Manager, select **Tournament Setup** in either league to edit branding, field size, time zone, order, team overrides and registrations. A partially filled field can be saved and reloaded.

**Restore and compatibility rehearsal.** Used PostgreSQL 18 in a disposable container. Restored the local CTC backup, advanced it to 0022, and imported an isolated GSC S2/D1 example. The copy included earlier GSC S15 rows. For the comparison only, lowered the empty CTC S4 season's sort number in both copies so the baseline script could open a populated default division. Backed up that fixture, restored into a separate database, and applied 0023. Ran the previous readers on the widened schema before creating drafts. All 66 normalized responses matched. One CTC player directory team list had a different order. Keep old writers drained before any event result writes. Recovery uses the pre-change backup and a scope-aware build.

**Isolation results.** The restored fixture retained 251 league matches, 251 sources, 73 team entries and 533 player registrations. All foreign keys validated. The ordered match IDs, source links, raw JSON digests and source hashes matched. Created CTC and GSC private cups with the same slug, team, tag and player. Direct SQL fixtures added one match per event with the same label and shared track. Each verified scope saw its own match. [PostgreSQL and HTTP coverage](../../backend/test_tournament_setup.py) exercises authentication, host mismatches, revision conflicts, independent edits, media and invalid cross-owner links. [Browser coverage](../../frontend/e2e/tournament.spec.ts) exercises draft selection, registration, reload and revision updates.

All 33 CTC and 33 GSC league responses matched the pre-migration capture byte for byte after stable JSON key ordering. Setup catalogs also matched. An explicit match-team ID sort stabilized playoff score ordering. Captured query counts remained 228 for CTC and 215 for GSC. Reviewed the response plans. PostgreSQL scanned 75 rows and sorted one registration for the GSC draft in under a millisecond. Recheck against a staging-sized field before tuning indexes. Health findings and league table counts matched, including 11 existing player identity findings and one orphan archive file. There were zero missing objects or hash mismatches with the combined fixture archive. Replay skipped the duplicate GSC source and archive repair found no pending objects.

**Rollout boundary.** Apply 0023 before deploying readers that reference tournament ownership. Keep tournament publication, public selection and result ingestion disabled. The definitions store draft settings and the schema reserves pairing and submission ownership. Phase 4 builds the draw. Phase 5 adds event document normalization, pairing-specific storage keys and fingerprints, eligibility checks and acceptance. Use tournament ID in public cache and editor keys when Phase 6 introduces event selection. Rehearse publication and rollback in staging in Phase 7.

## 2. Storage and protection of existing data

Use Alembic and PostgreSQL under ADR 0002. Keep existing primary keys, source hashes, entry links and league documents. Stage the changes as follows.

| Area | Proposed change |
| --- | --- |
| Tournament | Store stable ID, host league code, unique host/slug, name, short name, logo reference, accent color, time zone, visibility/lifecycle, field size and revision. Keep published slugs stable. |
| Team and player entries | Widen `team_season_entries` and `player_season_entries` in place. Add tournament ID and allow season/division to be absent together. Use competition-neutral names in new domain code. Require unique tournament tag and one registration per selected team identity per event. Keep player uniqueness per entry. |
| Source and result | Give `source_files`, `matches` and `playoff_series` the same ownership rule. Preserve match-team, match-player, race, penalty, table and unaccounted score links. Include tournament and pairing identity in cleaned documents, storage paths and fingerprints. Retain global source uniqueness. |
| Tournament construction | Store a versioned definition for rules and round settings, published pairings with stable IDs, round/order, dates and two source slots, and a confirmed seed list tied to the standings revision. Track draft edits separately from the published revision. |
| Match linkage | Link tournament regular matches to a pairing, unique per pairing. Link each tournament playoff series one-to-one to a bracket pairing. Preserve existing unique series match numbers. Use the existing series participants for resolved entries. Derive wins from accepted matches. |
| Review and presentation | Persist tournament reference and pairing context on submissions for filtering and revalidation. Reuse media storage for tournament assets and optional entry logo overrides. Keep league season logo rules scoped. |

Enforce exactly one owner with explicit null checks on both branches. Validate legacy season/division consistency before strengthening constraints. Use composite foreign keys for tournament-owned relationships, including pairing, source, series and entries where linked. For indirect links such as match teams, enforce same-owner joins with database constraint triggers where ordinary foreign keys cannot express the check. Check player membership against the actual match team. Block conference links on tournament entries. Enforce tournament-only stage values and unique round/series numbers within event. Preserve league semifinal/final limits and existing regular/playoff metadata checks. Resolve how tournament special results fit the existing regular-only constraint before enabling them.

Index event-scoped joins, pairing lookups and uniqueness keys. Inspect PostgreSQL plans before adding more indexes. Avoid a second results store or a persisted copy of computed standings. Keep the current division schedule document intact. Store tournament pairings once for both schedule and bracket.

**Migration order:** take a backup and test restore. Add tables and nullable references first. Deploy league filters and compatible readers while writes are disabled. Validate constraints and relax required season/division columns only after all readers understand both shapes. Check row counts, foreign keys, duplicate keys, source fingerprints and sampled match documents before and after. Rehearse rolling deployment and drain older writers before enabling tournament imports.

## 3. Deliver roster management independently

Phase 2 delivers league roster management in **Database Manager → Competition Setup → Teams by division → Manage roster**. Select the host league, season, division and exact team entry. After creating a team entry, the directory opens its roster. Admins can also manage any existing registered team, including sibling entries.

1. Search the shared player directory by name, alias or friend code and select a specific identity, or paste up to 100 twelve-digit codes. Preserve leading zeroes and accept common dash variants. The preview identifies valid players, repeated identities, existing registrations, unknown or malformed codes and competing entries in the same division.
2. Select the valid rows and confirm. The server resolves ownership again, locks selected players and rechecks memberships in one transaction. It reports added, unchanged and rejected rows and audits changes by team entry and player ID. If a player is unknown, explicitly create a player in the panel or link the code to an existing player under Alias Management. The paste remains available for another preview.
3. The nullable `PlayerSeasonEntry.roster_active` records automatic discovery (null), manual registration (true) or removal with history (false). Existing rows retain automatic discovery. Manual additions immediately appear in the match editor. Directory and appearance calculations require a recorded debut. An import fills missing first seen and updates last seen. Corrections and deletions recompute provenance and retain active registrations when the last appearance disappears.
4. Removing an unused registration deletes just the entry. Removing a player who has played keeps their history, hides them from current editor suggestions and allows reinstatement on the same entry. Admin audit timestamps record membership changes. An active registration with another team in the same division must be resolved before a manual transfer. A different division, season or league has independent membership. League imports still accept unregistered players and discover their participation.

**Tournament integration** — Private drafts now support player registration by team. For binding rosters, store fixture-effective intervals, preview historical conflicts before backdating, and block acceptance until the admin corrects eligibility and revalidates the document.

Create or select the canonical team using existing identity tools. Default the name, tag, color and logo from the intended identity, with event overrides stored on the entry. Do not infer identity from a shared tag or create a permanent host league tag for a regional team automatically. Resolve logos by override then canonical default. Validate that tournament edits cannot overwrite league presentation.

## 4. Configure and publish the event

Extend the admin Database Manager beside Competition Setup. Allow setup from either league mode. Keep the selected event visible throughout setup. Reuse existing administrator authentication, audit, preview, revision checks, logo upload and publish patterns.

- **Details** — Host, name, slug, supplied logo, accent with contrast preview, field size, time zone and status. Drafts are admin-only. Published events show Upcoming, In progress or Completed.
- **Entries** — Fill the preset field, assign starting order, manage rosters and preview team presentation. Allow incomplete drafts. Require a complete field for final construction.
- **Format** — Select stages in order. For round robin configure meetings per pair, standings points, tie-break order and qualifiers. For elimination configure field, seed placement, byes, round labels and odd best-of per round, including Bo1. Support direct seeding for elimination alone. Save rule identifiers and validated values, never executable expressions.
- **Calendar** — Reuse the circle method in `schedule_format.py`, with idle slots for odd fields. The division validator currently accepts single round robin only for historical schedules. Add tournament generation and validation around the shared pairing logic and preserve that league rule. Allow entering the official pairings and order manually. Check pair coverage, repeated entries, byes and home designations. Set round dates or windows in bulk and override a pairing or individual match time. Keep dates separate from match identity.
- **Preview and publish** — Render the same table, schedule and bracket used publicly. Show counts, missing seeds, rule errors and changes from the published revision. Save by expected revision. Freeze occupied slots and their dependencies. Permit audited date changes without renumbering.

Keep the tournament rules in one backend module with small operations to construct pairings, resolve participants, validate a result and project the current bracket. Reuse scoring and ranking calculations from `standings_service.py` where rules match. Pass explicit points, bonus thresholds and ordered tie-break criteria so league defaults cannot decide tournament seeds. Use the existing individual role and eligibility calculations with event settings.

For Q qualifiers, use the smallest power of two at least Q. Award the highest seeds the difference in byes. Build seeded slots in mirrored order and collapse idle first-round pairings to direct advances. Allow reviewed slot overrides. Validate 2 ≤ Q ≤ field size, unique seed use, earlier-round references, no cycles, no duplicated advances and one final. Require Q−1 championship series plus any configured placement series. Allow loser sources for placement slots and include those dependencies in correction previews. Preview 4, 6 and 8 qualifiers and an odd round-robin field.

### Choose advancement after building the bracket

Inspect the constructed draw after generation or structural edits. Offer **Fixed paths** (default) or **Reseed** inline on each round where at least two contested pairings draw from a common seeded field and prior results can change which survivors meet. Include direct advances in that field. Skip initial seed placement, a lone final and rounds with locked opponent assignments. Revalidate saved choices after rebuilding and flag invalidated choices before publication.

- **Fixed paths** — A slot points to an entry, finishing seed or previous series winner. Resolve each slot as soon as its source is decided. One semifinal can open while the other quarterfinal is pending.
- **Reseed** — Save the round policy and its incoming sources. Wait for all required winners, include teams advancing by bye, sort by original confirmed seed and pair highest with lowest, then second highest with second lowest. Assign in stable series order. Preserve pairing IDs, dates and best-of settings. Show “Seed 1 vs lowest remaining seed” and “Seed 2 vs other qualifier” for CTWC until both quarterfinals finish. Use a shared round label in place of misleading fixed connectors. Resolve the entire round together for the bracket, schedule and editor.

Show provisional standings during play. Confirm seeds after all required results and ties are resolved, with audited adjudication for unresolved ties. Never persist a placeholder team. Lock structural changes once results depend on them. If a correction changes a confirmed qualifier or winner, preview affected descendants. For reseeding, recompute the entire dependent round because one upset can change both opponents. Block the change while incompatible accepted results exist. Require explicit reviewed correction of those results in reverse dependency order. Preserve original archives and invalidate stale pending submissions for revalidation.

### Phase 4 implementation record

In Database Manager, open **Tournament Setup** under either host, register the entire field, and save. Choose **Schedule & standings**. The fixture editor works against the tournament ID, its current revision and one saved set of registrations.

1. **Format** selects one or both stages. Set meetings, qualification count, points and tie-break priority. Generate the draw to apply stage changes. Generation replaces the working draw and its dates. Save incomplete group pairings as a draft, or reset a saved private construction to change the entered field.
2. **Calendar** supports generated and manual meetings, ordering, host swaps, multi-selection, fixture windows, series overrides and daily loads. Admins enter event-local times. The preview resolves each instant to UTC and shows the viewer's local time. Repeated or skipped local times need an explicit valid offset or a different time. Moving a fixture retains its pairing ID.
3. **Bracket** sets names, best-of values, slot overrides and reseeding. The round policy operates on the original seed numbers. Direct advances create no series. Fixed paths open independently. Reseeding waits for the complete incoming pool. Optional placement follows the semifinal losers.
4. **Standings** reads accepted results in bulk and reuses league scoring and ranking. Shared ranks require a reviewed order and rationale to resolve affected seeds. Confirmation records the reviewed revision, identities and admin decision. The private rehearsal can project alternate results, corrections or trial seeds without storing a result or confirming any advances.
5. **Review** shows missing pairings, counts, published changes and the pending seed state. Publication checks the preview against the event, revision, draw and accepted results. It locks structural changes. Admins can preview and publish changes to unoccupied dates with an audited reason. Publication at this stage fixes the admin definition. The public pages and import paths follow in later phases.

[Rules tests](../../backend/test_tournament_format.py) cover the eight-team example, 28 unique meetings, seven per team, six synthetic calendar windows of 4/4/5/5/5/5, the nine-team field, repeat meetings, time conflicts, the 20/21 threshold and reviewed ties. Six qualifiers yield five series and two direct advances. A 4 and 6 upset rehearsal gives 1–4 and 2–6 on fixed paths and 1–6 and 2–4 under reseeding. Only the semifinals offer the choice. Also checked pending results, a corrected quarterfinal, changed dependencies, a completed sweep, a deciding game and playoff draws.

[PostgreSQL and route checks](../../backend/test_tournament_setup.py) cover stable IDs, stale revisions, publication, confirmed seed snapshots, simulated corrections and date edits. [Browser checks](../../frontend/e2e/tournament.spec.ts) exercise the reviewed publication workflow and event versus device clocks. The rehearsal used generated pairings and example dates. The organizer calendar and official partial table still need the Phase 7 comparison. The 3–0, +39, six-point example uses two points per win. Under the three-point default, three wins award nine. Confirm the intended rules against the organizer table before release.

## 5. Enter and review matches

Extend `frontend/src/features/match-editor`, `match_editor_catalog.py`, match review, upload, import and `acceptance_service.py` through their existing entry points. Retain race editing, role handling, substitutes, penalties, image import, track aliases and score validation.

Tournament mode fixes the host and event in the editor. Choose round → pairing → match. Prefill team entries, rosters, label, number and known date. For round robin derive M1 or M2 from the selected fixture. For playoffs show the series and next playable match. Offer only resolved, playable slots. Explain why a future slot is unavailable. Preserve the existing league editor and legacy JSON. Tournament documents carry a stable event key, pairing key, round and meeting or series match number plus the usual race payload. League and tournament metadata are mutually exclusive.

Use the published round rules in `matchJsonEditorValidation.ts` and `review_queue.py` so valid playoff extensions of 16, 20 or more races in complete GPs pass the usual race-count check. Preserve league warnings. Verify editor round trips, GP splits, penalties, image entry, storage and match detail beyond 12 races. Reject a tied CTWC playoff final score after penalties. Validate the submitted official result without simulating extra matches.

Require an explicit matching tournament route for validation, submission, admin import and edits. The server verifies the route against the document, host, published construction and authenticated permissions. Normal league entry must reject tournament documents. Never silently convert a pasted document. Scope editor autosaves and clear incompatible selections on navigation. Show event and round in review and link to the correct editor.

Recheck on acceptance under a pairing/series lock, including revision, team entries, 5v5 rules, eligibility, track catalog, duplicate slot, earlier games, result type and clinch status. Reject out-of-order games, a third match after 2–0, unresolved opponents and cross-event references. Commit the result and progression together. Concurrent accepts for the same slot yield one result. A retry returns the existing outcome or a clear conflict. Use the established staging, archive promotion and reconciliation flow under ADR 0004. Apply the same validation to replacements, manual results, bulk replay and maintenance paths. Preserve old league fingerprints.

Export and restore event definitions, published fixture IDs, confirmed seeds, branding, registrations and administrative decisions alongside the accepted archive and registries. Restore these dependencies before replaying match documents in progression order. Verify reconstruction on a blank staging database, including a team with zero appearances.

### Phase 5 implementation record

**Entry and review.** Open **Enter match** on a published event in Database Manager. The editor URL uses `/json-editor?league=ctc&event=cup-draw`. The server resolves that host and slug before exposing a draw. Select a round and pairing to load the next official game. Group fixtures show the pair’s meeting number. Each playoff series starts at M1. The editor displays the scheduled time, supplies registered participants and uses the same race, substitute, role, track and image controls as the league editor. Browser session drafts include the event, pairing, revision, game, sides and submission. Uploaded and queued documents retain their tournament identity.

**Approval.** The event route prefix is `/api/tournaments/<host>/<slug>` for entry, preview, review submission and receipts. Administrators use `/api/admin/tournaments/<host>/<slug>` for the review queue, approval, direct import, roster changes, corrections and withdrawals. The accepted result owns the source, both side records and all race facts. The Phase 4 engine reads these rows to calculate advancement. It runs again in the same transaction after writing. An event row lock serializes concurrent approvals and draw edits. Invalid changes roll back. The league importer, generic archive scan and league editor reject event identity. Recovery uses the same published-slot checks and race writer.

**Registration and corrections.** Preview dated registration changes with explicit time zone offsets. The start is inclusive and the end is exclusive. The server checks prior appearances and reports conflicting result IDs. Revalidate pending entries after changes. For a correction, open the event review queue, expand **Accepted matches and corrections**, select the result and supply the reason. The server checks the archived fingerprint and projects downstream results before accepting the replacement. Withdraw dependent results from the latest game backward. Reopen group seeds with an audit reason if the correction affects confirmed standings. The archive keeps superseded documents. The existing maintenance job uses the owning event to repair failed promotions and expire queue objects.

**Recovery rehearsal.** Export a trusted bundle with the following command using the configured database, accepted storage and media providers. Use private storage for the bundle because it contains registration data and audit records.

Use a separate private directory per event. Create it before export. Export creates `tournament.json` exclusively in that directory. Restore reads the same file. For an existing backup, place it there as `tournament.json`.

```sh
export TOURNAMENT_RECOVERY_DIR=/private/staging/cup-draw
python backend/scripts/recover_tournament.py export ctc cup-draw
```

For recovery, select a fresh staging database with its own archive and media roots. Apply Alembic head and run the following command on that target.

```sh
export TOURNAMENT_RECOVERY_DIR=/private/staging/cup-draw
python backend/scripts/recover_tournament.py restore ctc cup-draw
```

The staging loader preserves registry IDs, event definitions and revisions, schedule, pairing and series IDs, confirmed seeds, logo references and uploaded media, eligibility history and audited decisions. Original actor IDs remain in the decision metadata. Replay checks the content hashes and event owner before applying group meetings and then the recorded playoff games in progression order. The loader rejects registry collisions. It supports one event per empty restore target. Keep the normal PostgreSQL and immutable object backups for the complete installation.

**Verification.** All 293 backend tests passed on disposable PostgreSQL. TypeScript, the production frontend build, Ruff and scoped Biome checks passed. Checked the development container at 0020 with 250 CTC matches. The repository's separate local test listener reported 0023. Created a disposable database from the 0020 dump, upgraded only the copy to 0023, and used new schemas for both hosts. The staging rehearsal used real Flask routes and PostgreSQL, including mixed-owner database checks, a previewed draw with 28 playable meetings, queue claim, rejection and receipt, concurrent duplicate approvals, stale revisions and fingerprint rejection, roster conflicts, a sweep, a deciding game, a penalty reversal, a dependent semifinal and withdrawals in reverse order. Tests verify 16- and 20-race documents and reject final ties. Forced an archive promotion failure and repaired it from accepted JSON.

The isolated fixtures share teams, players and friend codes across both hosts. All 33 league responses per host matched before and after event imports, including identities, match detail, rosters, track analytics and standings. Recovery migrated empty PostgreSQL targets to 0023, replayed into new local storage and checked membership and draw IDs. The CTC replay contained 35 current results, one retained earlier source, 424 races, 4,240 player-race rows and 25,864 finish points. Per-player counts and scores matched the original. GSC replay retained eight registrations including six teams without a result. Browser tests cover slot selection, history, return to league mode, draft isolation and a 20-race, five-GP review round trip. The HTTP tests use PostgreSQL. The editor browser tests intercept the event API.

**Open staging checks.** No organizer calendar or official standings attachment was found in the repository. The 2027 times remain synthetic. Three wins earn nine points under the default. The 3–0, +39, six-point example needs a configured two-point win. Confirm the scoring rule with the organizer. The desktop Chromium regression run passed 127 of 135 cases. All eight failures also reproduced on the unchanged Phase 4 commit with the same disposable fixture, including league standings, audit, aliases, upload validation, team track filters and unaccounted-result views. Recheck with the expected browser fixture set and real organizer material before release. Production storage and a live organizer session remain staging tasks.

## 6. Shared public pages

Tournament selection belongs to the home page, above the Twitch viewer. Use the same home links, header, statistics routes, standings, schedule, match history and editor as the host. A selected tournament supplies the logo and replaces the league switch with Exit tournament mode. Selection is URL-owned, for example `?league=ctc&tournament=ctwc-2027`. Preserve prior host filters across navigation and restore them on exit.

### Phase 6 implementation record

The existing standings page shows the regular season or group table, head-to-head grid, individual averages, qualification preview and playoff cards. The Round selector changes the individual leaderboard independently. Role eligibility uses actual team race counts in that scope, including overtime. League postseason and combined options read the recorded series. Event rounds come from the published format. Public match detail verifies host, slug and result and feeds the standard Match History screen.

The schedule uses the existing fixture tables. League weeks precede configured postseason rounds. Participants are pending until recorded regular fixtures are complete. Tournament fixtures use a group block followed by configured rounds. Public fixtures may project unambiguous seeds after all group results are official. Shared places wait for the ruling. This projection never confirms seeds or opens entry. Series advancement and sweeps follow accepted results. The standings preview remains available during the regular season and group play.

Published event reads use the verified event owner and published calendar. Tournament directories, player results, roles, matchups and tracks use tournament participation. Player and team links retain scope. Detailed analytics reuse the dashboard shell with scoped metric tables. Some league-specific controls and charts still lack tournament equivalents.

**Verification.** The shared-page revision passed 293 backend tests and 14 desktop and mobile Chromium cases. Disposable PostgreSQL covered published and draft reads, round and combined totals, official projection before seed sign-off, cross-event result rejection, player eligibility and 33 unchanged league responses per host after importing two events. Chromium exercised the shared home, standings, schedule, result links, browser history, refresh, exit and league playoff placeholders on desktop and mobile. Browser checks used HTTP fixtures for published data and a disposable staging copy with a test administrator. Organizer material and the release rehearsal remain open.

## 7. Delivery sequence and verification

| Slice | Exit criterion |
| --- | --- |
| 1. Baselines and scope | Capture league responses and audit all unfiltered reads. Test explicit scope rejection and league defaults. |
| 2. League roster tool | Register, remove, re-add and debut an existing player. Verify historical participation and optional auto-discovery. Can ship independently. |
| 3. Schema and draft setup | **Complete.** Restored and migrated PostgreSQL, verified two overlapping private events, and exercised route and database ownership rejection. See [migration gate](#schema-migration-gate). |
| 4. Construction and standings | **Implemented.** Verified generation, manual scheduling, standings, stable identities, seed review and both advancement paths. See [Phase 4 verification](#phase-4-implementation-record). |
| 5. Entry and progression | **Implemented.** See the [entry and recovery record](#phase-5-implementation-record) for staging tests, restore commands and open verification items. |
| 6. Analytics and public mode | **Implemented.** See [verification](#phase-6-implementation-record). Compare all league baselines after importing both events. Verify tournament-only totals, team/player links, shared playoff cards, mobile navigation, refresh, exit and browser history. |
| 7. Staging rehearsal and release | Enter CTWC through the tools, review against the official schedule and test recovery. Enable admin setup first, then publication and entry after sign-off. |

Use the provided 2027 calendar as an acceptance example. Verify seven matches per entry and 28 unique fixtures across the six displayed windows (4, 4, 5, 5, 5, 5). Verify 36 pairings for the nine-team 2025 example. Check repeated M1s, reversed hosts, an M2 entered before M1, overtime at 16 and 20 races, rejection of tied playoff results, a binding roster correction and round versus Total indivs. Check the supplied partial standings, including England's 3–0 record, +39 differential and six points. Verify that a loss by 20 awards one standings point and a loss by 21 awards zero in both the group table and head-to-head calculations.

Extend existing pytest coverage around competition setup, division schedule, playoff support, standings, sibling entries, match upload and PostgreSQL workflows. Exercise real HTTP routes and database constraints. Use frontend end-to-end tests for mode switching, direct links, stale responses and editor isolation. Test a player and track shared across leagues, identical team tags, multiple friend codes, zero-game members, a GSC-hosted event, special results and an edit that would change the finalist. Compare normalized responses and numeric aggregates with the original snapshot. Check archive counts, foreign keys and query plans after replay.

Keep the bracket response to one scoped read with batched participants and match summaries. Load full race details on demand. Compute advancement from the small published draw and results. Avoid per-card requests, a second frontend rules engine or a new bracket dependency unless measured layout needs justify it.

If release verification fails, disable tournament entry and publication, retain all accepted data and use the last scope-aware build. After tournament writes begin, an older league-only build can expose mixed totals. Rehearse recovery with the database backup and immutable archive before launch. Keep schema removal out of operational rollback.
