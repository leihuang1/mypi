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

  it("uses fixed-height trayInput (no flex: 1) in column mention tray and keeps keyboard-friendly scroll views", () => {
    assert.match(workspaceSource, /placeholder="筛选当前目录…"[\s\S]*style=\{styles\.trayInput\}/);
    const trayStyle = workspaceSource.match(/trayInput:\s*\{[^}]*\}/)?.[0] ?? "";
    assert.match(trayStyle, /height:\s*38/);
    assert.equal(trayStyle.includes("flex:"), false, "column TextInput must not use flex: 1");
    assert.match(workspaceSource, /<ScrollView[\s\S]*maxHeight:\s*160[\s\S]*keyboardShouldPersistTaps="handled"/);

    const browserSource = fs.readFileSync(
      new URL("../src/components/FileBrowserPanel.tsx", import.meta.url),
      "utf8",
    );
    assert.match(browserSource, /entriesScrollFull[\s\S]*keyboardShouldPersistTaps="handled"/);
    assert.match(browserSource, /keyboardShouldPersistTaps="handled"[\s\S]*breadcrumbScroll/);
    assert.match(browserSource, /keyboardShouldPersistTaps="handled"[\s\S]*quickScroll/);

    const newRouteSource = fs.readFileSync(new URL("../app/new.tsx", import.meta.url), "utf8");
    assert.match(newRouteSource, /<Modal[\s\S]*<KeyboardAvoidingView/);
  });
});
