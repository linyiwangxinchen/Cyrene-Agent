import type { KeyboardEvent } from "react";

/** Keep native typing and IME composition, only move through actionable rows. */
export function searchKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement;
  const typing = target.tagName === "INPUT";
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(".cy-sidebar-search-dialog__result:enabled")
  );
  const pos = rows.findIndex((r) => r === target);
  if (!rows.length || (!typing && pos === -1)) return;
  if (typing && event.key === "Enter") {
    event.preventDefault();
    rows[0].click();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const index = event.key === "ArrowUp" ? (typing ? rows.length - 1 : pos - 1) : pos + 1;
    if (index < 0 || index === rows.length) event.currentTarget.querySelector("input")?.focus();
    else rows[index].focus();
  }
}
