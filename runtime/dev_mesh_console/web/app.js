import { applyTranslations, diagnosticLabel, eventLabel, language, setLanguage, t } from "/i18n.js";
import { dashboardPresentation } from "/dashboard_presentation.js";
import {createRootPicker} from "/root_picker.js";
import {activeWorkGroups, createActivityHistory} from "/activity_history.js";
import {createArchiveHistory, eventRecordLink} from "/archive_history.js";
import {enhanceSelect} from "/select_picker.js";
import { renderFlow } from "/graph.js";
import {
  projectHasSignal,
  renderProjectOverview,
  selectableProjects,
} from "/project_overview.js";

const state = {
  dashboard: null,
  workspace: new URLSearchParams(location.search).get("workspace") || "",
  window: Number(new URLSearchParams(location.search).get("window") || 48),
  loading: false,
  loadGeneration: 0,
  loadController: null,
  historyView: "list",
  recentContentionsOpen: false,
  collecting: false,
  repairingDiscovery: false,
  flowScrollToLatest: true,
  flowDisclosureTouched: false,
  runClosePreview: null,
};

const nodes = Object.fromEntries([
  "connection-status", "refresh", "repair-discovery", "workspace", "window", "generated-at", "protocol-version",
  "metrics", "insights", "projects", "project-count", "active-details", "active-count", "flow-summary",
  "project-collaboration", "project-collaboration-count", "project-collaboration-panel",
  "projects-panel", "work-status-grid", "flow-panel", "diagnostics-panel", "lower-grid",
  "flow", "flow-scroll", "flow-scrollbar", "flow-scrollbar-control", "flow-owner-rail", "flow-tooltip", "flow-empty", "flow-legend", "flow-viewport", "diagnostics", "diagnostic-count",
  "events", "event-count", "events-window-note", "language", "theme", "add-root", "root-dialog", "root-form",
  "root-path", "root-list", "dialog-error", "close-dialog", "cancel-root",
  "action-feedback", "history-list-view", "history-graph-view", "history-view", "graph-view",
  "run-close-dialog", "run-close-form", "run-close-facts", "run-close-warning",
  "run-close-outcome", "run-close-reviewer", "run-close-reason", "run-close-evidence",
  "run-close-confirm", "run-close-error", "close-run-dialog", "cancel-run-close", "confirm-run-close",
].map((id) => [id, document.getElementById(id)]));

const reviewableRunDiagnostics = new Set([
  "run.join-only",
  "run.open-without-claim",
  "run.unclosed",
  "run.stale",
]);

const pendingDiagnosticCodes = new Set([
  "message.ack-stale",
  "claim.heartbeat-aging",
  "claim.finalization-pending",
  "claim.baseline-acknowledgement-pending",
  "claim.pending-after-wait",
  "claim.completion-pending",
  "contention.finalization-pending",
  "work.finalization-pending",
]);

const actionableDiagnosticCodes = new Set([
  "claim.heartbeat-stale",
  "claim.owner-run-missing",
  "claim.pending-without-contention",
  "claim.pending-after-cancel",
  "contention.live-stalled",
  "contention.orphaned",
  "handoff.source-terminal",
  "transaction.owner-run-missing",
  "transaction.initialization-needs-attention",
  "transaction.refresh-needs-attention",
  "direct-commit.needs-attention",
  "direct-commit.owner-run-missing",
  "cleanup.needs-attention",
  "cleanup.archive-pending",
  "observer.collection-incomplete",
  "observer.workspace-not-observed",
]);

function formatNumber(value) {
  return new Intl.NumberFormat(language() === "zh" ? "zh-CN" : "en").format(value ?? 0);
}

function formatTime(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(language() === "zh" ? "zh-CN" : "en", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function formatCompactAge(value) {
  if (!value) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return language() === "zh" ? "刚刚" : "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}${language() === "zh" ? "分" : "m"}`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}${language() === "zh" ? "时" : "h"}`;
  return `${Math.floor(seconds / 86400)}${language() === "zh" ? "天" : "d"}`;
}

function short(value, length = 36) {
  if (!value) return "—";
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

function div(className, text) {
  const node = document.createElement("div");
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function empty(titleKey, bodyKey, values = null) {
  const node = div("empty-state compact-empty");
  const title = document.createElement("strong");
  title.textContent = t(titleKey);
  const body = document.createElement("span");
  body.textContent = t(bodyKey, values);
  node.append(title, body);
  return node;
}

function activeTotal(active) {
  return Object.values(active ?? {}).reduce((total, value) => total + Number(value), 0);
}

function activeAuthorityDetails() {
  return (state.dashboard?.active_details ?? []).filter((item) => item.kind !== "run");
}

function visibleProjects() {
  const scoped = state.dashboard.projects.filter(
    (project) => !state.workspace || project.workspace_id === state.workspace,
  );
  return state.workspace ? scoped : scoped.filter(projectHasSignal);
}

function projectNames() {
  return new Map((state.dashboard?.projects ?? []).map((project) => [project.workspace_id, project.name]));
}

function updateStatus(kind, key) {
  const status = nodes["connection-status"];
  const label = t(key);
  status.className = `status-pill is-${kind}`;
  if (status.textContent !== label) status.textContent = label;
}

function diagnosticDisposition(item) {
  if (pendingDiagnosticCodes.has(item.code)) return "pending";
  if (item.severity === "critical" || actionableDiagnosticCodes.has(item.code)) return "action";
  return "audit";
}

function dashboardDiagnostics() {
  return state.dashboard.diagnostics ?? state.dashboard.operational.diagnostics ?? [];
}

function partitionDiagnostics(values) {
  return values.reduce((groups, item) => {
    groups[diagnosticDisposition(item)].push(item);
    return groups;
  }, {action: [], pending: [], audit: []});
}

function updateTopbarActions() {
  const labels = [
    ["add-root", "actions.addRoot"],
    ["refresh", state.collecting ? "actions.refreshing" : "actions.refresh"],
    ["repair-discovery", state.repairingDiscovery ? "actions.discoveryRepairing" : "actions.discoveryRepair"],
    ["language", "actions.language"],
  ];
  labels.forEach(([id, key]) => {
    const node = nodes[id];
    const label = t(key);
    node.title = label;
    node.setAttribute("aria-label", label);
  });
  for (const option of nodes.language.querySelectorAll("[data-language]")) {
    option.setAttribute("aria-pressed", String(option.dataset.language === language()));
  }
  const theme = document.documentElement.dataset.theme ?? "system";
  const themeLabel = `${t("actions.theme")} · ${t(`theme.${theme}`)}`;
  nodes.theme.title = themeLabel;
  nodes.theme.setAttribute("aria-label", themeLabel);
  nodes.refresh.classList.toggle("is-loading", state.collecting);
  nodes.refresh.setAttribute("aria-busy", String(state.collecting));
  nodes["repair-discovery"].classList.toggle("is-loading", state.repairingDiscovery);
  nodes["repair-discovery"].setAttribute("aria-busy", String(state.repairingDiscovery));
  nodes["repair-discovery"].hidden = state.dashboard?.collector?.infra_discovery === false;
}

function renderMetrics(presentation) {
  const dashboard = state.dashboard;
  const diagnostics = dashboardDiagnostics();
  const grouped = partitionDiagnostics(diagnostics);
  const hasCritical = grouped.action.some((item) => item.severity === "critical") || dashboard.collector.last_error;
  const diagnosticTone = hasCritical ? "danger" : grouped.action.length ? "attention" : "neutral";
  const values = [
    ["runs", t("metrics.activeRuns"), presentation.activeRunCount, presentation.activeRunCount ? "good" : "neutral"],
    ["authority", t("metrics.workScopes"), (dashboard.active_details ?? []).filter(item => item.kind === "claim").length, "neutral"],
    ["collaborations", t("metrics.collaborations"), dashboard.coordination?.relation_count ?? 0, "neutral"],
    ["diagnostics", t("metrics.diagnostics"), grouped.action.length, diagnosticTone],
  ];
  nodes.metrics.replaceChildren(...values.map(([key, label, value, tone]) => {
    const card = document.createElement(key !== "diagnostics" || diagnostics.length ? "button" : "div");
    card.className = `metric-card ${tone}`;
    if (card.tagName === "BUTTON") {
      card.type = "button";
      card.addEventListener("click", () => {
        const target = key === "diagnostics" ? "diagnostics-panel" : ["runs", "authority"].includes(key) ? "activity-panel" : "flow-panel";
        const panel = document.getElementById(target);
        openLinkedSection(panel);
        if (!panel.hidden) panel.scrollIntoView({block: "start"});
      });
    }
    card.dataset.metric = key;
    const caption = div("metric-caption", label);
    const number = document.createElement("strong");
    number.textContent = typeof value === "number" ? formatNumber(value) : value;
    card.append(caption, number);
    return card;
  }));
}

function insightCard(title, primary, facts, detail = "") {
  const card = div("insight-card");
  const heading = div("insight-heading");
  const label = document.createElement("span");
  label.textContent = title;
  const value = document.createElement("strong");
  value.textContent = primary;
  heading.append(label, value);
  const factRow = div("insight-facts");
  facts.forEach(([number, text, tone = ""]) => {
    const fact = div(`insight-fact ${tone}`.trim());
    const count = document.createElement("b");
    count.textContent = formatNumber(number);
    const caption = document.createElement("span");
    caption.textContent = text;
    fact.append(count, caption);
    factRow.append(fact);
  });
  card.append(heading, factRow);
  if (detail) card.append(div("insight-detail", detail));
  return card;
}

function renderQuietSummary() {
  const selectedProject = state.dashboard.projects.find((item) => item.workspace_id === state.workspace);
  const card = div("quiet-summary-card");
  const mark = div("quiet-summary-mark", "✓");
  const copy = div("quiet-summary-copy");
  const title = document.createElement("strong");
  title.textContent = t("quiet.title");
  const body = document.createElement("p");
  body.textContent = t(selectedProject ? "quiet.bodyScoped" : "quiet.bodyAll", {
    project: selectedProject?.name ?? "",
  });
  copy.append(title, body);
  card.append(mark, copy);
  nodes.insights.classList.remove("is-workbench");
  nodes.insights.classList.add("is-quiet");
  nodes.insights.replaceChildren(card);
}

function renderContentionWorkbench(presentation) {
  const operational = state.dashboard.operational;
  const pendingWait = !presentation.attention && dashboardDiagnostics().some((item) =>
    item.code === "claim.pending-after-wait" && (!state.workspace || item.workspace_id === state.workspace));
  const phase = presentation.attention ? "Active" : pendingWait ? "Pending" : "Recent";
  const workbench = div(`contention-workbench ${presentation.attention ? "is-active" : "is-recent"}`);
  const heading = div("contention-workbench-heading");
  const copy = div("contention-workbench-copy");
  const title = document.createElement("strong");
  title.textContent = t(`contention.title${phase}`);
  const body = document.createElement("p");
  body.textContent = t(`contention.body${phase}`);
  copy.append(title, body);
  heading.append(copy);
  if (!presentation.activeContentionCount) {
    const status = document.createElement("span");
    status.className = "contention-workbench-status";
    status.textContent = t(presentation.attention ? "contention.status.active"
      : pendingWait ? "contention.status.waiting" : "contention.status.resolved");
    heading.append(status);
  }

  const list = div("contention-list");
  const paths = operational.contention?.hot_paths ?? [];
  const names = projectNames();
  presentation.contentions.forEach((contention) => {
    const card = div("contention-card");
    const cardHeading = div("contention-card-heading");
    const identity = div("contention-card-identity");
    const label = document.createElement("strong");
    label.textContent = names.get(contention.workspaceId) || t("history.contention");
    const meta = document.createElement("span");
    meta.textContent = [short(contention.contentionId, 28), formatTime(contention.updatedAt ?? contention.openedAt)].filter(Boolean).join(" · ");
    identity.append(label, meta);
    const chip = document.createElement("span");
    chip.className = `contention-status is-${contention.status}`;
    chip.textContent = t(`contention.status.${contention.status}`);
    cardHeading.append(identity, chip);

    const participants = div("contention-participants");
    contention.participants.forEach((participant) => {
      const participantCard = div("contention-participant");
      const owner = document.createElement("strong");
      owner.textContent = participant.owner || "—";
      const run = document.createElement("span");
      run.textContent = `${t("flow.run")} · ${short(participant.run_id, 34)}`;
      const scope = document.createElement("code");
      scope.textContent = participant.scope || "—";
      participantCard.append(owner, run, scope);
      participants.append(participantCard);
    });

    card.append(cardHeading);
    if (contention.participants.length) card.append(participants);
    if (contention.reasonCode) {
      card.append(div("contention-reason", `${t("contention.reason")} · ${contention.reasonCode}`));
    }
    list.append(card);
  });

  const pathSection = div("contention-path-section");
  if (paths.length) {
    const pathLabel = document.createElement("span");
    pathLabel.textContent = t("contention.paths");
    const pathList = div("contention-paths");
    paths.slice(0, 5).forEach((item) => {
      const path = document.createElement("code");
      path.textContent = item.path;
      pathList.append(path);
    });
    if (paths.length > 5) {
      pathList.append(div("contention-more-paths", t("contention.morePaths", {
        count: formatNumber(paths.length - 5),
      })));
    }
    pathSection.append(pathLabel, pathList);
  }

  const next = div("contention-next");
  const nextLabel = document.createElement("strong");
  nextLabel.textContent = t("contention.nextLabel");
  const nextBody = document.createElement("span");
  nextBody.textContent = t(`contention.next${phase}`);
  next.append(nextLabel, nextBody);
  workbench.append(heading);
  if (phase === "Recent") {
    const disclosure = document.createElement("details");
    disclosure.className = "recent-contentions";
    disclosure.open = state.recentContentionsOpen;
    disclosure.addEventListener("toggle", () => {if (disclosure.isConnected) state.recentContentionsOpen = disclosure.open;});
    const summary = document.createElement("summary");
    summary.textContent = t("contention.showRecent", {count: presentation.contentionCount});
    disclosure.append(summary, list);
    if (paths.length) disclosure.append(pathSection);
    workbench.append(disclosure);
  } else {
    workbench.append(list);
    if (paths.length) workbench.append(pathSection);
    workbench.append(next);
  }
  nodes.insights.classList.remove("is-quiet");
  nodes.insights.classList.add("is-workbench");
  nodes.insights.replaceChildren(workbench);
}

function renderInsights(presentation) {
  if (presentation.showWorkbench || dashboardDiagnostics().some(item => item.code === "claim.pending-after-wait")) {
    renderContentionWorkbench(presentation);
    return;
  }
  if (presentation.quiet) {
    renderQuietSummary();
    return;
  }
  nodes.insights.classList.remove("is-quiet", "is-workbench");
  const operational = state.dashboard.operational;
  const contention = operational.contention;
  const transactions = operational.transaction_outcomes;
  const direct = operational.direct_commit;
  const pending = operational.pending_acknowledgements ?? {
    count: 0,
    requested: 0,
    acknowledged: 0,
    lifecycle_resolved: 0,
    historical: 0,
    oldest_at: null,
  };
  const hot = (contention.hot_paths ?? []).slice(0, 3)
    .map((item) => `${short(item.path, 22)} ×${formatNumber(item.count)}`)
    .join(" · ");
  nodes.insights.replaceChildren(
    insightCard(
      t("insights.contention"),
      `${formatNumber(contention.resolved)} / ${formatNumber(contention.opened)}`,
      [
        [contention.active, t("insights.active"), contention.active ? "attention" : ""],
        [contention.conflicts, t("insights.conflicts"), contention.conflicts ? "danger" : ""],
      ],
      hot || t("insights.noHotPaths"),
    ),
    insightCard(
      t("insights.transactions"),
      formatNumber(transactions.published),
      [
        [transactions.aborted, t("insights.aborted"), transactions.aborted ? "attention" : ""],
        [transactions.conflicted, t("insights.conflicted"), transactions.conflicted ? "danger" : ""],
        [direct.completed, t("insights.directCommits")],
      ],
    ),
    insightCard(
      t("insights.pending"),
      formatNumber(pending.count),
      [
        [pending.acknowledged, t("insights.acknowledged")],
        [pending.lifecycle_resolved, t("insights.lifecycleResolved")],
        [pending.historical, t("insights.historical")],
      ],
      pending.oldest_at ? `${t("insights.oldest")} ${formatCompactAge(pending.oldest_at)}` : "",
    ),
    insightCard(
      t("insights.independent"),
      formatNumber(state.dashboard.coordination?.independent_run_count ?? 0),
      [
        [state.dashboard.coordination?.participant_count ?? 0, t("insights.participants")],
        [state.dashboard.coordination?.relation_count ?? 0, t("insights.relations")],
      ],
      t("insights.independentDetail", {
        count: formatNumber(state.dashboard.coordination?.total_run_count ?? 0),
      }),
    ),
  );
}

function renderWorkspaceOptions() {
  const current = state.workspace;
  nodes.workspace.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = t("filters.allWorkspaces");
  nodes.workspace.append(all);
  selectableProjects(state.dashboard.projects, current).forEach((project) => {
      const option = document.createElement("option");
      option.value = project.workspace_id;
      option.textContent = project.name;
      nodes.workspace.append(option);
    });
  if (state.dashboard.projects.some((item) => item.workspace_id === current)) {
    nodes.workspace.value = current;
  } else {
    state.workspace = "";
    nodes.workspace.value = "";
  }
}

function selectWorkspace(workspaceId) {
  state.workspace = state.workspace === workspaceId ? "" : workspaceId;
  nodes.workspace.value = state.workspace;
  syncWorkspaceSelect();
  state.flowDisclosureTouched = false;
  nodes["flow-panel"].open = false;
  loadDashboard();
}

function renderProjectCollaboration(presentation) {
  nodes["project-collaboration-panel"].hidden = !presentation.showProjectRelations;
  if (!presentation.showProjectRelations) {
    nodes["project-collaboration-count"].textContent = "0";
    return;
  }
  const result = renderProjectOverview(
    nodes["project-collaboration"],
    presentation.projectCollaboration,
    {
      current: state.workspace,
      translate: t,
      formatNumber,
      formatTime,
      includeHints: false,
      onSelect: selectWorkspace,
    },
  );
  nodes["project-collaboration-count"].textContent = formatNumber(result.relationCount);
}

function renderProjects(presentation) {
  nodes["projects-panel"].hidden = !presentation.showProjects;
  nodes["work-status-grid"].classList.toggle("is-activity-only", !presentation.showProjects);
  const projects = visibleProjects()
    .sort((left, right) => {
    const leftScore = activeTotal(left.active) * 10000 + left.diagnostic_count * 1000 + left.coordination_count;
    const rightScore = activeTotal(right.active) * 10000 + right.diagnostic_count * 1000 + right.coordination_count;
    return rightScore - leftScore || left.name.localeCompare(right.name);
  });
  nodes["project-count"].textContent = formatNumber(projects.length);
  if (!projects.length) {
    nodes.projects.replaceChildren(empty("empty.quietProjectsTitle", "empty.quietProjectsBody"));
    return;
  }
  nodes.projects.replaceChildren(...projects.map((project) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `project-row${state.workspace === project.workspace_id ? " is-selected" : ""}`;
    const identity = div("project-identity");
    const title = document.createElement("strong");
    title.textContent = project.name;
    const root = document.createElement("span");
    root.textContent = project.root;
    identity.append(title, root);
    const facts = div("project-facts");
    const projectDiagnostics = dashboardDiagnostics().filter(
      (item) => item.workspace_id === project.workspace_id,
    );
    const issueTone = projectDiagnostics.some((item) => item.severity === "critical")
      ? "is-danger"
      : projectDiagnostics.length
        ? "is-attention"
        : "";
    const factsData = [
      [project.coordination_count, t("project.collaborations")],
      [activeTotal(project.active), t("project.active")],
      [project.diagnostic_count, project.diagnostic_count ? t("project.issues") : t("project.clean")],
    ];
    factsData.forEach(([value, label], index) => {
      const fact = div(index === 2 && project.diagnostic_count ? `fact ${issueTone}` : "fact");
      const number = document.createElement("b");
      number.textContent = formatNumber(value);
      const text = document.createElement("span");
      text.textContent = label;
      fact.append(number, text);
      facts.append(fact);
    });
    button.append(identity, facts);
    button.addEventListener("click", () => selectWorkspace(project.workspace_id));
    return button;
  }));
}

function renderActive() {
  const groups = activeWorkGroups(state.dashboard?.active_details);
  nodes["active-count"].textContent = formatNumber(groups.length);
  if (!groups.length) {
    nodes["active-details"].replaceChildren(empty("empty.activeTitle", "empty.activeBody"));
    return;
  }
  const names = projectNames();
  nodes["active-details"].replaceChildren(...groups.map(group => {
    const card = div("work-card");
    const heading = div("work-card-heading");
    const owner = document.createElement("strong");
    owner.textContent = group.owner || t("work.shared");
    const project = document.createElement("button");
    project.type = "button";
    project.className = "work-project";
    project.textContent = names.get(group.workspaceId) || group.workspaceId;
    project.addEventListener("click", () => selectWorkspace(group.workspaceId));
    heading.append(owner, project);
    const run = div("work-run", group.runId || "");
    card.append(heading, run);
    if (!group.objects.length) card.append(div("work-idle", t("work.noClaim")));
    group.objects.forEach(item => {
      const row = div("work-scope");
      const scope = document.createElement("span");
      scope.textContent = item.scope || item.object_id;
      const status = document.createElement("span");
      status.className = `object-status ${item.status !== "active" ? "is-pending" : ""}`;
      const key = `objectStatus.${item.status || "active"}`;
      status.textContent = `${t(`active.${item.kind}`)} · ${t(key) === key ? item.status : t(key)}`;
      row.append(scope, status);
      card.append(row);
    });
    const activity = document.createElement("button");
    activity.type = "button";
    activity.className = "work-history-link";
    activity.textContent = t("work.history");
    activity.addEventListener("click", () => {
      setHistoryView("list");
      nodes["flow-panel"].open = true;
      state.flowDisclosureTouched = true;
      const search = document.getElementById("history-search");
      search.value = group.runId || group.owner || "";
      search.dispatchEvent(new Event("input"));
      nodes["flow-panel"].scrollIntoView({block: "start"});
    });
    card.append(activity);
    return card;
  }));
}

function renderDiagnostics() {
  const values = dashboardDiagnostics();
  const groups = partitionDiagnostics(values);
  nodes["diagnostic-count"].textContent = formatNumber(groups.action.length);
  nodes["diagnostic-count"].title = t("diagnostic.summary", {
    action: formatNumber(groups.action.length),
    pending: formatNumber(groups.pending.length),
    audit: formatNumber(groups.audit.length),
  });
  nodes["diagnostics-panel"].hidden = values.length === 0;
  document.querySelector('.section-nav a[href="#diagnostics-panel"]').hidden = values.length === 0;
  nodes["lower-grid"].classList.toggle("is-audit-only", values.length === 0);
  if (!values.length) {
    nodes.diagnostics.replaceChildren();
    return;
  }
  const names = projectNames();
  const renderItem = (item, disposition) => {
    const pending = disposition === "pending";
    const audit = disposition === "audit";
    const row = div(`diagnostic-row severity-${item.severity}${pending ? " is-pending" : ""}${audit ? " is-audit" : ""}`);
    const badge = document.createElement("span");
    badge.className = "severity-badge";
    badge.textContent = pending
      ? t("diagnostic.pendingBadge")
      : audit ? t("diagnostic.auditBadge") : t(`severity.${item.severity}`);
    const identity = div("diagnostic-identity");
    const code = document.createElement("strong");
    code.textContent = diagnosticLabel(item.code);
    const meta = document.createElement("span");
    const workspace = names.get(item.workspace_id);
    const fields = [workspace, short(item.object_id)];
    if (item.code === "observer.collection-incomplete") {
      const reasons = Object.entries(item.issue_counts ?? {}).map(([reason, count]) =>
        t(`diagnostic.collection.${reason}`, {count: formatNumber(count)}));
      fields.splice(1, 1, ...reasons);
    } else if (item.code === "claim.pending-after-wait") {
      const originalClaims = item.original_claim_owners ?? [];
      fields.push(originalClaims.length
        ? t("diagnostic.wait.originalClaims", {owners: originalClaims.map(owner => short(owner)).join(", ")})
        : t("diagnostic.wait.review", {owner: short(item.owner || item.object_id)}));
      if (item.at) fields.push(`${t("diagnostic.waitingFor")} ${formatCompactAge(item.at)}`);
    } else if (pending) {
      fields.splice(1, 1,
        item.source_owner && item.target_owner ? `${short(item.source_owner)} → ${short(item.target_owner)}` : "",
        item.at ? `${t("diagnostic.waitingFor")} ${formatCompactAge(item.at)}` : "",
        item.topic,
      );
    }
    meta.textContent = fields.filter(Boolean).join(" · ");
    meta.title = [item.code, item.source_issue, ...(item.object_ids ?? [item.object_id])]
      .filter(Boolean).join(" · ");
    identity.append(code, meta);
    row.append(badge, identity);
    if (reviewableRunDiagnostics.has(item.code)) {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "button secondary diagnostic-action";
      action.textContent = t("recovery.review");
      action.addEventListener("click", () => {
        openRunCloseReview(item).catch((error) => {
          updateStatus("error", "status.error");
          console.error(error);
        });
      });
      row.append(action);
    }
    return row;
  };
  const children = [];
  [
    ["action", "diagnostic.group.action"],
    ["pending", "diagnostic.group.pending"],
    ["audit", "diagnostic.group.audit"],
  ].forEach(([kind, label]) => {
    if (!groups[kind].length) return;
    const heading = div(`diagnostic-group-heading is-${kind}`);
    heading.textContent = `${t(label)} · ${formatNumber(groups[kind].length)}`;
    children.push(heading, ...groups[kind].map((item) => renderItem(item, kind)));
  });
  nodes.diagnostics.replaceChildren(...children);
}

async function openRunCloseReview(item) {
  const preview = await request("/api/actions/run-close/preview", {
    method: "POST",
    body: JSON.stringify({workspace_id: item.workspace_id, run_id: item.object_id}),
  });
  state.runClosePreview = preview;
  const names = projectNames();
  const facts = [
    [t("recovery.project"), names.get(preview.workspace_id) || preview.workspace_root],
    [t("recovery.owner"), preview.owner],
    [t("recovery.run"), preview.run_id],
    [t("recovery.task"), preview.task || "—"],
    [t("recovery.blockers"), preview.blockers.reference_count || t("recovery.noBlockers")],
  ];
  nodes["run-close-facts"].replaceChildren(...facts.flatMap(([label, value]) => {
    const key = document.createElement("b");
    key.textContent = label;
    const text = document.createElement("span");
    text.textContent = String(value);
    text.title = String(value);
    return [key, text];
  }));
  nodes["run-close-warning"].hidden = !preview.authority_preserved;
  nodes["run-close-warning"].textContent = preview.authority_preserved
    ? t("recovery.authorityWarning")
    : "";
  nodes["run-close-outcome"].replaceChildren(...preview.allowed_outcomes.map((outcome) => {
    const option = document.createElement("option");
    option.value = outcome;
    option.textContent = t(`recovery.outcome.${outcome}`);
    return option;
  }));
  nodes["run-close-outcome"].value = preview.authority_preserved ? "abandoned" : "completed";
  nodes["run-close-reviewer"].value = localStorage.getItem("dev-mesh-reviewer") || "local-operator";
  nodes["run-close-reason"].value = "operator-reviewed";
  nodes["run-close-evidence"].value = "";
  nodes["run-close-confirm"].value = "";
  nodes["run-close-error"].hidden = true;
  nodes["run-close-dialog"].showModal();
}

function renderEvents() {
  const events = [...state.dashboard.events].reverse();
  nodes["event-count"].textContent = formatNumber(events.length);
  nodes["events-window-note"].hidden = !state.dashboard.selection?.events_truncated;
  nodes["events-window-note"].textContent = t("events.windowLimit", {count: formatNumber(events.length)});
  if (!events.length) {
    nodes.events.replaceChildren(empty("empty.eventsTitle", "empty.eventsBody"));
    return;
  }
  const names = projectNames();
  nodes.events.replaceChildren(...events.map((event) => {
    const row = div("event-row");
    const dot = div(`event-dot effect-${event.authority_effect}`);
    const identity = div("event-identity");
    const title = eventRecordLink(event, {t, eventLabel});
    const meta = document.createElement("span");
    meta.textContent = [names.get(event.workspace_id), short(event.owner), short(event.scope)].filter(Boolean).join(" · ");
    identity.append(title, meta);
    const time = document.createElement("time");
    time.dateTime = event.at;
    time.textContent = formatTime(event.at);
    row.append(dot, identity, time);
    return row;
  }));
}

function renderGraph(presentation) {
  const coordination = state.dashboard.coordination ?? {events: []};
  if (!state.flowDisclosureTouched) {
    nodes["flow-panel"].open = presentation.defaultOpenFlow;
  }
  const pieces = [
    state.window <= 48 ? `${state.window}h` : `${state.window / 24}d`,
    `${formatNumber(coordination.relation_count ?? 0)} ${t("flow.relations")}`,
    `${formatNumber(coordination.participant_count ?? 0)} ${t("flow.participants")}`,
    `${formatNumber(coordination.event_count ?? 0)} ${t("flow.keyEvents")}`,
    `${formatNumber(presentation.projectCollaboration.collaboration_relation_count)} ${t("flow.projectRelations")}`,
  ];
  if (coordination.events_truncated) pieces.push(t("flow.truncated"));
  nodes["flow-summary"].textContent = pieces.join(" · ");
  nodes["flow-legend"].hidden = !presentation.showFlow;
  nodes["flow-viewport"].hidden = !presentation.showFlow;
  nodes["flow-empty"].hidden = presentation.showFlow || presentation.showProjectRelations;
  if (!presentation.showFlow) {
    nodes.flow.replaceChildren();
    nodes["flow-owner-rail"].replaceChildren();
    nodes["flow-tooltip"].hidden = true;
    const content = empty("empty.flowTitle", "empty.flowIndependentBody", {
      count: formatNumber(coordination.independent_run_count ?? 0),
    });
    nodes["flow-empty"].replaceChildren(...content.children);
    return;
  }
  if (!nodes["flow-panel"].open || state.historyView !== "graph") return;
  const result = renderFlow(
    nodes.flow,
    nodes["flow-owner-rail"],
    nodes["flow-tooltip"],
    {...state.dashboard, events: coordination.events ?? []},
    projectNames(),
  );
  nodes["flow-empty"].hidden = result.eventCount !== 0;
  nodes["flow-scroll"].classList.toggle("is-empty", result.eventCount === 0);
  nodes["flow-scrollbar"].hidden = result.eventCount === 0;
  nodes["flow-owner-rail"].hidden = result.eventCount === 0;
  if (result.eventCount === 0) {
    const content = empty(
      "empty.flowTitle",
      "empty.flowIndependentBody",
      {count: formatNumber(coordination.independent_run_count ?? 0)},
    );
    nodes["flow-empty"].replaceChildren(...content.children);
  }
  if (state.flowScrollToLatest && result.eventCount) {
    requestAnimationFrame(() => scrollFlowToLatest());
    state.flowScrollToLatest = false;
  } else {
    updateFlowScrollbar();
  }
}

function updateFlowScrollbar() {
  const flow = nodes["flow-scroll"];
  const control = nodes["flow-scrollbar-control"];
  const maximum = Math.max(0, flow.scrollWidth - flow.clientWidth);
  control.max = String(maximum);
  control.value = String(Math.min(maximum, flow.scrollLeft));
  control.disabled = maximum === 0;
  const visible = flow.scrollWidth > 0 ? (flow.clientWidth / flow.scrollWidth) * 100 : 100;
  control.style.setProperty("--flow-scroll-thumb", `${Math.max(12, Math.min(100, visible))}%`);
}

function scrollFlowToLatest() {
  const target = Math.max(0, nodes["flow-scroll"].scrollWidth - nodes["flow-scroll"].clientWidth);
  nodes["flow-scroll"].scrollLeft = target;
  updateFlowScrollbar();
}

function render() {
  applyTranslations();
  updateTopbarActions();
  renderWorkspaceOptions();
  const presentation = dashboardPresentation(state.dashboard, state.workspace);
  renderMetrics(presentation);
  renderInsights(presentation);
  renderProjectCollaboration(presentation);
  renderProjects(presentation);
  renderActive();
  activityHistory.update(state.dashboard, state.workspace);
  renderGraph(presentation);
  renderDiagnostics();
  renderEvents();
  archiveHistory.update(state.workspace, projectNames());
  const collectedAt = state.dashboard.collector?.last_success_at;
  nodes["generated-at"].dateTime = collectedAt || "";
  nodes["generated-at"].textContent = formatTime(collectedAt);
  nodes["protocol-version"].textContent = state.dashboard.protocol_version;
  const groups = partitionDiagnostics(dashboardDiagnostics());
  const needsAttention = groups.action.length > 0 || state.dashboard.collector.last_error;
  const pending = groups.pending.length > 0 && !needsAttention;
  updateStatus(
    presentation.attention || needsAttention || pending ? "degraded" : "ready",
    presentation.attention ? "status.coordination" : needsAttention ? "status.review" : pending ? "status.pending" : "status.ready",
  );
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error?.message || `HTTP ${response.status}`);
  return value;
}

function notify(message, warning = false) {
  nodes["action-feedback"].textContent = message;
  nodes["action-feedback"].hidden = !message;
  nodes["action-feedback"].classList.toggle("is-warning", warning);
}

async function loadDashboard() {
  const generation = ++state.loadGeneration;
  state.loadController?.abort();
  state.loadController = new AbortController();
  state.loading = true;
  if (!state.dashboard) updateStatus("loading", "status.loading");
  const query = new URLSearchParams({window: String(state.window), limit: "240"});
  if (state.workspace) query.set("workspace", state.workspace);
  history.replaceState(null, "", `?${query}${location.hash}`);
  try {
    const value = await request(`/api/dashboard?${query}`, {signal: state.loadController.signal});
    if (generation !== state.loadGeneration) return;
    state.dashboard = value;
    render();
  } catch (error) {
    if (generation !== state.loadGeneration || error.name === "AbortError") return;
    updateStatus("error", "status.error");
    notify(`${t("status.error")} · ${error.message}`, true);
  } finally {
    if (generation === state.loadGeneration) state.loading = false;
  }
}

async function collect() {
  state.flowScrollToLatest = true;
  nodes.refresh.disabled = true;
  state.collecting = true;
  updateTopbarActions();
  try {
    await request("/api/collect", { method: "POST", body: "{}" });
    notify(t("actions.refreshed"));
    await loadDashboard();
  } catch (error) {
    updateStatus("error", "status.error");
    notify(error.message, true);
  } finally {
    nodes.refresh.disabled = false;
    state.collecting = false;
    updateTopbarActions();
  }
}

async function repairDiscovery() {
  nodes["repair-discovery"].disabled = true;
  state.repairingDiscovery = true;
  updateTopbarActions();
  try {
    await request("/api/actions/discovery/repair", { method: "POST", body: "{}" });
    notify(t("actions.discoveryChecked"));
    await loadDashboard();
  } catch (error) {
    updateStatus("error", "status.error");
    notify(error.message, true);
  } finally {
    nodes["repair-discovery"].disabled = false;
    state.repairingDiscovery = false;
    updateTopbarActions();
  }
}

const rootPicker = createRootPicker({request, onSaved: loadDashboard, notify});
const activityHistory = createActivityHistory({t, eventLabel, formatTime});
const archiveHistory = createArchiveHistory({request, t, eventLabel, formatTime, formatNumber});

function setHistoryView(view) {
  state.historyView = view;
  nodes["history-view"].hidden = view !== "list";
  nodes["graph-view"].hidden = view !== "graph";
  nodes["history-list-view"].setAttribute("aria-pressed", String(view === "list"));
  nodes["history-graph-view"].setAttribute("aria-pressed", String(view === "graph"));
  if (state.dashboard) renderGraph(dashboardPresentation(state.dashboard, state.workspace));
}

function applyTheme(value) {
  const theme = value === "dark" || value === "light" ? value : "system";
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  nodes.theme.dataset.preference = theme;
  localStorage.setItem("dev-mesh-theme", theme);
}

function openLinkedSection(section) {
  if (section?.tagName !== "DETAILS") return;
  if (section === nodes["flow-panel"]) state.flowDisclosureTouched = true;
  section.open = true;
}

nodes.refresh.addEventListener("click", collect);
nodes["repair-discovery"].addEventListener("click", repairDiscovery);
nodes.workspace.addEventListener("change", () => {
  state.workspace = nodes.workspace.value;
  state.flowScrollToLatest = true;
  state.flowDisclosureTouched = false;
  nodes["flow-panel"].open = false;
  loadDashboard();
});
nodes.window.addEventListener("change", () => {
  state.window = Number(nodes.window.value);
  state.flowScrollToLatest = true;
  state.flowDisclosureTouched = false;
  nodes["flow-panel"].open = false;
  loadDashboard();
});
nodes["flow-panel"].addEventListener("toggle", () => {
  if (nodes["flow-panel"].open && state.dashboard) {
    renderGraph(dashboardPresentation(state.dashboard, state.workspace));
  }
});
nodes["flow-panel"].querySelector("summary").addEventListener("click", () => {
  state.flowDisclosureTouched = true;
});
nodes["flow-scroll"].addEventListener("scroll", () => {
  updateFlowScrollbar();
});
nodes["flow-scrollbar-control"].addEventListener("input", () => {
  nodes["flow-scroll"].scrollLeft = Number(nodes["flow-scrollbar-control"].value);
});
for (const option of nodes.language.querySelectorAll("[data-language]")) {
  option.addEventListener("click", () => {
    setLanguage(option.dataset.language);
    if (state.dashboard) render();
    else updateTopbarActions();
    if (nodes["root-dialog"].open) rootPicker.render();
    translatePlaceholders();
  });
}
nodes.theme.addEventListener("click", () => {
  const current = localStorage.getItem("dev-mesh-theme") || "system";
  applyTheme(current === "system" ? "light" : current === "light" ? "dark" : "system");
  updateTopbarActions();
});
for (const link of document.querySelectorAll(".section-nav a")) {
  link.addEventListener("click", () => openLinkedSection(document.getElementById(link.hash.slice(1))));
}
nodes["add-root"].addEventListener("click", () => rootPicker.open());
nodes["history-list-view"].addEventListener("click", () => setHistoryView("list"));
nodes["history-graph-view"].addEventListener("click", () => setHistoryView("graph"));
nodes["close-run-dialog"].addEventListener("click", () => nodes["run-close-dialog"].close());
nodes["cancel-run-close"].addEventListener("click", () => nodes["run-close-dialog"].close());
nodes["run-close-form"].addEventListener("submit", async (event) => {
  event.preventDefault();
  const preview = state.runClosePreview;
  if (!preview) return;
  nodes["run-close-error"].hidden = true;
  if (nodes["run-close-confirm"].value !== preview.run_id) {
    nodes["run-close-error"].textContent = t("recovery.confirmMismatch");
    nodes["run-close-error"].hidden = false;
    return;
  }
  nodes["confirm-run-close"].disabled = true;
  try {
    const reviewer = nodes["run-close-reviewer"].value;
    await request("/api/actions/run-close", {
      method: "POST",
      body: JSON.stringify({
        workspace_id: preview.workspace_id,
        run_id: preview.run_id,
        review_token: preview.review_token,
        reviewer,
        outcome: nodes["run-close-outcome"].value,
        reason_code: nodes["run-close-reason"].value,
        evidence: nodes["run-close-evidence"].value,
      }),
    });
    localStorage.setItem("dev-mesh-reviewer", reviewer);
    nodes["run-close-dialog"].close();
    state.runClosePreview = null;
    state.flowScrollToLatest = true;
    await loadDashboard();
  } catch (error) {
    nodes["run-close-error"].textContent = error.message;
    nodes["run-close-error"].hidden = false;
  } finally {
    nodes["confirm-run-close"].disabled = false;
  }
});

function translatePlaceholders() {
  document.getElementById("directory-search").placeholder = t("picker.search");
  document.getElementById("history-search").placeholder = t("history.search");
}
translatePlaceholders();
nodes.window.value = String(state.window);
applyTheme(localStorage.getItem("dev-mesh-theme") || "system");
applyTranslations();
const syncWorkspaceSelect = enhanceSelect(nodes.workspace);
document.querySelectorAll("select:not(#workspace)").forEach(enhanceSelect);
updateTopbarActions();
openLinkedSection(document.getElementById(location.hash.slice(1)));
loadDashboard();
setInterval(() => {
  if (!document.hidden && !state.loading && !document.activeElement?.closest("#flow-panel, #insights, #active-details, #archive-panel")
      && !document.querySelector('.select-trigger[aria-expanded="true"]')
      && !nodes["root-dialog"].open && !nodes["run-close-dialog"].open) loadDashboard();
}, 15000);
