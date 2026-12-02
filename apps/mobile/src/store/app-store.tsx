import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { router } from "expo-router";
import {
  type DeviceInfo,
  MyPiClient,
  type SessionSummary,
} from "@mypi/shared";
import type { SessionTab } from "./notification-link";
import {
  loadSavedServers,
  removeServerProfile,
  type SavedServerProfile,
  saveServerProfile,
  setActiveServerId,
} from "./server-store";
import { loadSessionViews, removeSessionView } from "./session-view-store";
import { useNotifications } from "./use-notifications";

export interface AppStoreValue {
  hydrated: boolean;
  servers: SavedServerProfile[];
  activeServerId: string | null;
  activeServer: SavedServerProfile | null;
  client: MyPiClient | null;
  device: DeviceInfo | null;
  sessions: SessionSummary[];
  loading: boolean;
  error: string | null;
  actionError: string | null;
  clearActionError: () => void;
  notifications: ReturnType<typeof useNotifications>;
  viewingSessionId: string | null;
  setViewingSessionId: (id: string | null) => void;
  refreshHub: () => Promise<void>;
  selectServer: (id: string) => Promise<void>;
  saveServer: (profile: { name: string; url: string; token: string }) => Promise<void>;
  deleteServer: (id: string) => Promise<void>;
  deleteSession: (session: SessionSummary) => Promise<void>;
  answerQuestionInline: (session: SessionSummary, answer: string) => Promise<void>;
  onSessionCreated: (created: SessionSummary, sourceServerId: string, sourceEpoch?: number) => void;
  onSessionUpdated: (updated: SessionSummary, sourceServerId: string) => void;
  openNotificationTarget: (serverId: string, sessionId: string, tab?: SessionTab) => Promise<void>;
  bumpNavEpoch: () => number;
  getNavEpoch: () => number;
}

const AppStoreContext = createContext<AppStoreValue | null>(null);

export function AppStoreProvider({ children }: { children: React.ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [servers, setServers] = useState<SavedServerProfile[]>([]);
  const [activeServerId, setActiveId] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [viewingSessionId, setViewingSessionId] = useState<string | null>(null);

  const hubReqIdRef = useRef(0);
  const navEpochRef = useRef(0);
  const activeServerIdRef = useRef<string | null>(null);
  activeServerIdRef.current = activeServerId;
  const serversRef = useRef<SavedServerProfile[]>([]);
  serversRef.current = servers;
  /** Reuse the same requestId when retrying an unconfirmed inline inbox answer (#2). */
  const inlineAnswerReqIdsRef = useRef(new Map<string, string>());

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeServerId) ?? null,
    [servers, activeServerId],
  );

  const client = useMemo(
    () =>
      activeServer
        ? new MyPiClient({ baseUrl: activeServer.url, token: activeServer.token })
        : null,
    [activeServer],
  );

  const resetServerScopedState = useCallback(() => {
    hubReqIdRef.current += 1;
    navEpochRef.current += 1;
    inlineAnswerReqIdsRef.current.clear();
    setDevice(null);
    setSessions([]);
    setError(null);
    setActionError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [stored] = await Promise.all([loadSavedServers(), loadSessionViews()]);
      if (cancelled) return;
      setServers(stored.servers);
      setActiveId(stored.activeId);
      activeServerIdRef.current = stored.activeId;
      setHydrated(true);
      if (stored.servers.length === 0) {
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshHub = useCallback(async () => {
    if (!client || !activeServerId) {
      setLoading(false);
      return;
    }
    const reqId = ++hubReqIdRef.current;
    const targetServerId = activeServerId;
    setLoading(true);
    setError(null);
    try {
      const [dev, sessList] = await Promise.all([
        client.getDevice(),
        client.listSessions(),
      ]);
      if (hubReqIdRef.current !== reqId || activeServerIdRef.current !== targetServerId) {
        return;
      }
      setDevice(dev);
      setSessions(sessList);
    } catch (err) {
      if (hubReqIdRef.current !== reqId || activeServerIdRef.current !== targetServerId) {
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (hubReqIdRef.current === reqId && activeServerIdRef.current === targetServerId) {
        setLoading(false);
      }
    }
  }, [client, activeServerId]);

  useEffect(() => {
    if (!hydrated) return;
    if (client && activeServerId) {
      void refreshHub();
    } else {
      setDevice(null);
      setSessions([]);
      setLoading(false);
    }
  }, [hydrated, client, activeServerId, refreshHub]);

  const selectServer = useCallback(async (id: string) => {
    await setActiveServerId(id);
    resetServerScopedState();
    setActiveId(id);
    activeServerIdRef.current = id;
  }, [resetServerScopedState]);

  const saveServer = useCallback(async (profile: { name: string; url: string; token: string }) => {
    const res = await saveServerProfile(profile);
    resetServerScopedState();
    setServers(res.servers);
    setActiveId(res.active.id);
    activeServerIdRef.current = res.active.id;
  }, [resetServerScopedState]);

  const handleSessionCreated = (
    created: SessionSummary,
    sourceServerId: string,
    sourceEpoch?: number,
  ) => {
    // Drop late responses from a previous server (#2).
    if (!sourceServerId || activeServerIdRef.current !== sourceServerId) return;
    setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
    if (sourceEpoch !== undefined && navEpochRef.current !== sourceEpoch) {
      return;
    }
    navEpochRef.current += 1;
    router.replace({
      pathname: "/session/[id]",
      params: { id: created.id, serverId: sourceServerId, tab: "chat" },
    });
  };

  const handleSessionUpdated = (updated: SessionSummary, sourceServerId: string) => {
    // Drop late updates from a previous server (#2).
    if (!sourceServerId || activeServerIdRef.current !== sourceServerId) return;
    setSessions((prev) => {
      const exists = prev.some((s) => s.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((s) => (s.id === updated.id ? updated : s));
    });
  };

  /**
   * Single notification deep-link target handler invoked exclusively by app/session/index.tsx.
   * Always replaces the relay route so /session is never left on the back stack, and ignores
   * both late successes and late errors once navigation has moved on (#1, #5).
   */
  const handleNotificationOpen = async (
    serverId: string,
    sessionId: string,
    tab?: SessionTab,
  ) => {
    const target = serversRef.current.find((item) => item.id === serverId);
    if (!target) return;
    const epoch = ++navEpochRef.current;
    try {
      const targetClient = new MyPiClient({ baseUrl: target.url, token: target.token });
      const [targetDevice, targetSession] = await Promise.all([
        targetClient.getDevice(),
        targetClient.getSession(sessionId),
      ]);
      if (navEpochRef.current !== epoch) return;
      if (activeServerIdRef.current !== target.id) {
        await setActiveServerId(target.id);
        if (navEpochRef.current !== epoch) return;
        resetServerScopedState();
        // Keep this notification's epoch alive across the server switch.
        navEpochRef.current = epoch;
        setActiveId(target.id);
        activeServerIdRef.current = target.id;
      }
      setDevice(targetDevice);
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === targetSession.id);
        return exists
          ? prev.map((s) => (s.id === targetSession.id ? targetSession : s))
          : [targetSession, ...prev];
      });
      const resolvedTab: SessionTab = tab ?? (targetSession.status === "done" ? "review" : "chat");
      router.replace({
        pathname: "/session/[id]",
        params: { id: targetSession.id, serverId: target.id, tab: resolvedTab },
      });
    } catch (err) {
      // Stale notification error after navigating away or opening a newer notice: ignore (#5).
      if (navEpochRef.current !== epoch) return;
      throw err;
    }
  };

  const notifications = useNotifications({
    servers,
    server: activeServer,
    sessionId: viewingSessionId ?? undefined,
  });

  const deleteServer = useCallback(async (id: string) => {
    const target = serversRef.current.find((s) => s.id === id);
    if (target) await notifications.unregister(target);
    const next = await removeServerProfile(id);
    setServers(next);
    if (activeServerIdRef.current === id) {
      const nextId = next[0]?.id ?? null;
      resetServerScopedState();
      setActiveId(nextId);
      activeServerIdRef.current = nextId;
    }
  }, [notifications, resetServerScopedState]);

  const deleteSession = useCallback(async (session: SessionSummary) => {
    if (!client || !activeServerId) return;
    const targetServerId = activeServerId;
    setActionError(null);
    try {
      await client.deleteSession(session.id);
      if (activeServerIdRef.current !== targetServerId) return;
      removeSessionView(targetServerId, session.id);
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
    } catch (err) {
      if (activeServerIdRef.current === targetServerId) {
        const detail = err instanceof Error ? err.message : String(err);
        setActionError(`删除会话失败：${detail}`);
      }
      throw err;
    }
  }, [client, activeServerId]);

  const answerQuestionInline = useCallback(async (session: SessionSummary, answer: string) => {
    if (!client || !activeServerIdRef.current) return;
    const targetServerId = activeServerIdRef.current;
    const previousSession = session;
    const optimisticUpdatedAt = Math.max(Date.now(), session.updatedAt + 1);
    const dedupKey = `${targetServerId}:${session.id}:${session.question?.id ?? ""}:${answer}`;
    let requestId = inlineAnswerReqIdsRef.current.get(dedupKey);
    if (!requestId) {
      requestId = `mobile-inbox-${session.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      inlineAnswerReqIdsRef.current.set(dedupKey, requestId);
    }
    setActionError(null);
    // Optimistically move out of Needs you into Running
    setSessions((prev) =>
      prev.map((s) =>
        s.id === session.id
          ? { ...s, status: "running", busy: true, question: undefined, updatedAt: optimisticUpdatedAt }
          : s,
      ),
    );
    try {
      await client.sendMessage(session.id, { requestId, content: answer, whenBusy: "steer" });
      inlineAnswerReqIdsRef.current.delete(dedupKey);
      if (activeServerIdRef.current === targetServerId) {
        void client.getSession(session.id).then((fresh) => {
          handleSessionUpdated(fresh, targetServerId);
        }).catch(() => {});
      }
    } catch (err) {
      // Keep dedupKey -> requestId so retrying the same answer reuses the same ID (#2).
      // Roll back this card directly and preserve the send error independently of refreshHub (#6).
      if (activeServerIdRef.current === targetServerId) {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === session.id && s.updatedAt === optimisticUpdatedAt ? previousSession : s,
          ),
        );
        const detail = err instanceof Error ? err.message : String(err);
        setActionError(`回答发送失败（若服务端已收到，重试同一选项会自动去重）：${detail}`);
      }
      throw err;
    }
  }, [client]);

  const clearActionError = useCallback(() => setActionError(null), []);

  const value = useMemo<AppStoreValue>(
    () => ({
      hydrated,
      servers,
      activeServerId,
      activeServer,
      client,
      device,
      sessions,
      loading,
      error,
      actionError,
      clearActionError,
      notifications,
      viewingSessionId,
      setViewingSessionId,
      refreshHub,
      selectServer,
      saveServer,
      deleteServer,
      deleteSession,
      answerQuestionInline,
      onSessionCreated: handleSessionCreated,
      onSessionUpdated: handleSessionUpdated,
      openNotificationTarget: handleNotificationOpen,
      bumpNavEpoch: () => ++navEpochRef.current,
      getNavEpoch: () => navEpochRef.current,
    }),
    [
      hydrated,
      servers,
      activeServerId,
      activeServer,
      client,
      device,
      sessions,
      loading,
      error,
      actionError,
      clearActionError,
      notifications,
      viewingSessionId,
      refreshHub,
      selectServer,
      saveServer,
      deleteServer,
      deleteSession,
      answerQuestionInline,
    ],
  );

  return <AppStoreContext.Provider value={value}>{children}</AppStoreContext.Provider>;
}

export function useAppStore(): AppStoreValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error("useAppStore must be used inside AppStoreProvider");
  return ctx;
}
