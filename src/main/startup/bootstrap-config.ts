import { textVendorConfig } from "../orchestrator/vendors/text-config";
import type { BrowserWindow } from "electron";
import { IPC } from "../../shared/ipc-channels";
import { normalizeGsviSettings } from "../../shared/tts-types";
import type { GeneralSettings } from "../settings/general-settings";
import { loadModelSettings, resolveModelSettingsProfile } from "../settings/model-settings";
import { loadUserProfile } from "../settings-store";
import {
  setSearchConfig,
  setUserTimezoneConfig,
  setWeatherConfig,
} from "../orchestrator/tools/built-in-tools";
import { setEmailConfig } from "../orchestrator/tools/email-tools";
import { setTravelConfig } from "../orchestrator/tools/travel-tools";
import { toolRegistry } from "../orchestrator/tools/registry/tool-registry";
import { setVendorRuntimeSettingsGetter } from "../orchestrator/vendors/runtime-settings";
import { setChoiceCardSender, setChoiceDismissSender } from "../user-choice";
import { setAsrConfig } from "../asr/asr-config";
import { setCallSettings } from "../call/call-manager";
import { buildCallSystemPrompt } from "../call/call-prompt-builder";
import { getCallWeatherCity } from "../call/call-weather";
import { reactChatWindow } from "../windows/window-state";

export interface BootstrapConfigContext {
  waitForCallContext?(signal: AbortSignal): Promise<void>;
  loadGeneralSettings: () => GeneralSettings;
}

function getReactChatWindow(): BrowserWindow | null {
  return reactChatWindow && !reactChatWindow.isDestroyed() ? reactChatWindow : null;
}

/**
 * 启动阶段配置 getter 注入。
 * 所有业务模块的"实时读配置"回调都在这里统一注册，避免散落在 createWindow 中。
 */
export function bootstrapConfigGetters(ctx: BootstrapConfigContext): void {
  const { loadGeneralSettings } = ctx;

  // 厂商适配层保持独立可测试；通过 getter 实时读取全局模型开关，避免反向依赖主进程入口。
  // thinkingOverride / disableMaxToken 仅对自定义端点生效（preset 厂商由 capability 表 + chat 下拉控制），
  // 详见 resolveVendorRuntimeSettings 的实现与单元测试。
  setVendorRuntimeSettingsGetter(() => {
    const { provider, thinkingOverride, disableMaxToken } = loadModelSettings();
    return { provider, thinkingOverride, disableMaxToken };
  });

  // 注入天气工具配置获取器：每次工具执行时实时读 key/默认城市
  // （用户改了设置不用重启就能生效）
  setWeatherConfig(
    () => loadUserProfile().defaultCity,
    () => loadGeneralSettings().weatherSource,
    () => loadGeneralSettings().amapKey,
    () => loadGeneralSettings().weatherEnabled,
  );

  // 注入用户时区 getter：工具侧通过 currentUserTimezone() 统一拿用户时区（缺/非法回退 Asia/Shanghai）
  setUserTimezoneConfig(() => loadUserProfile().timezone);

  // 注入用户选择卡片回调：工具调 ask_user_choice 时发 Custom 事件给 react 聊天窗口
  setChoiceCardSender((cardData, runId) => {
    const win = getReactChatWindow();
    if (win) {
      win.webContents.send(IPC.AGUI_EVENT, {
        type: "CUSTOM",
        name: "cyrene.choice",
        value: cardData,
        ...(runId ? { runId } : {}),
      });
    }
  });

  // 注入选择卡结算回调：老版 requestUserChoice 超时结算时通知渲染端清卡，
  // 避免留下「点了没反应」的僵尸卡（与澄清卡的 cyrene.choice.dismiss 同机制）。
  setChoiceDismissSender((settlement) => {
    const win = getReactChatWindow();
    if (win) {
      win.webContents.send(IPC.AGUI_EVENT, {
        type: "CUSTOM",
        name: "cyrene.choice.dismiss",
        value: settlement,
        ...(settlement.runId ? { runId: settlement.runId } : {}),
      });
    }
  });

  // 注入搜索配置获取器
  setSearchConfig(
    () => loadGeneralSettings().searchEngine,
    () => loadGeneralSettings().searchBochaKey,
    () => loadGeneralSettings().searchTavilyKey,
    () => loadGeneralSettings().searchAnySearchKey,
  );

  // 注入出行工具 amapKey 获取器（复用 GeneralSettings 中的 amapKey）
  setTravelConfig(() => loadGeneralSettings().amapKey, () => loadGeneralSettings().travelEnabled);

  // 注入邮件工具 SMTP 配置获取器（每次执行实时读 GeneralSettings）
  setEmailConfig(
    () => loadGeneralSettings().emailEnabled,
    () => loadGeneralSettings().emailSmtpHost,
    () => loadGeneralSettings().emailSmtpPort,
    () => loadGeneralSettings().emailSmtpSecure,
    () => loadGeneralSettings().emailSmtpUser,
    () => loadGeneralSettings().emailSmtpPass,
    () => loadGeneralSettings().emailFromName,
  );

  // 注入 ASR 配置获取器（通话功能用，实时读 GeneralSettings）
  setAsrConfig(() => {
    const s = loadGeneralSettings();
    if (s.asrEngine === "local") {
      return { engine: "local", endpointUrl: s.asrLocalUrl, model: s.asrLocalModel, apiKey: s.asrLocalKey };
    }
    if (s.asrEngine === "mossland") {
      return { engine: "mossland", apiKey: s.ttsMosslandKey };
    }
    if (s.asrEngine === "minimax") {
      return { engine: "minimax", apiKey: s.asrMinimaxKey };
    }
    if (s.asrEngine === "aliyun") {
      return { engine: "aliyun", appKey: s.asrAliyunAppKey, accessKeyId: s.asrAliyunAccessKeyId, accessKeySecret: s.asrAliyunAccessKeySecret, language: s.asrLanguage };
    }
    return null;
  });

  // 注入通话模型/TTS 配置获取器
  // 模型 getter 必须先展开默认档案再取字段：顶层镜像可能指向空壳 provider
  // （用户只在档案里配了模型），直接读会导致通话报"模型配置缺失"（与 channel bot 读到顶层空壳镜像同病根）。
  setCallSettings(
    () => {
      const s = resolveModelSettingsProfile(loadModelSettings());
      return textVendorConfig(s);
    },
    () => {
      const s = loadGeneralSettings();
      return {
        ttsEngine: s.ttsEngine,
        ttsMinimaxKey: s.ttsMinimaxKey, ttsMinimaxVoiceId: s.ttsMinimaxVoiceId,
        ttsMinimaxModel: s.ttsMinimaxModel,
        ttsSpeed: s.ttsSpeed, ttsVolume: s.ttsVolume,
        ttsMinimaxVocalEnhance: s.ttsMinimaxVocalEnhance,
        ttsGptsovitsBaseUrl: s.ttsGptsovitsBaseUrl,
        ttsGptsovitsRefAudioPath: s.ttsGptsovitsRefAudioPath,
        ttsGptsovitsPromptText: s.ttsGptsovitsPromptText,
        ttsGptsovitsFormat: s.ttsGptsovitsFormat,
        ttsGptsovitsTimeoutMs: s.ttsGptsovitsTimeoutMs,
        ...normalizeGsviSettings(s),
        ttsCustomCloudEndpointUrl: s.ttsCustomCloudEndpointUrl,
        ttsCustomCloudApiKey: s.ttsCustomCloudApiKey,
        ttsCustomCloudModel: s.ttsCustomCloudModel,
        ttsCustomCloudVoiceId: s.ttsCustomCloudVoiceId,
        ttsCustomCloudFormat: s.ttsCustomCloudFormat,
        ttsCustomCloudTimeoutMs: s.ttsCustomCloudTimeoutMs,
        ttsMimoKey: s.ttsMimoKey,
        ttsMimoVoiceAudioPath: s.ttsMimoVoiceAudioPath,
        ttsMimoStylePrompt: s.ttsMimoStylePrompt,
        ttsMosslandKey: s.ttsMosslandKey,
        ttsMosslandVoiceId: s.ttsMosslandVoiceId,
        ttsMosslandModel: s.ttsMosslandModel,
        ttsMosslandFormat: s.ttsMosslandFormat,
      };
    },
    // 通话专用 system prompt 构建器
    async (userText, messages, signal) => {
      await ctx.waitForCallContext?.(signal);
      signal.throwIfAborted();
      return buildCallSystemPrompt(userText, messages);
    },
    // 天气快捷处理：正则匹配到天气关键词 → 调 weather 工具的 execute
    async (userText: string) => {
      try {
        const weatherTool = toolRegistry.getById("weather");
        if (!weatherTool) return null;
        const result = await weatherTool.execute({ city: getCallWeatherCity(userText) }, undefined);
        return result;
      } catch (err) {
        console.warn("[Call] 天气查询失败:", err);
        return null;
      }
    },
  );

}
