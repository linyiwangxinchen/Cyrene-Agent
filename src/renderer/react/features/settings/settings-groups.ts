import type { SettingsSection } from "./AppearanceSettingsPage";

/** Single source of section order for sidebar, keyboard search and category browsing. */
export const settingsGroups = [
  { id: "basic", key: "settingsPage.basicSettings", sections: ["general", "appearance", "models", "usage"] },
  { id: "companion", key: "settingsFind.companion", sections: ["preferences", "cyrene", "memory", "amphoreus"] },
  {
    id: "agent",
    key: "settingsFind.agent",
    sections: ["skill", "plugins", "tools", "toolToggle", "subagents", "knowledge", "mcp"],
  },
  { id: "voice", key: "settingsPage.voiceAbilities", sections: ["tts", "asr"] },
  { id: "channels", key: "settingsFind.connect", sections: ["channels", "email", "browser"] },
  { id: "about", key: "settingsPage.usageNotice", sections: ["disclaimer"] },
] as const satisfies ReadonlyArray<{ id: string; key: string; sections: readonly SettingsSection[] }>;

export type SettingsGroup = (typeof settingsGroups)[number]["id"];
export const sectionOrder = settingsGroups.flatMap((g) => g.sections as readonly SettingsSection[]);
export const sectionGroup = new Map<SettingsSection, SettingsGroup>(
  settingsGroups.flatMap((g) => g.sections.map((s) => [s, g.id] as const))
);
