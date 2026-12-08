// App state shared by every view: the current scan, the running job, the selected
// item and the volumes list. Views subscribe with on(); the backend is polled
// (fast while a job runs, slow otherwise), so the same code works in the app and
// in a plain browser preview.
import { api } from "./api";

export interface Row {
  id: number;
  name: string;
  size: number;
  alloc: number;
  files: number;
  dirs: number;
  mtime: number;
  flags: number;
  kids: number;
  path?: string;
}

export interface Summary {
  path: string;
  label: string;
  size: number;
  alloc: number;
  files: number;
  dirs: number;
  errors: number;
  error_samples: string[];
  other_volumes: number;
  hardlinks: number;
  cancelled: boolean;
  seconds: number;
  finished_at: number;
  nodes: number;
  gen: number;
  rev: number;
}

export interface JobStatus {
  kind: "scan" | "rescan" | "dups";
  target: string;
  running: boolean;
  cancelled: boolean;
  files: number;
  dirs: number;
  bytes: number;
  errors: number;
  hashed: number;
  to_hash: number;
  current: string;
  message: string | null;
  elapsed: number;
}

export interface Volume {
  name: string;
  mount: string;
  scan_path: string;
  fs: string;
  total: number;
  free: number;
  used: number;
  available_important: number | null;
  purgeable: number | null;
  root: boolean;
  internal: boolean | null;
  removable: boolean | null;
  readonly: boolean;
  source: string;
}

export interface NodeInfo {
  row: Row;
  path: string;
  chain: { id: number; name: string }[];
  parent: Row | null;
}

type Handler = (payload: any) => void;
const handlers = new Map<string, Set<Handler>>();
export function on(event: string, fn: Handler): () => void {
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event)!.add(fn);
  return () => handlers.get(event)?.delete(fn);
}
export function emit(event: string, payload?: unknown) {
  handlers.get(event)?.forEach((fn) => fn(payload));
}

export const store = {
  tree: null as Summary | null,
  job: null as JobStatus | null,
  gen: -1,
  rev: -1,
  selected: null as number | null,
  /** Folder the map and the views are rooted at (0 = scan root). */
  focus: 0,
  volumes: [] as Volume[],
  /** Volume the current scan belongs to (for capacity figures). */
  volume: null as Volume | null,
  fullDiskAccess: true,
};

export function select(id: number | null, source = "") {
  if (store.selected === id) return;
  store.selected = id;
  emit("select", { id, source });
}

export function setFocus(id: number) {
  if (store.focus === id) return;
  store.focus = id;
  emit("focus", id);
}

export async function nodeInfo(id: number): Promise<NodeInfo | null> {
  return api<NodeInfo>(`/api/node?id=${id}`).catch(() => null);
}

export async function startScan(path: string, label?: string) {
  await api("/api/scan", { body: { path, label } });
  store.job = { kind: "scan", target: path, running: true, files: 0, dirs: 0, bytes: 0, errors: 0, current: path, elapsed: 0 } as JobStatus;
  emit("job", store.job);
  poll();
}

export async function cancelJob() {
  await api("/api/cancel", { method: "POST" });
  poll();
}

export async function refreshVolumes() {
  store.volumes = await api<Volume[]>("/api/volumes").catch(() => []);
  matchVolume();
  emit("volumes", store.volumes);
}

function matchVolume() {
  const p = store.tree?.path;
  if (!p) return (store.volume = null);
  // Longest mount point that contains the scanned path.
  let best: Volume | null = null;
  for (const v of store.volumes) {
    const roots = [v.mount, v.scan_path];
    if (roots.some((m) => p === m || p.startsWith(m.endsWith("/") ? m : m + "/"))) {
      if (!best || v.mount.length > best.mount.length) best = v;
    }
  }
  store.volume = best;
}

let timer = 0;
let wasRunning = false;
export async function poll() {
  clearTimeout(timer);
  try {
    const r = await api<{ job: JobStatus | null; gen: number; rev: number; has_tree: boolean }>("/api/job");
    store.job = r.job;
    const running = !!r.job?.running;
    emit("job", r.job);
    if (r.gen !== store.gen && r.has_tree) {
      store.gen = r.gen;
      store.rev = r.rev;
      store.tree = await api<Summary>("/api/tree");
      store.selected = 0;
      store.focus = 0;
      matchVolume();
      emit("tree", store.tree);
      emit("select", { id: 0, source: "tree" });
    } else if (r.rev !== store.rev && r.has_tree) {
      store.rev = r.rev;
      store.tree = await api<Summary>("/api/tree");
      emit("rev", store.tree);
    }
    if (wasRunning && !running) {
      emit("job-done", r.job);
      refreshVolumes();
    }
    wasRunning = running;
    timer = window.setTimeout(poll, running ? 200 : 2500);
  } catch {
    timer = window.setTimeout(poll, 3000);
  }
}
