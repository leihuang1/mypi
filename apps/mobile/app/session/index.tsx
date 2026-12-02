import React, { useCallback, useRef } from "react";
import { ActivityIndicator, Alert, StyleSheet, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useAppStore } from "../../src/store/app-store";
import { validateNotificationParams } from "../../src/store/notification-link";
import { colors } from "../../src/theme";

/**
 * Single deep-link entry point for mypi://session?serverId=...&sessionId=...&tab=review|chat.
 * Validates parameters against paired servers, replaces this relay screen so Back returns
 * cleanly to the Inbox, and invalidates any in-flight request on blur/unmount (#3, #5).
 */
export default function SessionDeepLinkRoute() {
  const params = useLocalSearchParams<{
    serverId?: string;
    sessionId?: string;
    tab?: string;
  }>();
  const { hydrated, servers, openNotificationTarget, bumpNavEpoch } = useAppStore();
  const pendingRef = useRef(false);

  useFocusEffect(
    useCallback(() => {
      if (!hydrated) return undefined;
      const target = validateNotificationParams(params);
      if (!target || !servers.some((s) => s.id === target.serverId)) {
        router.replace("/");
        return undefined;
      }

      let active = true;
      pendingRef.current = true;

      void openNotificationTarget(target.serverId, target.sessionId, target.tab)
        .then(() => {
          pendingRef.current = false;
        })
        .catch((err) => {
          pendingRef.current = false;
          if (!active) return;
          const message = err instanceof Error ? err.message : "无法打开通知对应的会话";
          Alert.alert("暂时无法打开会话", message);
          router.replace("/");
        });

      return () => {
        active = false;
        if (pendingRef.current) {
          pendingRef.current = false;
          // Invalidate the in-flight notification open if the user navigated away (#5).
          bumpNavEpoch();
        }
      };
    }, [hydrated, params.serverId, params.sessionId, params.tab, servers, openNotificationTarget, bumpNavEpoch]),
  );

  return (
    <View style={styles.root}>
      <ActivityIndicator color={colors.textMuted} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
  },
});
