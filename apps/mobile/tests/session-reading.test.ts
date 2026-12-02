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

  // Switching to Review unmounts ScrollView (null), returning mounts a fresh ScrollView -> offset restored (#10).
  state.attachScroll(null);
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
