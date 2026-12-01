import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AuthOperationOptions,
  type Credential,
  type CredentialInfo,
  type CredentialStore,
  getSupportedThinkingLevels,
  InMemoryModelsStore,
  type Models,
  type ModelsStoreEntry,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type {
  ModelRef,
  ModelSummary,
  OpenAIRateLimitSnapshot,
  ThinkingLevel,
} from "@mypi/shared";

export interface OpenAIAuthMetadata {
  configured: boolean;
  authType: "oauth" | "api_key" | "none";
  subscriptionLabel?: string;
  tokenExpiresAt?: number;
}

export interface LoadedModelsConfig {
  models: Models;
  availableModels: ModelSummary[];
  defaultModel: ModelRef;
  defaultThinkingLevel: ThinkingLevel;
  openaiAuth: OpenAIAuthMetadata;
  getOpenAIRateLimits: () => OpenAIRateLimitSnapshot | undefined;
}

interface PiSettingsFile {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingLevel;
  enabledModels?: string[];
}

function parseOptionalNumber(val: string | undefined): number | undefined {
  if (!val) return undefined;
  const num = Number(val);
  return Number.isFinite(num) ? num : undefined;
}

function extractRateLimitsFromHeaders(
  headers: Record<string, string>,
): OpenAIRateLimitSnapshot | undefined {
  const lower: Record<string, string> = {};
  const rawHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    lower[lk] = v;
    if (
      lk.includes("ratelimit") ||
      lk.includes("codex") ||
      lk.includes("usage") ||
      lk.includes("quota") ||
      lk.includes("retry-after")
    ) {
      rawHeaders[lk] = v;
    }
  }

  const limitRequests = parseOptionalNumber(
    lower["x-ratelimit-limit-requests"] ?? lower["x-codex-limit-requests"],
  );
  const remainingRequests = parseOptionalNumber(
    lower["x-ratelimit-remaining-requests"] ?? lower["x-codex-remaining-requests"],
  );
  const resetRequests =
    lower["x-ratelimit-reset-requests"] ?? lower["x-codex-reset-requests"];
  const limitTokens = parseOptionalNumber(
    lower["x-ratelimit-limit-tokens"] ?? lower["x-codex-limit-tokens"],
  );
  const remainingTokens = parseOptionalNumber(
    lower["x-ratelimit-remaining-tokens"] ?? lower["x-codex-remaining-tokens"],
  );
  const resetTokens =
    lower["x-ratelimit-reset-tokens"] ?? lower["x-codex-reset-tokens"];

  if (
    limitRequests === undefined &&
    remainingRequests === undefined &&
    limitTokens === undefined &&
    remainingTokens === undefined &&
    Object.keys(rawHeaders).length === 0
  ) {
    return undefined;
  }

  return {
    limitRequests,
    remainingRequests,
    resetRequests,
    limitTokens,
    remainingTokens,
    resetTokens,
    rawHeaders: Object.keys(rawHeaders).length > 0 ? rawHeaders : undefined,
    updatedAt: Date.now(),
  };
}

export interface FileCredentialStoreOptions {
  /** Max time to wait for the cross-process lock file (ms). Default: 20_000. */
  lockTimeoutMs?: number;
  /** Lock age considered stale after an unclean exit (ms). Default: 30_000. */
  lockStaleMs?: number;
  /** Heartbeat interval for updating lock mtime while held (ms). Default: 5_000. */
  lockRefreshMs?: number;
  /** Called after a credential is stored or deleted. */
  onChange?: (providerId: string, credential: Credential | undefined) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCredential(value: unknown): value is Credential {
  if (!isPlainObject(value)) return false;
  return value.type === "oauth" || value.type === "api_key";
}

function resolveAuthTarget(authPath: string): string {
  try {
    return fs.realpathSync(authPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      try {
        const stat = fs.lstatSync(authPath);
        if (stat.isSymbolicLink()) {
          return path.resolve(path.dirname(authPath), fs.readlinkSync(authPath));
        }
      } catch {
        // Not a symlink; resolve via parent directory if it exists.
      }
      try {
        return path.join(
          fs.realpathSync(path.dirname(authPath)),
          path.basename(authPath),
        );
      } catch {
        return path.resolve(authPath);
      }
    }
    return path.resolve(authPath);
  }
}

type ReadAuthResult =
  | { ok: true; data: Record<string, unknown>; mtimeMs: number }
  | { ok: false; error: unknown };

function readAuthFile(target: string): ReadAuthResult {
  try {
    const stat = fs.statSync(target);
    const raw = fs.readFileSync(target, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return {
        ok: false,
        error: new Error("auth.json root must be a JSON object"),
      };
    }
    return { ok: true, data: parsed, mtimeMs: stat.mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, data: {}, mtimeMs: 0 };
    }
    return { ok: false, error: err };
  }
}

function writeAuthFileAtomic(target: string, data: Record<string, unknown>): void {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, target);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function waitForPreviousOrAbort(
  previous: Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (!signal) return previous;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const done = () => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    previous.then(done, done);
  });
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * File-backed CredentialStore synced with `~/.pi/agent/auth.json`.
 *
 * Reads directly from disk so out-of-band `pi auth login` updates take effect
 * without a restart, and persists OAuth refreshes atomically under an in-process
 * queue plus a cross-process `<auth.json>.lock` directory so rotated refresh
 * tokens survive daemon restarts and concurrent refreshes don't collide.
 */
export class FileCredentialStore implements CredentialStore {
  private readonly authPath: string;
  private readonly lockTimeoutMs: number;
  private readonly lockStaleMs: number;
  private readonly lockRefreshMs: number;
  private readonly onChange?: (
    providerId: string,
    credential: Credential | undefined,
  ) => void;
  private readonly memory = new Map<string, Credential>();
  /** Providers whose latest in-memory update failed to flush to disk, mapped to failure time. */
  private readonly dirtyAt = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private lastReadWarn?: string;

  constructor(authPath: string, options?: FileCredentialStoreOptions) {
    this.authPath = authPath;
    this.lockTimeoutMs = options?.lockTimeoutMs ?? 20_000;
    this.lockStaleMs = options?.lockStaleMs ?? 30_000;
    this.lockRefreshMs = Math.max(
      10,
      Math.min(
        options?.lockRefreshMs ?? 5_000,
        Math.floor(this.lockStaleMs / 3),
      ),
    );
    this.onChange = options?.onChange;
  }

  private warnReadError(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    if (this.lastReadWarn !== msg) {
      this.lastReadWarn = msg;
      console.warn(
        `[mypi-server] Failed to read ${this.authPath}:`,
        err,
      );
    }
  }

  private enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const previous = this.queue;
    let release!: () => void;
    const nextSlot = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.queue = nextSlot;

    return (async () => {
      try {
        await waitForPreviousOrAbort(previous, signal);
      } catch (err) {
        void previous.finally(() => release());
        throw err;
      }
      try {
        signal?.throwIfAborted();
        return await task();
      } finally {
        release();
      }
    })();
  }

  private async withFileLock<T>(
    target: string,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lockDir = `${target}.lock`;
    const deadline = Date.now() + this.lockTimeoutMs;

    for (;;) {
      signal?.throwIfAborted();
      try {
        fs.mkdirSync(lockDir, { mode: 0o700 });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
          throw err;
        }
        try {
          const stat = fs.statSync(lockDir);
          if (Date.now() - stat.mtimeMs > this.lockStaleMs) {
            const staleDir = `${lockDir}.stale-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
            try {
              fs.renameSync(lockDir, staleDir);
              fs.rmSync(staleDir, { recursive: true, force: true });
              continue;
            } catch {
              // Another process recovered or released the lock first.
            }
          }
        } catch {
          // Lock was released between mkdir and stat; retry immediately.
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for credential lock: ${lockDir}`);
        }
        const delayMs = 20 + Math.floor(Math.random() * 25);
        await sleepAbortable(delayMs, signal);
      }
    }

    const heartbeat = setInterval(() => {
      const now = new Date();
      try {
        fs.utimesSync(lockDir, now, now);
      } catch {
        // Ignore if lock was already released
      }
    }, this.lockRefreshMs);
    heartbeat.unref?.();

    try {
      return await fn();
    } finally {
      clearInterval(heartbeat);
      try {
        fs.rmdirSync(lockDir);
      } catch {
        // Ignore ENOENT
      }
    }
  }

  private resolveFromDisk(
    providerId: string,
    disk: ReadAuthResult,
  ): Credential | undefined {
    const failedAt = this.dirtyAt.get(providerId);
    if (failedAt !== undefined) {
      if (disk.ok && disk.mtimeMs > failedAt) {
        this.dirtyAt.delete(providerId);
      } else {
        return this.memory.get(providerId);
      }
    }
    if (disk.ok) {
      const raw = disk.data[providerId];
      if (isCredential(raw)) {
        const cloned = structuredClone(raw);
        this.memory.set(providerId, cloned);
        return cloned;
      }
      this.memory.delete(providerId);
      return undefined;
    }
    return this.memory.get(providerId);
  }

  /** Synchronous read for status/metadata endpoints. */
  readSync(providerId: string): Credential | undefined {
    const target = resolveAuthTarget(this.authPath);
    const disk = readAuthFile(target);
    if (!disk.ok) {
      this.warnReadError(disk.error);
    } else {
      this.lastReadWarn = undefined;
    }
    const cred = this.resolveFromDisk(providerId, disk);
    return cred ? structuredClone(cred) : undefined;
  }

  async read(
    providerId: string,
    options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted();
    return this.readSync(providerId);
  }

  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted();
    const target = resolveAuthTarget(this.authPath);
    const disk = readAuthFile(target);
    if (!disk.ok) {
      this.warnReadError(disk.error);
    } else {
      this.lastReadWarn = undefined;
    }

    const entries = new Map<string, Credential["type"]>();
    if (disk.ok) {
      for (const [providerId, raw] of Object.entries(disk.data)) {
        if (isCredential(raw)) {
          entries.set(providerId, raw.type);
        }
      }
    } else {
      for (const [providerId, cred] of this.memory.entries()) {
        entries.set(providerId, cred.type);
      }
    }
    for (const [providerId, failedAt] of this.dirtyAt.entries()) {
      if (disk.ok && disk.mtimeMs > failedAt) {
        this.dirtyAt.delete(providerId);
        continue;
      }
      const mem = this.memory.get(providerId);
      if (mem) {
        entries.set(providerId, mem.type);
      }
    }

    return [...entries.entries()].map(([providerId, type]) => ({
      providerId,
      type,
    }));
  }

  modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    return this.enqueue(async () => {
      const target = resolveAuthTarget(this.authPath);
      return this.withFileLock(
        target,
        async () => {
          options?.signal?.throwIfAborted();
          const disk = readAuthFile(target);
          if (!disk.ok) {
            this.warnReadError(disk.error);
          } else {
            this.lastReadWarn = undefined;
          }
          const current = this.resolveFromDisk(providerId, disk);
          const next = await fn(current ? structuredClone(current) : undefined);
          if (next === undefined) {
            return current ? structuredClone(current) : undefined;
          }
          // Once `fn` returned a new credential (e.g. a rotated OAuth refresh
          // token), persist it even if the caller's signal aborted mid-refresh.
          const cloned = structuredClone(next);
          this.memory.set(providerId, cloned);
          if (disk.ok) {
            const merged: Record<string, unknown> = { ...disk.data };
            const flushedDirty: string[] = [];
            for (const [dirtyProvider, failedAt] of this.dirtyAt.entries()) {
              if (dirtyProvider === providerId) continue;
              if (disk.mtimeMs > failedAt) {
                this.dirtyAt.delete(dirtyProvider);
              } else {
                const mem = this.memory.get(dirtyProvider);
                if (mem) {
                  merged[dirtyProvider] = mem;
                  flushedDirty.push(dirtyProvider);
                }
              }
            }
            merged[providerId] = cloned;
            try {
              writeAuthFileAtomic(target, merged);
              this.dirtyAt.delete(providerId);
              for (const p of flushedDirty) {
                this.dirtyAt.delete(p);
              }
            } catch (err) {
              this.dirtyAt.set(providerId, Math.max(Date.now(), disk.mtimeMs));
              console.warn(
                `[mypi-server] Failed to persist credentials to ${target}:`,
                err,
              );
            }
          } else {
            this.dirtyAt.set(providerId, Date.now());
            console.warn(
              `[mypi-server] Skipping credential write to ${target} because existing auth.json is unreadable/invalid JSON`,
            );
          }
          this.onChange?.(providerId, structuredClone(cloned));
          return structuredClone(cloned);
        },
        options?.signal,
      );
    }, options?.signal);
  }

  delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    return this.enqueue(async () => {
      options?.signal?.throwIfAborted();
      const target = resolveAuthTarget(this.authPath);
      if (
        !fs.existsSync(target) &&
        !this.memory.has(providerId) &&
        !this.dirtyAt.has(providerId)
      ) {
        return;
      }
      await this.withFileLock(
        target,
        async () => {
          options?.signal?.throwIfAborted();
          const disk = readAuthFile(target);
          this.memory.delete(providerId);
          this.dirtyAt.delete(providerId);
          if (disk.ok && Object.prototype.hasOwnProperty.call(disk.data, providerId)) {
            const nextData: Record<string, unknown> = { ...disk.data };
            const flushedDirty: string[] = [];
            for (const [dirtyProvider, failedAt] of this.dirtyAt.entries()) {
              if (disk.mtimeMs > failedAt) {
                this.dirtyAt.delete(dirtyProvider);
              } else {
                const mem = this.memory.get(dirtyProvider);
                if (mem) {
                  nextData[dirtyProvider] = mem;
                  flushedDirty.push(dirtyProvider);
                }
              }
            }
            delete nextData[providerId];
            try {
              writeAuthFileAtomic(target, nextData);
              for (const p of flushedDirty) {
                this.dirtyAt.delete(p);
              }
            } catch (err) {
              console.warn(
                `[mypi-server] Failed to persist credential deletion to ${target}:`,
                err,
              );
            }
          }
          this.onChange?.(providerId, undefined);
        },
        options?.signal,
      );
    }, options?.signal);
  }
}

function describeOpenAIAuth(
  credentials: FileCredentialStore,
): OpenAIAuthMetadata {
  const cred =
    credentials.readSync("openai") ?? credentials.readSync("openai-codex");
  if (cred) {
    if (cred.type === "oauth") {
      const credObj = cred as unknown as Record<string, unknown>;
      const scopes = Array.isArray(credObj.scopes)
        ? (credObj.scopes as string[])
        : [];
      const isDirect = scopes.includes("chatgpt.tokens.use.direct");
      return {
        configured: true,
        authType: "oauth",
        subscriptionLabel: isDirect
          ? "ChatGPT Subscription (Direct OAuth)"
          : "ChatGPT Plus/Pro (Codex OAuth)",
        tokenExpiresAt:
          typeof credObj.expires === "number" ? credObj.expires : undefined,
      };
    }
    if (cred.type === "api_key") {
      return {
        configured: true,
        authType: "api_key",
        subscriptionLabel: "OpenAI Platform API Key",
      };
    }
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      configured: true,
      authType: "api_key",
      subscriptionLabel: "OpenAI Platform API Key (ENV)",
    };
  }
  return {
    configured: false,
    authType: "none",
  };
}

export async function loadPiModelsAndAuth(options?: {
  piAgentDir?: string;
}): Promise<LoadedModelsConfig> {
  const piAgentDir =
    options?.piAgentDir ??
    (process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"));

  // 1. File-backed credential store synced with ~/.pi/agent/auth.json so
  //    refreshed OAuth tokens survive restarts and re-logins are picked up live.
  const authPath = path.join(piAgentDir, "auth.json");
  const credentials = new FileCredentialStore(authPath);
  const modelsStore = new InMemoryModelsStore();

  // 2. Seed cached models catalog from ~/.pi/agent/models-store.json
  const modelsStorePath = path.join(piAgentDir, "models-store.json");
  if (fs.existsSync(modelsStorePath)) {
    try {
      const rawStore = JSON.parse(
        fs.readFileSync(modelsStorePath, "utf8"),
      ) as Record<string, ModelsStoreEntry>;
      for (const [providerId, entry] of Object.entries(rawStore)) {
        if (entry && Array.isArray(entry.models)) {
          await modelsStore.write(providerId, entry);
        }
      }
    } catch (err) {
      console.warn(
        "[mypi-server] Failed to read ~/.pi/agent/models-store.json:",
        err,
      );
    }
  }

  // 3. Initialize builtin providers and restore cached dynamic models offline
  const models = builtinModels({ credentials, modelsStore });
  await models.refresh({ allowNetwork: false });

  // Intercept OpenAI provider response headers to capture live rate limits
  let latestOpenAIRateLimits: OpenAIRateLimitSnapshot | undefined;
  for (const provId of ["openai", "openai-codex"]) {
    const prov = models.getProvider(provId);
    if (!prov) continue;
    const origStream = prov.stream.bind(prov);
    const origStreamSimple = prov.streamSimple.bind(prov);

    const wrapOptions = <T>(opts: T): T => {
      const baseOpts = (
        opts && typeof opts === "object" ? { ...(opts as object) } : {}
      ) as Record<string, unknown>;
      const userOnResponse =
        typeof baseOpts.onResponse === "function"
          ? (baseOpts.onResponse as (
              res: { status: number; headers: Record<string, string> },
              model: unknown,
            ) => unknown)
          : undefined;
      baseOpts.onResponse = async (
        res: { status: number; headers: Record<string, string> },
        model: unknown,
      ) => {
        if (res?.headers) {
          const parsed = extractRateLimitsFromHeaders(res.headers);
          if (parsed) {
            latestOpenAIRateLimits = parsed;
          }
        }
        await userOnResponse?.(res, model);
      };
      return baseOpts as unknown as T;
    };

    models.setProvider({
      ...prov,
      stream: (model, ctx, opts) => origStream(model, ctx, wrapOptions(opts)),
      streamSimple: (model, ctx, opts) =>
        origStreamSimple(model, ctx, wrapOptions(opts)),
    });
  }

  // 4. Read ~/.pi/agent/settings.json for defaults and enabledModels filter
  let settings: PiSettingsFile = {};
  const settingsPath = path.join(piAgentDir, "settings.json");
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(
        fs.readFileSync(settingsPath, "utf8"),
      ) as PiSettingsFile;
    } catch {
      // Ignore malformed settings.json
    }
  }

  const available = await models.getAvailable();
  const enabledSet =
    Array.isArray(settings.enabledModels) && settings.enabledModels.length > 0
      ? new Set(settings.enabledModels)
      : null;

  const mapModel = (m: (typeof available)[number]): ModelSummary => {
    const levels = getSupportedThinkingLevels(m) as ThinkingLevel[];
    return {
      provider: m.provider,
      modelId: m.id,
      name: m.name || m.id,
      reasoning: Boolean(m.reasoning),
      thinkingLevels: levels.length > 0 ? levels : ["off"],
      contextWindow: m.contextWindow,
    };
  };

  // Prefer enabledModels first if configured, then all available models
  let availableModels: ModelSummary[] = [];
  if (enabledSet) {
    const enabledAvailable = available.filter((m) =>
      enabledSet.has(`${m.provider}/${m.id}`),
    );
    const others = available.filter(
      (m) => !enabledSet.has(`${m.provider}/${m.id}`),
    );
    availableModels = [...enabledAvailable, ...others].map(mapModel);
  } else {
    availableModels = available.map(mapModel);
  }

  // Fallback if no provider is configured yet: list static models from openai/anthropic
  if (availableModels.length === 0) {
    availableModels = models.getModels().slice(0, 20).map(mapModel);
  }

  let defaultModel: ModelRef = {
    provider: settings.defaultProvider || "openai",
    modelId: settings.defaultModel || "gpt-5",
  };

  const hasDefault = availableModels.some(
    (m) =>
      m.provider === defaultModel.provider &&
      m.modelId === defaultModel.modelId,
  );
  if (!hasDefault && availableModels.length > 0) {
    defaultModel = {
      provider: availableModels[0].provider,
      modelId: availableModels[0].modelId,
    };
  }

  const defaultThinkingLevel: ThinkingLevel =
    settings.defaultThinkingLevel || "high";

  return {
    models,
    availableModels,
    defaultModel,
    defaultThinkingLevel,
    get openaiAuth(): OpenAIAuthMetadata {
      return describeOpenAIAuth(credentials);
    },
    getOpenAIRateLimits: () => latestOpenAIRateLimits,
  };
}
