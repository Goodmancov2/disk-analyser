import { clear } from "../core/dom";
import { api } from "../core/api";
import { registerPanel } from "../core/registry";
import { store, on, type Row } from "../core/store";
import { FileList } from "./filelist";
import { viewHead, seg, emptyNoScan } from "./common";

let host: HTMLElement;
let list: FileList;
let n = 100;
let visible = false;

async function load() {
  if (!visible) return;
  if (!store.tree) {
    clear(host);
    host.append(emptyNoScan(host));
    return;
  }
  if (!host.querySelector(".flist")) build();
  list.set(await api<Row[]>(`/api/largest?id=${store.focus}&n=${n}`).catch(() => []));
}

function build() {
  clear(host);
  host.append(
    viewHead("Largest Files", "The biggest single files, wherever they are. Tick some to move them to the Trash.", seg("How many", [[50, "50"], [100, "100"], [500, "500"]], n, (v) => ((n = v), load()))),
    list.el,
  );
}

registerPanel({
  id: "largest",
  title: "Largest Files",
  symbol: "arrow.up.doc",
  placement: "main",
  order: 30,
  shortcut: "3",
  mount(el) {
    host = el;
    host.classList.add("view-host");
    list = new FileList({ empty: "No files here." });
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
