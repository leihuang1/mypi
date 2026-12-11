import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { MyPiApiError, type SendMessageRequest, type SessionSummary } from "@mypi/shared";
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
    creatingRef: { current: false },
    currentDir: "/repo/mypi",
    prompt: overrides.prompt ?? "Fix the flaky test",
    sessionName: "",
    selectedModel: { provider: "openai", modelId: "fixture-model" },
    thinkingLevel: "low",
    ponytail: true,
    error: null,
    pendingSession: null,
    unconfirmedCreate: false,
    dirPickerOpen: false,
    dirPickerSession: 0,
    draftDir: "/repo/mypi",
    dirPickerBusy: false,
    mountedRef: { current: true },
    createReqIdRef: { current: 0 },
    sourceEpochRef: { current: 1 },
    pendingCreateRef: { current: null },
    createRequestIdRef: { current: null },
    unconfirmedCreateRef: { current: false },
    dirPickerSessionRef: { current: 0 },
    dirPickerOpenRef: { current: false },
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
    setCurrentDir: (v: string) => { state.currentDir = v; },
    setError: (v: string | null) => { state.error = v; },
    setPendingSession: (v: SessionSummary | null) => { state.pendingSession = v; },
    setUnconfirmedCreate: (v: boolean) => { state.unconfirmedCreate = v; },
    setDirPickerOpen: (v: boolean) => { state.dirPickerOpen = v; },
    setDirPickerSession: (v: number) => { state.dirPickerSession = v; },
    setDraftDir: (v: string) => { state.draftDir = v; },
    setDirPickerBusy: (v: boolean) => { state.dirPickerBusy = v; },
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
    [
      "isCreationLocked",
      "openDirPicker",
      "closeDirPicker",
      "handleDirBrowseState",
      "confirmDirPicker",
      "handleClose",
      "handleCreate",
      "handleOpenPendingSession",
    ],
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

  it("isolates directory modal browsing from form state, blocks confirm while loading, and drops stale post-close callbacks", async () => {
    const form = makeForm();
    assert.equal(form.state.currentDir, "/repo/mypi");

    // 1. Open modal (session 1), browse to B, then cancel -> currentDir must stay /repo/mypi.
    form.state.openDirPicker();
    const session1 = form.state.dirPickerSession;
    assert.equal(form.state.dirPickerOpen, true);
    assert.equal(form.state.dirPickerBusy, true);
    form.state.confirmDirPicker();
    assert.equal(form.state.currentDir, "/repo/mypi", "cannot confirm while initial directory is loading");

    form.state.handleDirBrowseState(session1, { path: "/repo/B", busy: false });
    assert.equal(form.state.draftDir, "/repo/B");
    assert.equal(form.state.currentDir, "/repo/mypi", "browsing alone must not mutate form currentDir");

    form.state.closeDirPicker();
    assert.equal(form.state.dirPickerOpen, false);
    assert.equal(form.state.currentDir, "/repo/mypi", "cancelling modal must discard candidate directory");

    // 2. Reopen modal (session 2), load B, start loading C (busy=true) -> confirm must be blocked while loading.
    form.state.openDirPicker();
    const session2 = form.state.dirPickerSession;
    assert.notEqual(session2, session1);
    form.state.handleDirBrowseState(session2, { path: "/repo/B", busy: false });
    form.state.handleDirBrowseState(session2, { path: "/repo/B", busy: true });
    form.state.confirmDirPicker();
    assert.equal(form.state.dirPickerOpen, true, "confirm must be blocked while navigating to another folder");
    assert.equal(form.state.currentDir, "/repo/mypi");

    // 3. A stale callback from closed session 1 (e.g. finished git clone) arrives during session 2 -> ignored.
    form.state.handleDirBrowseState(session1, { path: "/repo/A/cloned", busy: false });
    assert.equal(form.state.draftDir, "/repo/B", "stale closed modal callback must not overwrite candidate");
    assert.equal(form.state.dirPickerBusy, true);

    // 4. Session 2 finishes loading /repo/B -> confirm commits /repo/B and closes modal.
    form.state.handleDirBrowseState(session2, { path: "/repo/B", busy: false });
    form.state.confirmDirPicker();
    assert.equal(form.state.dirPickerOpen, false);
    assert.equal(form.state.currentDir, "/repo/B");
  });

  it("ignores gitClone and createDirectory completions after FileBrowserPanel unmounts", async () => {
    const cloneDeferred = deferred<{ path: string }>();
    const mkdirDeferred = deferred<{ path: string }>();
    const listCalls: Array<string | undefined> = [];
    const selectedDirs: string[] = [];
    const browseStates: Array<{ path: string | null; busy: boolean }> = [];

    const panel = loadScreenHandlers(
      new URL("../src/components/FileBrowserPanel.tsx", import.meta.url),
      ["emitBrowseState", "loadDir", "handleCreateDir", "handleGitClone"],
      {
        client: {
          listDirs: async (p?: string) => {
            listCalls.push(p);
            return { path: p || "/repo/A", parent: "/repo", dirs: [], files: [], bookmarks: [] };
          },
          gitClone: () => cloneDeferred.promise,
          createDirectory: () => mkdirDeferred.promise,
        },
        currentPath: "/repo/A",
        includeHidden: false,
        newDirName: "fresh-dir",
        newDirGitInit: true,
        cloneRepoUrl: "https://example.com/repo.git",
        cloneFolderName: "",
        mountedRef: { current: true },
        dirReqIdRef: { current: 0 },
        loadingRef: { current: false },
        actionBusyRef: { current: false },
        loadedPathRef: { current: "/repo/A" },
        onBrowseStateChangeRef: { current: (s: { path: string | null; busy: boolean }) => browseStates.push(s) },
        onSelectDirectoryRef: { current: (p: string) => selectedDirs.push(p) },
        setLoading: () => {},
        setError: () => {},
        setListing: () => {},
        setPathInputValue: () => {},
        setActionBusy: () => {},
        setNewDirName: () => {},
        setCloneRepoUrl: () => {},
        setCloneFolderName: () => {},
        setActiveAction: () => {},
      },
    );

    // Start gitClone in /repo/A, then unmount panel before clone resolves.
    const cloneRun = panel.handleGitClone();
    assert.equal(browseStates.at(-1)?.busy, true);
    panel.mountedRef.current = false;
    cloneDeferred.resolve({ path: "/repo/A/cloned" });
    await cloneRun;

    assert.deepEqual(listCalls, [], "unmounted gitClone must not trigger loadDir");
    assert.deepEqual(selectedDirs, [], "unmounted gitClone must not invoke onSelectDirectory");

    // Same for createDirectory after unmount.
    panel.mountedRef.current = true;
    panel.actionBusyRef.current = false;
    const mkdirRun = panel.handleCreateDir();
    panel.mountedRef.current = false;
    mkdirDeferred.resolve({ path: "/repo/A/fresh-dir" });
    await mkdirRun;

    assert.deepEqual(listCalls, [], "unmounted createDirectory must not trigger loadDir");
    assert.deepEqual(selectedDirs, [], "unmounted createDirectory must not invoke onSelectDirectory");
  });

  it("locks directory selection while creating and after an unconfirmed create response", async () => {
    const firstCreate = deferred<SessionSummary>();
    let attempt = 0;
    const form = makeForm({
      prompt: "",
      createSession: async (req) => {
        attempt += 1;
        if (attempt === 1) return firstCreate.promise;
        return {
          id: "s-locked",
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

    // Open picker, then start create -> picker closes and cannot reopen while creating.
    form.state.openDirPicker();
    const run1 = form.state.handleCreate();
    assert.equal(form.state.dirPickerOpen, false);
    assert.equal(form.state.isCreationLocked(), true);
    form.state.openDirPicker();
    assert.equal(form.state.dirPickerOpen, false, "cannot open directory picker while creating");

    // Simulate dropped response on POST /v1/sessions -> stays locked with unconfirmedCreate=true.
    firstCreate.reject(new Error("socket hang up"));
    await run1;
    assert.equal(form.state.unconfirmedCreate, true);
    assert.equal(form.state.isCreationLocked(), true);
    form.state.openDirPicker();
    assert.equal(form.state.dirPickerOpen, false, "cannot switch directory while prior create outcome is unconfirmed");

    // Retry reuses the same requestId and original cwd, then clears unconfirmedCreate on success.
    await form.state.handleCreate();
    assert.equal(form.state.unconfirmedCreate, false);
    assert.equal(form.createRequests[1].requestId, form.createRequests[0].requestId);
    assert.equal(form.createRequests[1].cwd, "/repo/mypi");
  });

  it("unlocks form and clears requestId on definite 4xx createSession rejection so invalid directory can be fixed", async () => {
    let fail400 = true;
    const form = makeForm({
      prompt: "",
      createSession: async (req) => {
        if (fail400) {
          fail400 = false;
          throw new MyPiApiError("Directory does not exist", 400, "invalid");
        }
        return {
          id: "s-fixed-dir",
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
    assert.equal(form.state.unconfirmedCreate, false, "4xx rejection must not lock form as unconfirmed");
    assert.equal(form.state.createRequestIdRef.current, null, "4xx rejection must clear requestId");
    assert.equal(form.state.isCreationLocked(), false);

    // User can pick another directory and retry with a fresh requestId.
    form.state.openDirPicker();
    assert.equal(form.state.dirPickerOpen, true);
    form.state.handleDirBrowseState(form.state.dirPickerSession, { path: "/repo/valid", busy: false });
    form.state.confirmDirPicker();
    assert.equal(form.state.currentDir, "/repo/valid");

    await form.state.handleCreate();
    assert.equal(form.createRequests[1].cwd, "/repo/valid");
    assert.notEqual(form.createRequests[1].requestId, form.createRequests[0].requestId);

    // Also verify prompt input is locked during createRequestLocked (creating || unconfirmedCreate),
    // while still editable after pendingSession is created.
    const source = fs.readFileSync(new URL("../app/new.tsx", import.meta.url), "utf8");
    assert.match(source, /const createRequestLocked = creating \|\| unconfirmedCreate;/);
    assert.match(source, /value=\{prompt\}[\s\S]*editable=\{!createRequestLocked\}/);
  });

  it("keeps original requestId and lock when a retry after an unconfirmed create hits 401/4xx", async () => {
    let attempt = 0;
    const form = makeForm({
      prompt: "",
      createSession: async (req) => {
        attempt += 1;
        if (attempt === 1) throw new Error("socket hang up");
        if (attempt === 2) throw new MyPiApiError("Unauthorized", 401, "unauthorized");
        return {
          id: "s-recovered",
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

    // Attempt 1: network drop -> outcome uncertain, requestId kept & form locked.
    await form.state.handleCreate();
    const firstRequestId = form.createRequests[0].requestId;
    assert.equal(form.state.unconfirmedCreate, true);
    assert.equal(form.state.unconfirmedCreateRef.current, true);
    assert.equal(form.state.createRequestIdRef.current, firstRequestId);

    // Attempt 2: retry hits temporary 401 -> must NOT discard firstRequestId or unlock form!
    await form.state.handleCreate();
    assert.equal(form.createRequests[1].requestId, firstRequestId);
    assert.equal(form.state.unconfirmedCreate, true);
    assert.equal(form.state.unconfirmedCreateRef.current, true);
    assert.equal(form.state.createRequestIdRef.current, firstRequestId);
    assert.equal(form.state.isCreationLocked(), true);

    // Attempt 3: auth recovers -> still reuses firstRequestId so server returns original session.
    await form.state.handleCreate();
    assert.equal(form.createRequests[2].requestId, firstRequestId);
    assert.equal(form.state.unconfirmedCreate, false);
    assert.equal(form.state.unconfirmedCreateRef.current, false);
    assert.equal(form.createdSessions[0].session.id, "s-recovered");
  });
});
