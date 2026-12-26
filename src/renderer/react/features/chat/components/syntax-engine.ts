import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { bundledLanguages, type BundledLanguage } from "shiki/langs";
import { bundledThemes, type BundledTheme } from "shiki/themes";

let core: Promise<HighlighterCore> | undefined;
const pending = new Map<BundledLanguage, Promise<HighlighterCore>>();

/** One engine per window. Fetch only the grammars used by visible file previews. */
export function loadHighlighter(language: BundledLanguage, light: BundledTheme, dark: BundledTheme) {
  const existing = pending.get(language);
  if (existing) return existing;
  core ??= createHighlighterCore({
    themes: [bundledThemes[light], bundledThemes[dark]],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  }).catch(error => {
    core = undefined;
    throw error;
  });
  const loading = core.then(async highlighter => {
    if (!highlighter.getLoadedLanguages().includes(language)) {
      await highlighter.loadLanguage(bundledLanguages[language]);
    }
    return highlighter;
  }).finally(() => pending.delete(language));
  pending.set(language, loading);
  return loading;
}
