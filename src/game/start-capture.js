import { createStartBackup } from "./start-backup.mjs";
import { makeStartHandoff } from "./start-handoff.mjs";

// Do not enable this until current enrollment and authoritative count path
// have been verified, including named starts counted by their existing API.
const ENABLE_STAGED_HANDOFF = false;
export function createHanabinStartCapture({ host = globalThis, enabled = ENABLE_STAGED_HANDOFF, preserveLegacy = false } = {}) {
  const inactive = { enabled: false, recordStart: () => false, dispose: () => {} };
  const legacyPage = preserveLegacy && /^\/hanabin(?:\/(?:index\.html)?)?$/.test(host.location?.pathname ?? "");
  if ((!enabled && !legacyPage) || !(host.location?.origin === "https://chameleonjp-lab.github.io" || host.location?.origin === "https://chameleonjp.com")
      || typeof host.crypto?.randomUUID !== "function") return inactive;
  // The storage getter itself can throw. Retain the same start in the
  // IndexedDB fallback (or in memory while both stores are unavailable).
  const storage = {
    get length() { return host.localStorage.length; },
    key: i => host.localStorage.key(i),
    getItem: key => host.localStorage.getItem(key),
    setItem: (key, raw) => host.localStorage.setItem(key, raw),
    removeItem: key => host.localStorage.removeItem(key),
  };
  const client = makeStartHandoff({
    // Preserve the current route without enabling batch enrollment.
    slug: "hanabin", host, storage, enabled: true, backup: createStartBackup(host, "hanabin"),
    newId: () => host.crypto.randomUUID(), now: () => Date.now(), retryPending: legacyPage,
    load(attempt) {
      const path = host.location.origin + "/chameleonjp_lab/play-start.js";
      return import(/* @vite-ignore */ (attempt ? path + "?hanabin-resume=" + attempt : path));
    },
  });
  const incoming = () => { void client.resume(); };
  const visible = () => { if (host.document?.visibilityState === "visible") incoming(); };
  host.addEventListener("online", incoming);
  host.addEventListener("pageshow", incoming);
  host.document?.addEventListener("visibilitychange", visible);
  incoming();
  return {
    enabled: true,
    recordStart() {
      if (!client.recordStart()) host.dispatchEvent(new host.CustomEvent("lab-play-count-warning", { detail: { code: "hanabin_start_save_failed" } }));
    },
    dispose() {
      client.dispose();
      host.removeEventListener("online", incoming);
      host.removeEventListener("pageshow", incoming);
      host.document?.removeEventListener("visibilitychange", visible);
    },
  };
}
