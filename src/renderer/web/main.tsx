import React from "react";
import { createRoot } from "react-dom/client";
import { WebAuthGate } from "./WebAuthGate";

const container = document.getElementById("cyrene-web-root");
if (!container) throw new Error("Root element #cyrene-web-root not found");
if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
  document.documentElement.dataset.uiTheme = "charcoal-pink";
}
createRoot(container).render(<React.StrictMode><WebAuthGate /></React.StrictMode>);
