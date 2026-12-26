// New versions from GitHub. The app checks their signature; this only asks and shows.
import { command, isTauri } from "./api";
import { settings } from "./settings";
import { emit } from "./store";

export interface Update {
  version: string;
  notes: string;
}

export const update: { found: Update | null; checked: number } = { found: null, checked: 0 };
const DAY = 24 * 3600 * 1000;

export async function findUpdate() {
  update.found = await command<Update | null>("find_update");
  update.checked = Date.now();
  emit("update", update.found);
}

export const installUpdate = () => command<void>("install_update");

/** The daily check, if it's turned on. One that fails says nothing and is tried again in an hour. */
export function watchForUpdates() {
  if (!isTauri) return;
  const look = () => {
    if (settings.check_updates && Date.now() - update.checked > DAY) findUpdate().catch(() => {});
  };
  setTimeout(look, 10_000);
  setInterval(look, 3600 * 1000);
}
