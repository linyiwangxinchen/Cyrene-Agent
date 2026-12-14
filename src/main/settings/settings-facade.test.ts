import fs from "fs";
import os from "os";
import path from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GeneralSettings } from "./general-settings";
import { normalizeGeneralSettings } from "./settings-facade";

const electronMock = vi.hoisted(() => ({
  userDataDir: "",
}));

vi.mock("electron", () => ({
  app: {
    getPath: () => electronMock.userDataDir,
  },
}));

describe("general window state persistence setting", () => {
  beforeEach(() => {
    vi.resetModules();
    electronMock.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-window-state-settings-"));
  });

  it("defaults to true for fresh and legacy settings", () => {
    expect(normalizeGeneralSettings({}).rememberWindowState).toBe(true);
    expect(normalizeGeneralSettings({ petAlwaysOnTop: false } as never).rememberWindowState).toBe(true);
  });

  it("keeps an explicit false value", () => {
    expect(normalizeGeneralSettings({ rememberWindowState: false }).rememberWindowState).toBe(false);
  });

  it("round trips through general-settings.json", async () => {
    const first = await import("./settings-facade");
    first.saveGeneralSettings({ rememberWindowState: false });

    vi.resetModules();
    const reloaded = await import("./settings-facade");
    expect(reloaded.loadGeneralSettings().rememberWindowState).toBe(false);
  });
});

describe("general theme choice persistence", () => {
  it("keeps the system choice while preserving the legacy light default", () => {
    expect(normalizeGeneralSettings({}).uiTheme).toBe("pearl-white");
    expect(normalizeGeneralSettings({ uiTheme: "system" }).uiTheme).toBe("system");
  });
});

describe("general LSP settings", () => {
  it("keeps valid user server overrides and safely drops malformed settings", () => {
    const settings = normalizeGeneralSettings({
      lspServerOverrides: [
        { id: "python-pyright", command: "basedpyright-langserver", args: ["--stdio"] },
        { id: "python-pyright", command: "duplicate" },
        { id: "unknown-server", command: "not-allowed" },
        { id: "gopls", command: "  " },
        { id: "typescript-language-server", initializationOptions: { preferences: { includeCompletionsForModuleExports: true } }, constructor: "unsafe" },
      ] as unknown as GeneralSettings["lspServerOverrides"],
    });

    expect(settings.lspServerOverrides).toEqual([
      { id: "python-pyright", command: "basedpyright-langserver", args: ["--stdio"] },
      { id: "typescript-language-server", initializationOptions: { preferences: { includeCompletionsForModuleExports: true } } },
    ]);
  });

  it("loads older settings without requiring an LSP migration", () => {
    expect(normalizeGeneralSettings({}).lspServerOverrides).toEqual([]);
  });
});

describe("general Harness tool concurrency settings", () => {
  it("defaults to four and normalizes the configured safe range", () => {
    expect(normalizeGeneralSettings({}).maxParallelToolCalls).toBe(4);
    expect(normalizeGeneralSettings({ maxParallelToolCalls: 0 } as never).maxParallelToolCalls).toBe(1);
    expect(normalizeGeneralSettings({ maxParallelToolCalls: 99 } as never).maxParallelToolCalls).toBe(12);
    expect(normalizeGeneralSettings({ maxParallelToolCalls: 3.8 } as never).maxParallelToolCalls).toBe(3);
    expect(normalizeGeneralSettings({ maxParallelToolCalls: "invalid" } as never).maxParallelToolCalls).toBe(4);
  });
});

describe("general ASR settings", () => {
  it("keeps Mossland as a supported ASR provider", () => {
    const settings = normalizeGeneralSettings({ asrEngine: "mossland" } as never);

    expect(settings.asrEngine).toBe("mossland");
  });
});

describe("AI Hobbyist GSVI settings", () => {
  it("adds the local voice without changing a legacy engine or reference audio", () => {
    expect(normalizeGeneralSettings({ ttsEngine: "gptsovits", ttsGptsovitsRefAudioPath: "ref.wav" }))
      .toMatchObject({
        ttsEngine: "gptsovits", ttsGptsovitsRefAudioPath: "ref.wav", ttsGptsovitsBaseUrl: "http://localhost:9880",
        ttsGsviBaseUrl: "http://127.0.0.1:8000", ttsGsviModelName: "昔涟", ttsGsviVersion: "v2ProPlus",
        ttsGsviEmotion: "开心", ttsGsviPromptLang: "中文", ttsGsviTextLang: "中英混合", ttsGsviTimeoutMs: 180_000,
      });
    expect(normalizeGeneralSettings({ ttsGsviTimeoutMs: -1, ttsGsviModelName: " " }))
      .toMatchObject({ ttsEngine: "off", ttsGsviModelName: "昔涟", ttsGsviTimeoutMs: 10_000 });
    expect(normalizeGeneralSettings({ ttsGsviTimeoutMs: 9e6 }).ttsGsviTimeoutMs).toBe(3_600_000);
  });

  it("keeps independent settings after switching engines and restarting", async () => {
    vi.resetModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-gsvi-settings-"));
    electronMock.userDataDir = dir;
    try {
      const first = await import("./settings-facade");
      first.saveGeneralSettings({ ttsEngine: "gptsovits", ttsGptsovitsPromptText: "原来的参考文本" });
      first.saveGeneralSettings({
        ttsEngine: "gsvi", ttsGsviBaseUrl: " http://localhost:8010/ ", ttsGsviVersion: "v2",
        ttsGsviModelName: "示例", ttsGsviPromptLang: "日语", ttsGsviEmotion: "吃惊",
        ttsGsviTextLang: "日英混合", ttsGsviSplitMethod: "不切", ttsGsviTimeoutMs: 43_000,
      });
      vi.resetModules();
      expect((await import("./settings-facade")).loadGeneralSettings()).toMatchObject({
        ttsEngine: "gsvi", ttsGsviBaseUrl: "http://localhost:8010", ttsGsviVersion: "v2",
        ttsGsviModelName: "示例", ttsGsviPromptLang: "日语", ttsGsviEmotion: "吃惊",
        ttsGsviTextLang: "日英混合", ttsGsviSplitMethod: "不切", ttsGsviTimeoutMs: 43_000,
        ttsGptsovitsPromptText: "原来的参考文本",
      });
    } finally {
      vi.resetModules();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("general Mossland TTS settings", () => {
  it("uses the current flash model by default", () => {
    expect(normalizeGeneralSettings({}).ttsMosslandModel).toBe("moss-tts-1.5-flash");
  });

  it("migrates the legacy model and synchronous pcm format", () => {
    const settings = normalizeGeneralSettings({
      ttsMosslandModel: "moss-tts",
      ttsMosslandFormat: "pcm",
    } as never);

    expect(settings.ttsMosslandModel).toBe("moss-tts-1.5-flash");
    expect(settings.ttsMosslandFormat).toBe("mp3");
  });

  it("keeps both documented synchronous models", () => {
    expect(normalizeGeneralSettings({ ttsMosslandModel: "moss-tts-1.5-flash" } as never).ttsMosslandModel)
      .toBe("moss-tts-1.5-flash");
    expect(normalizeGeneralSettings({ ttsMosslandModel: "moss-tts-1.0-pro" } as never).ttsMosslandModel)
      .toBe("moss-tts-1.0-pro");
  });

  it("defaults an empty Mossland model and trims a saved snapshot id", () => {
    expect(normalizeGeneralSettings({ ttsMosslandModel: "   " } as never).ttsMosslandModel)
      .toBe("moss-tts-1.5-flash");
    expect(normalizeGeneralSettings({ ttsMosslandModel: "  moss-tts-1.5-flash-20260828  " } as never).ttsMosslandModel)
      .toBe("moss-tts-1.5-flash-20260828");
  });
});

describe("tool switch persistence round trip (chatToolsEnabled + toolModeOverrides)", () => {
  beforeEach(() => {
    vi.resetModules();
    electronMock.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-settings-rt-"));
  });

  /** 模拟"重启"：resetModules 后重新 import，generalSettingsCache 归零、从磁盘重读 */
  async function importFresh() {
    return import("./settings-facade");
  }

  it("keeps chatToolsEnabled and toolModeOverrides across a simulated restart", async () => {
    const { saveGeneralSettings } = await importFresh();
    // 首次开启 Chat 工具增强（ToolModePanel.toggleChatTools → saveGeneral）
    saveGeneralSettings({
      chatToolsEnabled: true,
      toolModeOverrides: { music_search: { chat: true }, weather: { chat: true } },
    });

    // 重启后读取
    const reloaded = await importFresh();
    const afterRestart = reloaded.loadGeneralSettings();
    expect(afterRestart.chatToolsEnabled).toBe(true);
    expect(afterRestart.toolModeOverrides).toEqual({
      music_search: { chat: true },
      weather: { chat: true },
    });

    // 逐工具开关（TOOL_SET_MODE_OVERRIDE handler → saveGeneral 合并写入）
    reloaded.saveGeneralSettings({
      toolModeOverrides: { ...afterRestart.toolModeOverrides, run_shell: { code: false } },
    });

    const third = await importFresh();
    const finalSettings = third.loadGeneralSettings();
    expect(finalSettings.toolModeOverrides).toEqual({
      music_search: { chat: true },
      weather: { chat: true },
      run_shell: { code: false },
    });
    expect(finalSettings.chatToolsEnabled).toBe(true);
  });

  it("toggling chatToolsEnabled off preserves the per-tool override records", async () => {
    const { saveGeneralSettings } = await importFresh();
    saveGeneralSettings({
      chatToolsEnabled: true,
      toolModeOverrides: { music_search: { chat: true } },
    });

    // 关闭总开关只写 chatToolsEnabled，不应清空 overrides
    const again = await importFresh();
    again.saveGeneralSettings({ chatToolsEnabled: false });

    const third = await importFresh();
    const finalSettings = third.loadGeneralSettings();
    expect(finalSettings.chatToolsEnabled).toBe(false);
    expect(finalSettings.toolModeOverrides).toEqual({ music_search: { chat: true } });
  });
});

describe("general early-read TTS split settings", () => {
  it("defaults split enabled with sentence mode when settings are empty", () => {
    const settings = normalizeGeneralSettings({});
    expect(settings.ttsEarlyReadSplitEnabled).toBe(true);
    expect(settings.ttsEarlyReadSplitMode).toBe("sentence");
  });

  it("keeps an explicitly disabled split switch", () => {
    expect(normalizeGeneralSettings({ ttsEarlyReadSplitEnabled: false } as never).ttsEarlyReadSplitEnabled)
      .toBe(false);
  });

  it("falls back to enabled when the stored switch is not a boolean", () => {
    expect(normalizeGeneralSettings({ ttsEarlyReadSplitEnabled: "no" } as never).ttsEarlyReadSplitEnabled)
      .toBe(true);
  });

  it("keeps paragraph mode and falls back to sentence for unknown modes", () => {
    expect(normalizeGeneralSettings({ ttsEarlyReadSplitMode: "paragraph" } as never).ttsEarlyReadSplitMode)
      .toBe("paragraph");
    expect(normalizeGeneralSettings({ ttsEarlyReadSplitMode: "chapter" } as never).ttsEarlyReadSplitMode)
      .toBe("sentence");
  });
});

describe("general interface language settings", () => {
  beforeEach(() => {
    vi.resetModules();
    electronMock.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-locale-settings-"));
  });

  it("defaults to Chinese and keeps an explicit English choice", () => {
    expect(normalizeGeneralSettings({}).language).toBe("zh-CN");
    expect(normalizeGeneralSettings({ language: "en" } as never).language).toBe("en");
  });

  it("keeps an explicit Japanese choice", () => {
    expect(normalizeGeneralSettings({ language: "ja-JP" } as never).language).toBe("ja-JP");
  });

  it("falls back to Chinese for languages that are not translated yet", () => {
    expect(normalizeGeneralSettings({ language: "ja" } as never).language).toBe("zh-CN");
    expect(normalizeGeneralSettings({ language: "ko" } as never).language).toBe("zh-CN");
    expect(normalizeGeneralSettings({ language: "" } as never).language).toBe("zh-CN");
  });

  it.each(["en", "ja-JP"] as const)("keeps the %s choice across a simulated restart", async (language) => {
    const first = await import("./settings-facade");
    first.saveGeneralSettings({ language });

    vi.resetModules();
    const reloaded = await import("./settings-facade");
    expect(reloaded.loadGeneralSettings().language).toBe(language);
  });
});

describe("general browser viewport mode setting", () => {
  it("defaults to auto and rejects unknown values", () => {
    expect(normalizeGeneralSettings({}).browserViewportMode).toBe("auto");
    expect(normalizeGeneralSettings({ browserViewportMode: "tablet" } as never).browserViewportMode).toBe("auto");
    expect(normalizeGeneralSettings({ browserViewportMode: "custom" }).browserViewportMode).toBe("custom");
  });
});

describe("proactive density migration", () => {
  it("adds willingness without changing the existing cap, quiet window or delivery target", () => {
    const legacy = normalizeGeneralSettings({ proactiveChatMode: "on", proactiveDailyLimit: 20,
      proactiveDeliveryTarget: "feishu", proactiveQuietStartMinute: 1380, proactiveQuietEndMinute: 420 });
    expect(legacy).toMatchObject({ proactiveDensity: "active", proactiveDailyLimit: 20,
      proactiveDeliveryTarget: "feishu", proactiveQuietStartMinute: 1380, proactiveQuietEndMinute: 420 });
    expect(normalizeGeneralSettings({ proactiveDensity: "quiet", proactiveDailyLimit: 0 })).toMatchObject({ proactiveDensity: "quiet", proactiveDailyLimit: 0 });
    expect(normalizeGeneralSettings({})).toMatchObject({ proactiveDensity: "active", proactiveDailyLimit: 12, proactiveChatMode: "off" });
    expect(normalizeGeneralSettings({ proactiveDailyLimit: 3 }).proactiveDailyLimit).toBe(3);
    expect(normalizeGeneralSettings({ proactiveDensity: "invalid" } as never).proactiveDensity).toBe("active");
  });
});
