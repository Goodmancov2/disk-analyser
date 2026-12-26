// Settings, laid out like macOS System Settings: a source list of sections and
// inset-grouped forms. Every change applies immediately.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api, command, isTauri } from "../core/api";
import { loadSettings, updateSettings, settings as cur } from "../core/settings";
import { store } from "../core/store";
import { bytes } from "../core/format";
import { update, findUpdate, installUpdate } from "../core/update";

const SECTIONS = [
  { id: "general", title: "General", symbol: "gearshape" },
  { id: "scanning", title: "Scanning", symbol: "magnifyingglass" },
  { id: "privacy", title: "Privacy & Access", symbol: "hand.raised" },
  { id: "updates", title: "Updates", symbol: "arrow.down.circle" },
  { id: "about", title: "About", symbol: "info.circle" },
];

let overlay: HTMLElement | null = null;
let body: HTMLElement;

export async function openSettings(section = "general") {
  if (overlay) {
    show(section);
    return;
  }
  await loadSettings();
  body = h("div.settings-body");
  const list = h("nav.settings-nav");
  overlay = h(
    "div.overlay",
    { onclick: (e: Event) => e.target === overlay && close() },
    h(
      "div.settings.glass-strong.rb",
      { role: "dialog", "aria-label": "Settings" },
      h("div.settings-side", null, h("div.settings-title", null, "Settings"), list),
      h("div.settings-main", null, h("button.icon-btn.settings-close", { type: "button", title: "Close (Esc)", onclick: close }, sf("xmark", 12, "semibold")), body),
    ),
  );
  for (const sec of SECTIONS) {
    list.append(h("button.nav-row", { type: "button", "data-id": sec.id, onclick: () => show(sec.id) }, sf(sec.symbol, 14), h("span.label", null, sec.title)));
  }
  document.body.append(overlay);
  requestAnimationFrame(() => overlay?.classList.add("in"));
  show(section);
}

function close() {
  const o = overlay;
  overlay = null;
  o?.classList.remove("in");
  setTimeout(() => o?.remove(), 250);
}
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && overlay) close();
});

function show(id: string) {
  if (!overlay) return;
  overlay.querySelectorAll<HTMLElement>(".settings-nav .nav-row").forEach((r) => r.classList.toggle("selected", r.dataset.id === id));
  clear(body);
  const sec = SECTIONS.find((x) => x.id === id) ?? SECTIONS[0];
  body.append(h("h2.settings-h", null, sec.title));
  ({ general, scanning, privacy, updates, about } as Record<string, (b: HTMLElement) => void>)[sec.id](body);
}

// ---------- form helpers ----------
function group(...rows: (HTMLElement | null)[]) {
  return h("div.form-group.rb", null, ...rows);
}
function row(label: string, control: HTMLElement | null, help?: string) {
  return h("div.form-row", null, h("div.form-label", null, h("span", null, label), help ? h("small", null, help) : null), control ? h("div.form-control", null, control) : null);
}
function note(...parts: (string | Node)[]) {
  return h("p.form-note", null, ...parts);
}
function toggle(value: boolean, onChange: (v: boolean) => void, label = "") {
  const input = h("input", { type: "checkbox", role: "switch", "aria-label": label }) as HTMLInputElement;
  input.checked = value;
  input.addEventListener("change", () => onChange(input.checked));
  return h("label.switch", null, input, h("span.track", null, h("span.thumb")));
}
function choice<T extends string>(value: T, options: [T, string][], onChange: (v: T) => void) {
  const seg = h("div.mini-seg", { role: "radiogroup" });
  for (const [v, label] of options) {
    const b = h("button", { type: "button", role: "radio", "aria-checked": String(v === value), class: v === value ? "on" : "" }, label);
    b.onclick = () => {
      seg.querySelectorAll("button").forEach((x) => {
        x.classList.toggle("on", x === b);
        x.setAttribute("aria-checked", String(x === b));
      });
      onChange(v);
    };
    seg.append(b);
  }
  return seg;
}

// ---------- sections ----------
function general(b: HTMLElement) {
  b.append(
    group(
      row("Size units", choice(cur.units, [["si", "Decimal (1 GB = 1000 MB)"], ["binary", "Binary (1 GiB = 1024 MiB)"]], (v) => updateSettings({ units: v })),
        "Decimal matches Finder and About This Mac. Binary matches Terminal tools like du and TreeSize's defaults."),
      row("Show sizes as", choice(cur.size_mode, [["alloc", "Size on disk"], ["logical", "File size"]], (v) => updateSettings({ size_mode: v })),
        "Size on disk is the space actually used (blocks allocated). File size is the length of each file; sparse, compressed or cloud-only files can be much bigger than the space they take."),
    ),
  );
}

function scanning(b: HTMLElement) {
  const area = h("textarea.field.mono.excl", { rows: 6, spellcheck: "false", placeholder: "node_modules\n~/Library/Caches\n/Volumes/Backup/Old" }) as HTMLTextAreaElement;
  area.value = cur.exclusions.join("\n");
  area.addEventListener("change", () => updateSettings({ exclusions: area.value.split("\n").map((x) => x.trim()).filter(Boolean) }));
  const dupMin = h("select.field") as HTMLSelectElement;
  for (const v of [0, 100_000, 1_000_000, 10_000_000, 100_000_000]) dupMin.append(h("option", { value: v, selected: v === cur.dup_min_size }, v ? `${bytes(v, 0)} or larger` : "Any size"));
  dupMin.addEventListener("change", () => updateSettings({ dup_min_size: Number(dupMin.value) }));
  b.append(
    group(
      row("Follow symbolic links", toggle(cur.follow_symlinks, (v) => updateSettings({ follow_symlinks: v }), "Follow symbolic links"),
        "Off by default, so nothing is counted twice. When on, loops are detected and each folder is only counted once."),
      row("Stay on one volume", h("span.dim", null, "Always"), "Scans never cross into other disks, network shares or APFS firmlinks."),
      row("Hard links", h("span.dim", null, "Counted once"), "A file with several hard links is only counted the first time it is seen."),
    ),
    h("h3.form-h", null, "Exclusions"),
    group(h("div.form-row.col", null, h("div.form-label", null, h("span", null, "Skip these while scanning"), h("small", null, "One per line. A bare name (node_modules) skips every folder with that name; a path (starting with / or ~/) skips just that folder.")), area)),
    note("Changes apply to the next scan."),
    h("h3.form-h", null, "Duplicates"),
    group(row("Ignore files smaller than", dupMin, "Small files are rarely worth the time it takes to compare them.")),
  );
}

function privacy(b: HTMLElement) {
  const status = h("span.fda-status", null, "Checking…");
  const btn = h("button.btn", { type: "button" }, "Open Privacy & Security…") as HTMLButtonElement;
  btn.onclick = () => (isTauri ? command("open_privacy_settings") : null);
  b.append(
    group(row("Full Disk Access", status, "Without it, macOS hides some folders (Mail, Messages, Safari, other apps' containers and Time Machine data). They show as unreadable and aren't counted."), row("", btn)),
    note("In System Settings › Privacy & Security › Full Disk Access, turn on Disk Analyser (add it with + if it isn't listed), then quit and reopen the app and rescan."),
    note("Disk Analyser only reads file sizes and dates. It never uploads anything, and it only reads file contents if you ask it to find duplicates."),
  );
  api<{ full_disk_access: boolean }>("/api/system").then((s) => {
    store.fullDiskAccess = s.full_disk_access;
    status.textContent = s.full_disk_access ? "Granted" : "Not granted";
    status.dataset.ok = String(s.full_disk_access);
  });
}

function updates(b: HTMLElement) {
  const here = h("span", null, "Disk Analyser");
  const status = h("small", { role: "status" });
  const btn = h("button.btn", { type: "button" }) as HTMLButtonElement;
  const notes = h("div");
  const render = (busy = "", error = "") => {
    const n = update.found;
    status.textContent = busy || error || (n ? `Version ${n.version} is available.` : update.checked ? "This is the newest version." : "Not checked since you opened the app.");
    btn.textContent = n ? "Install and Reopen" : "Check Now";
    btn.classList.toggle("primary", !!n);
    btn.disabled = !!busy;
    clear(notes);
    if (n?.notes) notes.append(h("h3.form-h", null, `New in ${n.version}`), group(h("div.form-row.update-notes", null, plainNotes(n.notes))));
  };
  btn.onclick = async () => {
    const installing = !!update.found;
    render(installing ? "Downloading and checking the signature…" : "Checking…");
    try {
      await (installing ? installUpdate() : findUpdate());
      render(installing ? "Reopening…" : "");
    } catch (e) {
      render("", e instanceof Error ? e.message : String(e));
    }
  };
  b.append(
    group(
      h("div.form-row", null, h("div.form-label", null, here, status), h("div.form-control", null, btn)),
      row("Check once a day", toggle(cur.check_updates, (v) => updateSettings({ check_updates: v }), "Check once a day"), "Asks GitHub for the newest version. Nothing is installed until you choose to."),
    ),
    note("Only versions signed by the maker of Disk Analyser are installed. Installing closes the current scan."),
    note("macOS treats each version as a new app, so turn Full Disk Access off and on again after an update."),
    notes,
  );
  render();
  api<{ version: string }>("/api/system").then((s) => (here.textContent = `Disk Analyser ${s.version}`));
}

/** Release notes are Markdown: show them as plain text, without the marks. */
function plainNotes(md: string) {
  return md.replace(/^#+ /gm, "").replace(/^- /gm, "• ").replace(/`/g, "");
}

function about(b: HTMLElement) {
  const ver = h("code", null, "…");
  const dir = h("code.path", null, "…");
  b.append(
    group(row("Version", ver), row("Settings folder", dir)),
    note("Free for noncommercial use, with the source on GitHub. Sizes come from the file system (lstat): size on disk is st_blocks × 512, file size is st_size. APFS clones and snapshots share space, so totals can differ a little from Finder."),
  );
  api<{ version: string; data_dir: string }>("/api/system").then((s) => {
    ver.textContent = s.version;
    dir.textContent = s.data_dir;
  });
}
