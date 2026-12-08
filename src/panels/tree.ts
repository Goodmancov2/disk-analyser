// The TreeSize-style tree table: name, size, % of parent with an inline bar, files,
// last modified. Virtualised (only visible rows exist in the DOM) and lazy (folders
// load their children when opened), so it stays quick with millions of files.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api } from "../core/api";
import { registerPanel, type ShellContext } from "../core/registry";
import { bytes, count, date, pct, sizeOf, symbolFor, kindOf, sizeLabel, F } from "../core/format";
import { store, on, select, setFocus, nodeInfo, startScan, type Row } from "../core/store";
import { itemMenu, quickLook, reveal, copyPath, trash, chooseFolder } from "../core/actions";
import { contextMenu } from "../core/ui";
import { addShortcut } from "../core/shortcuts";

const ROW_H = 26;
const OVERSCAN = 8;

interface Rest {
  count: number;
  size: number;
  alloc: number;
  files: number;
}
interface VRow {
  r: Row;
  depth: number;
  open: boolean;
  parentSize: number;
  loading?: boolean;
  rest?: Rest; // "N smaller items" summary row
}

type SortBy = "size" | "name" | "files" | "mtime";

class TreeTable {
  host: HTMLElement;
  ctx: ShellContext;
  scroller!: HTMLElement;
  spacer!: HTMLElement;
  head!: HTMLElement;
  welcome!: HTMLElement;
  flat: VRow[] = [];
  expanded = new Set<number>();
  pool: HTMLElement[] = [];
  sortBy: SortBy = "size";
  desc = true;
  gen = -1;
  raf = 0;

  constructor(host: HTMLElement, ctx: ShellContext) {
    this.host = host;
    this.ctx = ctx;
    this.build();
    on("tree", () => this.load(true));
    on("rev", () => this.load(false));
    on("settings", () => this.load(false));
    on("volumes", () => !store.tree && this.renderWelcome());
    on("select", ({ id, source }: { id: number | null; source: string }) => {
      if (source !== "tree" && id !== null) this.revealId(id);
      else this.render();
    });
    addEventListener("shell-layout", () => this.schedule());
    new ResizeObserver(() => this.schedule()).observe(this.scroller);
    if (store.tree) this.load(true);
    else this.renderWelcome();
  }

  private build() {
    const col = (id: SortBy | "pct", label: string, cls: string) => {
      const b = h(`button.th.${cls}`, { type: "button", "data-sort": id }, h("span", null, label), sf("chevron.down", 9, "bold"));
      if (id !== "pct") b.onclick = () => this.setSort(id);
      else b.onclick = () => this.setSort("size");
      return b;
    };
    this.head = h("div.thead", { role: "row" },
      col("name", "Name", "c-name"),
      col("size", sizeLabel(), "c-size"),
      col("pct", "% of Parent", "c-pct"),
      col("files", "Files", "c-files"),
      col("mtime", "Modified", "c-date"),
    );
    this.spacer = h("div.tspacer");
    this.scroller = h("div.tscroll", { tabindex: "0", role: "treegrid", "aria-label": "Folder tree" }, this.spacer);
    this.welcome = h("div.welcome", { hidden: true });
    this.host.append(h("div.table.tree-table.rb", null, this.head, this.scroller), this.welcome);
    this.scroller.addEventListener("scroll", () => this.schedule(), { passive: true });
    this.scroller.addEventListener("keydown", (e) => this.key(e));
    this.scroller.addEventListener("contextmenu", (e) => {
      const i = this.indexAt(e);
      if (i < 0) return;
      e.preventDefault();
      const v = this.flat[i];
      if (v.rest) return;
      select(v.r.id, "tree");
      contextMenu(e.clientX, e.clientY, itemMenu(v.r, v.r.flags & F.DIR ? [{ label: "Show in Map", symbol: "square.grid.2x2", run: () => (setFocus(v.r.id), this.ctx.showPanel("map")) }] : []));
    });
    this.scroller.addEventListener("pointerdown", (e) => {
      const i = this.indexAt(e);
      if (i < 0) return;
      const v = this.flat[i];
      if ((e.target as HTMLElement).closest(".disc")) {
        this.toggle(i);
        return;
      }
      if (!v.rest) select(v.r.id, "tree");
    });
    this.scroller.addEventListener("dblclick", (e) => {
      const i = this.indexAt(e);
      if (i < 0 || (e.target as HTMLElement).closest(".disc")) return;
      const v = this.flat[i];
      if (v.rest) return;
      if (v.r.flags & F.DIR && v.r.kids) this.toggle(i);
      else quickLook(v.r.id);
    });
    this.updateHead();
  }

  private indexAt(e: MouseEvent): number {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".trow");
    return row ? Number(row.dataset.i) : -1;
  }

  // ---------- data ----------
  private async fetchChildren(id: number): Promise<{ rows: Row[]; rest: Rest | null }> {
    return api(`/api/children?id=${id}&by=${this.sortBy}&desc=${this.desc ? 1 : 0}`);
  }

  async load(reset: boolean) {
    if (!store.tree) return this.renderWelcome();
    this.welcome.hidden = true;
    this.host.classList.remove("empty-state");
    if (reset) {
      this.expanded = new Set([0]);
      this.scroller.scrollTop = 0;
    }
    this.updateHead();
    const root = await nodeInfo(0);
    if (!root) return;
    const flat: VRow[] = [{ r: root.row, depth: 0, open: false, parentSize: sizeOf(root.row) }];
    this.flat = flat;
    const gen = ++this.gen;
    // Re-open everything that was open, top-down.
    for (let i = 0; i < this.flat.length; i++) {
      if (gen !== this.gen) return;
      const v = this.flat[i];
      if (!v.rest && this.expanded.has(v.r.id) && v.r.kids) await this.open(i, false);
    }
    this.render();
    if (store.selected !== null && store.selected !== 0 && !this.flat.some((v) => v.r.id === store.selected && !v.rest)) select(0, "tree");
  }

  private async open(i: number, render = true) {
    const v = this.flat[i];
    if (v.open || !(v.r.flags & F.DIR) || !v.r.kids) return;
    v.open = true;
    v.loading = true;
    this.expanded.add(v.r.id);
    if (render) this.render();
    const { rows, rest } = await this.fetchChildren(v.r.id).catch(() => ({ rows: [] as Row[], rest: null }));
    v.loading = false;
    const idx = this.flat.indexOf(v);
    if (idx < 0 || !v.open) return;
    const ps = sizeOf(v.r);
    const kids: VRow[] = rows.map((r) => ({ r, depth: v.depth + 1, open: false, parentSize: ps }));
    if (rest) kids.push({ r: { id: -1, name: "", size: rest.size, alloc: rest.alloc, files: rest.files, dirs: 0, mtime: 0, flags: 0, kids: 0 }, depth: v.depth + 1, open: false, parentSize: ps, rest });
    this.flat.splice(idx + 1, 0, ...kids);
    if (render) {
      // Restore nested folders that were open before.
      for (let k = idx + 1; k < idx + 1 + kids.length; k++) {
        const c = this.flat[k];
        if (!c.rest && this.expanded.has(c.r.id) && c.r.kids) await this.open(k, false);
      }
      this.render();
    }
  }

  private close(i: number) {
    const v = this.flat[i];
    if (!v.open) return;
    v.open = false;
    this.expanded.delete(v.r.id);
    let j = i + 1;
    while (j < this.flat.length && this.flat[j].depth > v.depth) {
      if (!this.flat[j].rest) this.expanded.delete(this.flat[j].r.id);
      j++;
    }
    this.flat.splice(i + 1, j - i - 1);
    this.render();
  }

  private toggle(i: number) {
    const v = this.flat[i];
    if (v.open) this.close(i);
    else this.open(i);
  }

  private setSort(by: SortBy) {
    if (this.sortBy === by) this.desc = !this.desc;
    else {
      this.sortBy = by;
      this.desc = by !== "name";
    }
    this.load(false);
  }

  private updateHead() {
    this.head.querySelector(".c-size span")!.textContent = sizeLabel();
    this.head.querySelectorAll<HTMLElement>(".th").forEach((th) => {
      const on = th.dataset.sort === this.sortBy;
      th.classList.toggle("sorted", on);
      th.classList.toggle("asc", on && !this.desc);
      th.setAttribute("aria-sort", on ? (this.desc ? "descending" : "ascending") : "none");
    });
  }

  /** Open every ancestor of `id`, then select and scroll to it. */
  async revealId(id: number) {
    if (!store.tree) return;
    const info = await nodeInfo(id);
    if (!info) return;
    for (const c of info.chain.slice(0, -1)) {
      const i = this.flat.findIndex((v) => !v.rest && v.r.id === c.id);
      if (i < 0) break;
      if (!this.flat[i].open) await this.open(i);
    }
    const i = this.flat.findIndex((v) => !v.rest && v.r.id === id);
    this.render();
    if (i >= 0) this.scrollTo(i, true);
  }

  private scrollTo(i: number, center = false) {
    const top = i * ROW_H;
    const s = this.scroller;
    const vh = s.clientHeight;
    if (center && (top < s.scrollTop || top + ROW_H > s.scrollTop + vh)) s.scrollTop = top - vh / 2 + ROW_H;
    else if (top < s.scrollTop) s.scrollTop = top;
    else if (top + ROW_H > s.scrollTop + vh) s.scrollTop = top + ROW_H - vh;
  }

  // ---------- keyboard ----------
  private key(e: KeyboardEvent) {
    const i = this.flat.findIndex((v) => !v.rest && v.r.id === store.selected);
    const go = (j: number) => {
      j = Math.max(0, Math.min(this.flat.length - 1, j));
      const v = this.flat[j];
      if (v.rest) j = Math.max(0, j - 1);
      select(this.flat[j].r.id, "tree");
      this.scrollTo(j);
    };
    const v = this.flat[i];
    const meta = e.metaKey || e.ctrlKey;
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "PageDown") go(i + Math.floor(this.scroller.clientHeight / ROW_H));
    else if (e.key === "PageUp") go(i - Math.floor(this.scroller.clientHeight / ROW_H));
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(this.flat.length - 1);
    else if (e.key === "ArrowRight" && v) {
      if (v.r.flags & F.DIR && v.r.kids && !v.open) this.open(i);
      else if (v.open) go(i + 1);
    } else if (e.key === "ArrowLeft" && v) {
      if (v.open && !e.altKey) this.close(i);
      else {
        let p = i - 1;
        while (p >= 0 && this.flat[p].depth >= v.depth) p--;
        if (p >= 0) go(p);
      }
    } else if (e.key === " " && v) quickLook(v.r.id);
    else if (e.key === "Enter" && v && v.r.flags & F.DIR) {
      setFocus(v.r.id);
      this.ctx.showPanel("map");
    } else if (meta && e.key === "Backspace" && v) trash([{ ...v.r }]);
    else if (meta && e.key.toLowerCase() === "r" && !e.shiftKey && v) reveal(v.r.id);
    else if (meta && e.key.toLowerCase() === "c" && v) copyPath(v.r.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // ---------- rendering ----------
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  render() {
    if (!store.tree) return;
    const s = this.scroller;
    this.spacer.style.height = `${this.flat.length * ROW_H}px`;
    const first = Math.max(0, Math.floor(s.scrollTop / ROW_H) - OVERSCAN);
    const last = Math.min(this.flat.length, Math.ceil((s.scrollTop + s.clientHeight) / ROW_H) + OVERSCAN);
    const need = last - first;
    while (this.pool.length < need) {
      const el = this.makeRow();
      this.pool.push(el);
      s.append(el);
    }
    const total = sizeOf(store.tree);
    for (let k = 0; k < this.pool.length; k++) {
      const el = this.pool[k];
      const i = first + k;
      if (i >= last) {
        el.hidden = true;
        continue;
      }
      el.hidden = false;
      this.fill(el, i, total);
    }
  }

  private makeRow(): HTMLElement {
    return h("div.trow", { role: "row" },
      h("div.c-name", null, h("span.indent"), h("span.disc", null, sf("chevron.right", 10, "semibold")), sf("folder.fill", 14), h("span.nm")),
      h("div.c-size.num"),
      h("div.c-pct", null, h("span.bar", null, h("i")), h("span.pv.num")),
      h("div.c-files.num"),
      h("div.c-date"),
    );
  }

  private fill(el: HTMLElement, i: number, _total: number) {
    const v = this.flat[i];
    const r = v.r;
    el.dataset.i = String(i);
    el.style.transform = `translateY(${i * ROW_H}px)`;
    const sel = !v.rest && r.id === store.selected;
    el.classList.toggle("selected", sel);
    el.classList.toggle("rest", !!v.rest);
    el.classList.toggle("odd", i % 2 === 1);
    el.dataset.flags = String(r.flags);
    el.setAttribute("aria-selected", String(sel));
    el.setAttribute("aria-level", String(v.depth + 1));
    if (r.flags & F.DIR) el.setAttribute("aria-expanded", String(v.open));
    else el.removeAttribute("aria-expanded");
    const [cName, cSize, cPct, cFiles, cDate] = el.children as unknown as HTMLElement[];
    (cName.children[0] as HTMLElement).style.width = `${v.depth * 16}px`;
    const disc = cName.children[1] as HTMLElement;
    disc.classList.toggle("open", v.open);
    disc.classList.toggle("loading", !!v.loading);
    disc.style.visibility = r.flags & F.DIR && r.kids ? "visible" : "hidden";
    const icon = cName.children[2] as HTMLElement;
    const sym = v.rest ? "ellipsis" : symbolFor(r);
    if (icon.getAttribute("name") !== sym) icon.setAttribute("name", sym);
    icon.style.color = v.rest ? "var(--label-3)" : r.flags & F.DIR && !(r.flags & F.PACKAGE) ? "var(--k-folder)" : kindOf(r.name, r.flags).color;
    const nm = cName.children[3] as HTMLElement;
    const s = sizeOf(r);
    if (v.rest) {
      nm.textContent = `${v.rest.count.toLocaleString()} smaller items`;
    } else {
      nm.textContent = i === 0 ? store.tree!.label : r.name;
      nm.title = r.flags & F.ERROR ? `${r.name} — couldn't be read (permission denied)` : r.flags & F.OTHER_VOL ? `${r.name} — another volume, not included` : r.name;
    }
    cSize.textContent = r.flags & F.OTHER_VOL ? "—" : bytes(s);
    const p = v.parentSize ? s / v.parentSize : 0;
    (cPct.children[0].children[0] as HTMLElement).style.width = `${Math.min(100, p * 100)}%`;
    cPct.children[1].textContent = i === 0 ? "" : pct(s, v.parentSize);
    (cPct.children[0] as HTMLElement).style.visibility = i === 0 ? "hidden" : "visible";
    cFiles.textContent = r.flags & F.DIR || v.rest ? count(r.files) : "";
    cDate.textContent = v.rest ? "" : date(r.mtime);
  }

  // ---------- empty state ----------
  renderWelcome() {
    if (store.tree) return;
    this.host.classList.add("empty-state");
    this.welcome.hidden = false;
    clear(this.welcome);
    const vols = store.volumes;
    this.welcome.append(
      h("div.welcome-inner", null,
        h("div.welcome-mark", null, sf("chart.pie", 34)),
        h("h1", null, "See what's using your disk"),
        h("p.lede", null, "Pick a disk or a folder. Disk Analyser walks it in parallel, then shows every folder by size, a map of where the space goes, and the biggest, oldest and duplicate files."),
        h("div.welcome-vols", null,
          ...vols.map((v) => {
            const used = v.total ? (v.used / v.total) * 100 : 0;
            return h("button.welcome-vol.rb", { type: "button", onclick: () => startScan(v.scan_path, v.name) },
              sf(v.root ? "internaldrive" : "externaldrive", 22),
              h("span.wv-main", null,
                h("strong", null, v.name),
                h("span.vol-bar", null, h("i.used", { style: `width:${used.toFixed(1)}%` })),
                h("small", null, `${bytes(v.used)} used · ${bytes(v.free)} free`),
              ),
              sf("chevron.right", 11, "semibold"),
            );
          }),
          h("button.welcome-vol.choose.rb", { type: "button", onclick: () => chooseFolder() },
            sf("folder.badge.plus", 22),
            h("span.wv-main", null, h("strong", null, "Choose a Folder…"), h("small", null, "Or drop one onto this window")),
            h("kbd", null, "⌘O"),
          ),
        ),
        store.fullDiskAccess ? null : h("p.welcome-note", null, sf("lock", 11), " Without Full Disk Access some protected folders can't be measured. ",
          h("a", { href: "#", onclick: (e: Event) => (e.preventDefault(), this.ctx.openSettings("privacy")) }, "How to allow it")),
      ),
    );
  }
}

let table: TreeTable | null = null;

registerPanel({
  id: "tree",
  title: "Folders",
  symbol: "list.bullet.indent",
  placement: "main",
  order: 10,
  shortcut: "1",
  mount(host, ctx) {
    host.classList.add("tree-host");
    table = new TreeTable(host, ctx);
  },
  show() {
    table?.schedule();
    requestAnimationFrame(() => table?.scroller.focus({ preventScroll: true }));
  },
});

addShortcut({ keys: "Space", label: "Quick Look the selected item", group: "Items", match: () => false, run: () => {} });
addShortcut({ keys: "⌘R", label: "Reveal in Finder", group: "Items", match: () => false, run: () => {} });
addShortcut({ keys: "⌘C", label: "Copy path", group: "Items", match: () => false, run: () => {} });
addShortcut({ keys: "⌘⌫", label: "Move to Trash (asks first)", group: "Items", match: () => false, run: () => {} });
addShortcut({ keys: "→ ←", label: "Open or close a folder", group: "Items", match: () => false, run: () => {} });
addShortcut({ keys: "↩", label: "Show the folder in the map", group: "Items", match: () => false, run: () => {} });
