// @vitest-environment jsdom
/**
 * 真实 Sender（@ant-design/x，不 mock）× ChatComposer 集成测试。
 * 覆盖“运行中按 Enter 入队 + 输入框上方队列栏”：
 * - 忙闲路由：空闲 Enter 提交 / 运行中 Enter 入队
 * - Shift+Enter 换行（不提交、不拦截默认行为）
 * - 输入法组合期间 Enter 不提交，组合结束后恢复
 * - 停止按钮：运行中始终可点、点击触发 onCancel，且不再显示单独的入队按钮
 * - 附件与待发队列条目在运行中仍可见，可修改、调整和删除
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ComposerAttachment } from "./ChatComposer";
import type { ConversationReferenceChoice } from "./ConversationReferencePicker";
import type { ModelFailureInfo } from "../../../../../shared/model-error";

// 只 mock 与 IPC/资产耦合的子控件，保留 Sender / antd 真实渲染与键盘逻辑
vi.mock("./ReasoningControl", () => ({ ReasoningControl: () => null }));
vi.mock("./StyleControl", () => ({ StyleControl: () => null }));
vi.mock("./PermissionControl", () => ({ PermissionControl: () => null }));
vi.mock("./PlanModeToggle", () => ({ PlanModeToggle: () => null }));
vi.mock("./ModelSelector", () => ({ ModelSelector: () => null }));
vi.mock("./ContextUsageRing", () => ({ ContextUsageRing: () => null }));
vi.mock("../../../../../shared/renderer-base", () => ({ resolveAsset: (path: string) => path }));

import { ChatComposer } from "./ChatComposer";
import { t } from "../../../i18n";

let root: Root | null = null;
let host: HTMLElement | null = null;

const handlers = {
  onSubmit: vi.fn(),
  onQueueMessage: vi.fn(),
  onSteerMessage: vi.fn(),
  onCancel: vi.fn(),
  onRemoveQueuedMessage: vi.fn(),
  onEditQueuedMessage: vi.fn().mockResolvedValue(true),
  onAdjustQueuedMessage: vi.fn().mockResolvedValue(true),
};

interface MountOptions {
  mainModelFailure?: ModelFailureInfo;
  mode?: string;
  workspaceName?: string;
  conversationId?: string;
  allowConversationReference?: boolean;
  waitingToSend?: boolean;
  modelBusy?: boolean;
  attachments?: ComposerAttachment[];
  pendingQueue?: Array<{ id: string; content: string; attachmentCount?: number }>;
}

/** 挂载受控 Composer：value 由内部 state 驱动，走真实 onChange 流转。 */
async function mountComposer(options: MountOptions = {}) {
  handlers.onSubmit.mockClear();
  handlers.onQueueMessage.mockClear();
  handlers.onSteerMessage.mockClear();
  handlers.onCancel.mockClear();
  handlers.onRemoveQueuedMessage.mockClear();
  handlers.onEditQueuedMessage.mockClear();
  handlers.onAdjustQueuedMessage.mockClear();

  function Harness() {
    const [value, setValue] = useState("");
    const [conversationReference, setConversationReference] = useState<ConversationReferenceChoice>();
    return createElement(ChatComposer, {
      value,
      mainModelFailure: options.mainModelFailure,
      mode: options.mode ?? "chat",
      workspaceName: options.workspaceName,
      conversationId: options.conversationId,
      conversationReference,
      onConversationReferenceChange: options.allowConversationReference ? setConversationReference : undefined,
      docked: true,
      attachments: options.attachments ?? [],
      modelBusy: options.modelBusy ?? false,
      waitingToSend: options.waitingToSend ?? false,
      pendingQueue: options.pendingQueue ?? [],
      onChange: setValue,
      onSubmit: handlers.onSubmit,
      onCancel: handlers.onCancel,
      onQueueMessage: handlers.onQueueMessage,
      onSteerMessage: handlers.onSteerMessage,
      onRemoveQueuedMessage: handlers.onRemoveQueuedMessage,
      onEditQueuedMessage: handlers.onEditQueuedMessage,
      onAdjustQueuedMessage: handlers.onAdjustQueuedMessage,
      onChooseWorkspace: vi.fn(),
      onChooseFiles: vi.fn(),
      onRemoveAttachment: vi.fn(),
      onScreenshot: vi.fn(),
      onChooseSticker: vi.fn(),
    });
  }

  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(createElement(Harness));
  });
  // flush 表情列表异步加载的 state 更新，避免 act 警告
  await act(async () => {});
  return async (updates: Partial<MountOptions>) => {
    options = { ...options, ...updates };
    await act(async () => root!.render(createElement(Harness)));
  };
}

it.each(["current", "legacy"])("explains an HTTP 200 parse failure with separate local diagnostics (%s)", async version => {
  await mountComposer({ mainModelFailure: { provider: "unknown", model: "deepseek-v4.1-flash", status: 200,
    ...(version === "current" ? { category: "RESPONSE_FORMAT", runtimeCode: "E_MODEL_RESPONSE_PARSE_FAILED", responseIssue: "missing_terminal" }
      : { category: "UNKNOWN", vendorCode: "E_MODEL_RESPONSE_PARSE_FAILED" }),
  } });
  expect(host!.textContent).toContain("模型响应不完整或格式无法解析");
  const trigger = host!.querySelector<HTMLButtonElement>(".cy-model-error-item__action")!;
  await act(async () => trigger.click());
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("自定义接口（未识别厂商）");
  expect(dialog.textContent).toContain("本地诊断码");
  expect(dialog.textContent).toContain("E_MODEL_RESPONSE_PARSE_FAILED");
  expect(dialog.textContent).not.toContain("厂商错误码");
  expect(dialog.textContent).not.toContain("未知错误");
  if (version === "current") expect(dialog.textContent).toContain("响应流未正常结束");
});

it.each([0, 5])("shows the actual number of retries (%i) even for HTTP 200", async retryCount => {
  await mountComposer({ mainModelFailure: { provider: "chatgpt", model: "gpt-6.3-astra", status: 200, category: "SERVER_ERROR",
    vendorType: "response.failed", vendorCode: "upstream_error", providerMessage: "Upstream request failed", retryCount } });
  await act(async () => host!.querySelector<HTMLButtonElement>(".cy-model-error-item__action")!.click());
  const dialog = document.body.querySelector('[role="dialog"]')!;
  const label = [...dialog.querySelectorAll("dt")].find(node => node.textContent === "自动重试次数");
  expect(label?.nextElementSibling?.textContent).toBe(String(retryCount));
  expect(dialog.textContent).toContain("Upstream request failed");
});

it("displays provider text literally without remote images or markup", async () => {
  const providerMessage = "<img src='https://example.invalid/test'>\n[link](https://example.invalid)";
  await mountComposer({ mainModelFailure: { provider: "custom", model: "m", status: 403, category: "PERMISSION", providerMessage } });
  await act(async () => host!.querySelector<HTMLButtonElement>(".cy-model-error-item__action")!.click());
  const detail = document.body.querySelector('[role="dialog"] .cy-provider-diagnostic')!;
  expect(detail.textContent).toBe(providerMessage);
  expect(detail.querySelector("img,a")).toBeNull();
});

it("explains output exhaustion without advising an unbounded output increase", async () => {
  await mountComposer({ mainModelFailure: { provider: "unknown", model: "deepseek-v4.1-flash", status: 200,
    category: "OUTPUT_LIMIT", runtimeCode: "E_MODEL_REQUEST_FAILED" } });
  await act(async () => host!.querySelector<HTMLButtonElement>(".cy-model-error-item__action")!.click());
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("模型输出达到上限");
  expect(dialog.textContent).toContain("剩余上下文容量允许时");
  expect(dialog.textContent).toContain("降低、关闭思考");
});

function textarea(): HTMLTextAreaElement {
  const node = host!.querySelector("textarea");
  if (!node) throw new Error("textarea 未渲染");
  return node as HTMLTextAreaElement;
}

/** 模拟真实输入：原生 value setter + input 事件，让受控 state 完整流转。 */
function input(value: string) {
  const node = textarea();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter(modifiers: { shift?: boolean; ctrl?: boolean } = {}): KeyboardEvent {
  const node = textarea();
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    shiftKey: modifiers.shift ?? false,
    ctrlKey: modifiers.ctrl ?? false,
  });
  act(() => {
    node.dispatchEvent(event);
  });
  return event;
}

function pressSpace(): KeyboardEvent {
  const node = textarea();
  const event = new KeyboardEvent("keydown", {
    key: " ",
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    node.dispatchEvent(event);
  });
  return event;
}

/** 输入法组合开始/结束（对应 React onCompositionStart/onCompositionEnd）。 */
function composition(phase: "start" | "end") {
  const node = textarea();
  act(() => {
    node.dispatchEvent(new CompositionEvent(
      phase === "start" ? "compositionstart" : "compositionend",
      { bubbles: true },
    ));
  });
}

function buttonByLabel(label: string): HTMLButtonElement {
  const button = [...host!.querySelectorAll("button")]
    .find((item) => item.getAttribute("aria-label") === label);
  if (!button) throw new Error(`未找到按钮：${label}`);
  return button as HTMLButtonElement;
}

beforeEach(() => {
  // 项目无根 tsconfig，vitest 将 .tsx 按 classic runtime 转换，React 需挂为全局
  vi.stubGlobal("React", React);
  vi.stubGlobal("chat", { getEnabledStickers: vi.fn().mockResolvedValue([]) });
  // rc-textarea autoSize 依赖 ResizeObserver，jsdom 未实现
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
  vi.unstubAllGlobals();
});

describe("ChatComposer 长文本粘贴（真实 Sender）", () => {
  const source = "  const x = '<button>粘贴</button>';\n\tif (x) run(x);\n".repeat(150);

  function startPaste(node: HTMLTextAreaElement) {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    Object.defineProperties(node, { clientHeight: { value: 168 }, scrollHeight: { value: 7200 } });
    act(() => node.focus());
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      types: ["text/plain", "text/html"],
      getData: (type: string) => type === "text/plain" ? source : "<pre>formatted</pre>",
      files: [],
      items: [],
    } });
    act(() => { node.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    return () => act(() => { frames.splice(0).forEach((callback) => callback(0)); });
  }

  it("保留浏览器的文本插入，排版后显示末行并按原文提交", async () => {
    await mountComposer();
    const node = textarea();
    const paint = startPaste(node);
    input(source);
    paint();
    expect(node.scrollTop).toBeGreaterThanOrEqual(node.scrollHeight - node.clientHeight);
    expect(node.selectionStart).toBe(source.length);
    expect(handlers.onSubmit).not.toHaveBeenCalled();
    pressEnter();
    expect(handlers.onSubmit).toHaveBeenCalledWith(source);
  });

  it("在中间粘贴时按实际光标位置滚动，保留后文和选区位置", async () => {
    await mountComposer();
    input("前文后文");
    const node = textarea();
    const disconnect = vi.fn();
    const measure = vi.fn(() => ({
      getBoundingClientRect: () => ({ top: 3100, bottom: 3120, height: 20 }), disconnect,
    }));
    Object.defineProperty(node, "createValueRange", { value: measure });
    vi.spyOn(node, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 420, 168));
    node.setSelectionRange(2, 2);
    const paint = startPaste(node);
    input("前文" + source + "后文");
    const caret = 2 + source.length;
    node.setSelectionRange(caret, caret);
    paint();
    expect(measure).toHaveBeenCalledWith(caret, caret);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(3100 - node.scrollTop).toBeGreaterThanOrEqual(100);
    expect(3120 - node.scrollTop).toBeLessThanOrEqual(268);
    expect([node.selectionStart, node.selectionEnd]).toEqual([caret, caret]);
    expect(node.value).toBe("前文" + source + "后文");
  });

  it.each(["blur", "select", "cancel"])("焦点或选区改变、未插入时不抢滚动位置 (%s)", async (action) => {
    await mountComposer();
    const node = textarea();
    const paint = startPaste(node);
    if (action !== "cancel") input(source);
    if (action === "blur") act(() => node.blur());
    if (action === "select") node.select();
    node.scrollTop = 72;
    paint();
    expect(node.scrollTop).toBe(72);
  });
});

describe("ChatComposer 忙闲路由（真实 Sender）", () => {
  it("空闲 Enter 提交消息", async () => {
    await mountComposer({ modelBusy: false });
    input("你好");
    pressEnter();
    expect(handlers.onSubmit).toHaveBeenCalledWith("你好");
    expect(handlers.onQueueMessage).not.toHaveBeenCalled();
  });

  it("在等待、运行和完成间复用发送键，忙时只允许停止、插话或排队", async () => {
    const update = await mountComposer({ mode: "work", workspaceName: "demo" });
    const findSend = () => host!.querySelector<HTMLButtonElement>("button:has(.anticon-arrow-up)")!;
    const send = findSend();
    input("下一条消息");
    for (const modelBusy of [false, true]) {
      await update({ modelBusy, waitingToSend: !modelBusy });
      expect(findSend()).toBe(send);
      expect(send.disabled).toBe(true);
      expect(send.style.display).toBe("none");
      expect(buttonByLabel(t("composer.stopRun")).disabled).toBe(false);
      act(() => send.click());
      expect(handlers.onSubmit).not.toHaveBeenCalled();
    }
    await update({ modelBusy: false, waitingToSend: false });
    expect(findSend()).toBe(send);
    expect(send.disabled).toBe(false);
    expect(send.style.display).toBe("");
    expect(host!.querySelector(".cy-composer__running-actions")).toBeNull();
    act(() => send.click());
    expect(handlers.onSubmit).toHaveBeenCalledExactlyOnceWith("下一条消息");
  });

  it("空闲点击发送按钮提交消息", async () => {
    await mountComposer({ modelBusy: false });
    input("直接发送");
    // 空闲态保留内建发送键，无自定义 aria-label，按发送图标定位
    const sendButton = [...host!.querySelectorAll("button")]
      .find((item) => item.querySelector(".anticon-arrow-up"));
    expect(sendButton).toBeTruthy();
    act(() => {
      sendButton!.click();
    });
    expect(handlers.onSubmit).toHaveBeenCalledWith("直接发送");
  });

  it.each([true, false])("运行或等待依赖时 Enter 入队（modelBusy=%s）", async (modelBusy) => {
    await mountComposer({ modelBusy, waitingToSend: !modelBusy });
    input("排队消息");
    pressEnter();
    expect(handlers.onQueueMessage).toHaveBeenCalledWith("排队消息");
    expect(handlers.onSubmit).not.toHaveBeenCalled();
    expect(handlers.onCancel).not.toHaveBeenCalled();
  });

  it("运行中不再显示单独的入队按钮", async () => {
    await mountComposer({ modelBusy: true });
    input("按钮排队");
    const queueButton = [...host!.querySelectorAll("button")]
      .find((item) => item.getAttribute("aria-label") === t("composer.queueSend"));
    expect(queueButton).toBeUndefined();
    expect(buttonByLabel(t("composer.stopRun"))).toBeTruthy();
    expect(handlers.onQueueMessage).not.toHaveBeenCalled();
    expect(handlers.onSubmit).not.toHaveBeenCalled();
  });

  it("运行中停止按钮始终可点且触发 onCancel", async () => {
    await mountComposer({ modelBusy: true });
    const stopButton = buttonByLabel(t("composer.stopRun"));
    expect(stopButton.disabled).toBe(false);
    act(() => {
      stopButton.click();
    });
    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
    expect(handlers.onQueueMessage).not.toHaveBeenCalled();
  });

  it("运行中输入区保持可编辑并展示忙态占位文案", async () => {
    await mountComposer({ modelBusy: true });
    const node = textarea();
    expect(node.disabled).toBe(false);
    expect(node.placeholder).toBe(t("composer.placeholderBusy"));
    // 忙态下仍能继续输入（为下一条排队消息做准备）
    input("运行中继续打字");
    expect(node.value).toBe("运行中继续打字");
  });
});

describe("ChatComposer 键盘边界（真实 Sender）", () => {
  it("空格键放行给文本框，不触发外层菜单快捷键", async () => {
    await mountComposer({ modelBusy: false });
    const event = pressSpace();
    expect(event.defaultPrevented).toBe(false);
  });

  it("Shift+Enter 不提交且放行默认换行行为", async () => {
    await mountComposer({ modelBusy: false });
    input("第一行");
    const event = pressEnter({ shift: true });
    expect(handlers.onSubmit).not.toHaveBeenCalled();
    // 未 preventDefault，浏览器 textarea 默认插入换行
    expect(event.defaultPrevented).toBe(false);
    input("第一行\n第二行\n\n第四行");
    pressEnter();
    expect(handlers.onSubmit).toHaveBeenCalledExactlyOnceWith("第一行\n第二行\n\n第四行");
  });

  it("运行中 Shift+Enter 同样只换行、不入队", async () => {
    await mountComposer({ modelBusy: true });
    input("排队草稿");
    const event = pressEnter({ shift: true });
    expect(handlers.onQueueMessage).not.toHaveBeenCalled();
    expect(handlers.onCancel).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("输入法组合期间 Enter 不提交，组合结束后恢复", async () => {
    await mountComposer({ modelBusy: true });
    input("nihao");
    composition("start");
    pressEnter();
    expect(handlers.onQueueMessage).not.toHaveBeenCalled();
    composition("end");
    pressEnter();
    expect(handlers.onQueueMessage).toHaveBeenCalledWith("nihao");
  });

  it.each(["work", "code", "learn"])("%s 运行时按回车引导，修饰键排队，输入法不误发送", async mode => {
    await mountComposer({ mode, modelBusy: true });
    input("先只做分析");
    composition("start");
    pressEnter();
    composition("end");
    pressEnter({ shift: true });
    expect(handlers.onSteerMessage).not.toHaveBeenCalled();
    pressEnter();
    expect(handlers.onSteerMessage).toHaveBeenCalledExactlyOnceWith("先只做分析");
    expect(handlers.onQueueMessage).not.toHaveBeenCalled();
    pressEnter({ ctrl: true });
    expect(handlers.onQueueMessage).toHaveBeenCalledExactlyOnceWith("先只做分析");
    act(() => buttonByLabel(t("composer.queueSend")).click());
    expect(handlers.onQueueMessage).toHaveBeenCalledTimes(2);
    expect(handlers.onCancel).not.toHaveBeenCalled();
    expect(handlers.onSubmit).not.toHaveBeenCalled();
  });

  it("附件沿用完整队列，禁止仅插入文字", async () => {
    await mountComposer({ mode: "work", modelBusy: true, attachments: [{ kind: "image", name: "a.jpg", filePath: "/a.jpg" }],
      pendingQueue: [{ id: "q", content: "图", attachmentCount: 1 }] });
    input("看这张");
    pressEnter();
    expect(handlers.onQueueMessage).toHaveBeenCalledWith("看这张");
    expect(handlers.onSteerMessage).not.toHaveBeenCalled();
    expect(buttonByLabel(t("composer.queueAdjust")).disabled).toBe(true);
  });

  it("Ctrl+Enter 不提交", async () => {
    await mountComposer({ modelBusy: false });
    input("带修饰键");
    pressEnter({ ctrl: true });
    expect(handlers.onSubmit).not.toHaveBeenCalled();
  });

  it("空内容 Enter 不提交", async () => {
    await mountComposer({ modelBusy: false });
    pressEnter();
    expect(handlers.onSubmit).not.toHaveBeenCalled();
  });
});

describe("ChatComposer 队列与附件展示", () => {
  it("待发队列在输入框上方展示并可单独移除", async () => {
    await mountComposer({
      modelBusy: true,
      pendingQueue: [{ id: "q1", content: "第一条排队消息" }, { id: "q2", content: "第二条排队消息" }],
    });
    const dock = host!.querySelector(".cy-queue-dock")!;
    const shell = host!.querySelector(".cy-composer-shell")!;
    expect(dock.compareDocumentPosition(shell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => {
      (dock.querySelector(".cy-queue-dock__header") as HTMLButtonElement).click();
    });
    const items = [...host!.querySelectorAll(".cy-queue-dock__row")];
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("第一条排队消息");
    act(() => {
      buttonByLabel(t("composer.removeQueuedMessage")).click();
    });
    expect(handlers.onRemoveQueuedMessage).toHaveBeenCalledWith("q1");
  });

  it("待发条目支持修改和调整", async () => {
    await mountComposer({
      modelBusy: true,
      mode: "work",
      pendingQueue: [{ id: "q1", content: "原消息" }],
    });

    act(() => {
      buttonByLabel(t("composer.queueEdit")).click();
    });
    const editor = host!.querySelector(".cy-queue-dock__editor") as HTMLInputElement;
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      inputSetter.call(editor, "修改后的消息");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      buttonByLabel(t("composer.queueSave")).click();
    });
    expect(handlers.onEditQueuedMessage).toHaveBeenCalledWith("q1", "修改后的消息");

    await act(async () => {
      buttonByLabel(t("composer.queueAdjust")).click();
    });
    expect(handlers.onAdjustQueuedMessage).toHaveBeenCalledWith("q1");
  });

  it("运行中附件条目仍展示、上传入口仍可点", async () => {
    await mountComposer({
      modelBusy: true,
      attachments: [{ name: "report.txt", kind: "document" }],
    });
    expect(host!.querySelector(".cy-composer__attachment")?.textContent).toContain("report.txt");
    const uploadButton = buttonByLabel(t("composer.uploadFile"));
    expect(uploadButton.disabled).toBe(false);
  });
});

describe("ChatComposer 旧会话引用", () => {
  it("用共享会话列表搜索，选择及移除时保留原消息草稿", async () => {
    const meta = { identityId: null, mode: "chat", updatedAt: 100, createdAt: 50, messageCount: 2 };
    const list = vi.fn().mockResolvedValue([
      { ...meta, id: "current", title: "当前会话" },
      { ...meta, id: "previous", title: "旧的旅行计划" },
      { ...meta, id: "another", title: "读过的书", updatedAt: 200 },
      { ...meta, id: "proactive", title: "主动会话", purpose: "proactive-chat" },
      { ...meta, id: "work", title: "开发项目", mode: "work" },
      { ...meta, id: "empty", title: "空白会话", messageCount: 0 },
    ]);
    vi.stubGlobal("chatStore", { list });
    await mountComposer({ conversationId: "current", allowConversationReference: true });
    input("接着刚才的话题");
    expect(list).not.toHaveBeenCalled();
    const opener = host!.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    await act(async () => opener.click());
    expect(list).toHaveBeenCalledWith({ mode: "chat", forReference: true });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain(t("composer.conversationReference.hint"));
    expect([...dialog.querySelectorAll<HTMLButtonElement>(".cy-sidebar-search-dialog__result")]
      .map((item) => item.querySelector("[title]")?.getAttribute("title"))).toEqual(["读过的书", "旧的旅行计划", "空白会话"]);

    const search = dialog.querySelector<HTMLInputElement>(`input[aria-label="${t("composer.conversationReference.search")}"]`)!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(search, "旅行");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const filtered = dialog.querySelectorAll<HTMLButtonElement>(".cy-sidebar-search-dialog__result");
    expect(filtered).toHaveLength(1);
    await act(async () => filtered[0].click());
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(host!.querySelector(".cy-composer__attachment")?.textContent).toContain("旧的旅行计划");
    expect(textarea().value).toBe("接着刚才的话题");
    act(() => buttonByLabel(t("composer.conversationReference.remove", { title: "旧的旅行计划" })).click());
    expect(host!.querySelector(".cy-composer__attachment")).toBeNull();
    expect(textarea().value).toBe("接着刚才的话题");
    expect(handlers.onSubmit).not.toHaveBeenCalled();
  });

  it("在任务模式中隐藏引用，即使上层传入回调", async () => {
    await mountComposer({ mode: "work", allowConversationReference: true });
    expect(host!.textContent).not.toContain(t("composer.conversationReference.label"));
  });

  it("可查看并引用第 30 条以后的重名来源，以实际可读性处理旧统计", async () => {
    const records = Array.from({ length: 32 }, (_, index) => ({
      id: `legacy-${index}`, title: "旧备忘", mode: "chat", createdAt: 1, updatedAt: 100 - index,
      messageCount: index < 30 ? 3 : 0, identityId: null,
    }));
    const list = vi.fn(async () => records);
    const openInReactChatWindow = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const checkConversationReference = vi.fn(async (id: string) => id === "legacy-31");
    vi.stubGlobal("chatStore", { list, openInReactChatWindow, checkConversationReference });
    await mountComposer({ conversationId: "current", allowConversationReference: true });
    input("留着这段草稿");
    const opener = host!.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    await act(async () => opener.click());
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const rows = () => dialog.querySelectorAll<HTMLButtonElement>(".cy-sidebar-search-dialog__result");
    expect(rows()).toHaveLength(30);
    const button = (text: string) => Array.from(dialog.querySelectorAll("button")).find(item => item.textContent === text)!;
    act(() => button(t("composer.conversationReference.more")).click());
    expect(rows()).toHaveLength(32);
    await act(async () => rows()[30].click());
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(t("composer.conversationReference.unavailable"));
    expect(textarea().value).toBe("留着这段草稿");
    const view = rows()[31].parentElement!.querySelector<HTMLButtonElement>(".cy-sidebar-search-dialog__reference-action")!;
    await act(async () => view.click());
    expect(openInReactChatWindow).toHaveBeenLastCalledWith("legacy-31");
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(t("composer.conversationReference.openFailed"));
    await act(async () => rows()[31].click());
    expect(checkConversationReference).toHaveBeenLastCalledWith("legacy-31", "current");
    expect(host!.querySelector(".cy-composer__attachment")?.textContent).toContain("旧备忘");
    expect(textarea().value).toBe("留着这段草稿");
  });
});
