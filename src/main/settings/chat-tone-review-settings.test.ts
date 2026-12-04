import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ dataDir: "" }));
vi.mock("electron", () => ({ app: { getPath: () => host.dataDir } }));

beforeEach(() => {
  vi.resetModules();
  host.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-tone-review-settings-"));
});
afterEach(() => { fs.rmSync(host.dataDir, { recursive: true, force: true }); });

it("enables independent review for fresh and older settings", async () => {
  const first = await import("./settings-facade");
  expect(first.loadGeneralSettings().chatToneReviewEnabled).toBe(true);
  fs.writeFileSync(path.join(host.dataDir, "app-settings.json"), JSON.stringify({ chatSocialContextEnabled: false }));
  vi.resetModules();
  const reloaded = await import("./settings-facade");
  expect(reloaded.loadGeneralSettings()).toMatchObject({ chatToneReviewEnabled: true, chatSocialContextEnabled: false });
});

it("preserves the disabled value across restart and unrelated saves, and can re-enable", async () => {
  let settings = await import("./settings-facade");
  settings.saveGeneralSettings({ chatToneReviewEnabled: false, chatSocialContextEnabled: true });
  vi.resetModules();
  settings = await import("./settings-facade");
  expect(settings.loadGeneralSettings().chatToneReviewEnabled).toBe(false);
  settings.saveGeneralSettings({ petVisible: false });
  vi.resetModules();
  settings = await import("./settings-facade");
  expect(settings.loadGeneralSettings()).toMatchObject({ chatToneReviewEnabled: false, chatSocialContextEnabled: true, petVisible: false });
  settings.saveGeneralSettings({ chatToneReviewEnabled: true });
  vi.resetModules();
  expect((await import("./settings-facade")).loadGeneralSettings().chatToneReviewEnabled).toBe(true);
});

it.each(["false", 0, null, undefined])("rejects invalid saves without changing memory or disk: %s", async value => {
  const settings = await import("./settings-facade");
  settings.saveGeneralSettings({ chatToneReviewEnabled: false });
  const file = path.join(host.dataDir, "app-settings.json");
  const before = fs.readFileSync(file, "utf8");
  expect(() => settings.saveGeneralSettings({ chatToneReviewEnabled: value } as never)).toThrow("必须为布尔值");
  expect(settings.loadGeneralSettings().chatToneReviewEnabled).toBe(false);
  expect(fs.readFileSync(file, "utf8")).toBe(before);
});
