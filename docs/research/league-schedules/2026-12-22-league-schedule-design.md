# League schedule design

Working draft · December 22, 2026

Once a division is set up, an administrator can generate its regular-season
schedule, reroll the draft, set suggested week start dates, and publish it for
everyone to view. Existing divisions get a schedule reconstructed from their
match numbers and team matchups. Accepted results fill in fixtures as they come
in, the JSON editor can suggest the match number, and a team drop can record
awards for the team's remaining fixtures.

## 1. Schedule generation and construction

### What the schedules and site show

The four supplied sheets each show six teams, five weeks, and 30 fixtures. Every
team plays a different opponent each week and plays that opponent twice that week.
All three matchups at each odd match number repeat at the following even number
with home and away reversed. The same match number is shared across the three
matchups. The two match numbers in a week share a suggested start date.

| Supplied sheet | Deployed division | Suggested week starts in the sheet | Live agreement on match number and pair |
| --- | --- | --- | --- |
| Magenta | GSC Season 16 Division 10 | Oct 12, Oct 19, Nov 2, Nov 9, Nov 23 | 25 of 30 slots match. Five have no result. [Standings](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d10) |
| Purple | GSC Season 16 Division 9 | Oct 12, Oct 19, Nov 2, Nov 9, Nov 23 | 29 distinct slots match across 30 results. Horizon versus Northwest is recorded twice at M3. The sheet places one at M4. [Standings](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d9) |
| Blue | GSC Season 16 Division 8 | Oct 12, Oct 19, Nov 2, Nov 9, Nov 23 | 27 of 30 slots match. Three have no result. [Standings](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d8) |
| Orange | GSC Season 15 Division 3 | Jun 22, Jun 29, Jul 6, Jul 20, Jul 27 | All 30 slots match. [Standings](https://mkw-stats.web.app/api/standings?league=gsc&season=s15&division=d3) |

All 2026 dates above are Mondays. The gaps show that consecutive schedule weeks
can skip calendar weeks. For the purple sheet, Horizon's 395–332 win is printed
at M4 and stored as M3 in match 2228. That makes it a concrete case for a
reviewable correction. For the magenta and blue sheets, all eight absent slots
are forced by the other numbered matchups and the same-week rematch rule even
without the sheets, provided the division follows that format. The sheets can
confirm their placement. A blank 0–0 display alone provides no result type.
[Match 2228](https://mkw-stats.web.app/api/matches/2228),
[match 2511](https://mkw-stats.web.app/api/matches/2511).

The December 22 audit covered all 37 divisions returned by the deployed match
and team scope catalogs across CTC Seasons 1–4 and GSC Seasons 15–16. The regular
match list and standings agreed on the match IDs in every division. The audit
compared 1,169 results by match number and unordered team season entry IDs,
including 1,040 played results, 120 free wins, and nine mutual ties. All had a
match number. The catalogs
contained 26 six-team, six seven-team, four eight-team, and one ten-team
division. The public match list sorts team presentation by score, so the sheets
are the evidence for home and away. [Match scopes](https://mkw-stats.web.app/api/match-scopes),
[team scopes](https://mkw-stats.web.app/api/team-scopes),
[match list query](../../../backend/stats_queries.py).

| Observed format | Evidence |
| --- | --- |
| Six teams, no conferences | The paired-week pattern in the supplied sheets also appears in both leagues. A full division has 30 fixtures, three per number at M1–M10. [CTC S2 D1](https://mkw-stats.web.app/api/standings?league=ctc&season=s2&division=d1), [GSC S15 D3](https://mkw-stats.web.app/api/standings?league=gsc&season=s15&division=d3) |
| Seven teams, no conferences | CTC S3 D2 and D4 have 42 fixtures at M1–M14. Each paired week has three matchups and the same team idle for both legs. Each team has one whole bye week and 12 fixtures. GSC S16 also has seven-team divisions with partial histories. [CTC S3 D2](https://mkw-stats.web.app/api/standings?league=ctc&season=s3&division=d2), [CTC S3 D4](https://mkw-stats.web.app/api/standings?league=ctc&season=s3&division=d4), [GSC S16 D7](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d7) |
| Eight teams, no conferences | CTC S4 D2 has 56 fixtures at M1–M14. Each team has two same-week fixtures against each of seven opponents. [CTC S4 D2](https://mkw-stats.web.app/api/standings?league=ctc&season=s4&division=d2) |
| Eight teams, two conferences of four | Each of the three configured conference divisions has 40 results. In all three, M1/2, M5/6, and M9/10 are same-conference weeks, while M3/4 and M7/8 are cross-conference weeks. The two cross-conference rounds in each week have different opponents. CTC S4 D4 has a same-pair number conflict at M9, with the expected second leg absent at M10. [CTC S1 D3](https://mkw-stats.web.app/api/standings?league=ctc&season=s1&division=d3), [CTC S3 D3](https://mkw-stats.web.app/api/standings?league=ctc&season=s3&division=d3), [CTC S4 D4](https://mkw-stats.web.app/api/standings?league=ctc&season=s4&division=d4) |
| Ten teams, historical combined division | CTC S1 D1–2 has one result for each of the 45 possible pairs. Every team appears once at each of M1–M9. That fits a single round robin exactly. Preserve this format for reconstruction and confirm whether it should be selectable for new divisions. Its grouping into calendar weeks remains unknown. [CTC S1 D1–2](https://mkw-stats.web.app/api/standings?league=ctc&season=s1&division=d1_2) |

The audit found teams appearing twice at one match number in five divisions. The
three isolated same-pair collisions have a missing companion slot in that week.
Two other divisions have different opponents colliding at the same number. Resolve
these numbering errors in the accepted records before schedule implementation.
[Correction list](#historical-match-number-cleanup).

### Proposed generator

Give the generation module the division's registered team season entry IDs,
their conference assignments, an explicit format, and a draw seed. It returns
ordered schedule weeks with numbered fixtures and byes, or a reason that the
roster or format cannot produce a schedule. The generator computes a draft
from those inputs alone. Use stable input ordering,
retain the seed and generator version for reproducing a draw, and persist the
actual fixtures on save. Team season entry IDs identify the participants because
one canonical team can register more than one entry. [Data model](../../architecture/data-model.md#team_season_entries),
[sibling entries](../../features/sibling-team-season-entries.md).

**Nonconference paired weeks.** Use the circle method to partition all unordered
opponent pairs into rounds. Hold one position fixed and rotate the remaining
positions. In each round the fixed entry meets the entry opposite it, and the
remaining entries play in pairs at equal distances around the ring. This gives
each opponent pair exactly one round. For odd team counts add a dummy position,
then record a weekly bye for the entry paired with it. For week `w`, put one
round at match number `2w−1` and repeat its pairings with the sides switched at
`2w`. Randomness assigns entries to positions in the draw. The match number
sequence and the same-week rematches follow from the resulting rounds.

All four supplied sheets fit the same circle construction in their printed
order. Take the team that appears first in each odd-numbered block as the fixed
entry. List its opponents in their week order. In a given week the fixed entry
hosts that week's opponent, and the other fixtures pair the teams one and two
positions to either side of that opponent in the circular list. The team in
the forward position is home in the odd-numbered fixture. For example, the
magenta sheet's first team has opponents Negative Iron Guys, Die Buben, Great
Blue Sea, Banana Syndicate 2, and Hollow in order. For week one, Die Buben hosts
Hollow and Great Blue Sea hosts Banana Syndicate 2. CTC S4 D2 also follows the
paired-week rule. Its weeks are ordered differently from that circle construction
for every choice of fixed entry, which matters when reconstructing from recorded
numbers. The generator can use the circle construction to produce valid new weeks.
[CTC S4 D2](https://mkw-stats.web.app/api/standings?league=ctc&season=s4&division=d2).

| Nonconference entries | Weeks | Match numbers | Real fixtures total | Per-entry load |
| --- | ---: | ---: | ---: | --- |
| 6 | 5 | 10 | 30 | 10 fixtures |
| 7 | 7 | 14 | 42 | 12 fixtures and one whole bye week |
| 8 | 7 | 14 | 56 | 14 fixtures |
| Any even count `n ≥ 2` | `n−1` | `2(n−1)` | `n(n−1)` | Two fixtures against every opponent |
| Any odd count `n ≥ 3` | `n` | `2n` | `n(n−1)` | Two fixtures against every opponent and one whole bye week |

**Two conferences of four.** Construct three rounds independently inside each
conference and combine one round from each conference into weeks 1, 3, and 5.
Emit two fixtures per same-conference pair with home and away reversed. For
cross-conference play, order the entries in each conference and rotate one
conference's order against the other to produce four rounds of four fixtures.
Every team in one conference meets every team in the other exactly once. Place
those rounds at M3, M4, M7, and M8. Randomize the draw inside the conference
blocks and the assignment of cross-conference rounds to their slots. Each team
gets six same-conference fixtures plus four cross-conference fixtures, with no
byes. A proposed home/away rule for the cross-conference rounds has each
conference host two rounds, for five home and five away fixtures per team across
the season. Confirm the intended orientation from an original conference sheet.

| Schedule week | Match numbers | Opponents |
| --- | --- | --- |
| 1 | 1 and 2 | Same conference, reversed sides |
| 2 | 3 and 4 | Cross conference, a different opponent at each number |
| 3 | 5 and 6 | Same conference, reversed sides |
| 4 | 7 and 8 | Cross conference, a different opponent at each number |
| 5 | 9 and 10 | Same conference, reversed sides |

**Other conference sizes.** The setup workflow allows assignments of up to
four teams per conference. The standings validity check requires two groups of
four, and every deployed conference example has that size. The existing importer
allows two regular matches for a same-conference pair and one for a
cross-conference pair. Those limits give us opponent counts. Calendar length,
which weeks mix opponent types, and placement of byes still need an original
schedule or a league decision. [Competition setup](../../../backend/competition_setup.py),
[standings validity](../../../backend/standings_service.py),
[import validation](../../../backend/import_json_to_db.py).

- **4+3 candidate.** Fill the fourth slot in the smaller conference with a dummy
  and draw the 4+4 pattern. Keep the five weeks and ten match numbers. The
  30 real fixtures use three slots at every match number, with one bye per
  number. Each team in the larger conference has nine fixtures and one
  cross-conference bye. Each smaller-conference team has eight fixtures and
  one whole same-conference bye week.
- **3+3 decision.** The pair rules give each team seven fixtures and produce
  21 in total. A four-week calendar is feasible if mixed weeks are allowed.
  In each of three same-conference weeks, the two teams idle for the same-conference
  rounds can play each other at one of the two numbers. The two remaining
  cross-conference rounds fill a fourth week. Each team then has one bye at a
  single match number. Confirm whether the league uses this layout, a longer
  calendar with dedicated cross-conference weeks, or another format.
- **Other shapes.** Confirm which completed divisions the league actually
  schedules, including two conferences with fewer than six total teams. The
  initial generated formats can be verified for any nonconference count of
  two or more and for 4+4. Add explicit conference formats and coordinate
  standings validity as the other shapes are confirmed.

### Generation validation and decisions

- Every real fixture has two distinct registered entries in the division, a
  positive match number, and exactly one assigned week in the generated
  format. A team has at most one fixture at any match number. A bye identifies
  an idle entry for a number or full week and creates no opponent or result.
- Validate exact pair counts, prescribed same-week pairings and reversals,
  number coverage, and byes. Count an entry's fixtures and byes against the
  full schedule to distinguish a bye from a missing fixture. Reject incomplete
  conference assignments for generation. Validate through the same module
  that constructs the draft, so the rule lives in one place.
- Verify against the four screenshot fixture maps and the live 6-, 7-, and
  8-team examples. Exercise several seeds, including repeated inputs and
  seeds for reproducibility. Check counts, per-entry occupancy, bye allocation,
  swapped sides, and same- versus cross-conference placement. Use the conflicting
  histories to exercise the reconstruction review path. A random draw is
  expected to reproduce the format, with no expectation of reproducing
  the historical opponent order for a different seed.
- Confirm once the next sheets arrive whether the five-week 4+4 alternation is
  a league rule, how cross-conference hosting is assigned, and what the actual
  bye schedules look like. Confirm whether the spreadsheet's first team is an
  explicit anchor and whether a reroll should preserve whole existing pairing
  blocks or redraw which pairs share a week. The current examples establish
  the paired-week structure and show valid constructions.

## 2. Schedule customizability

The **Schedule** tab sits next to **Competition Setup** in Database Management.
Administrators can generate or reconstruct a draft, assign suggested week
starts, switch home and away, swap eligible week blocks or legs, and publish.
Publication preserves accepted match slots and uses a revision check for
concurrent edits. The public schedule opens from **View schedule** on Divisional
Standings and carries the selected league, season, and division. It supports a
team filter and shows the same scores as standings.

| Workflow | Starting design | Decision for this phase |
| --- | --- | --- |
| Draft and reroll | Start from competition setup after registration. Show the generated weeks before publishing. Reroll against the same roster and format by changing the draw seed while previewing dates separately. | Choose whether to carry scheduled dates and manual edits into a reroll. Decide how an edited registration invalidates or refreshes a draft. |
| Set week dates | Store one optional date per schedule week. Label it **Suggested week starting**. Allow gaps and undated weeks, especially for backfilled seasons. | Decide whether Mondays are a default, whether dates can be bulk filled, and how playoff or break weeks appear. |
| Manual edits | Let an administrator move fixtures or swap week blocks, switch home and away, and adjust dates before and after publication. Show the effect on match numbers and accepted matches before saving. | Agree on editable fields, how renumbering is reviewed, and which format exceptions are allowed. |
| Public view | A published schedule is readable in its league, season, and division. Show week, match number, fixtures, byes, drop status, and accepted results where available. Draft writes and publishing use existing administrator authorization. | Choose navigation and default scope, week versus team filtering, and visibility of partially reconstructed historical schedules. |
| Changes after publishing | Keep fixture identity stable as display details change. Require conflict resolution before a linked result's opponents or number can change. Record who changed a published schedule and reject stale concurrent saves. | Establish the approval and correction flow for fixture moves once results or pending reviews exist. |

The schedule date is a calendar date for the start of the suggested playing
window. Keep that separate from any played date and from the fixture's match
number. A week has its own order and optional date. A fixture has a stable
identity for editing. Within a division, its match number and unordered pair
give the editor and historical backfill a lookup key. Use the existing
administrator authorization and audit conventions for durable changes.
[Administrator access](../../adr/0004-administrator-access-and-public-review-queue.md),
[competition setup](../../../backend/competition_setup.py).

## 3. Schedule integration with site data

### Historical match number cleanup

Use the December 22 audit to review the five affected divisions. Multiple
fixtures share a match number in a division. The error is a team season entry
appearing more than once at that number within its league, season, and division.

| Division | Proposed correction | Evidence needed before saving |
| --- | --- | --- |
| GSC S16 D9 | Move Horizon's 395–332 win over Northwest, match 2228, from M3 to M4. Match 2511 stays at M3. | The purple sheet identifies the M4 result by score. [Match 2228](https://mkw-stats.web.app/api/matches/2228), [match 2511](https://mkw-stats.web.app/api/matches/2511). |
| GSC S15 D4 | Move match 838 (j3bbsy Battery vs Explorers of Time) from M4 to M2 and match 844 (GAMT vs j3bbsy Battery) from M6 to M9. | The other legs are at M1 (824) and M10 (847). These two changes give every pair its companion leg and clear all overlaps. Confirm the inference with a league administrator or the original sheet. [Standings](https://mkw-stats.web.app/api/standings?league=gsc&season=s15&division=d4). |
| CTC S4 D3 | Move one Not Knowing vs repsak result, 1280 or 1509, from M8 to M7. | Both results fit the vacant M7 slot. Use the original sheet or result posts to identify the M7 score. [Match 1280](https://mkw-stats.web.app/api/matches/1280), [match 1509](https://mkw-stats.web.app/api/matches/1509). |
| CTC S4 D4 | Move one JetSet vs OpenAI Datacentre Near You! result, 1402 or 1495, from M9 to M10. | Both results fit the vacant M10 slot. Use the original sheet or result posts to identify the M10 score. [Match 1402](https://mkw-stats.web.app/api/matches/1402), [match 1495](https://mkw-stats.web.app/api/matches/1495). |
| GSC S16 D7 | Candidate: move both JetSet vs The Twelve results, 2346 and 2517, from M11/M12 to M13/M14. JetSet vs ChillywogZ occupies M11/M12 (2022 and 2039). | Holding all other recorded weeks fixed and moving just one of the two overlapping pairings gives one valid weekly schedule, with The Twelve in M13/M14. Confirm the week and which result belongs to each number using the original sheet or result posts. [Standings](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d7). |

For each confirmed change, use the administrator's accepted-match editor and
record the match ID, old and new numbers, and supporting evidence. Review the
preview for unexpected changes to team entries, scores, result type, penalties,
and races. The existing workflow preserves the match ID, updates the label and
accepted JSON archive, retains the prior JSON, and records the audit. Verify the
updated detail, standings, and archive status after saving.
[Accepted-match correction workflow](../../json-editor/workflow.md#7-correct-an-accepted-match).

Before starting schedule implementation, rerun the read-only check across all
regular-season divisions. Confirm that each team season entry appears at most
once at each match number, each corrected pair and number identifies one result,
and the edited divisions retain their match IDs and results. Leave fixtures
without results for historical reconstruction.

### Historical reconstruction

Use **Reconstruct from results** in the Schedule tab for an individual
division. To review all divisions with accepted results and no schedule yet,
run `PYTHONPATH=backend python backend/scripts/backfill_division_schedules.py`
against the intended database. Add `--save` to create drafts for administrator
review and publication. The script retains existing drafts and published schedules.

Of the 12 divisions with missing results relative to their observed formats, 11
have exactly one weekly completion under the paired-week rules. This places
74 missing fixture slots. The check enumerated valid round pairings for each
numbered week, kept the observed pairs fixed to their weeks, and counted complete
schedules that use each unordered pair once. GSC S16 D7 had zero completions
with its recorded numbers because JetSet has two opponents at M11 and M12.
Recheck the remaining ten slots after the match number cleanup. The missing
slots are schedule placements with unknown results. [Example with a unique completion](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d10),
[GSC S16 D7](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d7).

- Use accepted regular-season matches and their two team season entries as
  source facts. Keep the corrected numbers and accepted results. Generate the historical
  fixtures using the confirmed division format with those facts constrained in
  place. For paired weeks, start by filling the known leg's missing reverse
  fixture and finding any pair forced by the remaining available teams. A
  constraint-based completion can find forced placements when local rules alone
  leave gaps. Use supplied sheets as direct evidence where available.
- Record slots as observed from a result, verified from an original schedule,
  inferred uniquely from the format, or unresolved. Leave ambiguous placements
  for review. Retain a source match ID and flag repeated team/number occupancy,
  conflicting or missing numbers, mismatched entry IDs, and uncertain formats.
  A reviewable backfill can be rerun without creating duplicate fixtures or
  overwriting an administrator's correction. Unknown week dates and historical
  home/away designations can stay blank until source evidence is available.
- Decide whether partial schedules publish with flagged slots, how to preserve
  unknown calendar grouping for the ten-team historical division, and where
  administrators resolve conflicts and review evidence. Use the corrected purple
  Horizon–Northwest entry and the pre-correction snapshot to verify fixture
  linkage and conflict detection.

### Match entry and result updates

- Resolve league, season, division, and both team season entries before looking
  up the unordered pair. Prefill the match number when there is one eligible
  unfilled fixture. If two legs are open, show their numbers and week context
  for the editor to choose. For divisions without a published schedule, the
  editor accepts manually entered numbers. A published schedule requires an
  available fixture for the entered teams and number. Either team's existing
  result at that number blocks submission in every division. Preserve a
  number already entered or loaded so the editor can explain the conflict.
- Link an accepted result to one fixture. Draw displayed scores and status from
  the same accepted result data that feeds standings, including accounted
  matches, unaccounted matches, and special results. Accepted edits or deletions
  must update or clear that link. Pending review submissions can show editor
  feedback. Public results follow acceptance. Recheck the fixture and its
  occupancy during acceptance to handle concurrent uploads or schedule edits.
- Decide how to surface raw versus standings-adjusted scores and how to resolve
  an accepted match that no longer agrees with a fixture. Keep playoff
  match numbering in the existing series workflow. [JSON editor workflow](../../json-editor/workflow.md),
  [unaccounted results](../../json-editor/unaccounted-matches.md),
  [playoff numbering](../../features/playoff-support-implementation.md).

### Team drops and remaining fixtures

- After saving a team as dropped, **Review remaining fixtures** lists its open
  published fixtures and the proposed score for each. An administrator selects
  which awards to record, including when a date is missing or the suggested
  week has passed. Fixtures with results awaiting review are unavailable.
  Recorded awards use the accepted-match archive. Later team status changes
  follow the existing standings adjustment rules, while administrators can
  correct an award through accepted-match management.

- Keep the dropped entry in its published fixtures. From the existing
  administrator drop action, resolve each eligible unfilled fixture once. The
  proposed rule awards the active opponent a 150–0 free win or records a 0–0
  mutual tie when both teams have dropped. Use the existing special-result
  validation and accepted-result/archive workflow. A bye receives no award.
- Preserve accepted match data and its races. The standings already adjust
  scores for recorded matches involving drops, including played matches. The
  blue sheet's 150–0 for il team dello zio versus LEN is compatible with a
  stored 408–324 played result and a standings-adjusted 150–0. Existing
  standings also distinguish a recorded mutual tie from a double drop applied
  to another accepted result. Confirm which of these outcomes the schedule
  should show. [GSC S16 D8 standings](https://mkw-stats.web.app/api/standings?league=gsc&season=s16&division=d8),
  [match 1942](https://mkw-stats.web.app/api/matches/1942),
  [standings logic](../../../backend/standings_service.py),
  [special-result rules](../../../backend/match_results.py).
- Define what counts as remaining when a past fixture is unfilled or a played
  match is awaiting review. Decide when automatic awards appear, whether a
  second drop can replace an earlier automatic free win, and how reinstatement
  or late results affect awards. Track generated awards by fixture and cause so
  a retry resumes safely and any review or reversal can identify the affected
  results. Reuse the existing drop status and administrator audit. [Team status](../../../backend/team_competition.py),
  [accepted archive](../../adr/0002-postgresql-and-durable-json-archive.md).
