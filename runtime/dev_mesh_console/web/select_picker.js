function placeMenu(trigger, menu) {
  const {left, top, bottom, width} = trigger.getBoundingClientRect();
  const {clientWidth, clientHeight} = document.documentElement;
  const gap = 6;
  const edge = 8;
  const below = clientHeight - bottom - gap - edge;
  const above = top - gap - edge;

  menu.style.setProperty("--select-width", `${width}px`);
  menu.style.maxHeight = "";
  const opensUp = menu.offsetHeight > below && above > below;
  menu.style.maxHeight = `${Math.max(0, Math.min(menu.offsetHeight, opensUp ? above : below))}px`;
  const menuWidth = menu.offsetWidth;
  const alignedLeft = left + width / 2 > clientWidth / 2 ? left + width - menuWidth : left;
  menu.style.left = `${Math.max(edge, Math.min(alignedLeft, clientWidth - edge - menuWidth))}px`;
  menu.style.top = `${opensUp ? top - gap - menu.offsetHeight : bottom + gap}px`;
}

export function enhanceSelect(select) {
  const label = select.labels[0];
  const dialog = select.closest("dialog");
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.id = `${select.id}-trigger`;
  trigger.className = "select-trigger";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-expanded", "false");
  if (select.required) trigger.setAttribute("aria-required", "true");
  label.id ||= `${select.id}-label`;
  label.htmlFor = trigger.id;
  trigger.setAttribute("aria-labelledby", label.id);

  const value = document.createElement("span");
  value.className = "select-value";
  trigger.append(value);
  const menu = document.createElement("div");
  menu.id = `${select.id}-options`;
  menu.className = "select-menu";
  menu.hidden = true;
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-labelledby", label.id);
  trigger.setAttribute("aria-controls", menu.id);

  select.after(trigger);
  select.hidden = true;
  (dialog ?? document.body).append(menu);

  let options = [];
  let active = null;
  let prefix = "";
  let typedAt = 0;

  function close() {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
    active = null;
    prefix = "";
  }

  function sync() {
    close();
    value.textContent = select.selectedOptions[0]?.label ?? "—";
    trigger.title = value.textContent;
    trigger.disabled = select.disabled || !Array.from(select.options).some(option => !option.matches(":disabled"));
  }

  function highlight(option) {
    if (!option) return;
    active?.removeAttribute("data-active");
    active = option;
    active.setAttribute("data-active", "");
    trigger.setAttribute("aria-activedescendant", active.id);

    const start = active.offsetTop;
    const end = start + active.offsetHeight;
    if (start < menu.scrollTop) menu.scrollTop = start;
    else if (end > menu.scrollTop + menu.clientHeight) menu.scrollTop = end - menu.clientHeight;
  }

  function open() {
    if (!menu.hidden || trigger.disabled) return;
    options = [];
    const rows = Array.from(select.options, (option, index) => {
      const row = document.createElement("div");
      row.id = `${menu.id}-${index}`;
      row.className = "select-option";
      row.dataset.index = index;
      row.textContent = option.label;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(option.selected));
      if (option.matches(":disabled")) row.setAttribute("aria-disabled", "true");
      else options.push(row);
      return row;
    });
    menu.replaceChildren(...rows);
    menu.hidden = false;
    menu.scrollTop = 0;
    placeMenu(trigger, menu);
    trigger.setAttribute("aria-expanded", "true");
    highlight(options.find(row => row.getAttribute("aria-selected") === "true") ?? options[0]);
  }

  function choose(option) {
    if (!options.includes(option)) return;
    const index = Number(option.dataset.index);
    close();
    if (index === select.selectedIndex) return;
    select.selectedIndex = index;
    sync();
    select.dispatchEvent(new Event("input", {bubbles: true}));
    select.dispatchEvent(new Event("change", {bubbles: true}));
  }

  trigger.addEventListener("click", () => {
    trigger.focus({preventScroll: true});
    if (menu.hidden) open();
    else close();
  });
  trigger.addEventListener("blur", close);
  trigger.addEventListener("keydown", event => {
    switch (event.key) {
      case "Escape":
        if (menu.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      case "ArrowUp":
      case "ArrowDown": {
        event.preventDefault();
        if (menu.hidden) open();
        else {
          const next = options.indexOf(active) + (event.key === "ArrowDown" ? 1 : -1);
          highlight(options[next]);
        }
        return;
      }
      case "Home":
      case "End":
        event.preventDefault();
        open();
        highlight(event.key === "Home" ? options[0] : options.at(-1));
        return;
      case "Enter":
      case " ":
        if (menu.hidden) return;
        event.preventDefault();
        choose(active);
        return;
      default:
        if (event.key.length !== 1 || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        event.preventDefault();
        open();
        prefix = (event.timeStamp - typedAt > 650 ? "" : prefix) + event.key.toLocaleLowerCase();
        typedAt = event.timeStamp;
        const start = options.indexOf(active) + (prefix.length === 1 ? 1 : 0);
        const ordered = [...options.slice(start), ...options.slice(0, start)];
        highlight(ordered.find(option => option.textContent.toLocaleLowerCase().startsWith(prefix)));
    }
  });

  // Keep focus on the combobox while choosing an option.
  menu.addEventListener("mousedown", event => event.preventDefault());
  menu.addEventListener("click", event => choose(event.target.closest("[role=option]")));
  document.addEventListener("pointerdown", event => {
    if (!trigger.contains(event.target) && !menu.contains(event.target)) close();
  });
  window.addEventListener("scroll", event => {
    if (event.target !== menu) close();
  }, true);
  window.addEventListener("resize", close);
  dialog?.addEventListener("close", close);

  select.addEventListener("change", sync);
  select.addEventListener("invalid", event => {
    event.preventDefault();
    trigger.focus();
    open();
  });
  new MutationObserver(sync).observe(select, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["disabled", "label", "selected"],
  });
  sync();
  return sync;
}
