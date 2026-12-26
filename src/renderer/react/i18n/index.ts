import i18next, { type BackendModule } from "i18next";
import { useCallback, useSyncExternalStore } from "react";
import { normalizeUiLanguage, UI_LANGUAGE_FALLBACK, type UiLanguage } from "../../../shared/ui-language";

export const UI_LOCALE_FALLBACK = UI_LANGUAGE_FALLBACK;
const translations = {
  "zh-CN": () => import("./zh-CN.json"),
  en: () => import("./en.json"),
  "ja-JP": () => import("./ja-JP.json"),
};

// Loading only the selected dictionary also avoids the implicit ja-JP → ja
// request. Resource parity is checked independently in resources.test.ts.
const backend: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, done) {
    translations[normalizeUiLanguage(language)]()
      .then(({ default: messages }) => done(null, messages), error => done(error, false));
  },
};

// Both interactive roots await initUiLocale before mounting. Standalone and
// server-rendered components have no settings bridge and need Chinese at import.
const awaitsSettings = typeof document !== "undefined" &&
  document.querySelector("#cyrene-react-root, #cyrene-web-root") !== null;
await i18next.use(backend).init({
  lng: awaitsSettings ? "cimode" : UI_LOCALE_FALLBACK,
  fallbackLng: false,
  load: "currentOnly",
  initAsync: false,
  interpolation: { escapeValue: false },
  parseMissingKeyHandler: key => key,
});

let selection = 0;

export async function setUiLocale(value: string): Promise<void> {
  if (!value.trim()) return;
  const language = normalizeUiLanguage(value.trim());
  const generation = ++selection;
  // Load before switching so a slow or failed request never replaces the UI
  // with translation keys. The most recent selection wins, including rollback.
  if (!i18next.hasResourceBundle(language, "translation")) {
    const { default: messages } = await translations[language]();
    if (generation !== selection) return;
    i18next.addResourceBundle(language, "translation", messages);
  }
  await i18next.changeLanguage(language);
  if (generation === selection && typeof document !== "undefined") document.documentElement.lang = language;
}

export async function initUiLocale(settings?: { language?: unknown }): Promise<void> {
  let language: UiLanguage = UI_LOCALE_FALLBACK;
  try {
    const general = settings ?? await window.chat?.getGeneralSettings?.();
    language = normalizeUiLanguage(general?.language);
  } catch { /* A standalone page may have no settings bridge. */ }
  try { await setUiLocale(language); }
  catch (error) {
    if (language === UI_LOCALE_FALLBACK) throw error;
    await setUiLocale(UI_LOCALE_FALLBACK);
  }
}

/** 供非 React 模块直接使用的翻译函数（语言切换时不会触发重渲染，按调用即时取值）。 */
export const t = i18next.t.bind(i18next);

function subscribe(onChange: () => void): () => void {
  i18next.on("languageChanged", onChange);
  return () => {
    i18next.off("languageChanged", onChange);
  };
}

/**
 * React 组件翻译 hook：语言切换时自动重渲染。
 * 用法：const { t } = useTranslation(); t("composer.uploadFile")
 */
export function useTranslation() {
  // 第三个参数 getServerSnapshot：renderToStaticMarkup 等服务端渲染路径必需，
  // 否则 React 抛 "Missing getServerSnapshot"（单测用静态渲染断言文案）。
  const locale = useSyncExternalStore(subscribe, () => i18next.language, () => i18next.language);
  const translate = useCallback(
    (key: string, options?: Record<string, unknown>) => i18next.t(key, options),
    // locale 变化时刷新 useCallback 缓存，确保子组件拿到新语言的翻译
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  );
  return { t: translate, locale };
}

/**
 * 角色昵称是运行时动态值，key 只能运行时拼接；资源里查不到时原样返回昵称。
 * 传入组件的 t（来自 useTranslation）即可随语言切换自动刷新。
 */
export function translateCharacterName(nickname: string, t: (key: string) => string): string {
  const key = `characterNames.${nickname}`;
  const translated = t(key);
  return translated === key ? nickname : translated;
}

/** 非 React 模块按当前语言即时取角色名；查不到回退昵称。 */
export function getCharacterName(nickname: string): string {
  return translateCharacterName(nickname, t);
}
