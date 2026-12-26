import "../web/embedded-host";
import "./message-typography";
import { normalizeUiTheme, resolveUiTheme, type UiTheme, type UiThemeChoice } from "../../shared/ui-theme";

declare global {
  interface Window {
    cyreneTheme?: {
      get: () => Promise<UiTheme>;
      onChanged: (callback: (theme: UiTheme) => void) => () => void;
      getRadius: () => Promise<boolean>;
      onRadiusChanged: (callback: (theme: boolean) => void) => () => void;
    };
  }
}

export function applyUiTheme(theme: unknown): void {
  document.documentElement.dataset.uiTheme = normalizeUiTheme(theme);
  delete document.documentElement.dataset.uiThemePending;
}

export function applyUiThemeChoice(choice: UiThemeChoice): void {
  applyUiTheme(resolveUiTheme(choice, window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false));
}

function applyRadius(radius: boolean): void {
  document.documentElement.dataset.uiRadius = radius ? undefined : "false";
}

document.documentElement.dataset.uiFont = "source-han";

let bound: Window["cyreneTheme"];
export function bindUiTheme(initial?: { theme: unknown; radius: boolean }) {
  if (initial) {
    applyUiTheme(initial.theme);
    applyRadius(initial.radius);
  }
  const api = window.cyreneTheme;
  if (!api || bound === api) return;
  bound = api;
  api.onChanged(applyUiTheme);
  api.onRadiusChanged(applyRadius);
  if (!initial) {
    void api.get().then(applyUiTheme).catch(() => applyUiTheme("pearl-white"));
    void api.getRadius().then(applyRadius).catch(() => applyRadius(true));
  }
}

// The Web bridge and theme module can finish in either order.
if (!document.getElementById("cyrene-web-root")) bindUiTheme();
