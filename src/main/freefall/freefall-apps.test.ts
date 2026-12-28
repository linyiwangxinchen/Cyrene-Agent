import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveDesktopApp } from "./freefall-apps";

const m = vi.hoisted(() => ({
  open: vi.fn(),
  shortcut: vi.fn(),
  read: vi.fn(),
  stat: vi.fn(),
  real: vi.fn(),
}));
vi.mock("electron", () => ({ shell: { openPath: m.open, readShortcutLink: m.shortcut } }));
vi.mock("node:fs/promises", () => ({ readdir: m.read, lstat: m.stat, realpath: m.real }));
const target = "C:\\Program Files\\Editor\\Editor.exe";
const file = { dev: 1n, ino: 2n, size: 3n, mtimeNs: 4n, isFile: () => true };
const signal = new AbortController().signal;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ProgramData", "C:\\ProgramData");
  vi.stubEnv("APPDATA", undefined);
  vi.stubEnv("ProgramFiles", "C:\\Program Files");
  vi.stubEnv("SystemRoot", "C:\\Windows");
  m.read.mockResolvedValue([
    { name: "Editor.lnk", isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
  ]);
  m.shortcut.mockReturnValue({ target });
  m.open.mockResolvedValue("");
  m.real.mockImplementation(async (s) => s);
  m.stat.mockResolvedValue(file);
});
afterEach(() => vi.unstubAllEnvs());
it("系统应用无需扫描菜单，仅打开本机核对过的文件", async () => {
  const app = await resolveDesktopApp("计算器", signal);
  expect(m.read).not.toHaveBeenCalled();
  expect(m.open).not.toHaveBeenCalled();
  await app.open();
  expect(m.open).toHaveBeenCalledWith("C:\\Windows\\System32\\calc.exe");
});
it("仅按开始菜单的准确名称查找，不允许名称即路径", async () => {
  await expect(resolveDesktopApp(target, signal)).rejects.toThrow();
  await expect(resolveDesktopApp("Edit", signal)).rejects.toThrow();
  const app = await resolveDesktopApp("Editor", signal);
  await app.open();
  expect(m.open).toHaveBeenCalledWith(target);
});
it.each([
  { target, args: "--run command" },
  { target: "C:\\Windows\\System32\\cmd.exe" },
  { target: "\\\\example\\app.exe" },
  { target: "C:\\Program Files\\App\\powershell.exe" },
  { target: "C:\\Program Files\\App\\script.bat" },
])("拒绝带参数、网络位置与不支持的入口 %o", async (details) => {
  m.shortcut.mockReturnValue(details);
  await expect(resolveDesktopApp("Editor", signal)).rejects.toThrow();
  expect(m.open).not.toHaveBeenCalled();
});
it("确认期间更换文件或紧急停手，均不启动", async () => {
  const controller = new AbortController();
  const app = await resolveDesktopApp("Editor", controller.signal);
  m.stat.mockResolvedValueOnce({ ...file, ino: 5n });
  await expect(app.open()).rejects.toThrow("变化");
  controller.abort();
  await expect(app.open()).rejects.toThrow();
  expect(m.open).not.toHaveBeenCalled();
});
