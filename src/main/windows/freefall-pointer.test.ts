import { beforeEach, expect, it, vi } from "vitest";
import { FreefallPointer, reach } from "./freefall-pointer";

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
  screen: {
    screenToDipPoint: ({ x, y }: Electron.Point) => ({ x: x / 2, y: y / 2 }),
    getCursorScreenPoint: () => ({ x: 5, y: 20 }),
    getDisplayNearestPoint: ({ x }: Electron.Point) => {
      const bounds = { x: x < 0 ? -1000 : 0, y: 0, width: 1000, height: 800 };
      return { bounds, workArea: bounds };
    },
  },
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
  mock.script.mockResolvedValue(undefined);
});

it("起步时就出现，跨屏复核和点击时持续可见，回执后才显示点击", async () => {
  const pointer = new FreefallPointer();
  const { signal } = new AbortController();
  await pointer.begin(signal);
  expect(mock.position).toHaveBeenLastCalledWith(582, 440);
  expect(mock.active).toHaveBeenCalledOnce();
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
  expect(mock.hide).not.toHaveBeenCalled();
  expect(mock.script).not.toHaveBeenCalledWith(expect.stringContaining("clicked"));
  await pointer.pulse(signal);
  expect(mock.script).toHaveBeenLastCalledWith(expect.stringContaining("clicked"));
  await pointer.show([[1998, 1598]], signal);
  expect(mock.position).toHaveBeenLastCalledWith(951, 751);
  expect(mock.position.mock.calls.every(([x, y]) => x >= -1048 && x <= 951 && y >= -48 && y <= 751)).toBe(
    true,
  );
  expect(mock.script.mock.calls.some(([s]) => s.includes('edge="xy"'))).toBe(true);
  expect(mock.active).toHaveBeenCalledOnce();
  expect(mock.hide).not.toHaveBeenCalled();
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
  expect(mock.position).toHaveBeenCalledTimes(2);
  expect(mock.destroy).toHaveBeenCalledOnce();
  expect(mock.script).not.toHaveBeenCalledWith(expect.stringContaining("clicked"));
});

it("长距离移动先加速再减速，弧线落点准确，拖动不偏离原线", () => {
  const from = { x: -200, y: 50 };
  const to = { x: 810, y: 50 };
  const path = reach(from, to);
  const i = Math.floor(path.length / 2);
  const mid = path[i].x - path[i - 1].x;
  expect(mid).toBeGreaterThan(path[1].x - path[0].x);
  expect(mid).toBeGreaterThan(to.x - path.at(-2)!.x);
  expect(path[i].y).not.toBe(to.y);
  expect(path.at(-1)).toEqual(to);
  expect(reach(from, to, true).every((p) => p.y === 50)).toBe(true);
});
