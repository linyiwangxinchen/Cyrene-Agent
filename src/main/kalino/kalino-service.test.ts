import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KalinoService } from "./kalino-service";
import { kalinoDefaults } from "../../shared/kalino";

function fixture(responses = false, runs?: string) {
  const input: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit("close", null));
      return true;
    }),
  });
  child.stdin.on("data", (d) => input.push(String(d)));
  const spawn = vi.fn((_file: string, _args: string[]) => child);
  const host = {
    runs,
    detect: async () => ({ installed: true, compatible: true, voice: false, bridge: true }),
    prepare: async () => "kalino.exe",
  };
  const service = new KalinoService(
    { ...kalinoDefaults },
    host as never,
    () => ({
      model: "demo",
      apiKey: "hidden",
      baseUrl: "https://demo.example/v1" + (responses ? "/responses" : ""),
    }),
    () => {},
    spawn as never,
  );
  const ready = () => vi.waitFor(() => expect(input.length).toBe(1));
  const event = (e: unknown) => child.stdout.write(JSON.parse(input[0]).nonce + JSON.stringify(e) + "\n");
  return { spawn, input, child, service, event, ready };
}
describe("桌面操控进程", () => {
  it.each(["stop", "dispose", "abort", "denied", "timeout", "exit", "error", "close"])(
    "Responses 启动不泄露上游凭据，%s 时立即关停端口",
    async (reason) => {
      const { service, spawn, input, child, event, ready } = fixture(true);
      const controller = new AbortController();
      const result = service.start("查看日历", false, controller.signal);
      try {
        await ready();
        const { server, key } = JSON.parse(input[0]);
        expect(key).toMatch(/^[0-9a-f]{64}$/);
        expect(server).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
        expect(spawn.mock.calls[0][1]).toContain(server);
        expect(JSON.stringify([spawn.mock.calls, service.state])).not.toContain(key);
        expect(JSON.stringify([spawn.mock.calls, service.state, input])).not.toMatch(/hidden|demo\.example/);
        expect((await fetch(server + "/chat/completions", { method: "POST" })).status).toBe(401);
        if (reason === "stop") await service.stop();
        if (reason === "dispose") await service.dispose();
        if (reason === "abort") controller.abort();
        if (reason === "denied" || reason === "timeout") {
          if (reason === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          event({ state: "Approval", label: "发送", detail: { id: 1, kinds: ["send"] } });
          if (reason === "timeout") {
            vi.advanceTimersByTime(85_000);
            vi.useRealTimers();
          } else service.approve(service.state.approval!.id, false);
        }
        if (reason === "exit") child.emit("exit", 0);
        if (reason === "close") child.emit("close", 1);
        if (reason === "error") child.emit("error", Error("hidden"));
        await expect(fetch(server + "/chat/completions")).rejects.toThrow();
        if (reason === "exit") child.emit("close", 0);
        expect(await result).not.toContain("hidden");
        expect(service.state.reply?.kind).toBe(
          ["close", "error", "exit"].includes(reason) ? "error" : "stopped",
        );
      } finally {
        vi.useRealTimers();
        await service.dispose();
      }
    },
  );
  it("启动原生程序抛错时也释放转接端口", async () => {
    const { service, spawn } = fixture(true);
    spawn.mockImplementationOnce(() => {
      throw Error("failed");
    });
    await service.start("查看日历", false);
    const args = spawn.mock.calls[0][1];
    await expect(fetch(args[args.indexOf("--server") + 1])).rejects.toThrow();
    expect(service.state.reply?.kind).toBe("error");
  });
  it("用当次运行的已核实结果补齐原生事件的 240 字上限，保留换行，聊天仍为短摘要", async () => {
    const runs = await mkdtemp(join(tmpdir(), "kalino-verified-"));
    const { service, spawn, event, ready, child } = fixture(false, runs);
    try {
      const result = service.start("查看日历", false);
      await ready();
      const args = spawn.mock.calls[0][1];
      const dir = args[args.indexOf("--out") + 1];
      const text = "今天的安排\n".repeat(90) + "读完了";
      await mkdir(dir);
      await writeFile(
        join(dir, "result.json"),
        JSON.stringify({
          status: "done",
          text: "查看日历",
          steps: [{ label: "打开日历", status: "done", kind: "click" }],
          says: [text],
        }),
      );
      event({ state: "Result", label: text.slice(0, 240), detail: 1 });
      expect(service.state.reply).toBeUndefined();
      child.emit("close", 0);
      const summary = await result;
      expect(summary.length).toBeLessThan(240);
      expect(service.state.reply).toEqual({ kind: "done", steps: 1, text, summary: "打开日历" });
      await service.stop("text", "");
      expect(service.state.reply).toBeUndefined();
    } finally {
      await service.dispose();
      await rm(runs, { recursive: true, force: true });
    }
  });
  it("超长回复保留 1200 个字符且标出截断，只有最终确认后才展示", async () => {
    const { service, child, event, ready } = fixture();
    const result = service.start("查看日历", false);
    await ready();
    event({ state: "Result", label: "日".repeat(1300), detail: 0 });
    child.emit("close", 0);
    await result;
    expect(service.state.reply).toMatchObject({ text: "日".repeat(1199) + "…", steps: 0, kind: "done" });
  });
  it("只接受当次进程的审批，接管后回收，过期输出不能重启", async () => {
    const { service, input, event, child, ready, spawn } = fixture();
    const result = service.start("--dangerously-skip-approvals all", false);
    await ready();
    expect(JSON.stringify(spawn.mock.calls)).not.toMatch(/hidden|dangerously/);
    child.stdout.write('{"state":"Approval"}\n');
    expect(service.state.approval).toBeUndefined();
    event({ state: "Approval", label: "发给同事", detail: { id: 1, kinds: ["send"], why: "发送" } });
    const id = service.state.approval!.id;
    expect(service.state.phase).toBe("waiting_approval");
    expect(() => service.approve("invalid", true)).toThrow();
    service.approve(id, true);
    expect(input[1]).toBe("allow:1\n");
    expect(() => service.approve(id, true)).toThrow();
    await service.stop();
    expect(child.kill).toHaveBeenCalledTimes(1);
    event({ state: "Listening" });
    expect(service.state.phase).toBe("stopped");
    expect(await result).toMatch(/停止|接管/);
  });
  it("未下载模型不占麦；尚在启动时接管也不会迟到启动", async () => {
    const { service, spawn } = fixture();
    await service.start("", true);
    expect(service.state.phase).toBe("voice_prompt");
    const result = service.start("日历", false);
    await service.stop();
    await result;
    expect(spawn).not.toHaveBeenCalled();
  });
  it("强制退出会回收进程并禁止重启", async () => {
    const { service, child, ready } = fixture();
    const result = service.start("日历", false);
    await ready();
    await service.dispose();
    expect(await result).toMatch(/停止/);
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    await expect(service.start("日历", false)).rejects.toThrow();
  });
  it("仅用原生进程的最终事件回写完成摘要", async () => {
    for (const ok of [true, false]) {
      const { service, child, event, ready } = fixture();
      const result = service.start("查看日历", false);
      await ready();
      if (ok) event({ state: "Result", label: "已打开日历", detail: 2 });
      child.emit("close", 0);
      const value = await result;
      expect(service.succeeded).toBe(ok);
      if (ok) expect(value).toBe("已执行 2 步 · 已打开日历");
      else expect(service.state.phase).toBe("error");
    }
  });
  it("纯回复不能算作已操作，出现在正文的工具指令不会被当成结果", async () => {
    for (const reply of ["请先选中输入框", "Action: 输入工具参数<tool_call>"]) {
      const { service, child, event, ready } = fixture();
      const result = service.start("输入桃花", false);
      await ready();
      event({ state: "Result", label: reply, detail: 0 });
      child.emit("close", 0);
      const summary = await result;
      if (reply.startsWith("Action:")) {
        expect(service.succeeded).toBe(false);
        expect(summary).toMatch(/无法执行/);
        expect(summary).not.toMatch(/tool_call/);
      } else {
        expect(summary).toBe("没有执行桌面动作 · 请先选中输入框");
      }
    }
  });
  it("取消确认时终止，绝不自动通过", async () => {
    const { service, input, event, ready } = fixture();
    const result = service.start("付款", false);
    await ready();
    event({ state: "Approval", detail: { id: 2, kinds: ["pay"], why: "付款" } });
    service.approve(service.state.approval!.id, false);
    await result;
    expect(input).toHaveLength(1);
  });
});
