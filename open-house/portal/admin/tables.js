// Admin Console tables (console.js): every <table data-tkey="..."> can have its columns made wider or narrower,
// by dragging the right edge of a heading, and shown or hidden, from the Columns button at the end of the
// heading row. Each person's settings are kept on their account (POST /api/profile { table, hidden, widths },
// netlify/lib/profile.mjs) and come back with /api/me, so they follow them to other computers.
// Tables are redrawn often (filters, pages, sorting), so a watcher on the page applies the settings to every new
// table and row. Columns are known by their heading. On phones (720px and narrower) rows stack as cards: widths
// don't apply there and the headings are hidden, but hidden columns stay hidden.
window.OHTables = (function () {
  let prefs = {}; // { "<table>": { hidden: ["<heading>"], widths: { "<heading>": px } } }
  const ready = new WeakSet();
  const NARROW = matchMedia("(max-width:720px)");
  const MIN = 56; // narrowest a column can be dragged
  let root = null, seq = 0, menu = null;
  const sheet = document.head.appendChild(document.createElement("style"));
  const rules = new Map(); // tid -> css text for that table's widths

  const pref = (key) => (prefs[key] ||= {});
  const nameOf = (th) => (th.dataset.col || th.textContent).replace(/\s+/g, " ").trim();
  const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15M14.5 4.5v15"/></svg>';

  // The heading row's cells, with where each starts once colspans are counted.
  function columns(table) {
    const row = table.tHead?.rows[0];
    if (!row) return [];
    let at = 0;
    return [...row.cells].map((th) => { const c = { th, name: nameOf(th), start: at, span: th.colSpan || 1 }; at += c.span; return c; });
  }
  const isHidden = (key, name) => !!name && (pref(key).hidden || []).includes(name);

  // Hides the cells under hidden headings, row by row. A cell spanning columns that aren't all hidden stays.
  function applyHidden(table) {
    const key = table.dataset.tkey, cols = columns(table);
    const off = []; // position -> hidden?
    cols.forEach((c) => { for (let i = 0; i < c.span; i++) off[c.start + i] = isHidden(key, c.name); });
    for (const row of table.rows) {
      let at = 0;
      for (const cell of row.cells) {
        const span = cell.colSpan || 1;
        let hide = true;
        for (let i = 0; i < span; i++) if (!off[at + i]) { hide = false; break; }
        cell.classList.toggle("tcol-off", hide);
        at += span;
      }
    }
  }

  // Widths: once any column of this table has been dragged, the table is laid out from fixed widths, the dragged
  // ones as saved and the others as they came out naturally. Wide screens only.
  function writeRule(table, widths) {
    const tid = table.dataset.tid;
    if (!widths) rules.delete(tid);
    else {
      const sel = `table[data-tid="${tid}"]`;
      const cells = [...table.tHead.rows[0].cells];
      const sum = cells.reduce((n, th, i) => n + (th.classList.contains("tcol-off") ? 0 : widths[i] || 0), 0);
      rules.set(tid, `${sel}{table-layout:fixed;width:${Math.round(sum)}px;min-width:0}${sel} td{overflow-wrap:break-word}${sel} td .field{max-width:100%}`
        + cells.map((th, i) => (widths[i] ? `${sel}>thead>tr>th:nth-child(${i + 1}){width:${Math.round(widths[i])}px}` : "")).join(""));
    }
    sheet.textContent = `@media (min-width:721px){${[...rules.values()].join("")}}`;
  }
  // Natural widths of the shown headings (with this table's fixed widths taken off first).
  function measure(table) {
    writeRule(table, null);
    return [...table.tHead.rows[0].cells].map((th) => (th.classList.contains("tcol-off") ? 0 : th.getBoundingClientRect().width));
  }
  function applyWidths(table) {
    if (NARROW.matches || !table.isConnected) return;
    const saved = pref(table.dataset.tkey).widths || {};
    if (!Object.keys(saved).length) return writeRule(table, null);
    const natural = measure(table);
    writeRule(table, [...table.tHead.rows[0].cells].map((th, i) => (saved[nameOf(th)] ?? natural[i])));
  }

  // The Columns button sits in the last heading that's showing.
  function placeButton(table) {
    const cells = [...table.tHead.rows[0].cells].filter((th) => !th.classList.contains("tcol-off"));
    const host = cells[cells.length - 1];
    let btn = table.querySelector(".tcols-btn");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button"; btn.className = "tcols-btn"; btn.title = "Columns";
      btn.setAttribute("aria-label", "Choose columns"); btn.setAttribute("aria-haspopup", "true"); btn.setAttribute("aria-expanded", "false");
      btn.innerHTML = ICON;
      btn.addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(table, btn); });
    }
    if (host && btn.parentElement !== host) {
      table.querySelectorAll("th.tcols-host").forEach((th) => th.classList.remove("tcols-host"));
      host.classList.add("tcols-host"); host.append(btn);
    }
  }

  function setup(table) {
    ready.add(table);
    table.dataset.tid = `t${++seq}`;
    for (const c of columns(table)) {
      if (!c.name) continue; // the unnamed action column keeps its size and can't be hidden
      const grip = document.createElement("span");
      grip.className = "tcol-grip"; grip.setAttribute("aria-hidden", "true");
      grip.addEventListener("pointerdown", (e) => startDrag(e, table, c.th, grip));
      grip.addEventListener("click", (e) => e.stopPropagation()); // not a sort
      c.th.append(grip);
    }
  }

  function apply(table) {
    if (!table.tHead?.rows[0]) return;
    const fresh = !ready.has(table);
    if (fresh) setup(table);
    applyHidden(table);
    placeButton(table);
    if (fresh) applyWidths(table);
  }

  // ---- dragging a column's edge ----
  function startDrag(e, table, th, grip) {
    if (NARROW.matches || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const cells = [...table.tHead.rows[0].cells];
    const widths = cells.map((c) => (c.classList.contains("tcol-off") ? 0 : c.getBoundingClientRect().width));
    const i = cells.indexOf(th), x0 = e.clientX, w0 = widths[i];
    writeRule(table, widths); // freeze every column where it is, then move just this one
    grip.classList.add("on"); grip.setPointerCapture(e.pointerId);
    document.body.classList.add("tcol-dragging");
    const move = (ev) => { widths[i] = Math.max(MIN, w0 + ev.clientX - x0); writeRule(table, widths); };
    const up = () => {
      grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); grip.removeEventListener("pointercancel", up);
      grip.classList.remove("on"); document.body.classList.remove("tcol-dragging");
      const key = table.dataset.tkey, saved = {};
      cells.forEach((c, n) => { const name = nameOf(c); if (name && widths[n]) saved[name] = Math.round(widths[n]); });
      pref(key).widths = saved;
      save(key, { widths: saved });
    };
    grip.addEventListener("pointermove", move); grip.addEventListener("pointerup", up); grip.addEventListener("pointercancel", up);
  }

  // ---- the Columns menu ----
  function closeMenu() {
    if (!menu) return;
    menu.btn.setAttribute("aria-expanded", "false");
    menu.el.remove(); menu = null;
  }
  function toggleMenu(table, btn) {
    if (menu?.btn === btn) return closeMenu();
    closeMenu();
    const key = table.dataset.tkey;
    const named = columns(table).filter((c) => c.name);
    const el = document.createElement("div");
    el.className = "tcols-menu"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Columns");
    const draw = () => {
      const shown = named.filter((c) => !isHidden(key, c.name)).length;
      el.innerHTML = `<h4>Show columns</h4>${named.map((c) => {
        const on = !isHidden(key, c.name);
        return `<label><input type="checkbox" value="${c.name.replace(/"/g, "&quot;")}"${on ? " checked" : ""}${on && shown === 1 ? " disabled" : ""}> ${c.name.replace(/</g, "&lt;")}</label>`;
      }).join("")}<div class="tcols-foot">${Object.keys(pref(key).widths || {}).length ? '<button type="button" class="link" data-reset>Reset column widths</button>' : '<span class="fine">Drag a heading\'s right edge to resize.</span>'}</div>`;
    };
    draw();
    el.addEventListener("change", (e) => {
      const name = e.target.value, p = pref(key);
      p.hidden = e.target.checked ? (p.hidden || []).filter((h) => h !== name) : [...new Set([...(p.hidden || []), name])];
      everyTable(key, (t) => { applyHidden(t); placeButton(t); applyWidths(t); });
      draw(); position(el, btn);
      save(key, { hidden: p.hidden });
    });
    el.addEventListener("click", (e) => {
      e.stopPropagation(); // a click in the menu never closes it (the menu redraws, so the page can't tell it was inside)
      if (!e.target.closest("[data-reset]")) return;
      pref(key).widths = {};
      everyTable(key, (t) => writeRule(t, null));
      draw();
      save(key, { widths: {} });
    });
    document.body.append(el);
    menu = { el, btn };
    btn.setAttribute("aria-expanded", "true");
    position(el, btn);
    el.querySelector("input:not(:disabled)")?.focus();
  }
  function position(el, btn) {
    const r = btn.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
    el.style.top = `${r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
  }
  document.addEventListener("click", (e) => { if (menu && !menu.el.contains(e.target) && e.target !== menu.btn) closeMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && menu) { const b = menu.btn; closeMenu(); b.focus(); } });
  addEventListener("scroll", (e) => { if (menu && !menu.el.contains(e.target)) closeMenu(); }, { passive: true, capture: true });
  addEventListener("resize", () => closeMenu());

  // ---- saving, one request at a time so the last change is the one kept ----
  let saving = Promise.resolve();
  function save(table, settings) {
    saving = saving.then(() => fetch("/api/profile", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ table, ...settings }) })
      .then((r) => { if (!r.ok) throw new Error(r.status); })
      .catch(() => window.OHToast?.("Couldn't save your column settings. They'll reset on the next visit.", true)));
  }

  // ---- watching the page ----
  const everyTable = (key, fn) => root?.querySelectorAll(`table[data-tkey="${key}"]`).forEach(fn);
  function scan() {
    const tables = [...(root?.querySelectorAll("table[data-tkey]") || [])];
    tables.forEach(apply);
    // Tables drawn over (a new page of rows, another view) leave their widths behind; drop them.
    const live = new Set(tables.map((t) => t.dataset.tid));
    let gone = false;
    for (const tid of rules.keys()) if (!live.has(tid)) { rules.delete(tid); gone = true; }
    if (gone) sheet.textContent = `@media (min-width:721px){${[...rules.values()].join("")}}`;
  }
  function init(el, saved) {
    prefs = JSON.parse(JSON.stringify(saved || {}));
    root = el;
    // Right after each redraw, before it's painted (and in a background tab too, which paints nothing). The grips and
    // button scan adds bring one more pass, which changes nothing.
    new MutationObserver(scan).observe(root, { childList: true, subtree: true });
    NARROW.addEventListener("change", () => { closeMenu(); if (!NARROW.matches) root.querySelectorAll("table[data-tkey]").forEach(applyWidths); });
    scan();
  }

  return { init };
})();
