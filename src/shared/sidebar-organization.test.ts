import { expect, it } from "vitest";
import { sidebarWorkspaceKey } from "./sidebar-organization";

it("groups Windows paths across slash and case differences without merging different POSIX directories", () => {
  expect(sidebarWorkspaceKey("D:\\Projects\\App\\")).toBe(sidebarWorkspaceKey("d:/projects/app/"));
  expect(sidebarWorkspaceKey("\\\\Host\\Share\\App")).toBe(sidebarWorkspaceKey("//host/share/app/"));
  expect(sidebarWorkspaceKey("/projects/App")).not.toBe(sidebarWorkspaceKey("/projects/app"));
  expect(sidebarWorkspaceKey("/projects/app/sub")).not.toBe(sidebarWorkspaceKey("/projects/app"));
  expect(sidebarWorkspaceKey("/")).toBe("/");
});
