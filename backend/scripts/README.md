# Backend Maintenance Scripts

Run these commands from `backend/` with the project Python environment.

| Script | Purpose | Writes data? |
| --- | --- | --- |
| `convert_txt_json.py` | Convert archived `.txt` JSON payloads to formatted `.json` files | Yes; use `--overwrite` cautiously |
| `capture_league_baseline.py` | Capture league responses, timings and PostgreSQL query plans on a restored database | Local output files only |
| `inspect_db.py` | Print database counts and review rows | No |
| `reconcile_json_archive.py` | Compare the JSON archive with imported source rows | No |
| `bootstrap_owner.py` | Create or restore the first allowlisted application owner | Yes |
| `bootstrap_gcs_archive.py` | Rebuild a migrated database from a private GCS bootstrap prefix and promote imported sources to `accepted/` | Yes |
| `run_phase3_maintenance.py` | Expire queue objects and repair accepted archive promotion | Yes |

All database commands require PostgreSQL through `DATABASE_URL` or their explicit
`--database-url` option. Never run a write-capable script against staging or
production merely by inheriting a shell environment; inspect its options first.

Historical SQLite and Phase 0 baseline utilities are retained as non-executable
source snapshots in `docs/archive/sqlite-retired/`.


### League regression snapshots

Use a restored PostgreSQL database with the same rows for both runs. Set
`DATABASE_URL` to that restore and select a populated division with played races.
Run `python scripts/capture_league_baseline.py ctc s2 d1 /tmp/ctc-before` from
`backend/`. Repeat with a new output directory after the change and for each
populated league. The destination must be new. Keep the response and plan files
private because they can include player identities and race data.

Compare response files with `diff -qr -x metrics.json -x plans.json /tmp/ctc-before /tmp/ctc-after`.
Review the two metrics and plan files separately. Request durations include
PostgreSQL EXPLAIN overhead. Use query counts and estimated plan costs to spot
regressions. Each request runs with read-only transactions.
