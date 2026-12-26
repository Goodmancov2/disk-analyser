// Possible duplicates (opt-in, because it reads file contents): same size, then
// same first and last 64 KB, then the same full BLAKE3 hash.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api } from "../core/api";
import { registerPanel } from "../core/registry";
import { bytes } from "../core/format";
import { settings } from "../core/settings";
import { store, on, poll, cancelJob, type Row } from "../core/store";
import { FileList } from "./filelist";
import { viewHead, emptyNoScan } from "./common";

interface Group {
  size: number;
  hash: string;
  wasted: number;
  items: Row[];
}
let host: HTMLElement;
let list: FileList;
let visible = false;
let groups: Group[] | null = null;

async function load() {
  if (!visible) return;
  if (!store.tree) {
    clear(host);
    host.append(emptyNoScan(host));
    return;
  }
  const r = await api<{ root: number; groups: Group[] } | null>("/api/dups").catch(() => null);
  groups = r?.groups ?? null;
  render();
}

async function start() {
  try {
    await api("/api/dups", { body: { id: store.focus, min: settings.dup_min_size } });
    poll();
    render();
  } catch (e) {
    alert((e as Error).message);
  }
}

function render() {
  clear(host);
  const running = store.job?.running && store.job.kind === "dups";
  const btn = h("button.btn.primary", { type: "button", onclick: start, disabled: !!store.job?.running }, sf("doc.on.doc", 12), groups ? "Search Again" : "Find Duplicates") as HTMLButtonElement;
  const keepNewest = h("button.btn", { type: "button", disabled: !groups?.length, title: "Tick every copy except the most recently modified one in each group" }, "Tick All but Newest") as HTMLButtonElement;
  keepNewest.onclick = () => {
    for (const g of groups ?? []) {
      const newest = [...g.items].sort((a, b) => b.mtime - a.mtime)[0];
      for (const it of g.items) list.tick(it.id, it.id !== newest.id);
    }
  };
  host.append(viewHead("Duplicates", `Files with identical contents. Off until you ask, because it reads the files. Ignores files under ${bytes(settings.dup_min_size, 0)} (change in Settings).`, keepNewest, btn));
  if (running) {
    const j = store.job!;
    const frac = j.to_hash ? j.hashed / j.to_hash : j.files ? (j.dirs / j.files) * 0.3 : 0;
    host.append(
      h("div.dup-progress.rb", null,
        h("div.ring-spin"),
        h("div", null, h("strong", null, j.current || "Grouping files by size"), h("div.progress", null, h("i", { style: `width:${(Math.min(1, frac) * 100).toFixed(1)}%` })), h("small.dim", null, j.to_hash ? `${bytes(j.hashed)} of ${bytes(j.to_hash)} read` : `${j.dirs.toLocaleString()} of ${j.files.toLocaleString()} same-size files compared`)),
        h("button.btn", { type: "button", onclick: () => cancelJob() }, "Stop"),
      ),
    );
    return;
  }
  if (!groups) {
    host.append(h("div.empty", null, sf("doc.on.doc", 28), h("p", null, "Find files that are exact copies of each other."), h("p.hint", null, "Only reads files the same size as another file, and never downloads files from iCloud. Nothing is changed.")));
    return;
  }
  const wasted = groups.reduce((s, g) => s + g.wasted, 0);
  const sum = h("p.dup-sum");
  if (groups.length) sum.append(h("strong", null, bytes(wasted)), ` or less could be freed by keeping one copy from each of ${groups.length.toLocaleString()} groups.`);
  else sum.append("No duplicates found.");
  host.append(sum);
  list.setGroups(groups.map((g) => ({ title: `${g.items.length} copies · ${bytes(g.size)} each`, sub: `${bytes(g.wasted)} extra`, rows: g.items })));
  host.append(list.el);
}

registerPanel({
  id: "dups",
  title: "Duplicates",
  symbol: "doc.on.doc",
  placement: "main",
  order: 60,
  shortcut: "6",
  mount(el) {
    host = el;
    host.classList.add("view-host");
    list = new FileList({ empty: "No duplicates found." });
    list.onChange = load;
    for (const ev of ["tree", "rev", "settings"]) on(ev, () => load());
    on("job", (j) => visible && j?.kind === "dups" && render());
    on("job-done", (j) => j?.kind === "dups" && load());
  },
  show() {
    visible = true;
    load();
  },
  hide() {
    visible = false;
  },
});
