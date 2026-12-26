// Frontend view of the app settings. Changes apply immediately.
import { api, command, isTauri } from "./api";
import { emit } from "./store";

export interface Settings {
  exclusions: string[];
  follow_symlinks: boolean;
  units: "si" | "binary";
  size_mode: "alloc" | "logical";
  dup_min_size: number;
  check_updates: boolean;
}

export let settings: Settings = { exclusions: [], follow_symlinks: false, units: "si", size_mode: "alloc", dup_min_size: 1_000_000, check_updates: false };

export async function loadSettings(): Promise<Settings> {
  if (isTauri) settings = await command<Settings>("get_settings");
  else {
    const sys = await api<{ settings: Settings }>("/api/system").catch(() => null);
    if (sys) settings = sys.settings;
  }
  return settings;
}

export async function updateSettings(patch: Partial<Settings>) {
  const next = { ...settings, ...patch };
  if (isTauri) settings = await command<Settings>("set_settings", { settings: next });
  else settings = next; // browser preview: local only
  emit("settings", settings);
  return settings;
}
