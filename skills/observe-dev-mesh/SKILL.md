---
name: observe-dev-mesh
description: Collect, diagnose, and display supported Dev Mesh coordination protocols across local Git workspaces without writing source workspaces. Use when opening the local Web Console, checking active authority and inherited baselines, viewing project-linked collaboration flows and Work Results, measuring contention or transactions, investigating audit gaps and source integrity, or assessing cutover readiness.
---

# Observe Dev Mesh

Use the repository-owned read-only Observer. It discovers only explicitly supported
`.dev-mesh/coord/<version>` control planes and writes solely to the caller-selected SQLite catalog.
Source protocols `20260814.1` and `20260823.1` are read-only inputs; producer commands still write
only the exact current protocol.

## Open the Web Console

Start the local Console with an external catalog and one or more project roots:

```bash
python3 <skill>/scripts/console.py \
  --db /absolute/path/observer.sqlite3 \
  --root /absolute/project-parent \
  --host 127.0.0.1 --port 8765
```

The Console prints its URL after the first collection. It provides compact overview cards,
project-linked metrics, a semantic collaboration flow, current authority, recent events, and
diagnostics. It follows the browser's light/dark preference, supports Chinese and English, and lets
the user add durable scan roots from the UI. Root configuration is stored next to the external
catalog unless `--registry` selects another external path.

On Windows use Python 3.11+ through `python` (or `py -3`) and put the command on one PowerShell
line. The Console and catalog work normally; the macOS/Linux Unix Infra Discovery binding is
automatically disabled. The ready record reports `infra_discovery: false` and
`infra_discovery_reason: unsupported_platform`. Do not pass `--infra-runtime-dir` on Windows or
try to create a Unix socket there. The repository LaunchAgent installer is macOS-only.

## Collect

Choose a catalog outside every observed workspace, then scan one or more roots:

```bash
python3 <skill>/scripts/observer.py --db /absolute/path/observer.sqlite3 collect \
  --root /absolute/workspace-or-parent \
  --max-depth 5
```

Repeat `--root` to combine independent trees. Recollection is idempotent: immutable events are
deduplicated by protocol identity and materialized snapshots are refreshed as a replaceable view.

## Report

```bash
python3 <skill>/scripts/observer.py --db /absolute/path/observer.sqlite3 report
```

Use `--workspace <workspace-id>` for one project and `--stale-after-seconds <seconds>` to adjust
stalled-work diagnostics. Treat these fields as the operational summary:

- `active`: current Runs, Claims, contentions, transactions, cleanup, work, and managed direct commits.
- `work_results`: completed non-authoritative work, pending dirty-baseline acknowledgement, and
  completion intents awaiting reconciliation.
- `diagnostics`: bounded integrity, lifecycle, recovery, terminal-correlation, and ownership findings.
- `cutover_readiness`: fail-closed answer for whether the observed current control planes are empty
  and audit-complete enough to retire.
- `contention`, `transaction_outcomes`, `direct_commit`, and `interaction_counts`: low-frequency
  lifecycle aggregates rather than heartbeat volume.

Never infer authority from events or reconstruct deleted snapshots. Materialized state remains the
authorization source; the Observer only reports gaps. Do not point the catalog inside an observed
workspace.

## History retention

Collection checks retention once per UTC day for each successfully observed workspace. Routine
events from Runs closed at least 30 days ago become compact rows with lossless monthly batches in
the Observer catalog. Active references keep related hot details. Recovery, publication, and
interaction evidence requiring acknowledgement stay available for direct review.

Open **History archives** in the Console to browse by month, inspect full records, or preview the
currently eligible event count and bytes. The same read operations are available in the Observer CLI:

```bash
python3 <skill>/scripts/observer.py --db /absolute/path/observer.sqlite3 archive-preview
python3 <skill>/scripts/observer.py --db /absolute/path/observer.sqlite3 archives --month YYYY-MM
python3 <skill>/scripts/observer.py --db /absolute/path/observer.sqlite3 event \
  --workspace WORKSPACE_ID --event-id EVENT_ID
```

Archives and their summaries are committed in one catalog transaction. Source event files and their
integrity checks remain the audit basis. Archive months use UTC event timestamps.

## Boundaries

- This skill is read-only with respect to source workspaces.
- It does not read retired `.agent-coordination` archives.
- The Web Console consumes current Observer projections; it never grants or reconstructs authority.
