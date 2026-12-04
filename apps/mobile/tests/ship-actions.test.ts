import assert from "node:assert/strict";
import { it } from "node:test";
import type { ArchiveRequest, SendMessageRequest, ShipPreview, ShipRequest } from "@mypi/shared";
import { sessionViewKey } from "../src/store/session-view-store.js";
import { loadScreenHandlers } from "./screen-handlers.js";
import { memorySessionViews } from "./session-view-fixture.js";

type Button = { text: string; onPress?: () => void };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

function screen(client: Record<string, unknown>, session: Record<string, unknown> = { id: "s1", branch: "mypi/s1", updatedAt: 1 }) {
  const alerts: { title: string; message: string; buttons: Button[] }[] = [];
  const updates: any[] = [];
  const opened: string[] = [];
  const sent: { content: string; whenBusy?: string }[] = [];
  const state: Record<string, any> = {
    ...memorySessionViews(),
    serverId: "server", viewKey: sessionViewKey("server", "s1"), session,
    client: {
      getSession: async () => session,
      sendMessage: async (_id: string, request: SendMessageRequest) => {
        sent.push(request);
        return { requestId: request.requestId, submissionId: sent.length, status: "queued" };
      },
      ...client,
    },
    workspace: { info: { isGitRepo: true, clean: false, files: [] }, loading: false, stale: false, error: null },
    activeTab: "review",
    topSheet: null, controlBusy: false, shipPreview: null, shipPreviewError: null, shipMessage: "", sending: false, failedDraft: null, error: null,
    mountedRef: { current: true }, currentSessionIdRef: { current: "s1" }, isNearBottomRef: { current: false },
    controlBusyRef: { current: false }, previewGenRef: { current: 0 }, sessionRef: { current: session },
    shipMessageEditedRef: { current: false },
    summaryGenRef: { current: 0 }, lastSummaryAtRef: { current: 0 }, answeredRef: { current: new Map() }, withdrawnRef: { current: new Set() },
    onSessionUpdated: (summary: any) => { updates.push(summary); state.session = summary; },
    timers: [] as (() => void)[],
    setTimeout: (fn: () => void) => { state.timers.push(fn); return 0; },
    Alert: { alert: (title: string, message: string, buttons: Button[]) => alerts.push({ title, message, buttons }) },
    Linking: { openURL: async (url: string) => { opened.push(url); } },
    LayoutAnimation: { configureNext: () => {}, Presets: { easeInEaseOut: {} } },
    setBottomTray: () => {},
  };
  for (const name of ["activeTab", "shipPreview", "shipPreviewError", "shipMessage", "controlBusy", "sending", "failedDraft"]) {
    state[`set${name[0].toUpperCase()}${name.slice(1)}`] = (value: unknown) => {
      state[name] = typeof value === "function" ? (value as (prev: unknown) => unknown)(state[name]) : value;
    };
  }
  state.activeTabRef = Object.defineProperty({}, "current", { get: () => state.activeTab, set: (v) => { state.activeTab = v; } });
  state.setTopSheetState = (value: unknown) => { state.topSheet = value; };
  state.topSheetRef = Object.defineProperty({}, "current", { get: () => state.topSheet, set: (v) => { state.topSheet = v; } });
  state.setConnError = (value: unknown) => { state.error = value; };
  const handlers = loadScreenHandlers(
    new URL("../src/components/SessionWorkspace.tsx", import.meta.url),
    ["claimControl", "releaseControl", "setTopSheet", "applySummary", "appliedLocally", "refreshSummary", "openPr",
      "loadShipPreview", "switchTab", "submitMessage", "handleAbortSubmission", "handleShip", "handleArchive", "handleAnswer"],
    state,
  );
  return { state: handlers, alerts, updates, opened, sent };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const preview: ShipPreview = {
  ready: true, branch: "mypi/s1", baseRef: "origin/main", uncommitted: 1, unpushed: 2, suggestedMessage: "Fix login",
};

it("loads ship preview, prefills suggested message, ships edited message, and offers to open the PR (#9)", async () => {
  const shipped: ShipRequest[] = [];
  const pr = { url: "https://github.com/o/r/pull/7", number: 7, state: "open" };
  const { state, alerts, updates, opened } = screen({
    getShipPreview: async () => preview,
    shipSession: async (_id: string, req: ShipRequest) => {
      shipped.push(req);
      return { pr, committed: true, pushed: true, session: { id: "s1", prUrl: pr.url, updatedAt: 2 } };
    },
  });
  await state.loadShipPreview();
  assert.equal(state.shipMessage, "Fix login", "prefilled with the agent's summary");
  state.shipMessageEditedRef.current = true;
  state.shipMessage = "  Fix the login redirect  ";
  await state.handleShip();
  assert.deepEqual(plain(shipped), [{ message: "Fix the login redirect" }]);
  assert.deepEqual(plain(updates), [{ id: "s1", prUrl: pr.url, updatedAt: 2 }]);
  assert.equal(state.shipMessageEditedRef.current, false, "resets edit flag after ship");
  assert.equal(alerts[0].title, "已发布到 PR #7");
  alerts[0].buttons.find((b) => b.text === "打开 PR")!.onPress!();
  assert.deepEqual(opened, [pr.url]);

  // Not ready: nothing is sent.
  state.shipPreview = { ...preview, ready: false, reason: "还没有可以发布的改动" };
  await state.handleShip();
  assert.equal(shipped.length, 1);

  // Diff not yet loaded (workspace.info undefined): refuse to Ship even if preview is ready (#4).
  state.shipPreview = preview;
  state.workspace = { info: undefined, loading: true, stale: false, error: null };
  await state.handleShip();
  assert.equal(shipped.length, 1, "must not ship before workspace diff info is loaded");
});

it("refreshes suggestedMessage across running -> done unless user edited it (#9)", async () => {
  let call = 0;
  const { state } = screen({
    getShipPreview: async () => {
      call++;
      return call === 1
        ? { ...preview, ready: false, reason: "还在运行中", suggestedMessage: "" }
        : { ...preview, ready: true, suggestedMessage: "Done summary" };
    },
  });
  await state.loadShipPreview();
  assert.equal(state.shipPreview.ready, false);
  await state.loadShipPreview();
  assert.equal(state.shipPreview.ready, true);
  assert.equal(state.shipMessage, "Done summary");

  // Once the user edits shipMessage, a later preview refresh preserves their text.
  state.shipMessageEditedRef.current = true;
  state.shipMessage = "Custom PR title";
  await state.loadShipPreview();
  assert.equal(state.shipMessage, "Custom PR title");
});

it("archives at once when there's no work, and asks first when there is", async () => {
  const calls: ArchiveRequest[] = [];
  const { state, alerts } = screen({
    archiveSession: async (_id: string, req: ArchiveRequest) => {
      calls.push(req);
      return req.force
        ? { archived: true, uncommitted: 1, ignored: 1, unpushed: 2, session: { id: "s1", branch: "mypi/s1", archivedAt: 1, updatedAt: 3 } }
        : { archived: false, uncommitted: 1, ignored: 1, unpushed: 2, session: { id: "s1", branch: "mypi/s1", updatedAt: 1 } };
    },
  });
  state.topSheet = "menu";
  await state.handleArchive();
  assert.deepEqual(plain(calls), [{ force: false }]);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].message, /1 个未提交的改动会被丢弃\n1 个被忽略的文件（如 .env）会被删除\n2 个未推送的提交会留在本地分支 mypi\/s1 上（游离 HEAD 上的提交留在已包含它们的分支上，否则在 mypi\/s1-detached，名字被占用时加上提交号）/);
  assert.equal(state.topSheet, "menu", "nothing happened yet");
  alerts[0].buttons.find((b) => b.text === "归档")!.onPress!();
  await tick();
  assert.deepEqual(plain(calls), [{ force: false }, { force: true }]);
  assert.equal(state.topSheet, null);
});

it("answers the agent's question with the chosen text, and the question goes once it's sent", async () => {
  const { state, sent, updates } = screen({}, { id: "s1", updatedAt: 1, status: "needs_you", question: { text: "Tabs?", choices: ["tabs"], id: 5 } });
  await state.handleAnswer("tabs");
  assert.deepEqual(plain(sent.map((r) => [r.content, r.whenBusy])), [["tabs", "steer"]]);
  assert.deepEqual([updates.at(-1).status, updates.at(-1).question], ["running", undefined], "no stale chips at the next run_end");
  state.sending = true;
  await state.handleAnswer("spaces");
  assert.equal(sent.length, 1, "not while a message is being sent");
});

it("retains an unconfirmed answer without updating a screen the user has left", async () => {
  const response = deferred<never>();
  const { state, updates } = screen({ sendMessage: () => response.promise }, { id: "s1", question: { id: 7 } });
  const answering = state.handleAnswer("Yes");
  await tick();
  state.mountedRef.current = false;
  response.reject(new Error("Offline"));
  await answering;
  assert.deepEqual(updates, []);
  assert.equal(state.error, null);
  const failed = state.getSessionView(state.viewKey).failedDraft;
  assert.deepEqual([failed.content, failed.answers, failed.error], ["Yes", 7, "Offline"]);
});

it("keeps one request at a time, the latest preview, and the newest summary", async () => {
  const shipping = deferred<unknown>();
  const previews = [deferred<ShipPreview>(), deferred<ShipPreview>()];
  let ships = 0;
  const { state, alerts, updates } = screen({
    getShipPreview: () => previews.shift()!.promise,
    shipSession: () => { ships++; return shipping.promise; },
  });
  const [first, second] = previews;

  const firstLoad = state.loadShipPreview();
  const secondLoad = state.loadShipPreview();
  second.resolve({ ...preview, suggestedMessage: "Second" });
  await secondLoad;
  state.shipMessageEditedRef.current = true;
  state.shipMessage = "Edited";
  first.resolve({ ...preview, suggestedMessage: "First" });
  await firstLoad;
  assert.deepEqual([state.shipMessage, state.shipPreview.suggestedMessage], ["Edited", "Second"]);

  void state.handleShip();
  void state.handleShip();
  assert.equal(ships, 1);
  shipping.resolve({ pr: { url: "u", number: 1, state: "open" }, committed: false, pushed: true, session: { id: "s1", updatedAt: 5 } });
  await tick();
  assert.equal(state.controlBusyRef.current, false);

  state.applySummary({ id: "s1", updatedAt: 4 });
  assert.equal(updates.at(-1).updatedAt, 5);

  state.Linking.openURL = async () => { throw new Error("no browser"); };
  state.openPr("https://github.com/o/r/pull/1");
  await tick();
  assert.equal(alerts.at(-1)!.title, "无法打开链接");
});

it("surfaces shipPreviewError when loadShipPreview fails", async () => {
  const { state } = screen({ getShipPreview: async () => { throw new Error("会话已归档，只能查看"); } });
  await state.loadShipPreview();
  assert.equal(state.shipPreview, null);
  assert.match(String(state.shipPreviewError), /会话已归档，只能查看/);
  assert.match(String(state.error), /会话已归档，只能查看/);
});

it("ignores an in-flight loadShipPreview after leaving the Review tab (#9)", async () => {
  const pending = deferred<ShipPreview>();
  const { state } = screen({ getShipPreview: () => pending.promise });
  const loading = state.loadShipPreview();
  state.switchTab("chat");
  pending.reject(new Error("timeout"));
  await loading;
  assert.deepEqual([state.activeTab, state.shipPreviewError, state.error], ["chat", null, null]);
});

it("keeps an answered question gone and a newer one shown, in whatever order summaries arrive", async () => {
  const asked = { id: "s1", updatedAt: 1, status: "needs_you", question: { text: "Tabs?", choices: ["tabs"], id: 5 } };

  let ack!: () => void;
  const late = screen({ sendMessage: () => new Promise<void>((resolve) => { ack = resolve; }) }, asked);
  const answering = late.state.handleAnswer("tabs");
  await tick();
  late.state.applySummary({ id: "s1", updatedAt: 2, status: "needs_you", question: { text: "Deploy now?", id: 9 } });
  ack();
  await answering;
  assert.equal(late.updates.at(-1).question?.text, "Deploy now?");

  let lost = true;
  const retry = screen({ sendMessage: async () => { if (lost) { lost = false; throw new Error("network"); } } }, asked);
  await retry.state.handleAnswer("tabs");
  assert.equal(retry.state.failedDraft.answers, 5, "kept with the draft");
  retry.state.applySummary({ id: "s1", updatedAt: 2, status: "needs_you", question: { text: "Deploy now?", id: 9 } });
  await retry.state.submitMessage("retry");
  assert.deepEqual([retry.updates.at(-1).status, retry.updates.at(-1).question?.text], ["needs_you", "Deploy now?"]);

  const withdrawn = screen({
    sendMessage: async () => ({ submissionId: 41, status: "queued" }),
    abortSubmission: async () => ({ submissionId: 41, status: "aborted" }),
    getSession: async () => ({ ...asked, updatedAt: 4 }),
  }, asked);
  await withdrawn.state.handleAnswer("tabs");
  assert.equal(withdrawn.updates.at(-1).question, undefined);
  await withdrawn.state.handleAbortSubmission(41);
  await tick();
  assert.deepEqual([withdrawn.updates.at(-1).status, withdrawn.updates.at(-1).question?.id], ["needs_you", 5]);

  const two = screen({}, asked);
  await two.state.handleAnswer("tabs");
  two.state.applySummary({ id: "s1", updatedAt: 2, status: "needs_you", question: { text: "Deploy now?", id: 9 } });
  await two.state.handleAnswer("yes");
  two.state.applySummary({ id: "s1", updatedAt: 3, status: "done" });
  two.state.applySummary({ id: "s1", updatedAt: 3, status: "done", name: "New title" });
  assert.equal(two.state.applySummary({ ...asked, updatedAt: 3, name: "Old title" }), undefined);
  assert.equal(two.updates.at(-1).name, "New title");
  const kept = two.state.applySummary({ ...asked, updatedAt: 4, name: "Renamed" });
  assert.deepEqual([kept.status, kept.question, kept.name], ["done", undefined, "Renamed"]);

  const renamed = screen({ sendMessage: async () => ({ submissionId: 43, status: "queued" }) }, asked);
  await renamed.state.handleAnswer("tabs");
  renamed.state.applySummary({ ...asked, updatedAt: 2, name: "Saved title" });
  assert.deepEqual([renamed.updates.at(-1).name, renamed.updates.at(-1).status, renamed.updates.at(-1).question],
    ["Saved title", "running", undefined]);

  let respond!: (value: unknown) => void;
  const early = screen({
    sendMessage: () => new Promise((resolve) => { respond = resolve; }),
    abortSubmission: async () => ({ submissionId: 44, status: "aborted" }),
  }, asked);
  const answering44 = early.state.handleAnswer("tabs");
  while (!respond) await tick();
  await early.state.handleAbortSubmission(44);
  respond({ submissionId: 44, status: "queued" });
  await answering44;
  assert.equal(early.state.sessionRef.current.question?.id, 5);

  const retried = screen({ sendMessage: async () => ({ submissionId: 45, status: "unanswered", placed: false }) }, asked);
  await retried.state.handleAnswer("tabs");
  assert.equal(retried.state.sessionRef.current.question?.id, 5);

  const failed = screen({ sendMessage: async () => ({ submissionId: 46, status: "unanswered", placed: true }) }, asked);
  await failed.state.handleAnswer("tabs");
  assert.equal(failed.state.sessionRef.current.question, undefined);

  const read = screen({}, asked);
  await read.state.handleAnswer("tabs");
  read.state.applySummary({ id: "s1", updatedAt: 3, status: "done" });
  assert.equal(read.state.applySummary({ ...asked, updatedAt: 3 })?.question, undefined);

  const { state, updates } = screen({}, asked);
  await state.handleAnswer("tabs");
  assert.equal(updates.at(-1).question, undefined);
  assert.equal(state.applySummary({ ...asked }), undefined, "as late as the answer: nothing newer in it");
  assert.equal(updates.at(-1).status, "running");
  assert.equal(updates.at(-1).question, undefined);

  state.applySummary({ id: "s1", updatedAt: 3, name: "New" });
  assert.equal(state.applySummary({ id: "s1", updatedAt: 2, name: "Old" }), undefined);
  assert.equal(updates.at(-1).name, "New");
});

it("reads the summary again when a read fails, and says so when it keeps failing", async () => {
  let fail = 1;
  const { state, updates } = screen({
    getSession: async () => {
      if (fail-- > 0) throw new Error("503");
      return { id: "s1", updatedAt: 2, status: "needs_you", question: { text: "Port?" } };
    },
  });
  state.refreshSummary();
  await tick();
  assert.equal(state.timers.length, 1, "a retry is scheduled");
  state.timers.shift()!();
  await tick();
  assert.equal(updates.at(-1).question.text, "Port?");

  fail = 99;
  state.refreshSummary();
  for (let i = 0; i < 4; i++) {
    await tick();
    state.timers.shift()!();
  }
  await tick();
  assert.match(String(state.error), /读不到会话的最新状态/);
});
