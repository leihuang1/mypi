import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SendMessageRequest } from "@mypi/shared";
import { type ChatSubmission, sessionViewKey } from "../src/store/session-view-store.js";
import { memorySessionViews } from "./session-view-fixture.js";

const key = sessionViewKey("server", "fixture");
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function chat(store: ReturnType<typeof memorySessionViews>, send: (request: SendMessageRequest) => void | Promise<void>) {
  return (action: ChatSubmission = { draft: store.getSessionView(key).draft, whenBusy: "steer" }) => store.submitSessionDraft("server", "fixture", {
    async sendMessage(_id, request) {
      await send(request);
      return { requestId: request.requestId, submissionId: 1, status: "queued" };
    },
  }, action);
}

describe("composer submission recovery", () => {
  for (const outcome of ["success", "failure"]) {
    it(`ignores an old screen's ${outcome} after a newer prompt fails`, async () => {
      const storage = new Map<string, string>();
      const store = memorySessionViews(storage);
      store.saveSessionView(key, { draft: "Message A" });
      const late = Promise.withResolvers<void>();
      const old = chat(store, () => late.promise)();
      await tick();
      const current = chat(store, ({ content }) => { if (content === "Message B") throw new Error("B failed"); });
      await current("retry");
      store.saveSessionView(key, { draft: "Message B" });
      await current();
      if (outcome === "success") late.resolve(); else late.reject(new Error("A failed"));
      assert.equal(await old, undefined);
      await store.flushSessionViews();
      const reopened = memorySessionViews(storage);
      await reopened.loadSessionViews();
      const failed = reopened.getSessionView(key).failedDraft;
      assert.equal(failed?.content, "Message B");
      assert.equal(failed.error, "B failed");
    });
  }

  it("does not overwrite an in-flight retry of the same request with an older failure", async () => {
    const store = memorySessionViews();
    store.saveSessionView(key, { draft: "Message A" });
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const requests: SendMessageRequest[] = [];
    const submit = chat(store, (request) => {
      requests.push(request);
      return requests.length === 1 ? first.promise : second.promise;
    });
    const old = submit();
    await tick();
    const retry = submit("retry");
    await tick();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1], requests[0]);
    const pendingRetry = store.getSessionView(key).failedDraft;
    first.reject(new Error("Old response lost"));
    assert.equal(await old, undefined);
    assert.equal(store.getSessionView(key).failedDraft, pendingRetry);
    second.resolve();
    assert.equal((await retry)?.sent?.requestId, requests[0].requestId);
    assert.equal(store.getSessionView(key).failedDraft, null);
  });

  it("persists the request ID before HTTP even while more view updates arrive", async () => {
    const storage = new Map<string, string>();
    const gate = Promise.withResolvers<void>();
    const store = memorySessionViews(storage, async (k, value) => { await gate.promise; storage.set(k, value); });
    store.saveSessionView(key, { draft: "Message A" });
    const requests: SendMessageRequest[] = [];
    let atDispatch!: Map<string, string>;
    const pending = chat(store, (request) => { requests.push(request); atDispatch = new Map(storage); })();
    for (let i = 0; i < 20; i++) store.saveSessionView(key, { advanceKey: String(i) });
    store.saveSessionView(key, { draft: "Draft B" });
    await tick();
    assert.equal(requests.length, 0);
    gate.resolve();
    await pending;
    const recovered = memorySessionViews(atDispatch);
    await recovered.loadSessionViews();
    assert.equal(recovered.getSessionView(key).failedDraft?.requestId, requests[0].requestId);
    assert.equal(recovered.getSessionView(key).draft, "");
    assert.equal(store.getSessionView(key).draft, "Draft B");
  });

  it("does not dispatch a submission dismissed while its local write was pending", async () => {
    const gate = Promise.withResolvers<void>();
    const store = memorySessionViews(new Map(), () => gate.promise);
    store.saveSessionView(key, { draft: "Message A" });
    let sends = 0;
    const pending = chat(store, () => { sends++; })();
    store.resolveSessionDraft(key, "dismiss");
    gate.resolve();
    assert.equal(await pending, undefined);
    assert.equal(sends, 0);
    assert.equal(store.getSessionView(key).failedDraft, null);
  });

  it("retains a recoverable prompt and does not send when local persistence fails", async () => {
    let full = true;
    const storage = new Map<string, string>();
    const store = memorySessionViews(storage, async (k, value) => {
      if (full) throw new Error("Storage full");
      storage.set(k, value);
    });
    store.saveSessionView(key, { draft: "Message A" });
    const sent: SendMessageRequest[] = [];
    const submit = chat(store, (request) => { sent.push(request); });
    const failure = (await submit())?.failedDraft;
    assert.equal(sent.length, 0);
    assert.equal(failure?.content, "Message A");
    assert.match(failure.error, /未发送.*Storage full/);
    assert.equal(store.getSessionView(key).failedDraft, failure);
    assert.equal(store.getSessionView(key).draft, "");
    full = false;
    await submit("retry");
    assert.equal(sent[0].requestId, failure.requestId);
    assert.equal(store.getSessionView(key).failedDraft, null);
  });

  it("retries a lost response after restart with the original request, mode and question", async () => {
    const storage = new Map<string, string>();
    const store = memorySessionViews(storage);
    const sent: SendMessageRequest[] = [];
    store.saveSessionView(key, { draft: "  Message A  " });
    await chat(store, (request) => {
      sent.push(request);
      store.saveSessionView(key, { draft: "Draft B" });
      throw new Error("Response lost after acceptance");
    })({ draft: "  Message A  ", whenBusy: "followUp", answers: 7 });
    await store.flushSessionViews();
    const reopened = memorySessionViews(storage);
    await reopened.loadSessionViews();
    assert.match(reopened.getSessionView(key).failedDraft!.error, /Response lost/);
    const result = await chat(reopened, (request) => { sent.push(request); })("retry");
    assert.deepEqual(sent[0], { requestId: result?.sent?.requestId, content: "Message A", whenBusy: "followUp" });
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(result?.answers, 7);
    assert.equal(reopened.getSessionView(key).draft, "Draft B");
    assert.equal(reopened.getSessionView(key).failedDraft, null);
  });

  it("sends the text from the submitting editor without consuming another screen's draft", async () => {
    const store = memorySessionViews();
    store.saveSessionView(key, { draft: "Draft B" });
    let sent: string | undefined;
    await chat(store, ({ content }) => { sent = content; })({ draft: "Message A", whenBusy: "steer" });
    assert.equal(sent, "Message A");
    assert.equal(store.getSessionView(key).draft, "Draft B");
  });

  it("does not replace a failed prompt until Restore makes it editable as a new submission", async () => {
    const store = memorySessionViews();
    const sent: SendMessageRequest[] = [];
    const submit = chat(store, (request) => {
      sent.push(request);
      if (sent.length === 1) throw new Error("Offline");
    });
    store.saveSessionView(key, { draft: "Message A" });
    await submit();
    store.saveSessionView(key, { draft: "Draft B" });
    assert.equal(submit(), undefined);
    assert.equal(sent.length, 1);
    assert.equal(store.getSessionView(key).draft, "Draft B");
    assert.equal(store.resolveSessionDraft(key, "restore"), "Message A\nDraft B");
    assert.equal(store.getSessionView(key).failedDraft, null);
    await submit();
    assert.equal(sent[1].content, "Message A\nDraft B");
    assert.notEqual(sent[1].requestId, sent[0].requestId);
  });

  it("keeps a dismissed answer choice dismissed across restart without clearing typed text", async () => {
    const storage = new Map<string, string>();
    const store = memorySessionViews(storage);
    store.saveSessionView(key, { draft: "Draft B" });
    const submit = chat(store, () => { throw new Error("Offline"); });
    await submit({ choice: "Yes", answers: 9 });
    assert.equal(store.getSessionView(key).failedDraft?.content, "Yes");
    store.resolveSessionDraft(key, "dismiss");
    await store.flushSessionViews();
    const reopened = memorySessionViews(storage);
    await reopened.loadSessionViews();
    assert.equal(reopened.getSessionView(key).failedDraft, null);
    assert.equal(reopened.getSessionView(key).draft, "Draft B");
  });
});
