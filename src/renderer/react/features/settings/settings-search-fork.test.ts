import { describe, expect, it } from "vitest";
import { isSettingsSearchAvailable, settingsSearchFallback } from "./settings-search-availability";
import { searchSettings } from "./settings-search-index";
import zh from "../../i18n/zh-CN.json";

const t = (key: string): string => key.split(".").reduce((value: any, part) => value?.[part], zh) ?? key;

describe("共享设置搜索的 Web 与插件适配", () => {
  it.each([
    ["GPT Image", "settingsPage.modelSettings.imageGenerationEnable"],
    ["GPTImage_key", "settingsPage.modelSettings.imageGenerationKey"],
    ["手动添加", "settingsPage.modelSettings.modelList"],
    ["自动获取", "settingsPage.modelSettings.modelList"],
    ["搜索技能", "skillPanel.policy"],
    ["贴吧学说话", "settingsPage.preferences.expressionSources"],
    ["B 站学说话", "settingsPage.preferences.expressionSources"],
    ["海马体", "companionContinuity.scope"],
    ["每次确认", "settingsFind.approval"],
    ["重要日期", "settingsFind.milestones"],
    ["手机配对", "section:channels"],
    ["偏好设置", "section:preferences"],
  ])("输入 %s 时首项直达 %s", (query, id) => {
    expect(searchSettings(query, t)[0]?.id).toBe(id);
  });

  it("隐含条件未满足时跳转到开关，不引导用户打开桌面专属项", () => {
    const id = "settingsPage.preferences.proactiveQuietHours";
    expect(settingsSearchFallback(id, { proactiveEnabled: false })).toBe("settingsPage.preferences.proactiveChat");
    expect(settingsSearchFallback(id, { proactiveEnabled: true })).toBe(id);
    expect(settingsSearchFallback("settingsPage.preferences.companionPluginSharing", {})).toBe("settingsPage.preferences.proactiveChat");
    expect(settingsSearchFallback("settingsPage.general.dataDir", { isWeb: true })).toBeUndefined();
  });

  it("Web 不列出不存在的桌面控制，Windows 仍可搜索到这些控制", () => {
    for (const query of ["窗口", "开机", "GPU", "软件更新", "桌面伙伴"]) {
      const desktop = searchSettings(query, t).filter(item => isSettingsSearchAvailable(item.id, { isWeb: false }));
      expect(desktop.length, query).toBeGreaterThan(0);
      const web = desktop.filter(item => isSettingsSearchAvailable(item.id, { isWeb: true }));
      expect(web.some(item => ["windows", "rememberWindowState", "launchAtLogin", "disableGpu", "softwareUpdate"].includes(item.id.split(".").at(-1)!)), query).toBe(false);
      expect(web.some(item => /^settingsPage\.pet/.test(item.id)), query).toBe(false);
    }
    for(const id of ["settingsPage.general.dataDir","settingsPage.emailSettings.gmailTitle","settingsPage.emailSettings.clientId","settingsPage.emailSettings.clientSecret"]) {
      expect(isSettingsSearchAvailable(id, { isWeb: true })).toBe(false);
      expect(isSettingsSearchAvailable(id, { isWeb: false })).toBe(true);
    }
    expect(isSettingsSearchAvailable("settingsPage.emailSettings.smtpTitle", { isWeb: true })).toBe(true);
    expect(isSettingsSearchAvailable("section:general", { isWeb: true })).toBe(true);
  });

  it("主动聊天开启后才显示评分与投递目标，仍能搜索到总开关", () => {
    const results = searchSettings("评分", t);
    expect(results.map(item => item.id)).toEqual(expect.arrayContaining([
      "settingsPage.preferences.proactiveScoreStatus", "settingsPage.preferences.proactiveTargetScore",
    ]));
    for (const item of results) {
      expect(isSettingsSearchAvailable(item.id, { proactiveEnabled: false })).toBe(false);
      expect(isSettingsSearchAvailable(item.id, { proactiveEnabled: true })).toBe(true);
    }
    expect(isSettingsSearchAvailable("settingsPage.preferences.deliveryTarget", {})).toBe(false);
    expect(isSettingsSearchAvailable("settingsPage.preferences.proactiveDensity", {})).toBe(false);
    expect(isSettingsSearchAvailable("settingsPage.preferences.proactivePresencePreset", {})).toBe(false);
    expect(isSettingsSearchAvailable("settingsPage.preferences.proactivePresencePreset", { proactiveEnabled: true })).toBe(true);
    expect(isSettingsSearchAvailable("settingsPage.preferences.proactiveDensity", { proactiveEnabled: true })).toBe(true);
    expect(isSettingsSearchAvailable("settingsPage.preferences.proactiveChat", {})).toBe(true);
  });

  it("原著经历与相处记忆可以分别找到，主动聊天关闭时也可用", () => {
    for (const [query, id] of [["原著", "companionContinuity.story"], ["共同记忆", "companionContinuity.scope"],
      ["虚拟生活", "companionContinuity.life"], ["手记", "companionContinuity.life"], ["独处", "companionContinuity.life"],
      ["花圃", "companionContinuity.life"], ["小刊", "companionContinuity.life"],
      ["独处模型", "companionContinuity.life"]]) {
      const result = searchSettings(query, t).find(item => item.id === id);
      expect(result?.section).toBe("cyrene");
      expect(isSettingsSearchAvailable(id, { proactiveEnabled: false })).toBe(true);
    }
  });

  it("本地 ASR 与小花园能被搜索，条件项只在实际可见时出现", () => {
    const local = searchSettings("自部署", t).find(item => item.id === "settingsPage.asr.localTitle");
    expect(local?.section).toBe("asr");
    expect(isSettingsSearchAvailable(local!.id, { asrEngine: "local" })).toBe(true);
    expect(isSettingsSearchAvailable(local!.id, { asrEngine: "off" })).toBe(false);
    for (const query of ["小花园", "B站", "bilibili", "modelscope"]) {
      expect(searchSettings(query, t).some(item => item.id === "section:plugins"), query).toBe(true);
    }
  });
});
