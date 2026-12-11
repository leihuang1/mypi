import assert from "node:assert/strict";
import { it } from "node:test";
import { loadScreenHandlers } from "./screen-handlers.js";

it("restores reading position once, restores again after tab unmount/remount, and follows only on request (#10)", () => {
  const scrolls: unknown[] = [];
  const saved = { offset: 420, following: false, advanceKey: "old" };
  const makeScrollNode = () => ({
    scrollTo: (args: unknown) => scrolls.push(args),
    scrollToEnd: (options: { animated: boolean }) => {
      assert.equal(options.animated, false, "Jump/follow must not race an in-flight scroll animation");
      scrolls.push("end");
    },
  });
  const firstNode = makeScrollNode();
  const state = loadScreenHandlers(
    new URL("../src/components/SessionWorkspace.tsx", import.meta.url),
    ["attachScroll", "restoreOrFollowScroll", "scrollToLatest"],
    {
      useCallback: (fn: unknown) => fn,
      snapshotReady: false,
      showChanges: false,
      viewKey: "server/session",
      transcriptAdvanceKey: "new",
      userScrollingRef: { current: false },
      isNearBottomRef: { current: false },
      restoreScrollRef: { current: true },
      getSessionView: () => saved,
      saveSessionView: (_key: string, patch: object) => Object.assign(saved, patch),
      setHasNewMessages: () => {},
      scrollRef: { current: firstNode },
    },
  );
  state.restoreOrFollowScroll();
  assert.equal(scrolls.length, 0);
  state.snapshotReady = true;
  state.restoreOrFollowScroll();
  state.restoreOrFollowScroll();
  assert.deepEqual(scrolls.map((s: any) => s?.y), [420]);

  // Switching to Review mid-momentum-scroll (userScrollingRef=true) unmounts ScrollView (null);
  // returning mounts a fresh ScrollView -> userScrollingRef is cleared and offset is still restored (#10).
  state.userScrollingRef.current = true;
  state.attachScroll(null);
  assert.equal(state.userScrollingRef.current, false, "unmounting ScrollView must clear in-flight scroll drag state");
  state.attachScroll(makeScrollNode());
  assert.equal(state.restoreScrollRef.current, true);
  state.restoreOrFollowScroll();
  assert.deepEqual(scrolls.map((s: any) => s?.y), [420, 420]);

  state.scrollToLatest();
  assert.equal(saved.following, true);
  assert.equal(saved.advanceKey, "new");
  state.restoreOrFollowScroll();
  assert.deepEqual(scrolls.slice(2), ["end", "end"]);
});

it("preserves follow mode when opening full-screen diff panel", () => {
  const saved = { offset: 0, following: true, advanceKey: "new" };
  let changesOpen = false;
  let refreshed = 0;
  const state = loadScreenHandlers(
    new URL("../src/components/SessionWorkspace.tsx", import.meta.url),
    ["openFullDiffPanel"],
    {
      viewKey: "server/session",
      isNearBottomRef: { current: true },
      saveSessionView: (_key: string, patch: object) => Object.assign(saved, patch),
      Keyboard: { dismiss: () => {} },
      setBottomTray: () => {},
      setShowChanges: (v: boolean) => { changesOpen = v; },
      workspace: { refresh: () => { refreshed += 1; } },
    },
  );
  state.openFullDiffPanel();
  assert.equal(changesOpen, true);
  assert.equal(refreshed, 1);
  assert.equal(state.isNearBottomRef.current, true);
  assert.equal(saved.following, true);
});

it("clears jump prompt and scrolls to bottom when returning from Review while following, but keeps offset and prompt when reading history", () => {
  // Case A: following=true -> new message arrives on Review -> returning to Conversation clears prompt and scrolls to end.
  const followingSaved = { offset: 0, following: true, advanceKey: "k1" };
  const followingScrolls: unknown[] = [];
  let followingHasNew = false;
  const followingState = loadScreenHandlers(
    new URL("../src/components/SessionWorkspace.tsx", import.meta.url),
    ["attachScroll", "syncTranscriptProgress", "restoreOrFollowScroll"],
    {
      useCallback: (fn: unknown) => fn,
      snapshotReady: true,
      activeTab: "review",
      showChanges: false,
      viewKey: "server/session-follow",
      transcriptAdvanceKey: "k2",
      userScrollingRef: { current: false },
      isNearBottomRef: { current: true },
      restoreScrollRef: { current: true },
      getSessionView: () => followingSaved,
      saveSessionView: (_key: string, patch: object) => Object.assign(followingSaved, patch),
      setHasNewMessages: (v: boolean) => { followingHasNew = v; },
      scrollRef: { current: null },
    },
  );
  followingState.syncTranscriptProgress();
  assert.equal(followingHasNew, true, "marks unread while away on Review tab");

  followingState.activeTab = "chat";
  followingState.attachScroll({
    scrollTo: (args: unknown) => followingScrolls.push(args),
    scrollToEnd: () => followingScrolls.push("end"),
  });
  followingState.syncTranscriptProgress();
  followingState.restoreOrFollowScroll();
  assert.equal(followingHasNew, false, "returning to Conversation while following clears jump pill");
  assert.equal(followingSaved.advanceKey, "k2");
  assert.deepEqual(followingScrolls, ["end"]);

  // Case B: following=false (reading history at offset 420) -> new message on Review -> returning keeps offset & jump pill.
  const historySaved = { offset: 420, following: false, advanceKey: "k1" };
  const historyScrolls: unknown[] = [];
  let historyHasNew = false;
  const historyState = loadScreenHandlers(
    new URL("../src/components/SessionWorkspace.tsx", import.meta.url),
    ["attachScroll", "syncTranscriptProgress", "restoreOrFollowScroll"],
    {
      useCallback: (fn: unknown) => fn,
      snapshotReady: true,
      activeTab: "review",
      showChanges: false,
      viewKey: "server/session-history",
      transcriptAdvanceKey: "k2",
      userScrollingRef: { current: false },
      isNearBottomRef: { current: false },
      restoreScrollRef: { current: true },
      getSessionView: () => historySaved,
      saveSessionView: (_key: string, patch: object) => Object.assign(historySaved, patch),
      setHasNewMessages: (v: boolean) => { historyHasNew = v; },
      scrollRef: { current: null },
    },
  );
  historyState.syncTranscriptProgress();
  assert.equal(historyHasNew, true);

  historyState.activeTab = "chat";
  historyState.attachScroll({
    scrollTo: (args: unknown) => historyScrolls.push(args),
    scrollToEnd: () => historyScrolls.push("end"),
  });
  historyState.syncTranscriptProgress();
  historyState.restoreOrFollowScroll();
  assert.equal(historyHasNew, true, "returning while reading history keeps jump pill visible");
  assert.equal(historySaved.advanceKey, "k1", "does not mark unseen messages read");
  assert.deepEqual(historyScrolls.map((s: any) => s?.y), [420]);
});
