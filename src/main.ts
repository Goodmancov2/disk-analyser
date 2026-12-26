import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/components.css";
import "./styles/app.css";
import "./core/sf";
import { Shell } from "./shell/shell";
import { mountProgress } from "./shell/progress";
import { initReactiveBorders } from "./core/reactive";
import { initShortcuts } from "./core/shortcuts";
import { loadSettings } from "./core/settings";
import { api } from "./core/api";
import { watchForUpdates } from "./core/update";
import { poll, refreshVolumes, emit, store } from "./core/store";

// Views register themselves on import, in sidebar order.
import "./panels/tree";
import "./panels/map";
import "./panels/largest";
import "./panels/types";
import "./panels/old";
import "./panels/dups";
import "./panels/space";
import "./panels/system";
import "./panels/info";
import "./panels/scaninfo";

async function boot() {
  api<{ accent: string | null; version: string; full_disk_access: boolean }>("/api/system")
    .then((s) => {
      if (s.accent) document.documentElement.style.setProperty("--accent", s.accent);
      store.fullDiskAccess = s.full_disk_access;
      emit("version", s.version);
    })
    .catch(() => {});
  await loadSettings().catch(() => null);
  const shell = new Shell(document.getElementById("app")!);
  shell.renderNav();
  mountProgress(shell.stage);
  initShortcuts();
  initReactiveBorders();
  await refreshVolumes();
  poll();
  setInterval(refreshVolumes, 30000);
  watchForUpdates();
}

boot();
