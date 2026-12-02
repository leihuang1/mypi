import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { GitStatusResponse, MyPiClient } from "@mypi/shared";
import { createRefreshQueue } from "./refresh-queue";

const cache = new Map<string, GitStatusResponse>();

interface WorkspaceState {
  key: string;
  info?: GitStatusResponse;
  loading: boolean;
  stale: boolean;
  error: string | null;
}

export function useWorkspaceChanges(client: MyPiClient, sessionId: string, cwd: string) {
  const key = JSON.stringify([client.baseUrl, sessionId, cwd]);
  const [result, setResult] = useState<WorkspaceState>(() => {
    const cached = cache.get(key);
    return { key, info: cached, loading: !cached, stale: false, error: null };
  });
  const queue = useRef<ReturnType<typeof createRefreshQueue>>();
  const refresh = useCallback(() => queue.current?.trigger(), []);

  useEffect(() => {
    let cancelled = false;
    const cached = cache.get(key);
    setResult({ key, info: cached, loading: true, stale: false, error: null });
    const current = createRefreshQueue(async () => {
      if (!cancelled) {
        setResult((prev) => (prev.key === key ? { ...prev, loading: true } : prev));
      }
      try {
        const info = await client.getGitStatus(sessionId);
        if (cancelled) return;
        cache.delete(key);
        cache.set(key, info);
        if (cache.size > 8) cache.delete(cache.keys().next().value!);
        setResult({ key, info, loading: false, stale: false, error: null });
      } catch (err) {
        if (!cancelled) {
          const message = err instanceof Error ? err.message : String(err);
          setResult((prev) =>
            prev.key === key
              ? { ...prev, loading: false, stale: true, error: message }
              : { key, info: undefined, loading: false, stale: true, error: message },
          );
        }
      }
    });
    queue.current = current;
    current.trigger();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") current.trigger();
    });
    return () => {
      cancelled = true;
      current.dispose();
      appState.remove();
    };
  }, [client, sessionId, key]);

  const matched = result.key === key;
  return {
    info: matched ? result.info : undefined,
    loading: matched ? result.loading : true,
    stale: matched && result.stale,
    error: matched ? result.error : null,
    refresh,
  };
}
