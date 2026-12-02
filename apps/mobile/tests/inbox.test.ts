import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionSummary } from "@mypi/shared";
import {
  effectiveSessionStatus,
  formatRelativeTime,
  groupSessionsForInbox,
  repoDisplayName,
} from "../src/store/inbox.js";

function makeSession(patch: Partial<SessionSummary>): SessionSummary {
  return {
    id: patch.id ?? "s1",
    name: patch.name ?? "Task",
    cwd: patch.cwd ?? "/Users/kaleo/.mypi/worktrees/mypi-s1",
    repoPath: patch.repoPath ?? "/Users/kaleo/code/mypi",
    branch: patch.branch ?? "mypi/s1",
    model: { provider: "openai", modelId: "gpt-6-astra" },
    thinkingLevel: "high",
    ponytail: true,
    createdAt: 1000,
    updatedAt: patch.updatedAt ?? 1000,
    busy: patch.busy ?? false,
    entryCount: patch.entryCount ?? 3,
    ...patch,
  };
}

describe("M3 inbox grouping and formatting", () => {
  it("groups sessions in M3 order: Needs you -> Running -> Ready to ship -> Shipped + Archived", () => {
    const sessions = [
      makeSession({ id: "arch", status: "archived", archivedAt: 5000, updatedAt: 500 }),
      makeSession({ id: "ship", status: "shipped", prUrl: "https://github.com/o/r/pull/1", prState: "open", updatedAt: 400 }),
      makeSession({ id: "done-old", status: "done", updatedAt: 200 }),
      makeSession({ id: "done-new", status: "done", updatedAt: 900 }),
      makeSession({ id: "idle", status: "idle", entryCount: 0, updatedAt: 300 }),
      makeSession({ id: "run", status: "running", busy: true, updatedAt: 700 }),
      makeSession({ id: "ask", status: "needs_you", question: { text: "Lang?", choices: ["EN"] }, updatedAt: 800 }),
    ];

    const grouped = groupSessionsForInbox(sessions);
    assert.deepEqual(grouped.needsYou.map((s) => s.id), ["ask"]);
    assert.deepEqual(grouped.running.map((s) => s.id), ["run"]);
    assert.deepEqual(grouped.ready.map((s) => s.id), ["done-new", "idle", "done-old"]);
    assert.deepEqual(grouped.shipped.map((s) => s.id), ["ship"]);
    assert.deepEqual(grouped.archived.map((s) => s.id), ["arch"]);
  });

  it("derives status sensibly for pre-M2 daemons that omit session.status", () => {
    assert.equal(effectiveSessionStatus(makeSession({ status: undefined, busy: true })), "running");
    assert.equal(effectiveSessionStatus(makeSession({ status: undefined, question: { text: "Q" } })), "needs_you");
    assert.equal(effectiveSessionStatus(makeSession({ status: undefined, prUrl: "https://x/1", prState: "open" })), "shipped");
    assert.equal(effectiveSessionStatus(makeSession({ status: undefined, archivedAt: 123 })), "archived");
    assert.equal(effectiveSessionStatus(makeSession({ status: undefined, entryCount: 2 })), "done");
    assert.equal(effectiveSessionStatus(makeSession({ status: undefined, entryCount: 0 })), "idle");
  });

  it("formats repo names and relative timestamps cleanly", () => {
    assert.equal(repoDisplayName(makeSession({ repoPath: "/Users/kaleo/code/mypi/" })), "mypi");
    assert.equal(repoDisplayName(makeSession({ repoPath: undefined, cwd: "/tmp/scratch" })), "scratch");
    const now = 1_700_000_000_000;
    assert.equal(formatRelativeTime(now - 10_000, now), "now");
    assert.equal(formatRelativeTime(now - 5 * 60_000, now), "5m");
    assert.equal(formatRelativeTime(now - 3 * 3600_000, now), "3h");
    assert.equal(formatRelativeTime(now - 4 * 86400_000, now), "4d");
  });
});
