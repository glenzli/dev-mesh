# Dev Mesh 0.2.9

This release clarifies large-change routing on top of 0.2.8's Windows and macOS support. The
coordination protocol remains `20260823.1` and event schema remains `2`; existing workspaces need no
cutover. Commands, required arguments, confirmation steps, path limits, and authority rules are
unchanged.

- Claim and `publish-results` limit failures report the declared-path count and distinguish it from
  the expanded changed-file count. Ownership-matching directory scopes let ordinary managed commits
  retain a cohesive refactor, reference update, or generated change.
- A microtransaction limit failure identifies the cap as specific to `parallel-tx`. It directs the
  caller to preserve the checkout and coordinate an active shared-workspace Claim for `direct-commit`,
  rather than mechanically split a cohesive commit.
- The existing skill entry and references explain prompt integration of independently complete
  results, optional scope narrowing, and the existing wait, handoff, and exclusive routes. They add
  no commands or required workflow steps.
- Regression coverage checks declaration rejection without authority, publication of 129 files in
  one directory-scoped commit after a result-declaration limit, retention of an oversized isolated
  candidate, and the existing 1093-file publication paths.

Validation: the complete 251-test runtime suite passed on macOS, with two Windows-only filename
alias tests skipped. Python compilation, coordination and Console entrypoint help, skill links,
unchanged skill command examples, and patch whitespace checks passed.

Build from the clean source commit with `scripts/plugin_dist.py`. Verify the source revision,
complete file set, permissions, and tree digest before marketplace synchronization and installation.
