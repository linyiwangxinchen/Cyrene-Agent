import { it, expect, vi } from "vitest";
import { browserQuery, helpQuery, searchTerm } from "./search-input";
import type { Input } from "./agent";
vi.mock("electron", () => ({}));
it("默认浏览器只接收原指令中唯一明确的公开查询", () => {
  expect(browserQuery("打开浏览器，搜索“画纸 尺寸”，核对可见标题。")).toBe("画纸 尺寸");
  expect(browserQuery('Use the browser to search for "water lilies"')).toBe("water lilies");
  expect(browserQuery("打开浏览器搜索纸张 型号，看看有哪几种")).toBe("纸张 型号");
  expect(browserQuery("用浏览器搜索彩铅然后打开日历")).toBeUndefined();
  expect(helpQuery("用绘图软件绘制水彩效果", "水彩效果")).toBe("水彩效果");
});
it.each([
  ["从屏幕上查资料", "查资料"],
  ["打开日历", "内部日志"],
  ["打开日历，不要联网", "日历"],
  ["打开日历，保密", "日历"],
  ["用 Studio 打开 C:\\work\\file", "Studio"],
  ["仅后台打开画图", "画图"],
  ["打开日历，账号 a123456", "日历"],
])("自主检索拒绝屏幕内容和受限任务 %s", (task, topic) => {
  expect(helpQuery(task, topic)).toBeUndefined();
});
it.each([
  "在收藏夹里搜索“日历”",
  "浏览器不要联网，搜索“日历”",
  "用浏览器搜索“a.example”",
  "打开浏览器，搜索“天气&密钥”",
  "浏览器搜索“本地备份”",
  "浏览器搜索“私人 123456”",
  "取消浏览器搜索“密码”",
  "在浏览器里搜索“花”，再搜索“植物”",
  "用浏览器搜索“甲乙”，账户密码不要泄露",
  "用火狐浏览器搜索“甲乙”",
  "打开浏览器，然后在文件夹里搜索“甲乙”",
  "在浏览器网页内查找“甲乙”",
  "浏览器取消搜索“甲乙”",
])("不代填不明确、受限或敏感的查询 %s", (task) => {
  expect(browserQuery(task)).toBeUndefined();
});
const type = (text: string): Input => ({
  line: "type " + JSON.stringify(text),
  label: "查找",
  risk: "none",
  sky: { action: "type", text, effect: "none" },
});
it("只接受用户明确要求搜索的单行原词", () => {
  const step = type("纸张 尺寸");
  expect(searchTerm("搜索纸张 尺寸", step, "viewer.exe")).toBe("纸张 尺寸");
  expect(searchTerm("整理纸张 尺寸", step, "viewer.exe")).toBeUndefined();
  expect(searchTerm("请不要搜索纸张 尺寸", step, "viewer.exe")).toBeUndefined();
  expect(searchTerm("搜索纸张", step, "viewer.exe")).toBeUndefined();
  expect(searchTerm("搜索纸张 尺寸", step, "cmd.exe")).toBeUndefined();
  expect(searchTerm("搜索纸张 尺寸", { ...step, risk: "send" }, "viewer.exe")).toBeUndefined();
});
it.each([
  "a.test",
  "file://local",
  "验证码",
  "a@example.com",
  "密钥",
  "123456789",
  "cmd\nnext",
  "a；b",
  "sk-testvalue",
  "token value",
])("不接受敏感或非常规搜索 %s", (text) => {
  expect(searchTerm("搜索" + text, type(text), "viewer.exe")).toBeUndefined();
});
