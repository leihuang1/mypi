import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  DeviceInfo,
  ModelRef,
  MyPiClient,
  SessionSummary,
  ThinkingLevel,
} from "@mypi/shared";
import { FileBrowserPanel } from "../src/components/FileBrowserPanel";
import { useAppStore } from "../src/store/app-store";
import { colors, font, MONO_FONT, radius, space, touch } from "../src/theme";

const DEFAULT_THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
];

interface PendingCreation {
  serverId: string;
  session: SessionSummary;
  requestId: string;
  prompt: string;
}

export default function NewSessionRoute() {
  const insets = useSafeAreaInsets();
  const {
    hydrated,
    activeServerId,
    activeServer,
    client,
    device,
    loading,
    onSessionCreated,
    onSessionUpdated,
    getNavEpoch,
    bumpNavEpoch,
  } = useAppStore();

  // Wait for store hydration and device config before initializing form defaults (#8).
  if (!hydrated || (activeServer && !device && loading)) {
    return (
      <View style={[styles.root, styles.centered, { paddingTop: insets.top }]}>
        <ActivityIndicator color={colors.textMuted} />
      </View>
    );
  }

  if (!client || !device || !activeServerId) {
    return (
      <View style={[styles.root, styles.centered, { paddingTop: insets.top }]}>
        <Text style={styles.mutedText}>未连接到服务器</Text>
        <Pressable onPress={() => router.replace("/")} style={styles.ghostBtn}>
          <Text style={styles.ghostBtnText}>返回收件箱</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <NewSessionForm
      key={`${activeServerId}:${device.uid}`}
      serverId={activeServerId}
      client={client}
      device={device}
      onSessionCreated={onSessionCreated}
      onSessionUpdated={onSessionUpdated}
      getNavEpoch={getNavEpoch}
      bumpNavEpoch={bumpNavEpoch}
    />
  );
}

function NewSessionForm({
  serverId,
  client,
  device,
  onSessionCreated,
  onSessionUpdated,
  getNavEpoch,
  bumpNavEpoch,
}: {
  serverId: string;
  client: MyPiClient;
  device: DeviceInfo;
  onSessionCreated: (created: SessionSummary, sourceServerId: string, sourceEpoch?: number) => void;
  onSessionUpdated: (updated: SessionSummary, sourceServerId: string) => void;
  getNavEpoch: () => number;
  bumpNavEpoch: () => number;
}) {
  const insets = useSafeAreaInsets();
  const [currentDir, setCurrentDir] = useState<string>(device.startDirs[0] || "");
  const [selectedModel, setSelectedModel] = useState<ModelRef>(device.defaultModel);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>(
    device.defaultThinkingLevel || "high",
  );
  const [ponytail, setPonytail] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [sessionName, setSessionName] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingSession, setPendingSession] = useState<SessionSummary | null>(null);

  const mountedRef = useRef(true);
  const createReqIdRef = useRef(0);
  const sourceEpochRef = useRef(getNavEpoch());
  const pendingCreateRef = useRef<PendingCreation | null>(null);
  /** Idempotency key reused across retries if POST /v1/sessions drops its response (#3). */
  const createRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      createReqIdRef.current += 1;
    };
  }, []);

  const modelSummary = useMemo(
    () =>
      device.models.find(
        (m) =>
          m.provider === selectedModel.provider &&
          m.modelId === selectedModel.modelId,
      ),
    [device.models, selectedModel],
  );

  const thinkingLevels = useMemo(() => {
    const supported = modelSummary?.thinkingLevels;
    return supported && supported.length > 0 ? supported : DEFAULT_THINKING_LEVELS;
  }, [modelSummary]);

  const handleClose = () => {
    createReqIdRef.current += 1;
    bumpNavEpoch();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  };

  const handleCreate = async () => {
    if (creating) return;
    if (!currentDir.trim()) {
      setError("请选择一个项目目录。");
      return;
    }
    const reqId = ++createReqIdRef.current;
    const epoch = sourceEpochRef.current;
    const targetServerId = serverId;
    const trimmedPrompt = prompt.trim();

    setCreating(true);
    setError(null);
    try {
      let created: SessionSummary;
      let requestId: string;

      const existing =
        pendingCreateRef.current && pendingCreateRef.current.serverId === targetServerId
          ? pendingCreateRef.current
          : null;

      if (existing) {
        // Retry path: never create a duplicate session; reuse existing sessionId and requestId (#1).
        created = existing.session;
        requestId =
          trimmedPrompt === existing.prompt
            ? existing.requestId
            : `mobile-init-${created.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        if (trimmedPrompt) {
          pendingCreateRef.current = {
            serverId: targetServerId,
            session: created,
            requestId,
            prompt: trimmedPrompt,
          };
        }
      } else {
        const derivedName =
          sessionName.trim() ||
          (trimmedPrompt ? trimmedPrompt.split(/\r?\n/)[0].slice(0, 48) : undefined);

        if (!createRequestIdRef.current) {
          createRequestIdRef.current = `mobile-create-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        }

        created = await client.createSession({
          requestId: createRequestIdRef.current,
          name: derivedName,
          cwd: currentDir.trim(),
          model: selectedModel,
          thinkingLevel,
          ponytail,
        });
        createRequestIdRef.current = null;

        // Record the created session immediately for this server so it isn't lost on retry or cancel.
        onSessionUpdated(created, targetServerId);

        // Check cancellation BEFORE sending the first prompt so cancelling never launches a run (#1).
        if (!mountedRef.current || createReqIdRef.current !== reqId) return;

        requestId = `mobile-init-${created.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        if (trimmedPrompt) {
          pendingCreateRef.current = {
            serverId: targetServerId,
            session: created,
            requestId,
            prompt: trimmedPrompt,
          };
          setPendingSession(created);
        }
      }

      if (trimmedPrompt) {
        await client.sendMessage(created.id, {
          requestId,
          content: trimmedPrompt,
          whenBusy: "steer",
        });
      }

      if (!mountedRef.current || createReqIdRef.current !== reqId) return;
      pendingCreateRef.current = null;
      setPendingSession(null);
      onSessionCreated(
        trimmedPrompt ? { ...created, status: "running", busy: true } : created,
        targetServerId,
        epoch,
      );
    } catch (err) {
      if (!mountedRef.current || createReqIdRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current && createReqIdRef.current === reqId) {
        setCreating(false);
      }
    }
  };

  const handleOpenPendingSession = () => {
    const existing = pendingCreateRef.current;
    if (!existing) return;
    pendingCreateRef.current = null;
    setPendingSession(null);
    onSessionCreated(existing.session, existing.serverId, sourceEpochRef.current);
  };

  return (
    <KeyboardAvoidingView
      style={[styles.root, { paddingTop: insets.top }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {/* Header */}
      <View style={styles.header}>
        <Pressable
          onPress={handleClose}
          style={({ pressed }) => [styles.cancelBtn, pressed && styles.pressed]}
        >
          <Text style={styles.cancelText}>取消</Text>
        </Pressable>
        <Text style={styles.headerTitle}>新建任务</Text>
        <View style={{ width: 48 }} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(insets.bottom, 16) + 28 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {/* 1. First prompt */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>任务说明</Text>
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            multiline
            placeholder="输入首条指令（留空则仅创建空会话）…"
            placeholderTextColor={colors.textFaint}
            style={styles.promptInput}
          />
          {!pendingSession && (
            <TextInput
              value={sessionName}
              onChangeText={setSessionName}
              placeholder="可选标题（默认取首行指令）"
              placeholderTextColor={colors.textFaint}
              style={styles.titleInput}
            />
          )}
        </View>

        {/* 2. Repository / folder picker (locked once session already created on retry) */}
        {!pendingSession && (
          <View style={styles.section}>
            <View style={styles.sectionRow}>
              <Text style={styles.sectionLabel}>项目目录</Text>
              <Text style={styles.selectedPath} numberOfLines={1} ellipsizeMode="middle">
                {currentDir || "未选择"}
              </Text>
            </View>
            <View style={styles.browserCard}>
              <FileBrowserPanel
                client={client}
                initialPath={currentDir || undefined}
                startDirs={device.startDirs}
                showFiles={false}
                onSelectDirectory={(dirPath) => setCurrentDir(dirPath)}
              />
            </View>
          </View>
        )}

        {/* 3. Model, thinking effort, ponytail */}
        {!pendingSession && (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>模型</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.pillRow}
            >
              {device.models.map((m) => {
                const active =
                  selectedModel.provider === m.provider &&
                  selectedModel.modelId === m.modelId;
                return (
                  <Pressable
                    key={`${m.provider}/${m.modelId}`}
                    onPress={() => {
                      setSelectedModel({ provider: m.provider, modelId: m.modelId });
                      if (m.thinkingLevels.length > 0 && !m.thinkingLevels.includes(thinkingLevel)) {
                        setThinkingLevel(m.thinkingLevels[m.thinkingLevels.length - 1]);
                      }
                    }}
                    style={[styles.pill, active && styles.pillActive]}
                  >
                    <Text style={[styles.pillText, active && styles.pillTextActive]}>
                      {m.modelId}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <Text style={[styles.sectionLabel, { marginTop: 10 }]}>思考强度</Text>
            <View style={styles.wrapRow}>
              {thinkingLevels.map((lvl) => {
                const active = thinkingLevel === lvl;
                return (
                  <Pressable
                    key={lvl}
                    onPress={() => setThinkingLevel(lvl)}
                    style={[styles.pill, active && styles.pillActive]}
                  >
                    <Text style={[styles.pillText, active && styles.pillTextActive]}>
                      {lvl}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              onPress={() => setPonytail((v) => !v)}
              style={styles.toggleRow}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleTitle}>Ponytail</Text>
                <Text style={styles.toggleHint}>保持改动最小且完整</Text>
              </View>
              <View style={[styles.switchPill, ponytail && styles.switchPillOn]}>
                <Text style={[styles.switchText, ponytail && styles.switchTextOn]}>
                  {ponytail ? "ON" : "OFF"}
                </Text>
              </View>
            </Pressable>
          </View>
        )}

        {pendingSession && (
          <View style={styles.pendingCard}>
            <Text style={styles.pendingTitle}>会话已创建：{pendingSession.name}</Text>
            <Text style={styles.pendingSub}>
              首条指令尚未确认送达。点击下方按钮将使用同一 requestId 重发，不会重复建会话。
            </Text>
          </View>
        )}

        {error && <Text style={styles.errorText}>{error}</Text>}

        <Pressable
          onPress={() => { void handleCreate(); }}
          disabled={creating || !currentDir.trim()}
          style={({ pressed }) => [
            styles.submitBtn,
            (creating || !currentDir.trim()) && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          {creating ? (
            <ActivityIndicator color={colors.bg} />
          ) : (
            <Text style={styles.submitText}>
              {pendingSession
                ? prompt.trim()
                  ? "重试发送首条指令"
                  : "进入已创建会话"
                : prompt.trim()
                  ? "创建并开始运行"
                  : "创建会话"}
            </Text>
          )}
        </Pressable>

        {pendingSession && !creating && (
          <Pressable
            onPress={handleOpenPendingSession}
            style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryBtnText}>直接打开该会话</Text>
          </Pressable>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  centered: { alignItems: "center", justifyContent: "center", gap: 12 },
  mutedText: { color: colors.textMuted, fontSize: font.body },
  ghostBtn: { paddingHorizontal: 14, paddingVertical: 8 },
  ghostBtnText: { color: colors.accentText, fontSize: font.small, fontWeight: "600" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  cancelBtn: { minWidth: 48, minHeight: 36, justifyContent: "center" },
  cancelText: { color: colors.textMuted, fontSize: font.body },
  headerTitle: { color: colors.text, fontSize: font.title, fontWeight: "600" },
  scroll: { flex: 1 },
  content: { padding: space.lg, gap: 20 },
  section: { gap: 8 },
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  sectionLabel: { color: colors.textMuted, fontSize: font.caption, fontWeight: "600" },
  selectedPath: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT, flex: 1, textAlign: "right" },
  promptInput: {
    minHeight: 104,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    padding: 14,
    color: colors.text,
    fontSize: font.body,
    lineHeight: 22,
    textAlignVertical: "top",
  },
  titleInput: {
    height: 42,
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: font.small,
  },
  browserCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
    padding: 8,
  },
  pillRow: { gap: 8, paddingVertical: 2 },
  wrapRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  pillActive: {
    backgroundColor: colors.surfaceHover,
    borderColor: colors.accent,
  },
  pillText: { color: colors.textMuted, fontSize: font.caption, fontFamily: MONO_FONT },
  pillTextActive: { color: colors.text, fontWeight: "600" },
  toggleRow: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  toggleTitle: { color: colors.text, fontSize: font.small, fontWeight: "600" },
  toggleHint: { color: colors.textFaint, fontSize: font.caption, marginTop: 2 },
  switchPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSunken,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
  },
  switchPillOn: { backgroundColor: colors.accentSoft, borderColor: colors.accentBorder },
  switchText: { color: colors.textFaint, fontSize: font.micro, fontWeight: "700" },
  switchTextOn: { color: colors.accentText },
  pendingCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.warningBorder,
    borderLeftWidth: 2,
    borderLeftColor: colors.warning,
    padding: 12,
    gap: 4,
  },
  pendingTitle: { color: colors.text, fontSize: font.small, fontWeight: "600" },
  pendingSub: { color: colors.textMuted, fontSize: font.caption, lineHeight: 18 },
  errorText: { color: colors.dangerText, fontSize: font.caption },
  submitBtn: {
    height: touch + 4,
    borderRadius: radius.md,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  submitText: { color: colors.bg, fontSize: font.body, fontWeight: "600" },
  secondaryBtn: {
    height: touch,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: { color: colors.textSecondary, fontSize: font.small, fontWeight: "600" },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
});
