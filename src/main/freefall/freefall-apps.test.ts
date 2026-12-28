import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveDesktopApp } from "./freefall-apps";

const m = vi.hoisted(() => ({
  open: vi.fn(),
  shortcut: vi.fn(),
  read: vi.fn(),
  stat: vi.fn(),
  real: vi.fn(),
  installed: vi.fn(),
}));
vi.mock("./installed-apps", () => ({ installedPrograms: m.installed }));
vi.mock("electron", () => ({
  app: { getPath: () => "C:\\Users\\Test\\Desktop" },
  shell: { openPath: m.open, readShortcutLink: m.shortcut },
}));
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
  expect(app.automatic).toBe(true);
  expect(m.read).not.toHaveBeenCalled();
  expect(m.open).not.toHaveBeenCalled();
  await app.open();
  expect(m.open).toHaveBeenCalledWith("C:\\Windows\\System32\\calc.exe");
});
it("仅按开始菜单的准确名称查找，不允许名称即路径", async () => {
  await expect(resolveDesktopApp(target, signal)).rejects.toThrow();
  await expect(resolveDesktopApp("Edit", signal)).rejects.toThrow();
  const app = await resolveDesktopApp("Editor", signal);
  expect(app.automatic).toBe(true);
  await app.open();
  expect(m.open).toHaveBeenCalledWith(target);
});
it("开始菜单名称与实际程序不匹配时仍须核对", async () => {
  m.shortcut.mockReturnValue({ target: "C:\\Program Files\\Other\\Different.exe" });
  expect((await resolveDesktopApp("Editor", signal)).automatic).toBe(false);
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

const signed = { file: "E:\\Studio\\Editor.exe", registered: true, product: true, signer: "a".repeat(40) };
it("关联入口只提供已核验的产品与发布者，身份更换后即使模型认可也不打开", async () => {
  m.shortcut.mockReturnValue({ target: signed.file });
  const info = {
    ...signed,
    registered: false,
    publisher: "North Studio",
    productName: "Studio Suite",
    originalName: "editor.exe",
  };
  m.installed.mockResolvedValueOnce([info]).mockResolvedValueOnce([{ ...info, productName: "Other" }]);
  const app = await resolveDesktopApp("Editor", signal, "查看 Studio 文档");
  expect(app.automatic).toBe(false);
  expect(app.identityForReview).toEqual({
    name: "Editor",
    product: "Studio Suite",
    publisher: "North Studio",
  });
  await expect(app.open()).rejects.toThrow("身份");
  expect(m.open).not.toHaveBeenCalled();
});
it("伪装成普通应用的受限程序不可用，缺少签名发布者时不能自动复核", async () => {
  m.read.mockResolvedValue([]);
  m.installed.mockResolvedValueOnce([{ ...signed, originalName: "cmd.exe" }]).mockResolvedValueOnce([signed]);
  await expect(resolveDesktopApp("Editor", signal, "查看文档")).rejects.toMatchObject({
    code: "MISSING_APP",
  });
  expect((await resolveDesktopApp("Editor", signal, "查看文档")).identityForReview).toBeUndefined();
});
it("扩展查找只传本地候选，注册与签名相符且用户点名，启动前再核对", async () => {
  m.shortcut.mockReturnValue({ target: signed.file });
  m.installed.mockResolvedValue([signed]);
  const app = await resolveDesktopApp("Editor", signal, "打开 Editor 查看日程");
  expect(m.installed).toHaveBeenCalledWith(["editor"], [signed.file], signal);
  expect(app.automatic).toBe(true);
  expect(m.open).not.toHaveBeenCalled();
  await app.open();
  expect(m.installed).toHaveBeenCalledTimes(2);
  expect(m.open).toHaveBeenCalledExactlyOnceWith(signed.file);
});
it("同一发布者的版本副本用准确快捷方式消歧，发布者冲突时不代选", async () => {
  m.shortcut.mockReturnValue({ target: signed.file });
  const duplicate = { ...signed, file: "E:\\Studio\\v1\\Editor.exe" };
  m.installed.mockResolvedValue([duplicate, signed]);
  expect((await resolveDesktopApp("Editor", signal, "打开Editor")).target).toBe(signed.file);
  m.installed.mockResolvedValue([{ ...duplicate, signer: "b".repeat(40) }, signed]);
  await expect(resolveDesktopApp("Editor", signal, "打开Editor")).rejects.toMatchObject({
    code: "AMBIGUOUS_APP",
  });
  expect(m.open).not.toHaveBeenCalled();
});
it("注册名与产品名不一致、非用户点名或无安装记录时不能自动打开", async () => {
  m.read.mockResolvedValue([]);
  for (const [record, task] of [
    [signed, "打开 MyEditor"],
    [{ ...signed, product: false }, "打开 Editor"],
    [{ ...signed, registered: false }, "打开 Editor"],
  ] as const) {
    m.installed.mockResolvedValue([record]);
    expect((await resolveDesktopApp("Editor", signal, task)).automatic).toBe(false);
  }
  expect(m.open).not.toHaveBeenCalled();
});
it("签名身份改变、受限路径、带参快捷方式和取消都不能进入启动阶段", async () => {
  m.shortcut.mockReturnValue({ target: signed.file, args: "--input x" });
  m.installed.mockResolvedValueOnce([signed]).mockResolvedValueOnce([{ ...signed, signer: "b".repeat(40) }]);
  const app = await resolveDesktopApp("Editor", signal, "打开 Editor");
  expect(m.installed).toHaveBeenCalledWith(["editor"], [], signal);
  await expect(app.open()).rejects.toThrow("身份");
  m.installed.mockResolvedValue(
    ["C:\\Windows\\cmd.exe", "D:\\tools\\pwsh.exe", "\\\\host\\app.exe", "E:\\tmp\\Editor.exe"].map(
      (file) => ({ ...signed, file }),
    ),
  );
  await expect(resolveDesktopApp("Editor", signal, "打开 Editor")).rejects.toMatchObject({
    code: "MISSING_APP",
  });
  const controller = new AbortController();
  m.installed.mockImplementation(async () => {
    controller.abort();
    return [signed];
  });
  await expect(resolveDesktopApp("Editor", controller.signal, "打开 Editor")).rejects.toThrow();
  expect(m.open).not.toHaveBeenCalled();
});
