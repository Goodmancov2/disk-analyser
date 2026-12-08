import { clear } from "../core/dom";
import { api } from "../core/api";
import { registerPanel } from "../core/registry";
import { store, on, type Row } from "../core/store";
import { FileList } from "./filelist";
import { viewHead, seg, emptyNoScan } from "./common";

let host: HTMLElement;
let list: FileList;
let days = 365;
let min = 100_000_000;
let visible = false;

async function load() {
  if (!visible) return;
  if (!store.tree) {
    clear(host);
    host.append(emptyNoScan(host));
    return;
  }
  if (!host.querySelector(".flist")) build();
  list.set(await api<Row[]>(`/api/largest?id=${store.focus}&n=500&older_days=${days}&min=${min}`).catch(() => []));
}

function build() {
  clear(host);
  host.append(
    viewHead("Old & Big", "Large files nobody has changed in a long time: often old downloads, installers, exports and backups.",
      seg("Not modified for", [[180, "6 months"], [365, "1 year"], [730, "2 years"], [1825, "5 years"]], days, (v) => ((days = v), load())),
      seg("At least", [[10_000_000, "10 MB"], [100_000_000, "100 MB"], [1_000_000_000, "1 GB"]], min, (v) => ((min = v), load())),
    ),
    list.el,
  );
}

registerPanel({
  id: "old",
  title: "Old & Big",
  symbol: "clock.arrow.circlepath",
  placement: "main",
  order: 50,
  shortcut: "5",
  mount(el) {
    host = el;
    host.classList.add("view-host");
    list = new FileList({ empty: "No files match. Try a shorter age or a smaller size." });
    list.onChange = load;
    for (const ev of ["tree", "rev", "focus", "settings"]) on(ev, () => load());
  },
  show() {
    visible = true;
    load();
  },
  hide() {
    visible = false;
  },
});
