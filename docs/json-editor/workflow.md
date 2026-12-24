# JSON editor workflow

Matches without race JSON use the [unaccounted match entry reference](unaccounted-matches.md), including GP/total modes, awards, validation, and analytics eligibility.

Start with the [editor index](README.md). This guide follows one document from load to an accepted match and explains the alternative correction path. Source: [editor orchestration](../../frontend/src/features/match-editor/MatchJsonEditor.tsx), [queue routes](../../backend/routes/reviews.py), [match routes](../../backend/routes/admin.py), and [acceptance](../../backend/acceptance_service.py).

## 1. Load a document

| Entry path | Behavior |
| --- | --- |
| Blank draft | Starts with two team cards, 12 blank races, `5v5`, `played`, and the selected site league. Season, division, and match number still need input. |
| Upload JSON | Browser `FileReader` reads `.json` or `.txt` as text; the extension does not change the parser. |
| Paste JSON | Uses the same parser and reset path as a file. Empty paste is rejected. |
| Review queue | [AdminReviewQueuePage](../../frontend/src/pages/AdminReviewQueuePage.tsx) writes `{submissionId, filename, match}` to the `ctc-review-draft` session-storage key, then navigates to the editor. The editor restores that document and remembers the review submission ID. |
| Correct accepted match | `/json-editor?edit_match=<id>` loads `/api/admin/matches/<id>/management`, including the original JSON, manifest, and current source fingerprint. Administrator authentication is required. |

Only a single JSON object is accepted by the interactive editor. Historical batch arrays are handled by the archive importer, not this screen. Loading file/paste data applies the current site league; changing the site league also updates the draft league. Historical numeric `week` becomes `match_number`, and `week` is removed.

Reset clears preview, approvals, identity state, warnings acknowledgement, receipt, and pending review handoff. File reads and asynchronous preview/commit work compare an editor version to avoid applying results to a subsequently loaded or cleared document. Clear and exit-edit actions ask for confirmation. A browser refresh is not a general draft-save feature: session storage is used for the review-queue handoff, not continuous autosave.

## 2. Edit and compile

The screen keeps match metadata/team/player facts in `match`, and ordered race editing state in `races`. `compileMatch(match, races)` derives the JSON shown in **Generated JSON Preview**, downloaded by **Download JSON**, and sent to the backend. It recalculates positions, scores, roles, GP groups, totals, table text, and missing-player awards. See [JSON format](json-format.md).

The editor supports team scope selection, roster reuse, player moves between teams, identity/friend-code correction, race placement by drag/drop or selection, room-size changes, disconnection awards, missing-player awards, penalties, regular/playoff metadata, and special results. Moving or renaming a player updates race references along with the player card. Removing a player removes that player's placements and disconnection awards. Shrinking a room preserves only placement slots still inside the room. Inserting/deleting races shifts subsequent race numbers; deleting requires confirmation and preserves at least one race. Race-count resizing clamps to 1–99. Deleting a team confirms removal of its players, placements, disconnection awards, missing-player awards, and identity links. Applying a missing-player award to all or remaining races replaces that team’s existing awards in the affected races.

To fill the draft from room data, use **Extract roster** in **Teams And Players**. On wider screens, **Upload an image** is on the left and **Paste text** is on the right. The image option appears first on smaller screens. To import text, paste one Wiimmfi room table or one Table Bot VR listing, including its headings, and choose **Read roster**. Review the suggested teams, assign or skip individual players, and add them to the draft. The browser reads friend codes and Mii names, plus Lounge names from Table Bot. Existing friend codes are skipped. [Roster import](../../frontend/src/features/match-editor/rosterImport.ts)

Under **Upload an image**, signed-in administrators can choose, paste, or drop a screenshot of one Wiimmfi room table with the friend code and Mii name columns visible, then select **Run Extraction** where the Gemini pilot is enabled. Gemini fills **Roster text** and opens the same team review. Check the codes and names against the image. If you edit the transcription, choose **Read roster** again before adding players. Roster and race images share the same Gemini configuration and usage limits. [Image import configuration](race-results-image.md)

Setting a valid league, season, and division adds suggestions from the season team pool and recorded roster memberships. You can paste and assign players while the lookup runs. In **Available teams**, enter tags for empty team slots by copying from the Mii names below. Entered tags match anywhere in the name and require the same capitalization. If a name contains multiple tags, the editor suggests the one that appears first and flags the row for review. The longer tag wins when both matches start at the same position. Rows with conflicting roster and tag evidence show the roster as a hint. [Roster panel](../../frontend/src/features/match-editor/PasteRosterPanel.tsx)

To move a race, enter its new position and press Enter or leave the field. The intervening races shift by one position, and the moved race stays selected with its track and results.

When the Gemini pilot is enabled, signed-in administrators can fill a race from a screenshot or phone photo. To use it, set the room size and choose **Extract from Image** in **Race Entry**. Load an image, click **Run Extraction**, and correct placements directly in Race Entry. See [Race results image import](race-results-image.md) for supported inputs and conflict handling.

Catalog requests enrich validation; they do not replace the draft's historical names or race facts. A team assignment differing from recorded participation warns for review instead of automatically moving the player. Download is available during editing and does not require a valid/server-previewed document.

## 3. Resolve proposed additions

**Review & Upload** first calls the new-entry detection route. Browser errors, an in-flight membership check, missing edit-source fingerprint, an active preview, or an already committed draft disable this action.

```mermaid
sequenceDiagram
    actor User
    participant E as Editor
    participant D as Entry detection
    participant C as Catalog database
    participant M as MKCentral
    User->>E: Review document
    E->>D: Match, player links, team resolutions
    D->>C: Resolve league, scope, teams, players, tracks
    opt Unknown player identity and lookup enabled
        D->>M: Exact Mario Kart Wii friend code lookup
        M-->>D: Found, not found, failed, or ambiguous
    end
    D-->>E: Proposed additions and identity conflicts
    E-->>User: Review each proposal
    User->>E: Approve, reject, select existing player, or resolve team
    opt Player mapping changed
        E->>D: Repeat detection with explicit player link
        D-->>E: Updated proposal keys
    end
    E->>E: Require every proposal approved and every conflict resolved
```

Entry keys identify the exact proposal being approved. A new friend code can be linked to an existing player or explicitly create a new identity. Conflicting player candidates require resolution; approving the conflict alone is insufficient. Matching team tags in another league require an explicit **link** to a candidate global team or **create** a separate team. Changing a player mapping reruns detection and clears the affected old approval decisions.

Public users can review proposals to obtain a rollback preview. These choices do not grant write access and are not accepted catalog changes. Queue submission sends the compiled match and warning acknowledgement, not the editor's proposed identity-link or entry-approval maps. The administrator redoes detection and approval against current database state.

## 4. Generate a server preview

`POST /api/matches/preview` creates canonical document bytes, runs committable validation, repeats entry detection/approval checks, imports inside a transaction, reads the normal match detail, and rolls back. It returns the rendered table data plus fingerprint, logical archive path, and new-entry list. No accepted archive is written, and no imported row from that transaction is retained. PostgreSQL-generated IDs used during the preview are temporary observations, not promised IDs for acceptance.

The preview uses the same importer as acceptance, which catches database constraints and competition rules that local validation cannot prove. Network lookup calls may still occur during detection/preview. The preview table offers the same traditional/vertical/charts/track views as match history.

A preview is not a durable token or a reservation of database state. Its fingerprint is a checksum of canonical proposed JSON. Acceptance compares that checksum with the submitted document and reruns current checks. If document content changes after preview, generate a new preview. Discard preview clears its metadata and table.

### Export a Lorenzi table

Open **Lorenzi Table** under **Live Match Table** to export the current draft, or open it under **Match Table Preview** to export the database-backed review snapshot. Choose **Generate table** to send the displayed names and scores to Lorenzi, then **Download PNG**. For a match still in progress, export includes races through the last recorded score or award.

**Legacy** and **Per GP** are the defaults. Both renderers support team colors, title, date, flags, and per-race columns when race data exists. Legacy also offers preset themes and score graphs. **V2** adds 2× resolution, fonts, text and background colors, a background image from a file, opacity, and ranking and date display settings. Aggregated or awarded results use the columns their source data provides. **Copy table code** copies the current score text for use in the corresponding Lorenzi editor.

The export request runs independently of **Review & Upload**. The backend returns Lorenzi's PNG to the editor without saving it. See the [editor popup](../../frontend/src/features/match-editor/LorenziTableDialog.tsx), [render route](../../backend/routes/lorenzi.py), and [Lorenzi v2 API docs](https://gb2.hlorenzi.com/apidocs).

For Starfall's `ミ★` tag, use **Legacy** to render both characters. V2 currently displays `ミ` as a box labeled `30DF`. [Known V2 issue with the Starfall tag](../research/match-table-previews/2026-11-30-lorenzi-table-integration.md#known-v2-issue-with-the-starfall-tag)

## 5. Submit for administrator review

Anonymous users submit to `POST /api/review-submissions`; authenticated users can use `POST /api/admin/review-submissions`. Both require warning acknowledgement when the server finds warnings. The authenticated path records the actor and bypasses the anonymous network rate limit.

A submission with no warnings needs no acknowledgement checkbox. The server can
find additional warnings that were absent from the editor's local checks, such as
new database entries or team penalties. If it returns a warning-acknowledgement
conflict, the editor adds those warnings to Validation and shows the acknowledgement
checkbox. Review and acknowledge them before retrying. Discarding or replacing the
preview clears its submission warnings.

The Validation box also collects caught document-loading, identity/roster lookup,
catalogue, preview, submission, and save errors, including post-save refresh
failures. Identical messages are shown once. Request failures remain retryable;
they do not disable the action needed to retry them or turn an already successful
save into a failed save. Match-validation errors still block submission, and
queue-validation warnings still require acknowledgement. A retry or successful
reload clears the corresponding request error.
Server preview review notes, results marked `needs_review`, and committed matches
whose archives require repair also contribute their warning messages to Validation,
even though their HTTP requests succeeded.

The server revalidates the document and detects additions. It stores canonical JSON under `queue/pending/<uuid>.json`, creates a `ReviewSubmission` with status `pending`, and returns a minimal receipt (ID/status/timestamps/expiry). This does not add a match, team, player, or race to analytics. An identical active submission returns its existing receipt.

```mermaid
stateDiagram-v2
    [*] --> pending: Valid document and acknowledged warnings
    pending --> in_review: Administrator claims
    in_review --> in_review: Same administrator reclaims
    pending --> rejected: Administrator rejects with reason
    in_review --> rejected: Claim owner rejects with reason
    pending --> accepted: Administrator acceptance
    in_review --> accepted: Claim owner acceptance
    pending --> expired: Expiry maintenance
    in_review --> expired: Expiry maintenance
    accepted --> [*]
    rejected --> [*]
    expired --> [*]
```

Claim/reject/accept checks lock the review row and prevent another administrator from acting on someone else's claim. A claim is optional before acceptance; acceptance can claim an unclaimed item. Rejection requires a nonblank reason and attempts to remove the temporary object. Maintenance retries terminal-object deletion. Pending and in-review submissions expire after 30 days; expiry is applied by maintenance, not by a browser timer. The database also permits status `failed`, but the current route/maintenance flow shown here does not assign it.

## 6. Accept a reviewed match or upload directly

Direct upload uses `POST /api/matches/commit`; queued acceptance uses `POST /api/admin/review-submissions/<id>/accept`. Both require an active administrator and call `accept_match`.

```mermaid
sequenceDiagram
    participant E as Administrator editor
    participant R as Commit or accept route
    participant S as Archive adapter
    participant A as Acceptance module
    participant DB as PostgreSQL
    E->>R: JSON, approvals, links, preview fingerprint
    R->>S: Write or reuse temporary canonical JSON
    R->>A: Accept match with temporary key
    A->>A: Revalidate and compare fingerprint
    A->>S: Verify temporary bytes
    A->>DB: Begin transaction and lock review row if present
    A->>DB: Recheck additions, identity links, duplicates
    A->>DB: Import match, source, catalog additions, audit logs
    A->>DB: Commit
    A->>S: Promote temporary object to accepted key
    alt Promotion succeeds
        A->>DB: Archive complete, storage generation, receipt accepted
        A-->>E: 200 committed or duplicate
    else Promotion fails after commit
        A->>DB: Archive repair_required, error code, receipt accepted
        A-->>E: 202 committed, repair required
    end
```

The import transaction writes match-owned records, any approved catalog additions, `SourceFile`, database addition logs, and administrator audit. An exact existing source is idempotent and returns `duplicate`. The transaction can repair an incomplete archive. It rejects a conflicting logical source path, a reused nonblank `rxx` table reference in the same season and division, and a regular-season match number already occupied by either team in that division. For divisions with a published schedule, the result must match one of its fixtures. Separate matchups can share a match number.

Archive promotion follows commit so unaccepted data never becomes accepted archive data. A promotion failure does **not** roll back the accepted match. The UI can receive `archive_status: repair_required`; analytics already contains the match. Re-submitting blindly is unnecessary: maintenance reconstructs canonical JSON from accepted `Match.raw_json`, checks its stored fingerprint, and retries promotion. See [phase3_maintenance.py](../../backend/phase3_maintenance.py).

After success, the editor updates the table and additions list, refreshes scope/team/track catalogs, and clears a consumed review handoff. The administrator additions list polls every 15 seconds while the document is visible; it is not a streaming connection.

## 7. Correct an accepted match

Edit mode uses dedicated administrator routes. It retains the match ID and source identity while replacing match-owned results transactionally. It is not a second new-match upload.

1. Load original JSON and `source_fingerprint` from the management route.
2. Detect additions through `/api/admin/matches/<id>/new-entries`, with the existing match temporarily removed inside a rolled-back transaction.
3. Preview through `/api/admin/matches/<id>/preview`; `replace_match` checks the original source fingerprint and returns a structural change summary, record counts, references, preserved shared records, and proposed additions. Preview then rolls back.
   A match number change updates the label and archive filename together. For example, `[M4] A vs B` becomes `M7 A vs B` when the match moves to number 7.
4. Review the summary or download the edit-review report. Replacement row IDs are deliberately omitted from the report because preview IDs do not survive rollback.
5. `PATCH /api/admin/matches/<id>` first compares the preview fingerprint, preserves old JSON under `replaced/matches/<id>/...`, and stages the replacement bytes. These storage writes happen before the replacement transaction; a failure here leaves the accepted match unchanged.
6. Inside the replacement transaction, compare the original source fingerprint, lock the match, validate again, and commit the replacement.
7. Promote the staged replacement into the accepted archive. Only a promotion failure after commit follows the `repair_required` pattern: the updated match remains visible. Obsolete accepted-object cleanup after successful promotion is best effort.

A source containing multiple historical matches cannot be edited through this path. Reload is required if another change invalidates the original source fingerprint. Replacement preserves global teams/players/tracks and competition setup; provenance maintenance may prune unsupported importer-created player catalog associations, such as aliases, codes, or participation rows that were supported only by the removed facts. See [match_management.py](../../backend/match_management.py) and its workflow tests before extending correction behavior.

## Failure handling and environment behavior

| Failure | Result and next action |
| --- | --- |
| Invalid file/paste shape | Current document is retained; fix input and load again. |
| Catalog/network issue | UI exposes relevant errors or skips lookup-dependent checks; server preview remains authoritative. See [validation](validation.md). |
| New entry rejected/unresolved | No preview or acceptance until corrected/resolved. |
| Preview import/database failure | Transaction rolls back; correct the reported data issue and preview again. |
| Anonymous submission limit | HTTP 429; wait for the configured window. |
| Stale preview or edit source | Regenerate preview, or reload accepted match when source changed. |
| Acceptance failure before commit | Transaction rolls back; no accepted match. |
| Archive failure after commit | Accepted match remains visible; run archive repair. |

Local storage and GCS are adapters at the same archive seam. Staging/production must use durable configured storage; neither the editor nor this cleanup promotes staging data or changes deployment state. Read [ADR 0004](../adr/0004-administrator-access-and-public-review-queue.md) before altering queue retention, permissions, or acceptance ordering.
