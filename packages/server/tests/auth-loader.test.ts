import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import {
  createModels,
  fauxProvider,
  type OAuthCredential,
  type Provider,
} from "@earendil-works/pi-ai";
import {
  FileCredentialStore,
  loadPiModelsAndAuth,
} from "../src/auth-loader.js";

function makeTempDir(prefix = "mypi-auth-"): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeOAuthProvider(
  id: string,
  refresh: (cred: OAuthCredential) => Promise<OAuthCredential>,
): Provider {
  const faux = fauxProvider({ provider: id, models: [{ id: `${id}-1` }] });
  return {
    ...faux.provider,
    auth: {
      oauth: {
        name: `${id} OAuth`,
        login: async () => {
          throw new Error("not used");
        },
        refresh: (cred) => refresh(cred),
        toAuth: async (cred) => ({ apiKey: cred.access }),
      },
    },
  };
}

it("persists rotated OAuth refresh tokens to auth.json and deduplicates concurrent refreshes across restarts", async () => {
  const root = makeTempDir();
  const authPath = path.join(root, "auth.json");
  const expiredAt = Date.now() - 60_000;
  const freshAt = Date.now() + 3_600_000;

  fs.writeFileSync(
    authPath,
    JSON.stringify(
      {
        openai: {
          type: "oauth",
          access: "access-v1",
          refresh: "refresh-v1",
          expires: expiredAt,
          scopes: ["chatgpt.tokens.use.direct"],
        },
        anthropic: {
          type: "api_key",
          key: "sk-ant-keep-me",
        },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  let refreshCalls = 0;
  const makeRefresh = () => async (cred: OAuthCredential): Promise<OAuthCredential> => {
    refreshCalls += 1;
    assert.equal(cred.refresh, "refresh-v1");
    await new Promise((resolve) => setTimeout(resolve, 40));
    return {
      ...cred,
      access: "access-v2",
      refresh: "refresh-v2",
      expires: freshAt,
    };
  };

  try {
    const store1 = new FileCredentialStore(authPath);
    const models1 = createModels({ credentials: store1 });
    models1.setProvider(makeOAuthProvider("openai", makeRefresh()));

    // Two concurrent requests on the expired token should trigger only one refresh.
    const [a1, a2] = await Promise.all([
      models1.getAuth("openai"),
      models1.getAuth("openai"),
    ]);
    assert.equal(refreshCalls, 1);
    assert.equal(a1?.auth.apiKey, "access-v2");
    assert.equal(a2?.auth.apiKey, "access-v2");

    // Verify auth.json on disk has the rotated refresh token, preserved sibling provider, and 0600 mode.
    const onDisk = JSON.parse(fs.readFileSync(authPath, "utf8")) as Record<string, unknown>;
    assert.deepEqual(onDisk.anthropic, { type: "api_key", key: "sk-ant-keep-me" });
    assert.equal((onDisk.openai as OAuthCredential).refresh, "refresh-v2");
    assert.equal((onDisk.openai as OAuthCredential).access, "access-v2");
    assert.equal((onDisk.openai as OAuthCredential).expires, freshAt);
    assert.equal(fs.statSync(authPath).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(`${authPath}.lock`), false);

    // Simulate a daemon restart: a brand-new FileCredentialStore + Models instance reads the persisted token.
    const store2 = new FileCredentialStore(authPath);
    const models2 = createModels({ credentials: store2 });
    models2.setProvider(
      makeOAuthProvider("openai", async () => {
        throw new Error("should not refresh after restart");
      }),
    );
    const afterRestart = await models2.getAuth("openai");
    assert.equal(afterRestart?.auth.apiKey, "access-v2");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("picks up out-of-band auth.json logins live and updates openaiAuth metadata", async () => {
  const root = makeTempDir();
  const authPath = path.join(root, "auth.json");
  const initialExp = Date.now() - 10_000;
  const reloginExp = Date.now() + 7_200_000;

  fs.writeFileSync(
    authPath,
    JSON.stringify({
      openai: {
        type: "oauth",
        access: "old-access",
        refresh: "old-refresh",
        expires: initialExp,
        scopes: ["chatgpt.tokens.use.direct"],
      },
    }),
  );

  try {
    const loaded = await loadPiModelsAndAuth({ piAgentDir: root });
    assert.equal(loaded.openaiAuth.configured, true);
    assert.equal(loaded.openaiAuth.authType, "oauth");
    assert.equal(loaded.openaiAuth.tokenExpiresAt, initialExp);

    // Simulate `pi auth login openai` updating auth.json while the daemon is running.
    fs.writeFileSync(
      authPath,
      JSON.stringify({
        openai: {
          type: "oauth",
          access: "new-access",
          refresh: "new-refresh",
          expires: reloginExp,
          scopes: ["chatgpt.tokens.use.direct"],
        },
      }),
    );

    assert.equal(loaded.openaiAuth.tokenExpiresAt, reloginExp);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("preserves symlinks when persisting auth.json updates", async () => {
  const root = makeTempDir();
  const realDir = path.join(root, "real");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(realDir, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const targetFile = path.join(realDir, "auth.json");
  const linkPath = path.join(agentDir, "auth.json");
  fs.writeFileSync(
    targetFile,
    JSON.stringify({ openai: { type: "api_key", key: "k1" } }),
  );
  fs.symlinkSync(targetFile, linkPath);

  try {
    const store = new FileCredentialStore(linkPath);
    await store.modify("openai", async () => ({ type: "api_key", key: "k2" }));

    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
    const updated = JSON.parse(fs.readFileSync(targetFile, "utf8")) as Record<string, { key: string }>;
    assert.equal(updated.openai.key, "k2");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("recovers from a stale lock directory left behind by a crashed process", async () => {
  const root = makeTempDir();
  const authPath = path.join(root, "auth.json");
  const lockDir = `${authPath}.lock`;
  fs.mkdirSync(lockDir);
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(lockDir, old, old);

  try {
    const store = new FileCredentialStore(authPath, {
      lockStaleMs: 200,
      lockTimeoutMs: 2_000,
    });
    const saved = await store.modify("openai", async () => ({
      type: "api_key",
      key: "recovered",
    }));
    assert.deepEqual(saved, { type: "api_key", key: "recovered" });
    assert.equal(fs.existsSync(lockDir), false);
    assert.deepEqual(await store.read("openai"), { type: "api_key", key: "recovered" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("cancels queued waiters on abort without discarding an in-flight rotation", async () => {
  const root = makeTempDir();
  const authPath = path.join(root, "auth.json");

  try {
    const store = new FileCredentialStore(authPath);
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let unblockFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblockFirst = resolve;
    });

    const firstController = new AbortController();
    const first = store.modify(
      "openai",
      async () => {
        releaseFirst();
        await gate;
        return {
          type: "oauth",
          access: "rotated-access",
          refresh: "rotated-refresh",
          expires: Date.now() + 60_000,
        };
      },
      { signal: firstController.signal },
    );

    await firstEntered;

    // A queued second caller that aborts while waiting must reject promptly and never run fn.
    const secondController = new AbortController();
    let secondRan = false;
    const second = store.modify(
      "openai",
      async () => {
        secondRan = true;
        return undefined;
      },
      { signal: secondController.signal },
    );
    secondController.abort(new Error("cancelled-waiter"));
    await assert.rejects(second, /cancelled-waiter/);
    assert.equal(secondRan, false);

    // Aborting the first caller AFTER fn started must not discard the rotated token.
    firstController.abort(new Error("late-abort"));
    unblockFirst();
    const result = await first;
    assert.equal(result?.type, "oauth");
    assert.equal((result as OAuthCredential).refresh, "rotated-refresh");
    assert.equal(
      ((await store.read("openai")) as OAuthCredential | undefined)?.refresh,
      "rotated-refresh",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("does not clobber a malformed auth.json and retains rotated credentials in memory until repaired", async () => {
  const root = makeTempDir();
  const authPath = path.join(root, "auth.json");
  fs.writeFileSync(authPath, "{ not valid json");

  try {
    const store = new FileCredentialStore(authPath);
    assert.equal(await store.read("openai"), undefined);

    const updated = await store.modify("openai", async () => ({
      type: "oauth",
      access: "mem-access",
      refresh: "mem-refresh",
      expires: Date.now() + 60_000,
    }));
    assert.equal((updated as OAuthCredential).refresh, "mem-refresh");

    // Corrupt file on disk must not be overwritten.
    assert.equal(fs.readFileSync(authPath, "utf8"), "{ not valid json");
    // In-memory fallback still serves the rotated token.
    assert.equal(
      ((await store.read("openai")) as OAuthCredential | undefined)?.refresh,
      "mem-refresh",
    );

    // Once the user repairs auth.json externally with a newer file, disk wins again.
    await new Promise((resolve) => setTimeout(resolve, 25));
    fs.writeFileSync(
      authPath,
      JSON.stringify({
        openai: {
          type: "oauth",
          access: "repaired-access",
          refresh: "repaired-refresh",
          expires: Date.now() + 120_000,
        },
      }),
    );
    assert.equal(
      ((await store.read("openai")) as OAuthCredential | undefined)?.refresh,
      "repaired-refresh",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
