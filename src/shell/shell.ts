// The window shell: floating glass sidebar (locations + views), unified toolbar with
// find, right-hand inspector, status bar. Built from the panel registry.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { getPanels, onRegistryChange, type PanelModule, type ShellContext } from "../core/registry";
import { addShortcut, cmd } from "../core/shortcuts";
import { springTo, SPRING } from "../core/spring";
import { flex } from "../core/reactive";
import { api, isTauri } from "../core/api";
import { bytes, symbolFor, sizeOf, middleEllipsis } from "../core/format";
import { store, on, startScan, select, type Row } from "../core/store";
import { chooseFolder, exportCsv } from "../core/actions";
import { setToastHost, toast } from "../core/ui";
import { mountStatusBar } from "./statusbar";
import { openSettings } from "./settings-sheet";
import { toggleCheatSheet } from "./cheatsheet";

const NARROW = 760;

export class Shell implements ShellContext {
  root: HTMLElement;
  sidebar!: HTMLElement;
  nav!: HTMLElement;
  navPill!: HTMLElement;
  vols!: HTMLElement;
  stage!: HTMLElement;
  inspector!: HTMLElement;
  inspectorBody!: HTMLElement;
  segmented!: HTMLElement;
  titleEl!: HTMLElement;
  subtitleEl!: HTMLElement;
  toasts!: HTMLElement;
  hosts = new Map<string, HTMLElement>();
  mounted = new Set<string>();
  subtitles = new Map<string, string>();
  current = "";
  currentInspector = "";
  narrow = innerWidth <= NARROW;
  sidebarOpen = !this.narrow;
  inspectorOpen = innerWidth > NARROW;

  constructor(root: HTMLElement) {
    this.root = root;
    this.build();
    onRegistryChange(() => this.renderNav());
    addEventListener("resize", () => this.layout());
    on("volumes", () => this.renderVolumes());
    on("tree", () => {
      this.renderVolumes();
      this.updateTitle();
    });
    on("rev", () => this.updateTitle());
    on("settings", () => {
      this.renderVolumes();
      this.updateTitle();
    });
    on("job", () => this.root.classList.toggle("scanning", !!store.job?.running && store.job.kind === "scan"));
    this.initDrop();
  }

  private build() {
    this.navPill = h("div.nav-pill");
    this.nav = h("nav.nav", { "aria-label": "Views" }, this.navPill);
    this.vols = h("div.vols", { "aria-label": "Locations" });
    const settingsRow = h(
      "button.nav-row.settings-row",
      { type: "button", onclick: () => openSettings(), title: "Settings (⌘,)" },
      sf("gearshape", 14),
      h("span.label", null, "Settings"),
      h("kbd", null, "⌘,"),
    );
    this.sidebar = h(
      "aside.sidebar.glass.rb",
      { "aria-label": "Sidebar" },
      h("div.sidebar-top", { "data-tauri-drag-region": "" },
        h("button.icon-btn.sidebar-toggle", { type: "button", title: "Hide sidebar (⌘⌥S)", onclick: () => this.toggleSidebar() }, sf("sidebar.left", 15)),
      ),
      h("div.sidebar-scroll", null,
        h("div.section-title", null, "Locations"),
        this.vols,
        h("button.nav-row.choose-row", { type: "button", onclick: () => chooseFolder(), title: "Choose a folder to scan (⌘O)" }, sf("folder.badge.plus", 14), h("span.label", null, "Choose Folder…"), h("kbd", null, "⌘O")),
        h("div.section-title", null, "Views"),
        this.nav,
      ),
      h("div.sidebar-foot", null, settingsRow),
    );

    this.titleEl = h("h1.tb-title", null, "Disk Analyser");
    this.subtitleEl = h("div.tb-subtitle");
    const toolbar = h(
      "header.toolbar",
      { "data-tauri-drag-region": "" },
      h("div.tb-left", { "data-tauri-drag-region": "" },
        h("button.icon-btn.capsule-btn.rb.show-sidebar", { type: "button", title: "Show sidebar (⌘⌥S)", onclick: () => this.toggleSidebar() }, sf("sidebar.left", 15)),
        h("div.tb-titles.glass-capsule", { "data-tauri-drag-region": "" }, this.titleEl, this.subtitleEl),
      ),
      h("div.tb-center", { "data-tauri-drag-region": "" }, this.buildSearch()),
      h("div.tb-right.glass-capsule.rb", null,
        h("button.icon-btn", { type: "button", title: "Rescan (⌘⇧R)", onclick: () => this.rescanAll() }, sf("arrow.clockwise", 14)),
        h("button.icon-btn", { type: "button", title: "Export as CSV (⌘E)", onclick: () => exportCsv(store.focus) }, sf("square.and.arrow.up", 14)),
        h("button.icon-btn.tb-keys", { type: "button", title: "Keyboard shortcuts (?)", onclick: () => toggleCheatSheet() }, sf("keyboard", 14)),
        h("button.icon-btn", { type: "button", title: "Toggle inspector (⌘⌥I)", onclick: () => this.toggleInspector() }, sf("sidebar.right", 15)),
      ),
    );

    this.stage = h("div.stage");
    this.segmented = h("div.segmented", { role: "tablist" });
    this.inspectorBody = h("div.inspector-body");
    this.inspector = h(
      "aside.inspector.glass.rb",
      { "aria-label": "Inspector" },
      h("div.sheet-handle", { onclick: () => this.root.classList.toggle("sheet-expanded") }),
      h("div.inspector-head", null, this.segmented),
      this.inspectorBody,
    );
    const status = h("footer.statusbar.glass-capsule.rb");
    this.toasts = h("div.toasts", { "aria-live": "polite" });
    setToastHost(this.toasts);
    const scrim = h("div.scrim", { onclick: () => this.toggleSidebar(false) });
    const drop = h("div.drop-hint", null, h("div.drop-card.glass-strong", null, sf("arrow.down.doc", 28), h("strong", null, "Drop to scan this folder")));

    clear(this.root);
    this.root.append(this.stage, toolbar, scrim, this.sidebar, this.inspector, status, this.toasts, drop);
    if (!isTauri) this.root.classList.add("browser");
    mountStatusBar(status, this);

    addShortcut({ keys: "⌘⌥S", label: "Show or hide sidebar", group: "Window", match: (e) => (e.metaKey || e.ctrlKey) && e.altKey && e.code === "KeyS", run: () => this.toggleSidebar() });
    addShortcut({ keys: "⌘⌥I", label: "Show or hide inspector", group: "Window", match: (e) => (e.metaKey || e.ctrlKey) && e.altKey && e.code === "KeyI", run: () => this.toggleInspector() });
    addShortcut({ keys: "⌘,", label: "Settings", group: "Window", match: cmd(","), run: () => openSettings() });
    addShortcut({ keys: "?", label: "Keyboard shortcuts", group: "Window", match: (e) => e.key === "?" && !e.metaKey, run: () => toggleCheatSheet() });
    addShortcut({ keys: "⌘O", label: "Choose a folder to scan", group: "Scan", match: cmd("o"), run: () => chooseFolder() });
    addShortcut({ keys: "⌘⇧R", label: "Rescan everything", group: "Scan", match: (e) => (e.metaKey || e.ctrlKey) && e.shiftKey && e.code === "KeyR", run: () => this.rescanAll() });
    addShortcut({ keys: "⌘E", label: "Export as CSV", group: "Scan", match: cmd("e"), run: () => exportCsv(store.focus) });
    addShortcut({ keys: "⌘F", label: "Find by name", group: "Scan", match: cmd("f"), run: () => this.root.querySelector<HTMLInputElement>(".search-input")?.focus() });
    this.layout();
    this.renderVolumes();
  }

  private rescanAll() {
    if (store.tree) startScan(store.tree.path, store.tree.label);
    else chooseFolder();
  }

  // ---------- find ----------
  private buildSearch() {
    const input = h("input.search-input", { type: "search", placeholder: "Find by name", spellcheck: "false", autocomplete: "off", "aria-label": "Find by name" }) as HTMLInputElement;
    const results = h("div.search-results.glass-strong", { hidden: true, role: "listbox" });
    const wrap = h("div.search.glass-capsule.rb", null, sf("magnifyingglass", 13), input, h("kbd", null, "⌘F"), results);
    let rows: Row[] = [];
    let sel = 0;
    let t = 0;
    const render = () => {
      clear(results);
      results.hidden = !rows.length && !input.value;
      if (!rows.length) {
        if (input.value.length >= 2) results.append(h("div.search-empty", null, store.tree ? "No matches" : "Scan something first"));
        else results.hidden = true;
        return;
      }
      rows.slice(0, 60).forEach((r, i) =>
        results.append(
          h("button.search-row", { type: "button", role: "option", "aria-selected": String(i === sel), onclick: () => pick(r), onpointerenter: () => { sel = i; mark(); } },
            sf(symbolFor(r), 13),
            h("span.label", null, r.name, h("small", null, middleEllipsis(r.path ?? "", 70))),
            h("small.num", null, bytes(sizeOf(r))),
          ),
        ),
      );
    };
    const mark = () => results.querySelectorAll(".search-row").forEach((el, i) => el.setAttribute("aria-selected", String(i === sel)));
    const pick = (r: Row) => {
      input.value = "";
      rows = [];
      render();
      input.blur();
      select(r.id, "find");
      if (this.current !== "tree" && this.current !== "map") this.showPanel("tree");
    };
    input.addEventListener("input", () => {
      clearTimeout(t);
      t = window.setTimeout(async () => {
        const q = input.value.trim();
        if (q.length < 2 || !store.tree) {
          rows = [];
          return render();
        }
        rows = await api<Row[]>(`/api/find?id=${store.focus}&q=${encodeURIComponent(q)}`).catch(() => []);
        sel = 0;
        render();
      }, 180);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") sel = Math.min(sel + 1, rows.length - 1);
      else if (e.key === "ArrowUp") sel = Math.max(sel - 1, 0);
      else if (e.key === "Enter" && rows[sel]) pick(rows[sel]);
      else if (e.key === "Escape") {
        input.value = "";
        rows = [];
        render();
        input.blur();
      } else return;
      e.preventDefault();
      mark();
    });
    input.addEventListener("blur", () => setTimeout(() => (results.hidden = true), 150));
    input.addEventListener("focus", () => rows.length && (results.hidden = false));
    return wrap;
  }

  // ---------- locations ----------
  renderVolumes() {
    clear(this.vols);
    const scanned = store.tree?.path;
    for (const v of store.volumes) {
      const usedPct = v.total ? (v.used / v.total) * 100 : 0;
      const purge = v.purgeable && v.total ? (v.purgeable / v.total) * 100 : 0;
      const active = scanned && (scanned === v.scan_path || scanned === v.mount);
      const row = h(
        "button.vol-row",
        { type: "button", "data-active": active ? "true" : null, title: `Scan ${v.name} (${v.scan_path})`, onclick: () => startScan(v.scan_path, v.name) },
        sf(v.root ? "internaldrive" : v.removable ? "externaldrive.badge.plus" : "externaldrive", 15),
        h("span.vol-main", null,
          h("span.vol-name", null, v.name),
          h("span.vol-bar", { "aria-hidden": "true" }, h("i.used", { style: `width:${usedPct.toFixed(1)}%` }), h("i.purge", { style: `left:${(usedPct - purge).toFixed(1)}%;width:${purge.toFixed(1)}%` })),
          h("small", null, `${bytes(v.free)} free of ${bytes(v.total, 0)}`),
        ),
      );
      this.vols.append(row);
    }
    if (scanned && !store.volumes.some((v) => scanned === v.scan_path || scanned === v.mount)) {
      this.vols.append(
        h("button.vol-row", { type: "button", "data-active": "true", title: scanned, onclick: () => startScan(scanned, store.tree!.label) },
          sf("folder", 15),
          h("span.vol-main", null, h("span.vol-name", null, store.tree!.label), h("small", null, middleEllipsis(scanned, 34))),
        ),
      );
    }
  }

  private updateTitle() {
    const t = store.tree;
    this.titleEl.textContent = t ? t.label : "Disk Analyser";
    this.subtitleEl.textContent = t ? `${bytes(sizeOf(t))} · ${t.files.toLocaleString()} files` : "";
  }

  // ---------- drag a folder onto the window ----------
  private async initDrop() {
    if (!isTauri) return;
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") this.root.classList.add("dropping");
      else if (p.type === "leave") this.root.classList.remove("dropping");
      else if (p.type === "drop") {
        this.root.classList.remove("dropping");
        const path = p.paths[0];
        if (path) startScan(path).catch(() => toast("Drop a folder (not a file) to scan it.", "warn"));
      }
    });
  }

  // ---------- views ----------
  renderNav() {
    const mains = getPanels("main");
    this.nav.querySelectorAll(".nav-row").forEach((r) => r.remove());
    for (const p of mains) {
      const row = h(
        "button.nav-row",
        { type: "button", "data-id": p.id, onclick: () => this.showPanel(p.id), title: p.title },
        sf(p.symbol, 14),
        h("span.label", null, p.title),
        p.shortcut ? h("kbd", null, `⌘${p.shortcut}`) : null,
      );
      this.nav.append(row);
      if (p.shortcut && !this.hosts.has(p.id)) {
        addShortcut({ keys: `⌘${p.shortcut}`, label: `Show ${p.title}`, group: "Views", match: cmd(p.shortcut), run: () => this.showPanel(p.id) });
      }
      if (!this.hosts.has(p.id)) {
        const host = h("section.panel-host", { "data-panel": p.id, hidden: true });
        this.stage.append(host);
        this.hosts.set(p.id, host);
      }
    }
    const insp = getPanels("inspector");
    clear(this.segmented);
    for (const p of insp) {
      this.segmented.append(h("button.seg", { type: "button", role: "tab", "data-id": p.id, onclick: () => this.showInspector(p.id) }, sf(p.symbol, 12), h("span", null, p.title)));
      if (!this.hosts.has(p.id)) {
        const host = h("section.inspector-host", { "data-panel": p.id, hidden: true });
        this.inspectorBody.append(host);
        this.hosts.set(p.id, host);
      }
    }
    if (!this.current && mains[0]) this.showPanel(mains[0].id);
    if (!this.currentInspector && insp[0]) this.showInspector(insp[0].id, false);
  }

  private ensureMounted(p: PanelModule) {
    if (this.mounted.has(p.id)) return;
    this.mounted.add(p.id);
    p.mount(this.hosts.get(p.id)!, this);
  }

  showPanel(id: string) {
    const p = getPanels("main").find((x) => x.id === id);
    if (!p) return;
    const prev = getPanels("main").find((x) => x.id === this.current);
    if (prev && prev.id !== id) {
      this.hosts.get(prev.id)!.hidden = true;
      prev.hide?.();
    }
    this.current = id;
    const host = this.hosts.get(id)!;
    host.hidden = false;
    this.ensureMounted(p);
    this.root.dataset.panel = id;
    p.show?.();
    this.nav.querySelectorAll<HTMLElement>(".nav-row").forEach((r) => r.classList.toggle("selected", r.dataset.id === id));
    requestAnimationFrame(() => this.movePill());
    if (this.narrow) this.toggleSidebar(false);
  }

  private movePill() {
    const sel = this.nav.querySelector<HTMLElement>(".nav-row.selected");
    if (!sel) return;
    if (!this.navPill.style.getPropertyValue("--py")) {
      this.navPill.style.setProperty("--py", `${sel.offsetTop}px`);
      this.navPill.style.setProperty("--ph", `${sel.offsetHeight}px`);
    }
    springTo(this.navPill, { "--py": sel.offsetTop, "--ph": sel.offsetHeight }, SPRING);
  }

  showInspector(id: string, open = true) {
    const p = getPanels("inspector").find((x) => x.id === id);
    if (!p) return;
    if (this.currentInspector && this.currentInspector !== id) {
      this.hosts.get(this.currentInspector)!.hidden = true;
      getPanels("inspector").find((x) => x.id === this.currentInspector)?.hide?.();
    }
    this.currentInspector = id;
    this.hosts.get(id)!.hidden = false;
    this.ensureMounted(p);
    p.show?.();
    this.segmented.querySelectorAll<HTMLElement>(".seg").forEach((s) => {
      s.classList.toggle("on", s.dataset.id === id);
      s.setAttribute("aria-selected", String(s.dataset.id === id));
    });
    if (open && !this.inspectorOpen) this.toggleInspector(true);
  }

  toggleSidebar(force?: boolean) {
    this.sidebarOpen = force ?? !this.sidebarOpen;
    this.layout();
    if (this.sidebarOpen) flex(this.sidebar, 40, 0, 0.004);
  }

  toggleInspector(force?: boolean) {
    this.inspectorOpen = force ?? !this.inspectorOpen;
    this.layout();
    if (this.inspectorOpen) flex(this.inspector, -40, 0, 0.004);
  }

  layout() {
    const narrow = innerWidth <= NARROW;
    if (narrow !== this.narrow) {
      this.narrow = narrow;
      this.sidebarOpen = !narrow;
      this.inspectorOpen = !narrow;
    }
    const c = this.root.classList;
    c.toggle("narrow", narrow);
    c.toggle("sidebar-open", this.sidebarOpen);
    c.toggle("inspector-open", this.inspectorOpen);
    dispatchEvent(new CustomEvent("shell-layout"));
  }

  setSubtitle(panelId: string, text: string) {
    this.subtitles.set(panelId, text);
  }

  toast(message: string, tone: "info" | "warn" | "error" = "info") {
    toast(message, tone);
  }

  openSettings(section?: string) {
    openSettings(section);
  }
}

