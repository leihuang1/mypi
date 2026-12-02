import assert from "node:assert/strict";
import fs from "node:fs";
import { it } from "node:test";
import { loadScreenHandlers } from "./screen-handlers.js";
import { parseNotificationLink, validateNotificationParams } from "../src/store/notification-link.js";

function controls(running = false, enabled = false, granted = false) {
  const calls: string[] = [];
  const current = { running, enabledServerIds: enabled ? ["server"] : [] };
  const handlers = loadScreenHandlers(new URL("../src/store/use-notifications.ts", import.meta.url), ["toggle", "unregister"], {
    server: { id: "server", url: "http://fixture", token: "fixture" },
    changing: { current: false },
    Platform: { OS: "android", Version: 33 },
    monitor: {
      getState: async () => current,
      enable: async (_json: string) => { calls.push("enable"); return current; },
      disable: async (_id: string) => { calls.push("disable"); return current; },
    },
    PermissionsAndroid: {
      PERMISSIONS: { POST_NOTIFICATIONS: "notifications" }, RESULTS: { GRANTED: "granted" },
      check: async () => granted,
      request: async () => { calls.push("permission"); return "denied"; },
    },
    setBusy: (_busy: boolean) => {},
    setState: (_next: unknown) => {},
    setError: (_error: string | null) => {},
  });
  return { calls, handlers };
}

it("requests permission only on enable and never starts a service after denial", async () => {
  const { calls, handlers } = controls();
  assert.deepEqual(calls, []);
  await handlers.toggle();
  assert.deepEqual(calls, ["permission"]);
  assert.equal(handlers.changing.current, false);
});

it("disables locally without permission prompts and resumes stopped monitoring only on request", async () => {
  const active = controls(true, true);
  await active.handlers.toggle();
  assert.deepEqual(active.calls, ["disable"]);
  const stopped = controls(false, true, true);
  await stopped.handlers.toggle();
  assert.deepEqual(stopped.calls, ["enable"]);
  await stopped.handlers.unregister({ id: "server" });
  assert.deepEqual(stopped.calls, ["enable", "disable"]);
});

it("notification links and route params identify only a paired server/session and optional chat/review tab", () => {
  assert.deepEqual(
    parseNotificationLink("mypi://session?serverId=server-1&sessionId=abc&eventId=daemon%3A5"),
    { serverId: "server-1", sessionId: "abc" },
  );
  assert.deepEqual(
    parseNotificationLink("mypi://session?serverId=server-1&sessionId=abc&tab=review"),
    { serverId: "server-1", sessionId: "abc", tab: "review" },
  );
  assert.deepEqual(
    parseNotificationLink("mypi://session?serverId=server-1&sessionId=abc&tab=unknown"),
    { serverId: "server-1", sessionId: "abc" },
  );
  assert.deepEqual(
    validateNotificationParams({ serverId: "server-1", sessionId: "abc", tab: "review" }),
    { serverId: "server-1", sessionId: "abc", tab: "review" },
  );
  assert.equal(validateNotificationParams({ serverId: "server-1", sessionId: "../escape" }), null);
  for (const url of [
    "https://example.com/session?serverId=x&sessionId=y",
    "mypi://connect?url=http://server",
    "mypi://session?serverId=x&sessionId=../secrets",
    "invalid",
  ]) {
    assert.equal(parseNotificationLink(url), null);
  }
});

it("routes via /session relay with serverId and drops both late successes and late errors after leaving (#1, #3, #5)", async () => {
  const hookSource = fs.readFileSync(new URL("../src/store/use-notifications.ts", import.meta.url), "utf8");
  assert.equal(hookSource.includes("Linking.addEventListener"), false, "no competing Linking listener");

  const relaySource = fs.readFileSync(new URL("../app/session/index.tsx", import.meta.url), "utf8");
  assert.match(relaySource, /useFocusEffect/, "invalidates in-flight notification on blur/unmount");
  assert.match(relaySource, /bumpNavEpoch\(\)/, "bumps navEpoch on leaving relay while pending");

  let resolveSession!: (value: unknown) => void;
  let rejectSession!: (err: unknown) => void;
  const replaced: Array<{ pathname: string; params: Record<string, string> }> = [];
  const state = loadScreenHandlers(new URL("../src/store/app-store.tsx", import.meta.url), ["handleNotificationOpen"], {
    serversRef: {
      current: [
        { id: "server-a", url: "http://a", token: "fixture" },
        { id: "server-b", url: "http://b", token: "fixture" },
      ],
    },
    navEpochRef: { current: 0 },
    activeServerIdRef: { current: "server-a" },
    MyPiClient: class {
      async getDevice() { return { uid: "device-b" }; }
      getSession(_id: string) {
        return new Promise((resolve, reject) => {
          resolveSession = resolve;
          rejectSession = reject;
        });
      }
    },
    setActiveServerId: async (_id: string) => {},
    resetServerScopedState: () => { state.navEpochRef.current++; },
    setActiveId: (_id: string) => {},
    setDevice: (_device: unknown) => {},
    setSessions: (_update: unknown) => {},
    router: {
      replace: (target: { pathname: string; params: Record<string, string> }) => replaced.push(target),
      push: () => { throw new Error("must replace relay route, never push"); },
    },
  });

  // Late success after user left (navEpoch bumped): ignored (#5).
  const staleOk = state.handleNotificationOpen("server-b", "session-a");
  state.navEpochRef.current++;
  resolveSession({ id: "session-a", status: "done" });
  await staleOk;
  assert.equal(replaced.length, 0);

  // Late error from notification A after notification B started: silently ignored, does NOT throw (#5).
  const staleErr = state.handleNotificationOpen("server-a", "session-old");
  const rejectOld = rejectSession;
  const currentOk = state.handleNotificationOpen("server-b", "session-b", "review");
  const resolveNew = resolveSession;
  resolveNew({ id: "session-b", status: "done" });
  await currentOk;
  rejectOld(new Error("timeout on old notice"));
  await staleErr; // must resolve silently rather than rejecting and redirecting user away from B!

  assert.equal(state.activeServerIdRef.current, "server-b");
  assert.deepEqual(JSON.parse(JSON.stringify(replaced)), [
    { pathname: "/session/[id]", params: { id: "session-b", serverId: "server-b", tab: "review" } },
  ]);
});
