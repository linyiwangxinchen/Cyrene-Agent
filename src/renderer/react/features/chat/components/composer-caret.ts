// Chromium 可直接测量文本框内的光标。其他内核对中间插入保留原生滚动。
type ComposerTextarea = HTMLTextAreaElement & {
  createValueRange?: (start: number, end: number) => {
    getBoundingClientRect: () => DOMRect;
    disconnect: () => void;
  };
};

/** 已经可见时返回 0。多行选区不应被自动滚动打断。 */
function caretScrollDelta(input: ComposerTextarea): number | undefined {
  const caret = input.selectionEnd;
  if (input.selectionStart !== caret) return;
  if (input.scrollHeight <= input.clientHeight) return 0;
  if (caret === input.value.length) {
    const gap = input.scrollHeight - input.scrollTop - input.clientHeight;
    // 浏览器滚到最后一行时可能还留下一小段底部内边距。
    return gap <= 8 ? 0 : gap;
  }
  const range = input.createValueRange?.(caret, caret);
  if (!range) return;
  try {
    const rect = range.getBoundingClientRect();
    const box = input.getBoundingClientRect();
    if (!rect.height) return;
    if (rect.top >= box.top && rect.bottom <= box.bottom) return 0;
    return rect.top - box.top - (input.clientHeight - rect.height) / 2;
  } finally {
    range.disconnect();
  }
}

export function revealCaret(input: HTMLTextAreaElement) {
  const delta = caretScrollDelta(input);
  if (delta) input.scrollTop += delta;
}

export function revealPastedCaret(input: HTMLTextAreaElement) {
  const previous = input.value;
  // 保留浏览器的文本插入与撤销语义。等受控值和高度更新后只滚动输入框本身。
  requestAnimationFrame(() => {
    if (input.ownerDocument.activeElement === input && input.value !== previous) revealCaret(input);
  });
}

export function watchComposerWidth(input: HTMLTextAreaElement) {
  let width = input.clientWidth;
  let followCaret = true;
  // 用户主动上翻查看代码时，打开侧栏不应强制跳回末尾。
  const rememberPosition = () => {
    if (input.clientWidth === width) followCaret = caretScrollDelta(input) === 0;
  };
  const observer = new ResizeObserver(() => {
    if (!input.clientWidth || input.clientWidth === width) return;
    width = input.clientWidth;
    if (followCaret) revealCaret(input);
  });
  input.addEventListener("scroll", rememberPosition);
  observer.observe(input);
  return () => {
    observer.disconnect();
    input.removeEventListener("scroll", rememberPosition);
  };
}
