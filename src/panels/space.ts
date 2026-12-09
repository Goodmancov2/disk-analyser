// Disk Space: the whole disk, not just the folders a scan can read. Splits the APFS
// container into the scanned files, the space the scan couldn't see, the macOS
// volumes (System, Preboot, Recovery, VM, Update) and free space.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api, command, isTauri } from "../core/api";
import { registerPanel, type ShellContext } from "../core/registry";
import { bytes, pct } from "../core/format";
import { store, on, startScan, type Volume } from "../core/store";

interface Segment {
  id: string;
  kind: string;
  label: string;
  name?: string;
  device?: string;
  bytes: number;
  about: string;
  source: string;
  needs_scan?: boolean;
  errors?: number;
}
interface Space {
  error?: string;
  path: string;
  mount: string;
  device: string;
  container: string;
  kind: "apfs" | "plain";
  capacity: number;
  free: number;
  purgeable: number | null;
  segments: Segment[];
  snapshots: { volume: string; device: string; name: string }[];
  staged_update: boolean;
  notes: { kind: string; text: string; bytes?: number }[];
  scan: { root: string; alloc: number; errors: number; cancelled: boolean } | null;
  source: string;
}

const SYMBOL: Record<string, string> = {
  scanned: "folder",
  unseen: "eye.slash",
  data: "person.crop.circle",
  system: "apple.logo",
  preboot: "power",
  recovery: "cross.case",
  vm: "memorychip",
  update: "arrow.down.circle",
  backup: "clock.arrow.circlepath",
  volume: "externaldrive",
  overhead: "gearshape",
  free: "circle.dashed",
};

let host: HTMLElement;
let ctx: ShellContext;
let visible = false;
/** Mount point of the disk being explained; null = follow the current scan. */
let chosen: string | null = null;
let seq = 0;

function currentVolume(): Volume | undefined {
  if (chosen) return store.volumes.find((v) => v.mount === chosen);
  return store.volume ?? store.volumes.find((v) => v.root) ?? store.volumes[0];
}

function chips(cur: Volume | undefined) {
  const el = h("div.mini-seg.space-vols", { role: "radiogroup", "aria-label": "Disk" });
  for (const v of store.volumes) {
    const on = v.mount === cur?.mount;
    const b = h("button", { type: "button", role: "radio", "aria-checked": String(on) }, v.name);
    b.classList.toggle("on", on);
    b.onclick = () => {
      chosen = v.mount;
      load();
    };
    el.append(b);
  }
  return el;
}

function action(seg: Segment, s: Space, v: Volume | undefined): HTMLElement | null {
  const btn = (label: string, symbol: string, run: () => void) => h("button.btn.small", { type: "button", onclick: (e: Event) => (e.stopPropagation(), run()) }, sf(symbol, 11), label);
  switch (seg.kind) {
    case "scanned":
      return btn("Browse", "list.bullet.indent", () => ctx.showPanel("tree"));
    case "data":
      return v ? btn("Scan This Disk", "magnifyingglass", () => startScan(v.scan_path, v.name)) : null;
    case "unseen":
      if (!store.fullDiskAccess) return btn("Allow Full Disk Access…", "hand.raised", () => (isTauri ? command("open_privacy_settings") : ctx.openSettings("privacy")));
      return seg.errors ? btn("Show Unreadable Folders", "lock", () => ctx.showInspector("scaninfo")) : null;
    case "preboot":
      return s.staged_update && isTauri ? btn("Software Update…", "arrow.down.circle", () => command("open_software_update")) : null;
  }
  return null;
}

function render(s: Space, v: Volume | undefined) {
  clear(host);
  const head = h("header.view-head", null,
    h("div.vh-text", null, h("h2", null, "Disk Space"), h("p", null, "The whole disk, including the space a folder scan can't see: macOS, its helper volumes and protected folders.")),
    h("div.vh-controls", null, chips(v)),
  );
  if (s.error) {
    host.append(head, h("div.empty", null, sf("exclamationmark.triangle", 26), h("p", null, s.error)));
    return;
  }
  const used = s.capacity - s.free;
  const segs = s.segments.filter((x) => x.bytes > 0);
  const rows = new Map<string, HTMLElement>();
  const bar = h("div.space-bar", { role: "img", "aria-label": segs.map((x) => `${x.label} ${bytes(x.bytes)}`).join(", ") });
  const mark = (id: string | null) => {
    bar.querySelectorAll<HTMLElement>("i").forEach((i) => i.classList.toggle("dim", !!id && i.dataset.id !== id));
    rows.forEach((r, k) => r.classList.toggle("hot", k === id));
  };
  for (const x of segs) {
    const i = h("i", { "data-id": x.id, "data-kind": x.kind, title: `${x.label}: ${bytes(x.bytes)}`, style: `flex-grow:${x.bytes}` });
    i.onmouseenter = () => mark(x.id);
    i.onmouseleave = () => mark(null);
    i.onclick = () => rows.get(x.id)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    bar.append(i);
  }
  const list = h("div.space-list");
  for (const x of segs) {
    const row = h("div.space-row.rb", { "data-kind": x.kind },
      h("span.space-sw", { "data-kind": x.kind }, sf(SYMBOL[x.kind] ?? "square", 12)),
      h("div.space-main", null,
        h("div.space-title", null, h("strong", null, x.label), x.name && x.name !== x.label ? h("span.dim", null, ` ${x.name}`) : null, x.device ? h("small.space-dev", null, x.device) : null),
        h("p", null, x.about),
        h("small.src", { title: `Source: ${x.source}` }, x.source),
      ),
      h("div.space-num", null, h("strong.num", null, bytes(x.bytes)), h("small.num.dim", null, pct(x.bytes, s.capacity)), action(x, s, v)),
    );
    row.onmouseenter = () => mark(x.id);
    row.onmouseleave = () => mark(null);
    rows.set(x.id, row);
    list.append(row);
  }
  const summary = h("section.card.rb.space-card", null,
    h("div.space-top", null,
      h("div", null, h("strong.big-num.num", null, bytes(used)), h("span.dim", null, ` used of ${bytes(s.capacity)}`)),
      h("div.dim", null, h("span.num", null, bytes(s.free)), " free", ...(s.purgeable ? [" · ", h("span.num", null, bytes(s.purgeable)), " purgeable"] : [])),
    ),
    bar,
    h("small.src", { title: `Source: ${s.source}` }, `${s.kind === "apfs" ? `APFS container ${s.container}` : s.device} · ${s.source}`),
  );
  const notes: HTMLElement[] = [];
  for (const n of s.notes) {
    const sym = n.kind === "update" ? "arrow.down.circle" : n.kind === "snapshots" ? "clock.arrow.circlepath" : "sparkles";
    notes.push(h("p.space-note", null, sf(sym, 12), h("span", null, ...(n.bytes ? [h("span.num", null, bytes(n.bytes)), " purgeable. "] : []), n.text)));
  }
  if (s.snapshots.length) {
    notes.push(h("details.errs.space-snaps", null,
      h("summary", null, `${s.snapshots.length} APFS snapshot${s.snapshots.length === 1 ? "" : "s"}`),
      h("p.dim", null, "Snapshots keep old copies of changed files. macOS doesn't report their size without admin rights; it's included in the volume they belong to."),
      h("ul", null, ...s.snapshots.map((x) => h("li", null, h("span.dim", null, `${x.volume} · `), x.name))),
    ));
  }
  host.append(head, summary, list);
  if (notes.length) host.append(h("section.card.rb.space-notes", null, h("h3", null, "Good to know"), ...notes));
}

async function load() {
  if (!visible) return;
  const my = ++seq;
  const v = currentVolume();
  if (!host.childElementCount) host.append(h("div.empty", null, sf("internaldrive", 26), h("p", null, "Reading the disk…")));
  const q = v ? `?path=${encodeURIComponent(v.scan_path)}` : "";
  const s = await api<Space>(`/api/space${q}`).catch((e) => ({ error: String(e?.message ?? e) }) as Space);
  if (my !== seq || !visible) return;
  render(s, v);
}

registerPanel({
  id: "space",
  title: "Disk Space",
  symbol: "chart.bar.xaxis",
  placement: "main",
  order: 65,
  shortcut: "8",
  mount(el, c) {
    host = el;
    ctx = c;
    host.classList.add("view-host", "space-host");
    // A new scan of another disk switches the view to that disk.
    on("tree", () => ((chosen = null), load()));
    for (const ev of ["rev", "volumes"]) on(ev, () => load());
  },
  show() {
    visible = true;
    load();
  },
  hide() {
    visible = false;
  },
});
