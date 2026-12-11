import React, { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  LayoutAnimation,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  UIManager,
  View,
} from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { SessionSummary } from "@mypi/shared";
import { useAppStore } from "../src/store/app-store";
import {
  formatRelativeTime,
  groupSessionsForInbox,
  repoDisplayName,
} from "../src/store/inbox";
import { colors, font, MONO_FONT, radius, space, touch } from "../src/theme";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

export default function InboxScreen() {
  const insets = useSafeAreaInsets();
  const {
    hydrated,
    servers,
    activeServer,
    device,
    sessions,
    loading,
    error,
    actionError,
    clearActionError,
    notifications,
    refreshHub,
    selectServer,
    deleteSession,
    answerQuestionInline,
    bumpNavEpoch,
  } = useAppStore();

  const [serverMenuOpen, setServerMenuOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [answeringKey, setAnsweringKey] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (hydrated && activeServer) {
        void refreshHub();
      }
    }, [hydrated, activeServer, refreshHub]),
  );

  const grouped = useMemo(() => groupSessionsForInbox(sessions), [sessions]);
  const totalActive =
    grouped.needsYou.length +
    grouped.running.length +
    grouped.ready.length +
    grouped.shipped.length;

  const openSession = (session: SessionSummary, tab: "chat" | "review" = "chat") => {
    if (!activeServer) return;
    bumpNavEpoch();
    router.push({
      pathname: "/session/[id]",
      params: { id: session.id, serverId: activeServer.id, tab },
    });
  };

  const handleInlineAnswer = async (session: SessionSummary, choice: string) => {
    const key = `${session.id}:${choice}`;
    if (answeringKey) return;
    setAnsweringKey(key);
    try {
      await answerQuestionInline(session, choice);
    } catch {
      // Error surfaced via store error banner
    } finally {
      setAnsweringKey(null);
    }
  };

  const confirmDelete = (session: SessionSummary) => {
    Alert.alert(
      "删除会话？",
      `「${session.name}」的记录会从服务器移除。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "删除",
          style: "destructive",
          onPress: () => {
            void deleteSession(session).catch(() => {
              // Error already surfaced via actionError banner (#9).
            });
          },
        },
      ],
    );
  };

  const toggleMenu = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setServerMenuOpen((v) => !v);
  };

  const toggleArchived = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setArchivedOpen((v) => !v);
  };

  if (!hydrated) {
    return (
      <View style={[styles.root, styles.centered]}>
        <ActivityIndicator color={colors.textMuted} />
      </View>
    );
  }

  if (servers.length === 0) {
    return (
      <View style={[styles.root, styles.emptyOnboarding, { paddingTop: insets.top + 32 }]}>
        <Text style={styles.brandMark}>MyPi</Text>
        <Text style={styles.onboardingTitle}>连接你的开发机</Text>
        <Text style={styles.onboardingBody}>
          在 Mac mini 或开发机上运行 daemon，扫码即可从手机发起任务、回答问题并发布 Draft PR。
        </Text>
        <Pressable
          onPress={() => router.push("/pair")}
          style={({ pressed }) => [styles.primaryCta, pressed && styles.pressed]}
        >
          <Text style={styles.primaryCtaText}>配对服务器</Text>
        </Pressable>
      </View>
    );
  }

  const online = Boolean(device && !error);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* Minimal Top Bar */}
      <View style={styles.topBar}>
        <Pressable
          onPress={toggleMenu}
          style={({ pressed }) => [styles.serverTrigger, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <View
            style={[
              styles.statusDot,
              { backgroundColor: online ? colors.success : error ? colors.danger : colors.textFaint },
            ]}
          />
          <Text style={styles.serverName} numberOfLines={1}>
            {activeServer?.name ?? "Server"}
          </Text>
          <Text style={styles.chevron}>{serverMenuOpen ? "▴" : "▾"}</Text>
        </Pressable>

        <View style={styles.topActions}>
          {notifications.supported && (
            <Pressable
              onPress={() => { void notifications.toggle(); }}
              disabled={notifications.busy}
              style={({ pressed }) => [
                styles.monitorPill,
                notifications.running && styles.monitorPillActive,
                pressed && styles.pressed,
              ]}
              accessibilityLabel="后台通知监听"
            >
              <View
                style={[
                  styles.miniDot,
                  { backgroundColor: notifications.running ? colors.success : colors.textFaint },
                ]}
              />
              <Text
                style={[
                  styles.monitorPillText,
                  notifications.running && styles.monitorPillTextActive,
                ]}
              >
                {notifications.running ? "监听中" : "通知"}
              </Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => {
              bumpNavEpoch();
              router.push("/new");
            }}
            disabled={!device}
            style={({ pressed }) => [
              styles.newBtn,
              !device && styles.disabled,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.newBtnText}>+ 新建</Text>
          </Pressable>
        </View>
      </View>

      {/* Quiet Server Switcher Drawer */}
      {serverMenuOpen && (
        <View style={styles.serverDrawer}>
          {servers.map((srv) => {
            const active = srv.id === activeServer?.id;
            return (
              <Pressable
                key={srv.id}
                onPress={() => {
                  setServerMenuOpen(false);
                  if (!active) void selectServer(srv.id);
                }}
                style={({ pressed }) => [
                  styles.serverRow,
                  active && styles.serverRowActive,
                  pressed && styles.pressed,
                ]}
              >
                <View
                  style={[
                    styles.miniDot,
                    { backgroundColor: active && online ? colors.success : colors.textFaint },
                  ]}
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.serverRowTitle}>{srv.name}</Text>
                  <Text style={styles.serverRowUrl} numberOfLines={1}>
                    {srv.url}
                  </Text>
                </View>
                {active && <Text style={styles.activeCheck}>当前</Text>}
              </Pressable>
            );
          })}
          <View style={styles.drawerFooter}>
            {notifications.supported && (
              <Text style={styles.drawerHint} numberOfLines={1}>
                {notifications.hint}
              </Text>
            )}
            <Pressable
              onPress={() => {
                setServerMenuOpen(false);
                router.push("/pair");
              }}
              style={({ pressed }) => [styles.manageLink, pressed && styles.pressed]}
            >
              <Text style={styles.manageLinkText}>管理服务器 ›</Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Subtle Action Error Banner (independent of hub refresh, #6) */}
      {actionError && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText} numberOfLines={2}>
            {actionError}
          </Text>
          <Pressable onPress={clearActionError} hitSlop={8}>
            <Text style={styles.errorRetryText}>关闭</Text>
          </Pressable>
        </View>
      )}

      {/* Subtle Hub Error Banner */}
      {(error || notifications.error) && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText} numberOfLines={2}>
            {error || notifications.error}
          </Text>
          <Pressable onPress={() => { void refreshHub(); }} hitSlop={8}>
            <Text style={styles.errorRetryText}>重试</Text>
          </Pressable>
        </View>
      )}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, 16) + 24 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => { void refreshHub(); }}
            tintColor={colors.textMuted}
            colors={[colors.text]}
            progressBackgroundColor={colors.surfaceRaised}
          />
        }
      >
        {!loading && totalActive === 0 && grouped.archived.length === 0 && !error && (
          <View style={styles.emptyInbox}>
            <Text style={styles.emptyTitle}>收件箱为空</Text>
            <Text style={styles.emptySubtitle}>
              点击右上角「+ 新建」在独立 worktree 中启动一个后台任务。
            </Text>
          </View>
        )}

        {/* 1. Needs you */}
        {grouped.needsYou.length > 0 && (
          <View style={styles.section}>
            <SectionTitle label="Needs you" count={grouped.needsYou.length} dotColor={colors.warning} />
            {grouped.needsYou.map((item) => (
              <View key={item.id} style={[styles.card, styles.cardAttention]}>
                <Pressable
                  onPress={() => openSession(item, "chat")}
                  onLongPress={() => confirmDelete(item)}
                  style={({ pressed }) => pressed && styles.pressed}
                >
                  <CardMeta session={item} />
                  <Text style={styles.cardTitle} numberOfLines={2}>
                    {item.name}
                  </Text>
                </Pressable>

                {item.question ? (
                  <View style={styles.questionBox}>
                    <Text style={styles.questionText}>{item.question.text}</Text>
                    {item.question.choices && item.question.choices.length > 0 && (
                      <View style={styles.choicesWrap}>
                        {item.question.choices.map((choice) => {
                          const busy = answeringKey === `${item.id}:${choice}`;
                          return (
                            <Pressable
                              key={choice}
                              disabled={Boolean(answeringKey)}
                              onPress={() => { void handleInlineAnswer(item, choice); }}
                              style={({ pressed }) => [
                                styles.choiceChip,
                                busy && styles.choiceChipBusy,
                                pressed && styles.pressed,
                              ]}
                            >
                              <Text style={styles.choiceChipText}>
                                {busy ? "发送中…" : choice}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>
                ) : (
                  <Pressable
                    onPress={() => openSession(item, "chat")}
                    style={styles.failureStrip}
                  >
                    <Text style={styles.failureText}>上次运行未能完成，点此查看详情</Text>
                    <Text style={styles.chevronDim}>›</Text>
                  </Pressable>
                )}
              </View>
            ))}
          </View>
        )}

        {/* 2. Running */}
        {grouped.running.length > 0 && (
          <View style={styles.section}>
            <SectionTitle label="Running" count={grouped.running.length} dotColor={colors.accent} />
            {grouped.running.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => openSession(item, "chat")}
                onLongPress={() => confirmDelete(item)}
                style={({ pressed }) => [styles.card, pressed && styles.pressed]}
              >
                <CardMeta session={item} rightText="运行中" rightTint={colors.accentText} />
                <Text style={styles.cardTitle} numberOfLines={2}>
                  {item.name}
                </Text>
                <Text style={styles.cardSubtle} numberOfLines={1}>
                  {item.model.modelId} · {item.thinkingLevel}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* 3. Ready to ship */}
        {grouped.ready.length > 0 && (
          <View style={styles.section}>
            <SectionTitle label="Ready to ship" count={grouped.ready.length} dotColor={colors.success} />
            {grouped.ready.map((item) => (
              <View key={item.id} style={styles.card}>
                <Pressable
                  onPress={() => openSession(item, "chat")}
                  onLongPress={() => confirmDelete(item)}
                  style={({ pressed }) => pressed && styles.pressed}
                >
                  <CardMeta session={item} hideBranch={Boolean(item.branch)} />
                  <Text style={styles.cardTitle} numberOfLines={2}>
                    {item.name}
                  </Text>
                </Pressable>
                {item.branch && (
                  <View style={styles.readyActions}>
                    <Text style={styles.branchInline} numberOfLines={1}>
                      {item.baseRef ? `${item.baseRef} → ${item.branch}` : item.branch}
                    </Text>
                    <Pressable
                      onPress={() => openSession(item, "review")}
                      style={({ pressed }) => [styles.reviewBtn, pressed && styles.pressed]}
                    >
                      <Text style={styles.reviewBtnText}>Review & Ship ›</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            ))}
          </View>
        )}

        {/* 4. Shipped */}
        {grouped.shipped.length > 0 && (
          <View style={styles.section}>
            <SectionTitle label="Shipped" count={grouped.shipped.length} dotColor={colors.textMuted} />
            {grouped.shipped.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => openSession(item, "review")}
                onLongPress={() => confirmDelete(item)}
                style={({ pressed }) => [styles.compactRow, pressed && styles.pressed]}
              >
                <View style={{ flex: 1, gap: 3 }}>
                  <CardMeta
                    session={item}
                    rightText={item.prState ? `PR · ${item.prState}` : "Shipped"}
                    rightTint={colors.success}
                  />
                  <Text style={styles.compactTitle} numberOfLines={1}>
                    {item.name}
                  </Text>
                </View>
                <Text style={styles.chevronDim}>›</Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* 5. Archived disclosure */}
        {grouped.archived.length > 0 && (
          <View style={styles.section}>
            <Pressable
              onPress={toggleArchived}
              style={({ pressed }) => [styles.archiveToggle, pressed && styles.pressed]}
            >
              <Text style={styles.archiveToggleText}>
                {archivedOpen ? "▾" : "▸"} Archived ({grouped.archived.length})
              </Text>
            </Pressable>
            {archivedOpen &&
              grouped.archived.map((item) => (
                <Pressable
                  key={item.id}
                  onPress={() => openSession(item, "chat")}
                  onLongPress={() => confirmDelete(item)}
                  style={({ pressed }) => [
                    styles.compactRow,
                    styles.archivedRow,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <CardMeta
                      session={item}
                      rightText={item.prState === "merged" ? "merged" : "archived"}
                    />
                    <Text style={styles.compactTitle} numberOfLines={1}>
                      {item.name}
                    </Text>
                  </View>
                  <Text style={styles.chevronDim}>›</Text>
                </Pressable>
              ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function SectionTitle({
  label,
  count,
  dotColor,
}: {
  label: string;
  count: number;
  dotColor: string;
}) {
  return (
    <View style={styles.sectionHeader}>
      <View style={[styles.sectionDot, { backgroundColor: dotColor }]} />
      <Text style={styles.sectionLabel}>{label}</Text>
      <Text style={styles.sectionCount}>{count}</Text>
    </View>
  );
}

function CardMeta({
  session,
  rightText,
  rightTint,
  hideBranch = false,
}: {
  session: SessionSummary;
  rightText?: string;
  rightTint?: string;
  hideBranch?: boolean;
}) {
  return (
    <View style={styles.metaRow}>
      <Text style={styles.repoText} numberOfLines={1}>
        {repoDisplayName(session)}
      </Text>
      {!hideBranch && session.branch ? (
        <Text style={styles.branchText} numberOfLines={1}>
          {session.branch}
        </Text>
      ) : null}
      <Text style={[styles.timeText, rightTint ? { color: rightTint } : null]}>
        {rightText ?? formatRelativeTime(session.updatedAt)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  centered: { alignItems: "center", justifyContent: "center" },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 10,
  },
  serverTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    maxWidth: "52%",
  },
  statusDot: { width: 7, height: 7, borderRadius: 99 },
  miniDot: { width: 6, height: 6, borderRadius: 99 },
  serverName: { color: colors.text, fontSize: font.small, fontWeight: "600", flexShrink: 1 },
  chevron: { color: colors.textFaint, fontSize: 10 },
  topActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  monitorPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  monitorPillActive: {
    borderColor: colors.successBorder,
  },
  monitorPillText: { color: colors.textMuted, fontSize: font.caption, fontWeight: "500" },
  monitorPillTextActive: { color: colors.text },
  newBtn: {
    height: 34,
    paddingHorizontal: 13,
    borderRadius: radius.pill,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  newBtnText: { color: colors.bg, fontSize: font.small, fontWeight: "600" },
  disabled: { opacity: 0.4 },
  serverDrawer: {
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: 6,
  },
  serverRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: radius.sm,
  },
  serverRowActive: { backgroundColor: colors.surfaceRaised },
  serverRowTitle: { color: colors.text, fontSize: font.small, fontWeight: "600" },
  serverRowUrl: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT },
  activeCheck: { color: colors.accentText, fontSize: font.micro, fontWeight: "600" },
  drawerFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 8,
    marginTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 10,
  },
  drawerHint: { color: colors.textFaint, fontSize: font.micro, flex: 1 },
  manageLink: { paddingVertical: 4 },
  manageLinkText: { color: colors.accentText, fontSize: font.caption, fontWeight: "600" },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
    backgroundColor: colors.dangerSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.dangerBorder,
  },
  errorBannerText: { color: colors.dangerText, fontSize: font.caption, flex: 1 },
  errorRetryText: { color: colors.text, fontSize: font.caption, fontWeight: "600" },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: 22 },
  section: { gap: 8 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 2,
    marginBottom: 2,
  },
  sectionDot: { width: 6, height: 6, borderRadius: 99 },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: font.caption,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  sectionCount: { color: colors.textFaint, fontSize: font.caption, fontFamily: MONO_FONT },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 14,
    gap: 6,
  },
  cardAttention: {
    borderLeftWidth: 2,
    borderLeftColor: colors.warning,
  },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  repoText: { color: colors.textMuted, fontSize: font.caption, fontWeight: "600" },
  branchText: {
    color: colors.textFaint,
    fontSize: font.micro,
    fontFamily: MONO_FONT,
    flex: 1,
  },
  timeText: { color: colors.textFaint, fontSize: font.micro, marginLeft: "auto" },
  cardTitle: { color: colors.text, fontSize: font.body, fontWeight: "600", lineHeight: 21 },
  cardSubtle: { color: colors.textFaint, fontSize: font.caption, fontFamily: MONO_FONT },
  questionBox: {
    marginTop: 6,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 10,
  },
  questionText: { color: colors.textSecondary, fontSize: font.small, lineHeight: 19 },
  choicesWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choiceChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
  },
  choiceChipBusy: { opacity: 0.6 },
  choiceChipText: { color: colors.text, fontSize: font.caption, fontWeight: "500" },
  failureStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  failureText: { color: colors.dangerText, fontSize: font.caption },
  readyActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 6,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: 10,
  },
  branchInline: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT, flex: 1 },
  reviewBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
  },
  reviewBtnText: { color: colors.text, fontSize: font.caption, fontWeight: "600" },
  compactRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  archivedRow: { opacity: 0.65 },
  compactTitle: { color: colors.text, fontSize: font.small, fontWeight: "500" },
  chevronDim: { color: colors.textFaint, fontSize: 18 },
  archiveToggle: { paddingVertical: 6, paddingHorizontal: 2 },
  archiveToggleText: { color: colors.textFaint, fontSize: font.caption, fontWeight: "600" },
  emptyInbox: { paddingVertical: 64, alignItems: "center", gap: 8 },
  emptyTitle: { color: colors.text, fontSize: font.title, fontWeight: "600" },
  emptySubtitle: { color: colors.textMuted, fontSize: font.small, textAlign: "center", maxWidth: 280, lineHeight: 20 },
  emptyOnboarding: { flex: 1, paddingHorizontal: 28, justifyContent: "center", gap: 14 },
  brandMark: { color: colors.textMuted, fontSize: font.small, fontFamily: MONO_FONT, letterSpacing: 1 },
  onboardingTitle: { color: colors.text, fontSize: 26, fontWeight: "700" },
  onboardingBody: { color: colors.textMuted, fontSize: font.body, lineHeight: 22 },
  primaryCta: {
    marginTop: 8,
    height: touch + 4,
    borderRadius: radius.md,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryCtaText: { color: colors.bg, fontSize: font.body, fontWeight: "600" },
  pressed: { opacity: 0.7 },
});
