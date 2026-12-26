// Things you can do to an item: reveal, Quick Look, copy path, rescan, trash, export.
// Anything that touches the disk goes through a Tauri command (never the HTTP preview).
import { api, command, isTauri } from "./api";
import { h } from "./dom";
import { bytes, sizeOf, symbolFor } from "./format";
import { store, nodeInfo, poll, startScan, type Row } from "./store";
import { confirmSheet, toast, type MenuItem } from "./ui";
import { sf } from "./sf";

const appOnly = (what: string) => toast(`${what} works inside the app (not in a browser preview).`, "warn");

export async function reveal(id: number) {
  if (!isTauri) return appOnly("Reveal in Finder");
  await command("reveal", { id }).catch((e) => toast(String(e), "error"));
}

export async function quickLook(id: number) {
  if (!isTauri) return appOnly("Quick Look");
  await command("quicklook", { id }).catch((e) => toast(String(e), "error"));
}

export async function copyPath(id: number) {
  const info = await nodeInfo(id);
  if (!info) return;
  try {
    await navigator.clipboard.writeText(info.path);
    toast("Path copied");
  } catch {
    toast("Couldn't copy to the clipboard", "error");
  }
}

export async function rescan(id: number) {
  try {
    await api("/api/rescan", { body: { id } });
    poll();
  } catch (e) {
    toast((e as Error).message, "warn");
  }
}

/** Move items to the Trash, after a confirmation that names them and their total size. */
export async function trash(rows: Row[]): Promise<boolean> {
  if (!rows.length) return false;
  if (!isTauri) {
    appOnly("Move to Trash");
    return false;
  }
  if (rows.some((r) => r.id === 0)) {
    toast("The scanned folder itself can't be moved to the Trash from here.", "warn");
    return false;
  }
  // The confirmation shows full paths, and the app only moves exactly those.
  const paths = await Promise.all(rows.map(async (r) => {
    if (r.path) return r.path;
    const info = await nodeInfo(r.id);
    return info?.row.name === r.name ? info.path : null;
  }));
  if (paths.some((p) => p === null)) {
    toast("The scan has changed. Select the item again.", "warn");
    return false;
  }
  rows = rows.map((r, i) => ({ ...r, path: paths[i]! }));
  const total = rows.reduce((s, r) => s + sizeOf(r), 0);
  const shown = rows.slice(0, 8);
  const title = rows.length === 1 ? `Move “${rows[0].name}” to the Trash?` : `Move ${rows.length} items to the Trash?`;
  const ok = await confirmSheet({
    title,
    symbol: "trash",
    danger: true,
    confirm: "Move to Trash",
    body: [
      h("ul.sheet-list", null, ...shown.map((r) => h("li", null, sf(symbolFor(r), 13), h("span.label", { title: r.path ?? r.name }, "\u200E" + (r.path ?? r.name) + "\u200E"), h("span.num", null, bytes(sizeOf(r)))))),
      rows.length > shown.length ? h("p.sheet-more", null, `and ${rows.length - shown.length} more`) : null,
      h("p.sheet-total", null, "Total: ", h("strong", null, bytes(total))),
      h("p.sheet-note", null, "Items go to the Trash, not deleted. You can put them back from the Trash in Finder until you empty it."),
    ].filter(Boolean) as Node[],
  });
  if (!ok) return false;
  const r = await command<{ trashed: number[]; failed: { path?: string; error: string }[] }>("trash", { items: rows.map((x) => ({ id: x.id, path: x.path })) }).catch((e) => {
    toast(String(e), "error");
    return null;
  });
  if (!r) return false;
  if (r.trashed.length) toast(`Moved ${r.trashed.length} item${r.trashed.length === 1 ? "" : "s"} to the Trash`);
  for (const f of r.failed.slice(0, 3)) toast(`${f.path ? f.path.split("/").pop() + ": " : ""}${f.error}`, "warn");
  if (store.selected !== null && r.trashed.includes(store.selected)) store.selected = null;
  poll();
  return r.trashed.length > 0;
}

export async function exportCsv(id = store.focus ?? 0) {
  if (!isTauri) return appOnly("Export");
  const choice = await confirmSheet({
    title: "What should the CSV include?",
    symbol: "tablecells",
    confirm: "Folders Only",
    other: "Everything",
    body: [h("p", null, "Folders only keeps the file small and opens quickly in Numbers or Excel. Everything has one row per file.")],
  });
  if (!choice) return;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const label = (store.tree?.label ?? "scan").replace(/[/:]/g, "-");
  const path = await save({ defaultPath: `${label} — Disk Analyser.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (!path) return;
  try {
    const n = await command<number>("export_csv", { id, path, foldersOnly: choice === true });
    toast(`Exported ${n.toLocaleString()} rows`);
  } catch (e) {
    toast(String(e), "error");
  }
}

export async function chooseFolder() {
  if (!isTauri) {
    const p = prompt("Folder to scan (absolute path)");
    if (p) startScan(p);
    return;
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const p = await open({ directory: true, multiple: false, title: "Choose a folder to scan" });
  if (typeof p === "string") startScan(p);
}

/** The standard menu for an item (rows in any view). */
export function itemMenu(row: Row, extra: MenuItem[] = []): (MenuItem | "-")[] {
  const isDir = !!(row.flags & 1);
  return [
    { label: "Reveal in Finder", symbol: "folder", keys: "⌘R", run: () => reveal(row.id) },
    { label: "Quick Look", symbol: "eye", keys: "Space", run: () => quickLook(row.id) },
    { label: "Copy Path", symbol: "doc.on.doc", keys: "⌘C", run: () => copyPath(row.id) },
    ...extra,
    "-",
    { label: "Rescan Folder", symbol: "arrow.clockwise", disabled: !isDir, run: () => rescan(row.id) },
    "-",
    { label: "Move to Trash…", symbol: "trash", keys: "⌘⌫", danger: true, disabled: row.id === 0, run: () => trash([row]) },
  ];
}
