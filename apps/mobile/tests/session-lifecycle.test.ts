import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SendMessageRequest, SessionSummary } from "@mypi/shared";
import { loadScreenHandlers } from "./screen-handlers.js";

const sessionA: SessionSummary = {
  id: "a", name: "A", cwd: "/repo/a",
  model: { provider: "openai", modelId: "gpt-5" }, thinkingLevel: "high", ponytail: true,
  createdAt: 1000, updatedAt: 1000, busy: false, entryCount: 0,
};
const sessionB = { ...sessionA, id: "b", name: "B", cwd: "/repo/b" };

function navigation() {
  const replaced: Array<{ pathname: string; params: Record<string, string> }> = [];
  const state: Record<string, any> = {
    activeServerIdRef: { current: "server-1" },
    navEpochRef: { current: 1 },
    sessions: [sessionB],
    replaced,
    actionError: null,
    router: {
      replace: (target: { pathname: string; params: Record<string, string> }) => replaced.push(target),
    },
    setActionError: (err: string | null) => { state.actionError = err; },
    useCallback: (fn: unknown) => fn,
  };
  state.setSessions = (update: (sessions: SessionSummary[]) => SessionSummary[]) => {
    state.sessions = update(state.sessions);
  };
  return loadScreenHandlers(
    new URL("../src/store/app-store.tsx", import.meta.url),
    ["handleSessionCreated", "handleSessionUpdated"],
    state,
  );
}

describe("app-store session lifecycle, server isolation, and retries (#1, #2, #6, #9)", () => {
  it("opens a created session with serverId only while the original creation screen epoch is still active (#1)", () => {
    const normal = navigation();
    normal.handleSessionCreated(sessionA, "server-1", 1);
    assert.equal(normal.sessions[0].id, "a");
    assert.deepEqual(JSON.parse(JSON.stringify(normal.replaced)), [
      { pathname: "/session/[id]", params: { id: "a", serverId: "server-1", tab: "chat" } },
    ]);

    const stale = navigation();
    stale.navEpochRef.current = 3;
    stale.handleSessionCreated(sessionA, "server-1", 1);
    assert.equal(stale.replaced.length, 0);
    assert.equal(stale.sessions[0].id, "a");
  });

  it("ignores late create and update responses from a previously selected server", () => {
    const state = navigation();
    state.activeServerIdRef.current = "server-2";
    state.handleSessionCreated(sessionA, "server-1", 1);
    state.handleSessionUpdated({ ...sessionB, name: "old-server result" }, "server-1");
    assert.equal(state.replaced.length, 0);
    assert.equal(state.sessions.length, 1);
    assert.equal(state.sessions[0].id, "b");
    assert.equal(state.sessions[0].name, "B");
  });

  it("updates or inserts sessions cleanly for the active server without duplicating entries", () => {
    const state = navigation();
    state.sessions = [sessionA, sessionB];
    state.handleSessionUpdated({ ...sessionA, name: "Renamed A" }, "server-1");
    assert.equal(state.sessions.length, 2);
    assert.equal(state.sessions[0].name, "Renamed A");
    assert.equal(state.sessions[1].name, "B");

    state.handleSessionUpdated({ ...sessionA, id: "c", name: "New C" }, "server-1");
    assert.equal(state.sessions.length, 3);
    assert.equal(state.sessions[0].id, "c");
  });

  it("rolls back on inline answer failure, keeps actionError, and reuses the same requestId on retry (#2, #6)", async () => {
    const asked: SessionSummary = {
      ...sessionA,
      status: "needs_you",
      question: { id: 7, text: "Deploy?", choices: ["Yes", "No"] },
      updatedAt: 2000,
    };
    const sent: SendMessageRequest[] = [];
    let failFirst = true;
    let refreshCalled = 0;
    const state: Record<string, any> = {
      activeServerIdRef: { current: "server-1" },
      inlineAnswerReqIdsRef: { current: new Map<string, string>() },
      sessions: [asked],
      actionError: null,
      client: {
        sendMessage: async (_id: string, req: SendMessageRequest) => {
          sent.push(req);
          if (failFirst) {
            failFirst = false;
            throw new Error("503 Service Unavailable");
          }
        },
        getSession: async () => ({ ...asked, status: "running", question: undefined, updatedAt: 3000 }),
      },
      refreshHub: async () => { refreshCalled++; },
      setActionError: (v: string | null) => { state.actionError = v; },
      setSessions: (update: (sessions: SessionSummary[]) => SessionSummary[]) => {
        state.sessions = update(state.sessions);
      },
      useCallback: (fn: unknown) => fn,
    };
    const handlers = loadScreenHandlers(
      new URL("../src/store/app-store.tsx", import.meta.url),
      ["handleSessionUpdated", "answerQuestionInline"],
      state,
    );

    await assert.rejects(handlers.answerQuestionInline(asked, "Yes"), /503/);
    assert.equal(refreshCalled, 0, "must not call refreshHub and wipe actionError");
    assert.match(String(handlers.actionError), /503 Service Unavailable/);
    assert.equal(handlers.sessions[0].status, "needs_you", "card rolled back from Running");
    assert.equal(handlers.sessions[0].question?.text, "Deploy?");

    // Retrying the same answer for the same question MUST reuse the exact same requestId (#2).
    await handlers.answerQuestionInline(asked, "Yes");
    assert.equal(sent.length, 2);
    assert.equal(sent[1].requestId, sent[0].requestId, "retry reuses original requestId for daemon dedup");
    assert.equal(handlers.inlineAnswerReqIdsRef.current.size, 0, "cleared after confirmed success");
  });

  it("surfaces a visible actionError when deleting a session fails (#9)", async () => {
    const state: Record<string, any> = {
      activeServerId: "server-1",
      activeServerIdRef: { current: "server-1" },
      sessions: [sessionA],
      actionError: null,
      client: {
        deleteSession: async () => { throw new Error("Ship is running"); },
      },
      removeSessionView: () => {},
      setActionError: (v: string | null) => { state.actionError = v; },
      setSessions: (update: (sessions: SessionSummary[]) => SessionSummary[]) => {
        state.sessions = update(state.sessions);
      },
      useCallback: (fn: unknown) => fn,
    };
    const handlers = loadScreenHandlers(
      new URL("../src/store/app-store.tsx", import.meta.url),
      ["deleteSession"],
      state,
    );

    await assert.rejects(handlers.deleteSession(sessionA), /Ship is running/);
    assert.match(String(handlers.actionError), /删除会话失败.*Ship is running/);
    assert.equal(handlers.sessions.length, 1);
  });
});
