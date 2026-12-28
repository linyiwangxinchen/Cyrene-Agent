import { lazy } from "react";
const webOnly = typeof __CYRENE_WEB_ONLY__ !== "undefined" && __CYRENE_WEB_ONLY__;
export function desktopApi() {
  return webOnly || typeof window === "undefined" || window.__cyreneWeb ? undefined : window.freefall;
}
export const DesktopPanel = webOnly
  ? null
  : lazy(() => import("./DesktopControlSettingsPanel").then((m) => ({ default: m.DesktopControlSettingsPanel })));
export const DesktopEntry = webOnly
  ? null
  : lazy(() => import("./DesktopControlSettingsPanel").then((m) => ({ default: m.DesktopControlEntry })));
