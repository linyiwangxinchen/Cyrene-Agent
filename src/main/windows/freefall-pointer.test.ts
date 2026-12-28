import { beforeEach, expect, it, vi } from "vitest";
import { FreefallPointer } from "./freefall-pointer";

const mock = vi.hoisted(() => ({
  options: vi.fn(),
  position: vi.fn(),
  active: vi.fn(),
  hide: vi.fn(),
  destroy: vi.fn(),
  ignore: vi.fn(),
  protect: vi.fn(),
  script: vi.fn(),
  tick: vi.fn(),
}));

vi.mock("node:timers/promises", () => ({ setTimeout: mock.tick }));
vi.mock("electron", () => ({
  screen: { screenToDipPoint: ({ x, y }: Electron.Point) => ({ x: x / 2, y: y / 2 }) },
  BrowserWindow: class {
    constructor(opts: unknown) {
      mock.options(opts);
    }
    setIgnoreMouseEvents = mock.ignore;
    setContentProtection = mock.protect;
    setAlwaysOnTop = vi.fn();
    webContents = { on: vi.fn(), executeJavaScript: mock.script, setWindowOpenHandler: vi.fn() };
    loadURL = vi.fn();
    setPosition = mock.position;
    isDestroyed = () => false;
    isVisible = () => mock.active.mock.calls.length > mock.hide.mock.calls.length;
    showInactive = mock.active;
    hide = mock.hide;
    destroy = mock.destroy;
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
});

it("跨屏移动按缩放换算，尖端落在目标点，复核前隐藏，原生回执后才显示点击", async () => {
  const pointer = new FreefallPointer();
  const { signal } = new AbortController();
  await pointer.show(
    [
      [40, 80],
      [-200, 300],
    ],
    signal,
  );
  expect(mock.options).toHaveBeenCalledWith(
    expect.objectContaining({ focusable: false, transparent: true, skipTaskbar: true }),
  );
  expect(mock.protect).toHaveBeenCalledWith(true);
  expect(mock.ignore).toHaveBeenCalledWith(true);
  expect(mock.position).toHaveBeenLastCalledWith(-148, 102);
  expect(mock.hide).toHaveBeenCalledOnce();
  expect(mock.script).not.toHaveBeenCalledWith(expect.stringContaining("clicked"));
  await pointer.pulse(signal);
  expect(mock.script).toHaveBeenLastCalledWith(expect.stringContaining("clicked"));
  expect(mock.active).toHaveBeenCalledTimes(2);
  expect(mock.hide).toHaveBeenCalledTimes(2);
  pointer.dispose();
  expect(mock.destroy).toHaveBeenCalledOnce();
});

it("接管时不再移动，也不补放点击反馈", async () => {
  const pointer = new FreefallPointer();
  const controller = new AbortController();
  mock.tick.mockImplementationOnce(() => controller.abort());
  await expect(pointer.show([[30, 60]], controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  pointer.dispose();
  await pointer.pulse(controller.signal);
  expect(mock.position).toHaveBeenCalledOnce();
  expect(mock.destroy).toHaveBeenCalledOnce();
  expect(mock.script).not.toHaveBeenCalledWith(expect.stringContaining("clicked"));
});
