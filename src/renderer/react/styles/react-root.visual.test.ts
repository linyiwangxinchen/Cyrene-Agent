import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(resolve(__dirname, "react-root.css"), "utf8");
const sharedTokens = readFileSync(resolve(__dirname, "../../ui/tokens.css"), "utf8");
const theme = (name: string) => readFileSync(resolve(__dirname, `../../ui/themes/${name}.css`), "utf8");

describe("chat workspace surface", () => {
  it.each([
    ["pearl-white", "#fcf3f5", "#fffafb"],
    ["charcoal-pink", "#161419", "#211d26"],
  ])("uses the %s surfaces with the installer motif", (name, page, workspace) => {
    const dom = new JSDOM(`
    <html data-ui-theme="${name}"><head><style>${sharedTokens}\n${stylesheet}\n${theme(name)}</style></head><body>
      <main class="cy-page">
        <section class="cy-workspace is-empty"></section>
      </main>
    </body></html>
    `, { pretendToBeVisual: true });
    const { document } = dom.window;
    const rootStyle = dom.window.getComputedStyle(document.documentElement);
    const rules = Array.from(document.styleSheets[0].cssRules) as CSSStyleRule[];
    const emptyPattern = rules.find((rule) => rule.selectorText === ".cy-workspace::before");
    const filledPattern = rules.find((rule) => rule.selectorText === ".cy-workspace.has-messages::before");

    expect(rootStyle.getPropertyValue("--rb-surface-page").trim()).toBe(page);
    expect(rootStyle.getPropertyValue("--rb-surface-workspace").trim()).toBe(workspace);
    expect(emptyPattern).toBeDefined();
    expect(emptyPattern?.style.backgroundImage).toContain("cyrene-surface-pattern.svg");
    expect(emptyPattern?.style.opacity).toBe("0.9");
    expect(emptyPattern?.style.pointerEvents).toBe("none");
    expect(filledPattern?.style.opacity).toBe("0.55");
  });
});
