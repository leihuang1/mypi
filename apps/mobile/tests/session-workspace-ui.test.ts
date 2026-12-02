import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

const workspaceSource = fs.readFileSync(
  new URL("../src/components/SessionWorkspace.tsx", import.meta.url),
  "utf8",
);
const sessionRouteSource = fs.readFileSync(
  new URL("../app/session/[id].tsx", import.meta.url),
  "utf8",
);
const pairRouteSource = fs.readFileSync(
  new URL("../app/pair.tsx", import.meta.url),
  "utf8",
);

describe("SessionWorkspace & Route UI regressions (#1, #4, #5, #7, #8, #9)", () => {
  it("carries and enforces serverId binding on /session/[id] (#1)", () => {
    assert.match(sessionRouteSource, /serverId: rawServerId/);
    assert.match(sessionRouteSource, /selectServer\(targetServer\.id\)/);
    assert.match(sessionRouteSource, /requestedServerId && !targetServer/);
  });

  it("distinguishes loading, failed, stale-cache, and empty diff states and blocks Ship until workspace.info loads (#4)", () => {
    assert.match(workspaceSource, /!workspace\.info && workspace\.stale/);
    assert.match(workspaceSource, /无法读取工作区改动/);
    assert.match(workspaceSource, /workspace\.info && workspace\.stale/);
    assert.match(workspaceSource, /暂未更新/);
    assert.match(workspaceSource, /if \(!shipPreview\?\.ready \|\| !workspace\.info \|\| !claimControl\(\)\) return;/);
    assert.match(workspaceSource, /disabled=\{controlBusy \|\| !workspace\.info\}/);
  });

  it("keeps Queue (followUp) and Stop controls available while the agent is busy (#5)", () => {
    assert.match(workspaceSource, /handleSend\("steer"\)/);
    assert.match(workspaceSource, /handleSend\("followUp"\)/);
    assert.match(workspaceSource, /handleAbort\(\)/);
    assert.match(workspaceSource, /busyActionGroup/);
  });

  it("surfaces liveState.lastError alongside connError in the session error banner (#7)", () => {
    assert.match(workspaceSource, /liveState\.lastError/);
    assert.match(workspaceSource, /const bannerError = connError \|\| visibleLiveError;/);
    assert.match(workspaceSource, /\{bannerError && \(/);
  });

  it("passes sessionCwd and enables onSetSessionCwd for non-archived worktree sessions too (#8)", () => {
    assert.match(workspaceSource, /<FileBrowserPanel[\s\S]*sessionCwd=\{activeCwd\}/);
    assert.match(workspaceSource, /onSetSessionCwd=\{\s*isArchived\s*\?\s*undefined\s*:/);
  });

  it("catches and surfaces deleteServer failures on the Pair screen (#9)", () => {
    assert.match(pairRouteSource, /deleteServer\(id\)\.catch\(/);
    assert.match(pairRouteSource, /移除服务器失败/);
  });
});
