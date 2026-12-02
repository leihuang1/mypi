import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import type { SendMessageRequest, SessionSummary } from "@mypi/shared";
import { loadScreenHandlers } from "./screen-handlers.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeForm(overrides: {
  createSession?: (req: Record<string, unknown>) => Promise<SessionSummary>;
  sendMessage?: (id: string, req: SendMessageRequest) => Promise<void>;
  prompt?: string;
  serverId?: string;
  canGoBack?: boolean;
} = {}) {
  const createdSessions: Array<{ session: SessionSummary; serverId: string; epoch?: number }> = [];
  const updatedSessions: Array<{ session: SessionSummary; serverId: string }> = [];
  const createRequests: Array<Record<string, unknown>> = [];
  const sent: Array<{ id: string; req: SendMessageRequest }> = [];
  const routerCalls: string[] = [];
  let createCalls = 0;

  const state: Record<string, any> = {
    serverId: overrides.serverId ?? "srv-a",
    creating: false,
    currentDir: "/repo/mypi",
    prompt: overrides.prompt ?? "Fix the flaky test",
    sessionName: "",
    selectedModel: { provider: "openai", modelId: "fixture-model" },
    thinkingLevel: "low",
    ponytail: true,
    error: null,
    pendingSession: null,
    mountedRef: { current: true },
    createReqIdRef: { current: 0 },
    sourceEpochRef: { current: 1 },
    pendingCreateRef: { current: null },
    createRequestIdRef: { current: null },
    client: {
      createSession: async (req: Record<string, unknown>) => {
        createCalls += 1;
        createRequests.push(req);
        if (overrides.createSession) return overrides.createSession(req);
        return {
          id: `s-${createCalls}`,
          name: String(req.name || "Task"),
          cwd: String(req.cwd),
          model: req.model as SessionSummary["model"],
          thinkingLevel: req.thinkingLevel as SessionSummary["thinkingLevel"],
          ponytail: Boolean(req.ponytail),
          createdAt: 1000,
          updatedAt: 1000,
          busy: false,
          entryCount: 0,
        };
      },
      sendMessage: async (id: string, req: SendMessageRequest) => {
        sent.push({ id, req });
        if (overrides.sendMessage) return overrides.sendMessage(id, req);
      },
    },
    setCreating: (v: boolean) => { state.creating = v; },
    setError: (v: string | null) => { state.error = v; },
    setPendingSession: (v: SessionSummary | null) => { state.pendingSession = v; },
    onSessionCreated: (session: SessionSummary, serverId: string, epoch?: number) => {
      createdSessions.push({ session, serverId, epoch });
    },
    onSessionUpdated: (session: SessionSummary, serverId: string) => {
      updatedSessions.push({ session, serverId });
    },
    bumpNavEpoch: () => 2,
    router: {
      canGoBack: () => overrides.canGoBack ?? true,
      back: () => { routerCalls.push("back"); },
      replace: (path: string) => { routerCalls.push(`replace:${path}`); },
    },
  };

  const handlers = loadScreenHandlers(
    new URL("../app/new.tsx", import.meta.url),
    ["handleClose", "handleCreate", "handleOpenPendingSession"],
    state,
  );

  return {
    state: handlers,
    get createCalls() { return createCalls; },
    createRequests,
    sent,
    createdSessions,
    updatedSessions,
    routerCalls,
  };
}

describe("NewSession creation safety (#1, #3, #6, #8)", () => {
  it("reuses the same createSession requestId when retrying after a dropped create response (#3)", async () => {
    let failCreate = true;
    const form = makeForm({
      prompt: "",
      createSession: async (req) => {
        if (failCreate) {
          failCreate = false;
          throw new Error("connection reset");
        }
        return {
          id: "s-idempotent",
          name: String(req.name || "Task"),
          cwd: String(req.cwd),
          model: req.model as SessionSummary["model"],
          thinkingLevel: req.thinkingLevel as SessionSummary["thinkingLevel"],
          ponytail: Boolean(req.ponytail),
          createdAt: 1000,
          updatedAt: 1000,
          busy: false,
          entryCount: 0,
        };
      },
    });

    await form.state.handleCreate();
    assert.equal(form.createCalls, 1);
    assert.ok(typeof form.createRequests[0].requestId === "string" && form.createRequests[0].requestId.length > 0);
    assert.match(String(form.state.error), /connection reset/);

    await form.state.handleCreate();
    assert.equal(form.createCalls, 2);
    assert.equal(
      form.createRequests[1].requestId,
      form.createRequests[0].requestId,
      "retry must send the exact same requestId so daemon returns the existing session",
    );
    assert.equal(form.createdSessions[0].session.id, "s-idempotent");
    assert.equal(form.state.createRequestIdRef.current, null, "cleared after create succeeds");
  });

  it("reuses the created session and requestId on retry without creating a duplicate session (#1)", async () => {
    let failFirst = true;
    const form = makeForm({
      sendMessage: async () => {
        if (failFirst) {
          failFirst = false;
          throw new Error("network timeout");
        }
      },
    });

    await form.state.handleCreate();
    assert.equal(form.createCalls, 1);
    assert.equal(form.sent.length, 1);
    assert.equal(form.updatedSessions.length, 1);
    assert.equal(form.createdSessions.length, 0, "not navigated yet after send failure");
    assert.match(String(form.state.error), /network timeout/);
    assert.equal(form.state.pendingSession.id, "s-1");

    const firstRequestId = form.sent[0].req.requestId;

    await form.state.handleCreate();
    assert.equal(form.createCalls, 1, "must not create a second session on retry");
    assert.equal(form.sent.length, 2);
    assert.equal(form.sent[1].id, "s-1");
    assert.equal(form.sent[1].req.requestId, firstRequestId);
    assert.equal(form.createdSessions.length, 1);
    assert.equal(form.createdSessions[0].serverId, "srv-a");
    assert.equal(form.state.pendingSession, null);
  });

  it("never sends the first message if the user cancels before createSession resolves (#1)", async () => {
    const creating = deferred<SessionSummary>();
    const form = makeForm({
      createSession: () => creating.promise,
    });

    const run = form.state.handleCreate();
    form.state.handleClose();
    creating.resolve({
      id: "s-cancelled",
      name: "Cancelled",
      cwd: "/repo/mypi",
      model: { provider: "openai", modelId: "fixture-model" },
      thinkingLevel: "low",
      ponytail: true,
      createdAt: 1000,
      updatedAt: 1000,
      busy: false,
      entryCount: 0,
    });
    await run;

    assert.equal(form.createCalls, 1);
    assert.equal(form.sent.length, 0, "must not dispatch sendMessage after cancel");
    assert.equal(form.createdSessions.length, 0, "must not navigate after cancel");
    assert.equal(form.updatedSessions.length, 1, "still records the created session on the server");
  });

  it("replaces to / when cancelling /new with no back stack (#6)", () => {
    const direct = makeForm({ canGoBack: false });
    direct.state.handleClose();
    assert.deepEqual(direct.routerCalls, ["replace:/"]);

    const stacked = makeForm({ canGoBack: true });
    stacked.state.handleClose();
    assert.deepEqual(stacked.routerCalls, ["back"]);
  });

  it("waits for device readiness before mounting NewSessionForm so server defaults are used (#8)", () => {
    const source = fs.readFileSync(new URL("../app/new.tsx", import.meta.url), "utf8");
    assert.match(source, /key=\{`\$\{activeServerId\}:\$\{device\.uid\}`\}/);
    assert.match(source, /useState<ModelRef>\(device\.defaultModel\)/);
    assert.equal(source.includes('modelId: "gpt-5"'), false, "must not hardcode gpt-5 fallback");
  });
});
