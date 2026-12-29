import { beforeEach, expect, it, vi } from "vitest";
import { DesktopWorkspace, ViewExpired } from "./workspace";

const m = vi.hoisted(() => ({
  request: vi.fn(),
  closed: vi.fn(),
  lost: vi.fn(),
  disconnect: undefined as undefined | ((value: Error) => void),
}));
vi.mock("../freefall/freefall-client", () => ({
  FreefallClient: class {
    constructor(_exe: string, lost: (value: Error) => void) {
      m.disconnect = lost;
    }
    request = m.request;
    close = m.closed;
  },
}));
beforeEach(() => vi.resetAllMocks());
const error = (desktopCode: string) => Object.assign(Error("local error"), { desktopCode });
it.each(["observe", "plan", "commit", "start_open"])(
  "只有全屏任务的取景故障可重连，当前操作 %s",
  async (op) => {
    const client = new DesktopWorkspace("demo", true, new AbortController().signal, m.lost);
    const why = error("capture");
    m.request
      .mockImplementationOnce(async () => {
        m.disconnect!(why);
        throw why;
      })
      .mockResolvedValueOnce({ ready: true });
    if (op === "observe") {
      await expect(client.request({ op })).rejects.toMatchObject({ captureLost: true });
      await client.reset();
      expect(m.lost).not.toHaveBeenCalled();
      expect(m.request).toHaveBeenLastCalledWith({ target: "desktop" });
    } else {
      await expect(client.request({ op })).rejects.toBe(why);
      expect(m.lost).toHaveBeenCalledWith(why);
      await expect(client.reset()).rejects.toThrow();
    }
    client.close();
  },
);
it.each(["bind", "observe", "plan"])("窗口在 %s 阶段消失，仅重连到只读总览", async (op) => {
  const client = new DesktopWorkspace("demo", true, new AbortController().signal, m.lost);
  const lost = m.disconnect!;
  m.request
    .mockImplementationOnce(async () => {
      const reason = error("target");
      lost(reason);
      throw reason;
    })
    .mockResolvedValueOnce({ ready: true });
  await expect(client.request({ op })).rejects.toBeInstanceOf(ViewExpired);
  await client.reset();
  expect(m.request.mock.calls).toEqual([[{ op }], [{ target: "desktop" }]]);
  lost(error("stop"));
  expect(m.lost).not.toHaveBeenCalled();
  expect(m.closed).toHaveBeenCalledOnce();
  client.close();
});
it("派发失败不重试，用户接管阻止重连", async () => {
  const controller = new AbortController();
  const client = new DesktopWorkspace("demo", true, controller.signal, m.lost);
  m.request.mockImplementationOnce(async () => {
    const reason = error("moved");
    m.disconnect!(reason);
    throw reason;
  });
  await expect(client.request({ op: "commit" })).rejects.not.toBeInstanceOf(ViewExpired);
  controller.abort();
  await expect(client.reset()).rejects.toThrow();
  expect(m.request).toHaveBeenCalledOnce();
});
it.each([
  [false, "target"],
  [false, "capture"],
  [true, "denied"],
  [true, "stop"],
  [true, "secure_field"],
  [true, "off_target_window"],
  [true, "pipe"],
] as const)("固定范围或安全错误不能恢复 %s %s", async (all, reason) => {
  const client = new DesktopWorkspace("demo", all, new AbortController().signal, m.lost);
  const fault = error(reason);
  m.disconnect!(fault);
  expect(m.lost).toHaveBeenCalledWith(fault);
  await expect(client.reset()).rejects.toThrow();
  expect(m.request).not.toHaveBeenCalled();
});

it("前台要求原生组件明确支持，物理鼠标接管事件不重连", async () => {
  const client = new DesktopWorkspace("demo", true, new AbortController().signal, m.lost, true);
  m.request.mockResolvedValueOnce({ ready: true });
  await expect(client.request({ target: "desktop" })).rejects.toThrow("版本过旧");
  expect(m.request).toHaveBeenCalledWith({ target: "desktop", foreground: true });
  const stopped = error("takeover");
  m.disconnect!(stopped);
  expect(m.lost).toHaveBeenCalledWith(stopped);
  await expect(client.reset()).rejects.toThrow();
  client.close();
});
