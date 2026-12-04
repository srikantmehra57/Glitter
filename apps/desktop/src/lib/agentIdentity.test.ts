import { describe, expect, it } from "vitest";
import { agentIdentity, agentRole, distinctNames, itemIdentity, shortTask } from "./agentIdentity";

describe("agentRole", () => {
  it.each([
    ["Find where the composer handles paste", "scout"],
    ["Audit the composer for focus traps", "reviewer"],
    ["Check test coverage for the store", "tester"],
    ["Fix the crash when a thread is archived", "debugger"],
    ["Implement drag to reorder threads", "builder"],
    ["Refactor the bridge into smaller modules", "refactorer"],
    ["Polish the sidebar layout and spacing", "designer"],
    ["Write release notes for 0.2", "writer"],
    ["Research how other editors render diffs", "researcher"],
    ["Plan the migration to the new API", "planner"],
    ["Look for secrets committed to the repo", "guard"],
    ["Profile the slow transcript render", "tuner"],
    ["Deploy the preview build", "shipper"],
    ["Do the thing", "helper"],
  ])("%s → %s", (task, role) => {
    expect(agentRole(task)).toBe(role);
  });

  it("does not read a role into a longer word", () => {
    expect(agentRole("Tidy the author list")).toBe("refactorer");
    expect(agentRole("Summarize the address book")).toBe("writer");
    expect(agentRole("Import the report")).toBe("helper");
  });
});

describe("shortTask", () => {
  it("drops the leading verb and article", () => {
    expect(shortTask("Audit the composer for focus traps.")).toBe("Composer for focus traps");
    expect(shortTask("please find all callers of openChild")).toBe("Callers of openChild");
  });
  it("keeps a short task whole", () => {
    expect(shortTask("Run tests")).toBe("Run tests");
  });
  it("cuts a long task at a word with an ellipsis", () => {
    const task = shortTask("Review the entire settings dialog including every provider row and the keyboard handling");
    expect(task.endsWith("…")).toBe(true);
    expect(task.length).toBeLessThanOrEqual(48);
    expect(task).not.toMatch(/\s…$/);
  });
});

describe("agentIdentity", () => {
  it("names, tints and describes an agent from its task", () => {
    expect(agentIdentity("Audit the composer for focus traps")).toEqual({ role: "reviewer", name: "Reviewer", task: "Composer for focus traps", tone: "blue" });
  });
  it("prefers a role the host named, but ignores the generic delegate marker", () => {
    expect(agentIdentity("Look over the styles", { hint: "auditor" }).role).toBe("reviewer");
    expect(agentIdentity("Fix the flaky login test", { hint: "delegate" }).role).toBe("tester");
    expect(agentIdentity("Fix the login crash", { hint: "delegate" }).role).toBe("debugger");
  });
  it("is a helper when nothing in the task fits", () => {
    expect(agentIdentity("")).toMatchObject({ role: "helper", name: "Helper", task: "" });
  });
  it("reads an item's objective, falling back to its first line of text", () => {
    expect(itemIdentity({ objective: "Find the router", role: "delegate" }).name).toBe("Scout");
    expect(itemIdentity({ fallbackText: "\nReview the diff\nmore" }).name).toBe("Reviewer");
  });
});

describe("distinctNames", () => {
  it("numbers agents that share a role, in order", () => {
    const team = ["Find the router", "Review the diff", "Search for callers"].map((task) => agentIdentity(task));
    expect(distinctNames(team)).toEqual(["Scout 1", "Reviewer", "Scout 2"]);
  });
});
