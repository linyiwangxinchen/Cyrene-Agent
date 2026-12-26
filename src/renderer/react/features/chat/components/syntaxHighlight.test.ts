import { describe, expect, it } from "vitest";
import { getSyntaxHighlighter, syntaxLanguageForFile, syntaxThemeForUi } from "./syntaxHighlight";

describe("shared preview highlighter", () => {
  it("loads only the languages that a user previews and reuses the same engine across themes", async () => {
    expect(syntaxLanguageForFile("notes.txt")).toBeUndefined();
    const py = syntaxLanguageForFile("src/main.py")!;
    const [first, other] = await Promise.all([getSyntaxHighlighter(py), getSyntaxHighlighter(py)]);
    expect(first).toBe(other);
    expect(first.getLoadedLanguages()).toContain("python");
    expect(first.getLoadedLanguages()).not.toContain("rust");
    const render = (theme: string) => first.codeToTokens("def run(): pass", {
      lang: py, theme: syntaxThemeForUi(theme),
    }).tokens[0];
    expect(render("pearl-white").map(token => token.content).join("")).toBe("def run(): pass");
    expect(render("pearl-white")[0].color).not.toBe(render("charcoal-pink")[0].color);
    const rust = await getSyntaxHighlighter(syntaxLanguageForFile("src/main.rs")!);
    expect(rust).toBe(first);
    expect(rust.getLoadedLanguages()).toContain("rust");
  });
});
