export function eventRecordLink(event, {t, eventLabel}) {
  const link = document.createElement("a");
  const query = new URLSearchParams({workspace: event.workspace_id, id: event.event_id});
  link.className = "event-record-link";
  link.href = `/api/event?${query}`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = t("archive.openEvent", {id: event.event_id});
  link.textContent = eventLabel(event.event);
  return link;
}

export function createArchiveHistory({request, t, eventLabel, formatTime, formatNumber}) {
  const panel = document.getElementById("archive-panel");
  const monthInput = document.getElementById("archive-month");
  const count = document.getElementById("archive-count");
  const preview = document.getElementById("archive-preview");
  const feedback = document.getElementById("archive-feedback");
  const eventsPanel = document.getElementById("archive-events");
  const navigation = document.getElementById("archive-navigation");
  const more = document.getElementById("archive-more");
  const lookupWorkspace = document.getElementById("archive-lookup-workspace");
  const lookupId = document.getElementById("archive-event-id");
  let workspace = "";
  let names = new Map();
  let events = [];
  let offset = null;
  let pendingPreview = null;
  let generation = 0;
  let loaded = false;

  function renderEvents() {
    eventsPanel.replaceChildren(...events.map(event => {
      const row = document.createElement("div");
      row.className = "event-row";
      const identity = document.createElement("div");
      identity.className = "event-identity";
      const meta = document.createElement("span");
      const actors = event.target_owner ? `${event.owner} → ${event.target_owner}` : event.owner;
      const outcome = event.outcome ? t(`recovery.outcome.${event.outcome}`) : "";
      meta.textContent = [
        names.get(event.workspace_id) || event.workspace_id, actors, event.run_id,
        event.scope, event.result_id, outcome,
      ].filter(Boolean).join(" · ");
      meta.title = meta.textContent;
      identity.append(eventRecordLink(event, {t, eventLabel}), meta);
      const time = document.createElement("time");
      time.dateTime = event.at;
      time.textContent = formatTime(event.at);
      row.append(identity, time);
      return row;
    }));
    navigation.hidden = offset === null;
  }

  function status(message) {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function url(path, fields = {}) {
    const query = new URLSearchParams(fields);
    if (workspace) query.set("workspace", workspace);
    return `${path}?${query}`;
  }

  async function loadPage(start) {
    const current = ++generation;
    more.disabled = true;
    try {
      const page = await request(url("/api/archive", {month: monthInput.value, offset: String(start)}));
      if (current !== generation) return;
      events = start ? [...events, ...page.events] : page.events;
      offset = page.next_offset;
      renderEvents();
    } catch (error) {
      if (current === generation) status(error.message);
    } finally {
      if (current === generation) more.disabled = false;
    }
  }

  async function loadIndex() {
    const current = ++generation;
    const selectedMonth = monthInput.value;
    events = [];
    offset = null;
    renderEvents();
    monthInput.disabled = true;
    status(t("status.loading"));
    try {
      const index = await request(url("/api/archive"));
      if (current !== generation) return;
      count.textContent = formatNumber(index.months.reduce((total, month) => total + month.event_count, 0));
      monthInput.replaceChildren(...index.months.map(month => {
        const option = document.createElement("option");
        option.value = month.month;
        option.textContent = `${month.month} · ${formatNumber(month.event_count)}`;
        return option;
      }));
      loaded = true;
      monthInput.disabled = !index.months.length;
      if (index.months.some(month => month.month === selectedMonth)) monthInput.value = selectedMonth;
      status(index.months.length ? "" : t("archive.noEvents"));
      if (index.months.length) await loadPage(0);
    } catch (error) {
      if (current === generation) status(error.message);
    }
  }

  panel.addEventListener("toggle", () => {
    if (panel.open) loadIndex();
  });
  monthInput.addEventListener("change", () => loadPage(0));
  more.addEventListener("click", () => {
    if (offset !== null) loadPage(offset);
  });
  preview.addEventListener("click", async () => {
    const scope = workspace;
    preview.disabled = true;
    try {
      const result = await request(url("/api/archive/preview"));
      if (scope === workspace) {
        pendingPreview = result;
        renderPreview();
      }
    } catch (error) {
      if (scope === workspace) status(error.message);
    } finally {
      preview.disabled = false;
    }
  });

  function renderPreview() {
    if (!pendingPreview) return;
    status(t("archive.eligible", {
      count: formatNumber(pendingPreview.event_count), days: pendingPreview.detail_days,
      size: (pendingPreview.payload_bytes / 1048576).toFixed(2),
    }));
  }

  return {
    update(selected, projectNames) {
      names = projectNames;
      lookupId.placeholder = t("archive.eventId");
      if (workspace !== selected) {
        workspace = selected;
        lookupWorkspace.value = selected;
        pendingPreview = null;
        loaded = false;
        count.textContent = "—";
        generation += 1;
        if (panel.open) loadIndex();
      } else if (loaded && panel.open) {
        renderEvents();
        renderPreview();
      }
    },
  };
}
