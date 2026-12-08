// One API surface for both transports:
//  * inside the app: Tauri `api` command (in-process, no network)
//  * in a plain browser (dev/screenshots): the loopback server on 127.0.0.1:7342
import { invoke } from "@tauri-apps/api/core";

export const isTauri = "__TAURI_INTERNALS__" in window;
const LOOPBACK = "http://127.0.0.1:7342";

interface CmdResponse {
  status: number;
  content_type: string;
  json: unknown;
  base64: string | null;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const method = init?.method ?? (init?.body ? "POST" : "GET");
  if (isTauri) {
    const r = await invoke<CmdResponse>("api", { method, path, body: init?.body ?? null });
    if (r.status >= 400) throw new ApiError(r.status, (r.json as { error?: string })?.error ?? `HTTP ${r.status}`);
    return r.json as T;
  }
  const r = await fetch(LOOPBACK + path, {
    method,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const ct = r.headers.get("content-type") ?? "";
  const data = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new ApiError(r.status, (data as { error?: string })?.error ?? `HTTP ${r.status}`);
  return data as T;
}

/** Fetch a binary endpoint (SF Symbol PNGs) and return an object URL. */
export async function apiBlobUrl(path: string): Promise<string> {
  if (isTauri) {
    const r = await invoke<CmdResponse>("api", { method: "GET", path, body: null });
    if (r.status >= 400 || !r.base64) throw new ApiError(r.status, "not found");
    const bin = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0));
    return URL.createObjectURL(new Blob([bin], { type: r.content_type }));
  }
  const r = await fetch(LOOPBACK + path);
  if (!r.ok) throw new ApiError(r.status, "not found");
  return URL.createObjectURL(await r.blob());
}

export async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) throw new Error(`${name} is only available inside the app`);
  return invoke<T>(name, args);
}
