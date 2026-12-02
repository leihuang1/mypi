import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import type { SessionSummary } from "@mypi/shared";
import { SessionWorkspace } from "../../src/components/SessionWorkspace";
import { useAppStore } from "../../src/store/app-store";
import type { SessionTab } from "../../src/store/notification-link";
import { colors, font } from "../../src/theme";

export default function SessionRoute() {
  const { id, serverId: rawServerId, tab } = useLocalSearchParams<{
    id?: string;
    serverId?: string;
    tab?: string;
  }>();
  const {
    hydrated,
    servers,
    activeServerId,
    client,
    device,
    sessions,
    selectServer,
    onSessionUpdated,
    setViewingSessionId,
    bumpNavEpoch,
  } = useAppStore();

  const requestedServerId =
    typeof rawServerId === "string" && rawServerId.trim() ? rawServerId.trim() : null;
  const targetServerId = requestedServerId ?? activeServerId;
  const targetServer = targetServerId
    ? servers.find((s) => s.id === targetServerId) ?? null
    : null;
  const serverMatches = Boolean(targetServer && activeServerId === targetServer.id);

  const existing = serverMatches ? sessions.find((s) => s.id === id) ?? null : null;
  const [fetched, setFetched] = useState<{ serverId: string; session: SessionSummary } | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [switchingServer, setSwitchingServer] = useState(false);

  const session =
    existing ??
    (serverMatches && fetched && fetched.serverId === targetServerId && fetched.session.id === id
      ? fetched.session
      : null);
  const initialTab: SessionTab = tab === "review" ? "review" : "chat";

  // Enforce route serverId binding: if returning to a history entry from another server,
  // restore that server first or bounce safely to the Inbox (#1).
  useEffect(() => {
    if (!hydrated) return;
    if (requestedServerId && !targetServer) {
      router.replace("/");
      return;
    }
    if (targetServer && activeServerId !== targetServer.id) {
      let cancelled = false;
      setSwitchingServer(true);
      setFetched(null);
      setLoadError(null);
      void selectServer(targetServer.id)
        .catch(() => {
          if (!cancelled) router.replace("/");
        })
        .finally(() => {
          if (!cancelled) setSwitchingServer(false);
        });
      return () => {
        cancelled = true;
      };
    }
    setSwitchingServer(false);
  }, [hydrated, requestedServerId, targetServer, activeServerId, selectServer]);

  useEffect(() => {
    if (!id || !serverMatches) return;
    setViewingSessionId(id);
    return () => setViewingSessionId(null);
  }, [id, serverMatches, setViewingSessionId]);

  useEffect(() => {
    if (!hydrated || !serverMatches || !client || !activeServerId || !id || existing) return;
    const boundServerId = activeServerId;
    let cancelled = false;
    setLoadError(null);
    client
      .getSession(id)
      .then((res) => {
        if (!cancelled) {
          setFetched({ serverId: boundServerId, session: res });
          onSessionUpdated(res, boundServerId);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [hydrated, serverMatches, client, activeServerId, id, existing, onSessionUpdated]);

  const handleBack = () => {
    bumpNavEpoch();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  };

  if (
    !hydrated ||
    switchingServer ||
    (requestedServerId && !serverMatches) ||
    (!session && !loadError && client && serverMatches)
  ) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={colors.textMuted} />
      </View>
    );
  }

  if (!client || !activeServerId || !serverMatches || !session) {
    return (
      <View style={styles.centered}>
        <Text style={styles.errorText}>{loadError || "找不到这个会话"}</Text>
        <Pressable onPress={() => router.replace("/")} style={styles.backBtn}>
          <Text style={styles.backBtnText}>返回收件箱</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <SessionWorkspace
      key={`${activeServerId}:${session.id}`}
      client={client}
      serverId={activeServerId}
      session={session}
      device={device}
      initialTab={initialTab}
      onBack={handleBack}
      onSessionUpdated={(updated) => onSessionUpdated(updated, activeServerId)}
    />
  );
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  errorText: { color: colors.textMuted, fontSize: font.body, textAlign: "center" },
  backBtn: { paddingHorizontal: 14, paddingVertical: 8 },
  backBtnText: { color: colors.accentText, fontSize: font.small, fontWeight: "600" },
});
