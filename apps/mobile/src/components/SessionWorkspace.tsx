import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  type AssistantTranscriptItem,
  createInitialSessionState,
  type DeviceInfo,
  type DirectoryListing,
  type ModelRef,
  type MyPiClient,
  reduceSseFrame,
  type SendMessageRequest,
  type SessionLiveState,
  type SessionSummary,
  type ShipPreview,
  type ThinkingLevel,
  type TranscriptItem,
} from "@mypi/shared";
import { FileBrowserPanel } from "./FileBrowserPanel";
import { GitDiffPanel } from "./GitDiffPanel";
import { MarkdownText } from "./MarkdownText";
import { ToolCallCard } from "./ToolCallCard";
import type { SessionTab } from "../store/notification-link";
import { repoDisplayName } from "../store/inbox";
import {
  type FailedSubmissionDraft,
  restoreFailedDraftToInput,
} from "../store/session-lifecycle";
import {
  flushSessionViews,
  getSessionView,
  persistSessionViews,
  saveSessionView,
  sessionViewKey,
} from "../store/session-view-store";
import { useWorkspaceChanges } from "../store/use-workspace-changes";
import { colors, font, MONO_FONT, radius, space, touch } from "../theme";

const DEFAULT_THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

function formatCompactNumber(n: number): string {
  if (n >= 1_000_000) {
    const v = (n / 1_000_000).toFixed(1);
    return `${v.endsWith(".0") ? v.slice(0, -2) : v}M`;
  }
  if (n >= 1_000) {
    const v = (n / 1_000).toFixed(1);
    return `${v.endsWith(".0") ? v.slice(0, -2) : v}k`;
  }
  return String(n);
}

function toRelativeMention(targetPath: string, baseCwd: string, isDir = false): string {
  const cleanBase = baseCwd.replace(/\/+$/, "");
  let rel = targetPath;
  if (targetPath === cleanBase) {
    rel = ".";
  } else if (targetPath.startsWith(`${cleanBase}/`)) {
    rel = targetPath.slice(cleanBase.length + 1);
  }
  if (isDir && !rel.endsWith("/")) return `@${rel}/`;
  return `@${rel}`;
}

function AssistantMessageBlock({ item }: { item: AssistantTranscriptItem }) {
  const [showThinking, setShowThinking] = useState(false);

  return (
    <View style={styles.assistantBlock}>
      {(item.status === "streaming" || item.status === "aborted" || item.status === "error") && (
        <View style={styles.statusTagRow}>
          {item.status === "streaming" && <Text style={styles.streamingTag}>输出中…</Text>}
          {item.status === "aborted" && <Text style={styles.abortedTag}>已停止</Text>}
          {item.status === "error" && <Text style={styles.errorTag}>运行出错</Text>}
        </View>
      )}

      {item.thinking ? (
        <View style={styles.thinkingBox}>
          <Pressable
            onPress={() => setShowThinking((prev) => !prev)}
            style={styles.thinkingHeader}
          >
            <Text style={styles.thinkingTitle}>
              {showThinking ? "▾" : "▸"} Thinking · {formatCompactNumber(item.thinking.length)} chars
            </Text>
          </Pressable>
          {showThinking && (
            <Text style={styles.thinkingBody} selectable>
              {item.thinking}
            </Text>
          )}
        </View>
      ) : null}

      {item.toolCalls.length > 0 && (
        <View style={styles.toolCallsWrap}>
          {item.toolCalls.map((tc) => (
            <ToolCallCard key={tc.callId} tool={tc} />
          ))}
        </View>
      )}

      {item.text ? (
        <MarkdownText text={item.text} />
      ) : item.status === "streaming" && item.toolCalls.length === 0 ? (
        <Text style={styles.placeholderText}>正在思考…</Text>
      ) : null}

      {item.errorMessage ? (
        <Text style={styles.errorDetailText} selectable>
          {item.errorMessage}
        </Text>
      ) : null}
    </View>
  );
}

export function SessionWorkspace({
  client,
  serverId,
  session,
  device,
  initialTab = "chat",
  onBack,
  onSessionUpdated,
}: {
  client: MyPiClient;
  serverId: string;
  session: SessionSummary;
  device: DeviceInfo | null;
  initialTab?: SessionTab;
  onBack: () => void;
  onSessionUpdated?: (summary: SessionSummary) => void;
}) {
  const insets = useSafeAreaInsets();
  const viewKey = sessionViewKey(serverId, session.id);
  const savedView = getSessionView(viewKey);

  const [liveState, setLiveState] = useState<SessionLiveState>(() =>
    createInitialSessionState(),
  );
  const [connStatus, setConnStatus] = useState<
    "connecting" | "connected" | "reconnecting" | "error"
  >("connecting");
  const [connError, setConnError] = useState<string | null>(null);
  const [dismissedLiveError, setDismissedLiveError] = useState<string | null>(null);
  const [streamGeneration, setStreamGeneration] = useState(0);

  const [activeTab, setActiveTab] = useState<SessionTab>(initialTab);
  const activeTabRef = useRef<SessionTab>(initialTab);
  activeTabRef.current = activeTab;
  const [showChanges, setShowChanges] = useState(false);
  const [showFilesModal, setShowFilesModal] = useState(false);
  const [expandedDiffPath, setExpandedDiffPath] = useState<string | null>(null);

  const [inputText, setInputText] = useState(savedView.draft);
  const inputTextRef = useRef(savedView.draft);
  const [sending, setSending] = useState(false);
  const [failedDraft, setFailedDraft] = useState<FailedSubmissionDraft | null>(
    savedView.failedDraft,
  );
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const [snapshotReady, setSnapshotReady] = useState(false);

  const scrollRef = useRef<ScrollView | null>(null);
  const isNearBottomRef = useRef(savedView.following);
  const restoreScrollRef = useRef(true);
  const attachScroll = useCallback((node: ScrollView | null) => {
    if (node !== scrollRef.current) restoreScrollRef.current = true;
    scrollRef.current = node;
  }, []);
  const userScrollingRef = useRef(false);
  const mountedRef = useRef(true);
  const currentSessionIdRef = useRef(session.id);
  currentSessionIdRef.current = session.id;

  // Compact header utility sheets ("menu" | "rename" | "usage" | "compact" | "reset" | null)
  const [topSheet, setTopSheetState] = useState<
    "menu" | "rename" | "usage" | "compact" | "reset" | null
  >(null);
  const topSheetRef = useRef(topSheet);
  const setTopSheet = (
    next:
      | "menu"
      | "rename"
      | "usage"
      | "compact"
      | "reset"
      | null
      | ((
          prev: "menu" | "rename" | "usage" | "compact" | "reset" | null,
        ) => "menu" | "rename" | "usage" | "compact" | "reset" | null),
  ) => {
    const resolved = typeof next === "function" ? next(topSheetRef.current) : next;
    topSheetRef.current = resolved;
    setTopSheetState(resolved);
  };

  // Bottom trays for composer ("mention" | "model" | null)
  const [bottomTray, setBottomTray] = useState<"mention" | "model" | null>(null);

  const [sessionTitleDraft, setSessionTitleDraft] = useState(session.name);
  const [compactInstructions, setCompactInstructions] = useState("");
  const [resetPrompt, setResetPrompt] = useState("");
  const [controlBusy, setControlBusy] = useState(false);
  const controlBusyRef = useRef(false);
  const [shipPreview, setShipPreview] = useState<ShipPreview | null>(null);
  const [shipPreviewError, setShipPreviewError] = useState<string | null>(null);
  const [shipMessage, setShipMessage] = useState("");
  const shipMessageEditedRef = useRef(false);
  const previewGenRef = useRef(0);

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const summaryGenRef = useRef(0);
  const lastSummaryAtRef = useRef(0);
  const answeredRef = useRef(new Map<number, number | undefined>());
  const withdrawnRef = useRef(new Set<number>());

  const [quickBrowsePath, setQuickBrowsePath] = useState<string>(session.cwd);
  const [quickListing, setQuickListing] = useState<DirectoryListing | null>(null);
  const [quickFilter, setQuickFilter] = useState("");
  const [loadingQuickFiles, setLoadingQuickFiles] = useState(false);

  const updateInputText = (next: string | ((prev: string) => string)) => {
    const value = typeof next === "function" ? next(inputTextRef.current) : next;
    inputTextRef.current = value;
    setInputText(value);
    saveSessionView(viewKey, { draft: value });
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushSessionViews();
    };
  }, []);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, session.id]);

  useEffect(() => {
    setSessionTitleDraft(session.name);
  }, [session.name]);

  const workspace = useWorkspaceChanges(client, session.id, liveState.cwd || session.cwd);

  const claimControl = () => {
    if (controlBusyRef.current) return false;
    controlBusyRef.current = true;
    setControlBusy(true);
    return true;
  };
  const releaseControl = (targetSessionId: string) => {
    controlBusyRef.current = false;
    if (mountedRef.current && currentSessionIdRef.current === targetSessionId) setControlBusy(false);
  };

  /**
   * Apply a summary from the daemon, unless it's older than one already applied.
   */
  const applySummary = (incoming: SessionSummary): SessionSummary | undefined => {
    if (incoming.id !== sessionRef.current.id || incoming.updatedAt < sessionRef.current.updatedAt) return undefined;
    const stale = incoming.question?.id !== undefined && answeredRef.current.has(incoming.question.id);
    if (stale && incoming.updatedAt === sessionRef.current.updatedAt) return undefined;
    const { status, question } = sessionRef.current;
    const updated = stale ? { ...incoming, status, question } : incoming;
    sessionRef.current = updated;
    lastSummaryAtRef.current = Date.now();
    onSessionUpdated?.(updated);
    return updated;
  };

  const appliedLocally = (updated: SessionSummary) => {
    summaryGenRef.current++;
    applySummary(updated);
  };

  const refreshSummary = (attempt = 0) => {
    const targetSessionId = session.id;
    const gen = summaryGenRef.current;
    const current = () => mountedRef.current && currentSessionIdRef.current === targetSessionId;
    const again = () => setTimeout(() => refreshSummary(attempt + 1), 1000 * (attempt + 1));
    lastSummaryAtRef.current = Date.now();
    client.getSession(targetSessionId).then((updated) => {
      if (!current() || gen !== summaryGenRef.current) return;
      if (applySummary(updated)?.status === "running" && attempt < 4) again();
    }).catch((err) => {
      if (!current()) return;
      if (attempt < 4) again();
      else setConnError(`读不到会话的最新状态：${err instanceof Error ? err.message : String(err)}`);
    });
  };

  useEffect(() => {
    if (!session.archivedAt) return;
    previewGenRef.current++;
    setShipPreview(null);
    setShipPreviewError(null);
  }, [session.archivedAt]);

  const openPr = (url: string) => {
    Linking.openURL(url).catch(() => Alert.alert("无法打开链接", url));
  };

  const loadShipPreview = async () => {
    if (!session.branch || session.archivedAt) return;
    const targetSessionId = session.id;
    const gen = ++previewGenRef.current;
    setShipPreviewError(null);
    const current = () =>
      mountedRef.current &&
      currentSessionIdRef.current === targetSessionId &&
      gen === previewGenRef.current;
    try {
      const preview = await client.getShipPreview(targetSessionId);
      if (current()) {
        setShipPreview(preview);
        setShipPreviewError(null);
        if (!shipMessageEditedRef.current) {
          setShipMessage(preview.suggestedMessage);
        }
      }
    } catch (err) {
      if (current()) {
        const message = err instanceof Error ? err.message : String(err);
        setShipPreview(null);
        setShipPreviewError(message);
        setConnError(message);
      }
    }
  };

  // Refresh git diff & Ship preview whenever Review & Ship is active or session run state transitions (#9).
  useEffect(() => {
    if (activeTab !== "review") return;
    workspace.refresh();
    void loadShipPreview();
  }, [
    activeTab,
    session.id,
    session.updatedAt,
    session.archivedAt,
    session.status,
    session.busy,
    session.prUrl,
    liveState.busy,
  ]);

  // Subscribe to SSE durable stream and auto-reconnect on foreground wakeup
  useEffect(() => {
    const unsubscribe = client.subscribeSessionEvents(session.id, {
      onFrame: (frame) => {
        if (frame.type === "snapshot") {
          setSnapshotReady(true);
          if (applySummary(frame.session)?.status === "running") setTimeout(() => refreshSummary(), 800);
        }
        if (frame.type === "events" && frame.events.some((event) => event.type === "run_end")) {
          setTimeout(() => {
            refreshSummary();
            if (activeTabRef.current === "review") void loadShipPreview();
          }, 800);
        }
        const current = sessionRef.current;
        if (
          frame.type === "heartbeat" &&
          current.prUrl &&
          !current.archivedAt &&
          Date.now() - lastSummaryAtRef.current > 60_000
        ) {
          refreshSummary();
        }
        if (
          frame.type === "snapshot" ||
          (frame.type === "events" &&
            frame.events.some((event) => event.type === "tool_execution_end" || event.type === "run_end"))
        ) {
          workspace.refresh();
        }
        setLiveState((prev) => reduceSseFrame(prev, frame));
      },
      onStatusChange: (status, err) => {
        setConnStatus(status);
        setConnError(err ?? null);
      },
    });

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        setStreamGeneration((g) => g + 1);
      } else {
        flushSessionViews();
      }
    });

    return () => {
      unsubscribe();
      appStateSub.remove();
    };
  }, [client, session.id, streamGeneration]);

  const activeModel = liveState.model || session.model;
  const activeThinking = liveState.thinkingLevel || session.thinkingLevel;
  const activeCwd = liveState.cwd || session.cwd;

  useEffect(() => {
    setQuickBrowsePath(activeCwd);
  }, [activeCwd]);

  const lastTranscriptItem = liveState.items[liveState.items.length - 1];
  const transcriptAdvanceKey = useMemo(() => {
    if (!lastTranscriptItem) return "0";
    if (lastTranscriptItem.kind === "assistant") {
      const toolOutLen = lastTranscriptItem.toolCalls.reduce(
        (acc, t) => acc + t.output.length + t.status.length,
        0,
      );
      return `${liveState.items.length}:${lastTranscriptItem.id}:${lastTranscriptItem.status}:${lastTranscriptItem.thinking.length}:${lastTranscriptItem.text.length}:${lastTranscriptItem.toolCalls.length}:${toolOutLen}`;
    }
    return `${liveState.items.length}:${lastTranscriptItem.id}:${lastTranscriptItem.text.length}`;
  }, [liveState.items.length, lastTranscriptItem]);

  useEffect(() => {
    if (!snapshotReady) return;
    if (activeTab === "chat" && !showChanges && isNearBottomRef.current) {
      saveSessionView(viewKey, { advanceKey: transcriptAdvanceKey });
    } else if (transcriptAdvanceKey !== getSessionView(viewKey).advanceKey) {
      setHasNewMessages(true);
    }
  }, [transcriptAdvanceKey, activeTab, snapshotReady, viewKey, showChanges]);

  const scrollToLatest = () => {
    isNearBottomRef.current = true;
    setHasNewMessages(false);
    saveSessionView(viewKey, { following: true, advanceKey: transcriptAdvanceKey });
    scrollRef.current?.scrollToEnd({ animated: false });
  };

  const restoreOrFollowScroll = () => {
    if (!snapshotReady || showChanges || userScrollingRef.current) return;
    if (isNearBottomRef.current) {
      scrollRef.current?.scrollToEnd({ animated: false });
    } else if (restoreScrollRef.current) {
      scrollRef.current?.scrollTo({ y: getSessionView(viewKey).offset, animated: false });
    }
    restoreScrollRef.current = false;
  };

  const modelMeta = useMemo(
    () =>
      device?.models.find(
        (m) => m.provider === activeModel.provider && m.modelId === activeModel.modelId,
      ),
    [device?.models, activeModel.provider, activeModel.modelId],
  );

  const thinkingLevels = useMemo(() => {
    const supported = modelMeta?.thinkingLevels;
    return supported && supported.length > 0 ? supported : DEFAULT_THINKING_LEVELS;
  }, [modelMeta]);

  const contextWindow = modelMeta?.contextWindow || 200_000;
  const contextTokens = liveState.usage.contextTokens || 0;
  const contextPercent = Math.min(100, Math.round((contextTokens / contextWindow) * 100));

  useEffect(() => {
    if (bottomTray !== "mention") return;
    const targetDir = quickBrowsePath || activeCwd;
    let cancelled = false;
    setLoadingQuickFiles(true);
    client
      .listDirs(targetDir, { includeHidden: false })
      .then((res) => {
        if (!cancelled) setQuickListing(res);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingQuickFiles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bottomTray, quickBrowsePath, activeCwd, client]);

  /** `answers`: the question this message answers, taken when it was first sent (a Retry keeps it). */
  const submitMessage = async (request: SendMessageRequest, answers: number | undefined) => {
    const targetSessionId = session.id;
    setSending(true);
    const pending = { ...request, answers, error: "发送结果尚未确认" };
    saveSessionView(viewKey, { failedDraft: pending });
    let persisted = false;
    try {
      await persistSessionViews();
      persisted = true;
      if (getSessionView(viewKey).failedDraft !== pending) return;
      const sent = await client.sendMessage(targetSessionId, request);
      if (getSessionView(viewKey).failedDraft !== pending) return;
      saveSessionView(viewKey, { failedDraft: null });
      const withdrawn =
        (sent?.status === "unanswered" && !sent.placed) ||
        (sent !== undefined && withdrawnRef.current.has(sent.submissionId));
      if (
        answers !== undefined &&
        !withdrawn &&
        mountedRef.current &&
        currentSessionIdRef.current === targetSessionId
      ) {
        answeredRef.current.set(answers, sent?.submissionId);
        if (sessionRef.current.question?.id === answers) {
          applySummary({ ...sessionRef.current, status: "running", question: undefined });
          refreshSummary();
        }
      }
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setFailedDraft(null);
        setConnError(null);
      }
    } catch (err) {
      if (getSessionView(viewKey).failedDraft !== pending) return;
      const detail = err instanceof Error ? err.message : String(err);
      const error = persisted
        ? detail
        : `无法保存消息，本次未发送。请检查设备存储后重试：${detail}`;
      saveSessionView(viewKey, { failedDraft: { ...request, answers, error } });
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setFailedDraft({ ...request, answers, error });
        setConnError(error);
      }
    } finally {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setSending(false);
      }
    }
  };

  const handleSend = async (whenBusy: "steer" | "followUp" = "steer") => {
    const content = inputTextRef.current.trim();
    if (!content || sending || failedDraft) return;
    const requestId = `mobile-${session.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    isNearBottomRef.current = true;
    updateInputText("");
    setBottomTray(null);
    await submitMessage({ requestId, content, whenBusy }, sessionRef.current.question?.id);
  };

  const handleRetryFailedDraft = async () => {
    if (!failedDraft || sending) return;
    const { error, answers, ...request } = failedDraft;
    await submitMessage(request, answers);
  };

  const handleDismissFailedDraft = () => {
    saveSessionView(viewKey, { failedDraft: null });
    setFailedDraft(null);
  };

  const handleRestoreFailedDraft = () => {
    if (!failedDraft || sending) return;
    const restored = restoreFailedDraftToInput(inputTextRef.current, failedDraft);
    updateInputText(restored.inputText);
    handleDismissFailedDraft();
  };

  const handleAbort = async () => {
    const targetSessionId = session.id;
    try {
      await client.abortSession(targetSessionId);
    } catch (err) {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setConnError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleAbortSubmission = async (submissionId: number) => {
    const targetSessionId = session.id;
    try {
      const result = await client.abortSubmission(targetSessionId, submissionId);
      if (result?.status === "aborted") {
        withdrawnRef.current.add(submissionId);
        const withdrawn = [...answeredRef.current].filter(
          ([, submission]) => submission === submissionId,
        );
        for (const [question] of withdrawn) answeredRef.current.delete(question);
        if (withdrawn.length && mountedRef.current && currentSessionIdRef.current === targetSessionId) {
          refreshSummary();
        }
      }
    } catch (err) {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setConnError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleUpdateSessionConfig = async (patch: {
    name?: string;
    model?: ModelRef;
    thinkingLevel?: ThinkingLevel;
    cwd?: string;
    ponytail?: boolean;
  }) => {
    if (!claimControl()) return;
    const targetSessionId = session.id;
    try {
      const updated = await client.updateSession(targetSessionId, patch);
      appliedLocally(updated);
      if (!mountedRef.current || currentSessionIdRef.current !== targetSessionId) return;
      setLiveState((prev) => ({
        ...prev,
        cwd: updated.cwd,
        model: updated.model,
        thinkingLevel: updated.thinkingLevel,
      }));
      if (patch.name) setTopSheet(null);
    } catch (err) {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setConnError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      releaseControl(targetSessionId);
    }
  };

  const handleCompact = async () => {
    if (!claimControl()) return;
    const targetSessionId = session.id;
    try {
      await client.compactSession(targetSessionId, {
        instructions: compactInstructions.trim() || undefined,
      });
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setCompactInstructions("");
        setTopSheet(null);
      }
    } catch (err) {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setConnError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      releaseControl(targetSessionId);
    }
  };

  const handleReset = async () => {
    if (!claimControl()) return;
    const targetSessionId = session.id;
    try {
      await client.resetSession(targetSessionId, {
        handoff: resetPrompt.trim() || undefined,
      });
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setResetPrompt("");
        setTopSheet(null);
      }
    } catch (err) {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setConnError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      releaseControl(targetSessionId);
    }
  };

  const handleShip = async () => {
    // Refuse to Ship until diff status has been loaded at least once (#4).
    if (!shipPreview?.ready || !workspace.info || !claimControl()) return;
    const targetSessionId = session.id;
    try {
      const result = await client.shipSession(targetSessionId, {
        message: shipMessage.trim() || undefined,
      });
      appliedLocally(result.session);
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        shipMessageEditedRef.current = false;
        setTopSheet(null);
        Alert.alert(`已发布到 PR #${result.pr.number}`, result.pr.url, [
          { text: "关闭", style: "cancel" },
          { text: "打开 PR", onPress: () => openPr(result.pr.url) },
        ]);
      }
    } catch (err) {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setConnError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      releaseControl(targetSessionId);
    }
  };

  /** Archive; when the worktree still holds work, say what happens to it and ask first. */
  const handleArchive = async (force = false) => {
    if (!claimControl()) return;
    const targetSessionId = session.id;
    try {
      const result = await client.archiveSession(targetSessionId, { force });
      appliedLocally(result.session);
      if (!mountedRef.current || currentSessionIdRef.current !== targetSessionId) return;
      if (result.archived) {
        setTopSheet(null);
        return;
      }
      const what = [
        result.uncommitted > 0 ? `${result.uncommitted} 个未提交的改动会被丢弃` : "",
        result.ignored > 0 ? `${result.ignored} 个被忽略的文件（如 .env）会被删除` : "",
        result.unpushed > 0
          ? `${result.unpushed} 个未推送的提交会留在本地分支 ${session.branch} 上（游离 HEAD 上的提交留在已包含它们的分支上，否则在 ${session.branch}-detached，名字被占用时加上提交号）`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      Alert.alert("归档这个会话？", `${what}\n归档后会话只能查看。`, [
        { text: "取消", style: "cancel" },
        {
          text: "归档",
          style: "destructive",
          onPress: () => {
            void handleArchive(true);
          },
        },
      ]);
    } catch (err) {
      if (mountedRef.current && currentSessionIdRef.current === targetSessionId) {
        setConnError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      releaseControl(targetSessionId);
    }
  };

  /** Answer the agent's ask_user question with one of its choices. */
  const handleAnswer = async (answer: string) => {
    if (sending || failedDraft) return;
    const requestId = `mobile-${session.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    isNearBottomRef.current = true;
    await submitMessage({ requestId, content: answer, whenBusy: "steer" }, sessionRef.current.question?.id);
  };

  const handleMentionPath = (mentionToken: string) => {
    updateInputText((prev) => {
      const trimmed = prev.trimEnd();
      if (!trimmed) return `${mentionToken} `;
      return `${trimmed} ${mentionToken} `;
    });
    setBottomTray(null);
    setShowFilesModal(false);
    setActiveTab("chat");
  };

  const openFullDiffPanel = () => {
    isNearBottomRef.current = false;
    saveSessionView(viewKey, { following: false });
    Keyboard.dismiss();
    setBottomTray(null);
    setShowChanges(true);
    workspace.refresh();
  };

  const visibleLiveError =
    liveState.lastError && liveState.lastError !== dismissedLiveError
      ? liveState.lastError
      : null;
  const bannerError = connError || visibleLiveError;

  useEffect(() => {
    if (!liveState.lastError || liveState.lastError !== dismissedLiveError) {
      if (dismissedLiveError !== null && liveState.lastError !== dismissedLiveError) {
        setDismissedLiveError(null);
      }
    }
  }, [liveState.lastError, dismissedLiveError]);

  const statusColor =
    connStatus === "connected"
      ? colors.success
      : connStatus === "connecting" || connStatus === "reconnecting"
        ? colors.warning
        : colors.danger;

  const isArchived = Boolean(session.archivedAt);
  const files = workspace.info?.files ?? [];
  const totalAdditions = workspace.info?.summary.totalAdditions ?? 0;
  const totalDeletions = workspace.info?.summary.totalDeletions ?? 0;

  const filteredQuickDirs = useMemo(() => {
    const dirs = quickListing?.dirs ?? [];
    const q = quickFilter.trim().toLowerCase();
    if (!q) return dirs.slice(0, 12);
    return dirs.filter((d) => d.name.toLowerCase().includes(q)).slice(0, 12);
  }, [quickListing?.dirs, quickFilter]);

  const filteredQuickFiles = useMemo(() => {
    const list = quickListing?.files ?? [];
    const q = quickFilter.trim().toLowerCase();
    if (!q) return list.slice(0, 20);
    return list.filter((f) => f.name.toLowerCase().includes(q)).slice(0, 20);
  }, [quickListing?.files, quickFilter]);

  const switchTab = (next: SessionTab) => {
    if (next === activeTabRef.current) return;
    if (activeTabRef.current === "review" && next !== "review") {
      previewGenRef.current++;
    }
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setBottomTray(null);
    activeTabRef.current = next;
    setActiveTab(next);
  };

  const renderTranscriptItem = (item: TranscriptItem) => {
    if (item.kind === "user") {
      return (
        <View key={item.id} style={styles.userBubbleWrap}>
          <View style={styles.userBubble}>
            <Text style={styles.userBubbleText} selectable>
              {item.text}
            </Text>
          </View>
        </View>
      );
    }
    if (item.kind === "assistant") {
      return <AssistantMessageBlock key={item.id} item={item} />;
    }
    return (
      <View key={item.id} style={styles.systemLine}>
        <Text style={styles.systemLineText}>{item.text}</Text>
      </View>
    );
  };

  return (
    <KeyboardAvoidingView
      style={[styles.root, { paddingTop: insets.top }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {/* Branch Header: back, title + repo/branch, ponytail toggle, Archive, overflow */}
      <View style={styles.header}>
        <Pressable
          onPress={onBack}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          accessibilityLabel="返回收件箱"
          hitSlop={6}
        >
          <Text style={styles.backGlyph}>‹</Text>
        </Pressable>

        <Pressable
          style={styles.titleBlock}
          onPress={() => setTopSheet((prev) => (prev === "rename" ? null : "rename"))}
        >
          <View style={styles.titleLine}>
            <View style={[styles.connDot, { backgroundColor: statusColor }]} />
            <Text style={styles.sessionTitle} numberOfLines={1}>
              {session.name}
            </Text>
          </View>
          <Text style={styles.branchSubtitle} numberOfLines={1}>
            {session.branch
              ? `${repoDisplayName(session)} · ${session.branch}`
              : repoDisplayName(session)}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => {
            void handleUpdateSessionConfig({ ponytail: !session.ponytail });
          }}
          disabled={controlBusy || isArchived}
          style={({ pressed }) => [
            styles.headerPill,
            session.ponytail && styles.headerPillOn,
            (controlBusy || isArchived) && styles.disabled,
            pressed && styles.pressed,
          ]}
          accessibilityLabel="切换 Ponytail"
        >
          <Text style={[styles.headerPillText, session.ponytail && styles.headerPillTextOn]}>
            PT
          </Text>
        </Pressable>

        {!isArchived ? (
          <Pressable
            onPress={() => { void handleArchive(); }}
            disabled={controlBusy}
            style={({ pressed }) => [
              styles.headerPill,
              controlBusy && styles.disabled,
              pressed && styles.pressed,
            ]}
            accessibilityLabel="归档会话"
          >
            <Text style={styles.headerPillText}>归档</Text>
          </Pressable>
        ) : (
          <View style={styles.archivedTag}>
            <Text style={styles.archivedTagText}>已归档</Text>
          </View>
        )}

        <Pressable
          onPress={() => setTopSheet((prev) => (prev === "menu" ? null : "menu"))}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          accessibilityLabel="更多操作"
        >
          <Text style={styles.moreGlyph}>···</Text>
        </Pressable>
      </View>

      {/* Clean 2-Way Segmented Bar: Conversation | Review & Ship */}
      <View style={styles.segmentWrap}>
        <View style={styles.segmentTrack}>
          <Pressable
            onPress={() => switchTab("chat")}
            style={[styles.segmentItem, activeTab === "chat" && styles.segmentItemActive]}
          >
            <Text style={[styles.segmentText, activeTab === "chat" && styles.segmentTextActive]}>
              Conversation
            </Text>
          </Pressable>

          <Pressable
            onPress={() => switchTab("review")}
            style={[styles.segmentItem, activeTab === "review" && styles.segmentItemActive]}
          >
            <Text style={[styles.segmentText, activeTab === "review" && styles.segmentTextActive]}>
              Review & Ship
            </Text>
            {session.prUrl ? (
              <View style={styles.segBadgeGreen}>
                <Text style={styles.segBadgeGreenText}>PR</Text>
              </View>
            ) : files.length > 0 ? (
              <View style={styles.segBadge}>
                <Text style={styles.segBadgeText}>{files.length}</Text>
              </View>
            ) : null}
          </Pressable>
        </View>
      </View>

      {/* Header Popover Sheets (Menu / Rename / Usage / Compact / Reset) */}
      {topSheet === "menu" && (
        <View style={styles.popover}>
          <View style={styles.menuRow}>
            <Pressable
              style={styles.menuItem}
              onPress={() => setTopSheet("rename")}
            >
              <Text style={styles.menuItemText}>重命名</Text>
            </Pressable>
            <Pressable
              style={styles.menuItem}
              onPress={() => setTopSheet("usage")}
            >
              <Text style={styles.menuItemText}>上下文 {contextPercent}%</Text>
            </Pressable>
            <Pressable
              style={styles.menuItem}
              onPress={() => setTopSheet("compact")}
            >
              <Text style={styles.menuItemText}>Compact</Text>
            </Pressable>
            <Pressable
              style={styles.menuItem}
              onPress={() => setTopSheet("reset")}
            >
              <Text style={styles.menuItemText}>Reset</Text>
            </Pressable>
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setTopSheet(null);
                setShowFilesModal(true);
              }}
            >
              <Text style={styles.menuItemText}>文件浏览</Text>
            </Pressable>
          </View>
        </View>
      )}

      {topSheet === "rename" && (
        <View style={styles.popover}>
          <View style={styles.popoverHead}>
            <Text style={styles.popoverTitle}>重命名会话</Text>
            <Pressable onPress={() => setTopSheet(null)}>
              <Text style={styles.popoverClose}>关闭</Text>
            </Pressable>
          </View>
          <View style={styles.inlineFormRow}>
            <TextInput
              value={sessionTitleDraft}
              onChangeText={setSessionTitleDraft}
              placeholder="会话名称"
              placeholderTextColor={colors.textFaint}
              style={styles.popoverInput}
            />
            <Pressable
              onPress={() => { void handleUpdateSessionConfig({ name: sessionTitleDraft.trim() }); }}
              disabled={controlBusy || !sessionTitleDraft.trim()}
              style={styles.popoverPrimaryBtn}
            >
              <Text style={styles.popoverPrimaryText}>保存</Text>
            </Pressable>
          </View>
        </View>
      )}

      {(topSheet === "usage" || topSheet === "compact" || topSheet === "reset") && (
        <View style={styles.popover}>
          <View style={styles.popoverHead}>
            <Text style={styles.popoverTitle}>
              {topSheet === "compact"
                ? "压缩上下文"
                : topSheet === "reset"
                  ? "重置上下文"
                  : "上下文与用量"}
            </Text>
            <Pressable onPress={() => setTopSheet(null)}>
              <Text style={styles.popoverClose}>关闭</Text>
            </Pressable>
          </View>
          <Text style={styles.popoverMeta}>
            Context {formatCompactNumber(contextTokens)} / {formatCompactNumber(contextWindow)} ({contextPercent}%)
            {liveState.usage.totalCost > 0 ? ` · $${liveState.usage.totalCost.toFixed(3)}` : ""}
          </Text>
          {topSheet === "compact" && (
            <View style={styles.inlineFormRow}>
              <TextInput
                value={compactInstructions}
                onChangeText={setCompactInstructions}
                placeholder="可选压缩说明…"
                placeholderTextColor={colors.textFaint}
                style={styles.popoverInput}
              />
              <Pressable onPress={() => { void handleCompact(); }} disabled={controlBusy} style={styles.popoverPrimaryBtn}>
                <Text style={styles.popoverPrimaryText}>Compact</Text>
              </Pressable>
            </View>
          )}
          {topSheet === "reset" && (
            <View style={styles.inlineFormRow}>
              <TextInput
                value={resetPrompt}
                onChangeText={setResetPrompt}
                placeholder="可选交接说明…"
                placeholderTextColor={colors.textFaint}
                style={styles.popoverInput}
              />
              <Pressable onPress={() => { void handleReset(); }} disabled={controlBusy} style={styles.popoverPrimaryBtn}>
                <Text style={styles.popoverPrimaryText}>Reset</Text>
              </Pressable>
            </View>
          )}
        </View>
      )}

      {bannerError && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText} numberOfLines={3}>
            {bannerError}
          </Text>
          <Pressable
            onPress={() => {
              if (connError) setConnError(null);
              else if (liveState.lastError) setDismissedLiveError(liveState.lastError);
            }}
            hitSlop={8}
          >
            <Text style={styles.errorDismiss}>×</Text>
          </Pressable>
        </View>
      )}

      {/* TAB 1: CONVERSATION */}
      {activeTab === "chat" ? (
        <View style={styles.body}>
          <ScrollView
            ref={attachScroll}
            style={styles.scroll}
            contentContainerStyle={styles.chatContent}
            keyboardShouldPersistTaps="handled"
            onScrollBeginDrag={() => {
              userScrollingRef.current = true;
            }}
            onScrollEndDrag={() => {
              userScrollingRef.current = false;
            }}
            onMomentumScrollBegin={() => {
              userScrollingRef.current = true;
            }}
            onMomentumScrollEnd={() => {
              userScrollingRef.current = false;
            }}
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              const distFromBottom =
                contentSize.height - (contentOffset.y + layoutMeasurement.height);
              if (!snapshotReady || restoreScrollRef.current) return;
              saveSessionView(viewKey, { offset: Math.max(0, contentOffset.y) });
              if (userScrollingRef.current || Platform.OS === "web") {
                const near = distFromBottom < 80;
                isNearBottomRef.current = near;
                if (near && hasNewMessages) setHasNewMessages(false);
                saveSessionView(viewKey, {
                  offset: Math.max(0, contentOffset.y),
                  following: near,
                  ...(near ? { advanceKey: transcriptAdvanceKey } : {}),
                });
              }
            }}
            scrollEventThrottle={32}
            onLayout={restoreOrFollowScroll}
            onContentSizeChange={restoreOrFollowScroll}
          >
            {liveState.items.length === 0 ? (
              <View style={styles.emptyChat}>
                <Text style={styles.emptyChatText}>
                  {snapshotReady ? "发送指令开始工作" : "正在同步会话…"}
                </Text>
              </View>
            ) : (
              liveState.items.map(renderTranscriptItem)
            )}

            {liveState.inbox.length > 0 && (
              <View style={styles.queuedBox}>
                <Text style={styles.queuedLabel}>排队中 ({liveState.inbox.length})</Text>
                {liveState.inbox.map((q) => (
                  <View key={q.id} style={styles.queuedRow}>
                    <Text style={styles.queuedText} numberOfLines={1}>
                      {q.text || `[${q.mode}]`}
                    </Text>
                    <Pressable
                      onPress={() => { void handleAbortSubmission(q.id); }}
                      hitSlop={8}
                    >
                      <Text style={styles.queuedWithdraw}>撤回</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            )}
          </ScrollView>

          {hasNewMessages && (
            <Pressable onPress={scrollToLatest} style={styles.jumpLatestBtn}>
              <Text style={styles.jumpLatestText}>回到最新 ↓</Text>
            </Pressable>
          )}

          {/* Docked ask_user prompt card */}
          {session.question && !isArchived && (
            <View style={styles.questionDock}>
              <View style={styles.questionHeadRow}>
                <View style={styles.warnDot} />
                <Text style={styles.questionDockLabel}>需要你回答</Text>
              </View>
              <Text style={styles.questionDockText}>{session.question.text}</Text>
              {session.question.choices && session.question.choices.length > 0 && (
                <View style={styles.choiceRow}>
                  {session.question.choices.map((choice) => (
                    <Pressable
                      key={choice}
                      disabled={sending || Boolean(failedDraft)}
                      onPress={() => { void handleAnswer(choice); }}
                      style={({ pressed }) => [
                        styles.choicePill,
                        (sending || Boolean(failedDraft)) && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.choicePillText}>{choice}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          )}

          {/* Failed submission recovery */}
          {failedDraft && (
            <View style={styles.failedBar}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.failedTitle}>消息未确认送达</Text>
                <Text style={styles.failedReason} numberOfLines={2}>
                  {failedDraft.error}
                </Text>
              </View>
              <Pressable onPress={() => { void handleRetryFailedDraft(); }} style={styles.failedAction}>
                <Text style={styles.failedActionText}>重试</Text>
              </Pressable>
              <Pressable onPress={handleRestoreFailedDraft} style={styles.failedAction}>
                <Text style={styles.failedActionMuted}>编辑</Text>
              </Pressable>
              <Pressable onPress={handleDismissFailedDraft} hitSlop={8}>
                <Text style={styles.failedActionMuted}>×</Text>
              </Pressable>
            </View>
          )}

          {/* Inline Composer Trays (@ mention / Model switcher) */}
          {bottomTray === "model" && device && (
            <View style={styles.tray}>
              <View style={styles.popoverHead}>
                <Text style={styles.popoverTitle}>模型与思考强度</Text>
                <Pressable onPress={() => setBottomTray(null)}>
                  <Text style={styles.popoverClose}>完成</Text>
                </Pressable>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pillRow}>
                {device.models.map((m) => {
                  const active =
                    activeModel.provider === m.provider && activeModel.modelId === m.modelId;
                  return (
                    <Pressable
                      key={`${m.provider}/${m.modelId}`}
                      onPress={() => {
                        void handleUpdateSessionConfig({
                          model: { provider: m.provider, modelId: m.modelId },
                        });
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
              <View style={styles.choiceRow}>
                {thinkingLevels.map((lvl) => {
                  const active = activeThinking === lvl;
                  return (
                    <Pressable
                      key={lvl}
                      onPress={() => {
                        void handleUpdateSessionConfig({ thinkingLevel: lvl });
                      }}
                      style={[styles.pill, active && styles.pillActive]}
                    >
                      <Text style={[styles.pillText, active && styles.pillTextActive]}>
                        {lvl}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}

          {bottomTray === "mention" && (
            <View style={styles.tray}>
              <View style={styles.popoverHead}>
                <Text style={styles.popoverTitle}>插入 @ 文件引用</Text>
                <Pressable onPress={() => setBottomTray(null)}>
                  <Text style={styles.popoverClose}>关闭</Text>
                </Pressable>
              </View>
              <TextInput
                value={quickFilter}
                onChangeText={setQuickFilter}
                placeholder="筛选当前目录…"
                placeholderTextColor={colors.textFaint}
                style={styles.popoverInput}
              />
              {loadingQuickFiles ? (
                <ActivityIndicator color={colors.textMuted} style={{ paddingVertical: 10 }} />
              ) : (
                <ScrollView style={{ maxHeight: 160 }} contentContainerStyle={{ gap: 4 }}>
                  {filteredQuickDirs.map((d) => (
                    <Pressable
                      key={d.path}
                      onPress={() => handleMentionPath(toRelativeMention(d.path, activeCwd, true))}
                      style={styles.mentionRow}
                    >
                      <Text style={styles.mentionText}>{d.name}/</Text>
                    </Pressable>
                  ))}
                  {filteredQuickFiles.map((f) => (
                    <Pressable
                      key={f.path}
                      onPress={() => handleMentionPath(toRelativeMention(f.path, activeCwd, false))}
                      style={styles.mentionRow}
                    >
                      <Text style={styles.mentionText}>{f.name}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              )}
            </View>
          )}

          {/* Minimal Bottom Composer */}
          {!isArchived ? (
            <View style={[styles.composerWrap, { paddingBottom: Math.max(insets.bottom, 10) }]}>
              <View style={styles.composerMetaBar}>
                <Pressable
                  onPress={() => setBottomTray((t) => (t === "model" ? null : "model"))}
                  style={styles.metaChip}
                >
                  <Text style={styles.metaChipText} numberOfLines={1}>
                    {activeModel.modelId} · {activeThinking}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setBottomTray((t) => (t === "mention" ? null : "mention"))}
                  style={styles.metaChip}
                >
                  <Text style={styles.metaChipText}>@ 文件</Text>
                </Pressable>
                <Pressable
                  onPress={() => setTopSheet((t) => (t === "usage" ? null : "usage"))}
                  style={[styles.metaChip, { marginLeft: "auto" }]}
                >
                  <Text style={styles.metaChipText}>{contextPercent}%</Text>
                </Pressable>
              </View>

              <View style={styles.composerRow}>
                <TextInput
                  value={inputText}
                  onChangeText={updateInputText}
                  multiline
                  placeholder={
                    liveState.busy
                      ? "输入以 Steer 或排队…"
                      : session.question
                        ? "或输入自定义回答…"
                        : "发送消息…"
                  }
                  placeholderTextColor={colors.textFaint}
                  style={styles.composerInput}
                />
                {liveState.busy ? (
                  <View style={styles.busyActionGroup}>
                    {inputText.trim().length > 0 && (
                      <>
                        <Pressable
                          disabled={sending || Boolean(failedDraft)}
                          onPress={() => { void handleSend("steer"); }}
                          style={({ pressed }) => [
                            styles.sendBtn,
                            (sending || Boolean(failedDraft)) && styles.disabled,
                            pressed && styles.pressed,
                          ]}
                        >
                          <Text style={styles.sendBtnText}>{sending ? "…" : "Steer"}</Text>
                        </Pressable>
                        <Pressable
                          disabled={sending || Boolean(failedDraft)}
                          onPress={() => { void handleSend("followUp"); }}
                          style={({ pressed }) => [
                            styles.queueBtn,
                            (sending || Boolean(failedDraft)) && styles.disabled,
                            pressed && styles.pressed,
                          ]}
                        >
                          <Text style={styles.queueBtnText}>Queue</Text>
                        </Pressable>
                      </>
                    )}
                    <Pressable
                      onPress={() => { void handleAbort(); }}
                      style={({ pressed }) => [styles.stopBtn, pressed && styles.pressed]}
                      accessibilityLabel="停止运行"
                    >
                      <Text style={styles.stopBtnText}>停止</Text>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable
                    disabled={sending || !inputText.trim() || Boolean(failedDraft)}
                    onPress={() => { void handleSend("steer"); }}
                    style={({ pressed }) => [
                      styles.sendBtn,
                      (sending || !inputText.trim() || Boolean(failedDraft)) && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.sendBtnText}>{sending ? "…" : "发送"}</Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : (
            <View style={[styles.archivedBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
              <Text style={styles.archivedBarText}>会话已归档 · 仅可查看历史记录</Text>
            </View>
          )}
        </View>
      ) : (
        /* TAB 2: REVIEW & SHIP */
        <View style={styles.body}>
          <View style={styles.reviewTopStrip}>
            <Text style={styles.reviewRefText} numberOfLines={1}>
              {session.baseRef ? `${session.baseRef} → ${session.branch}` : activeCwd}
            </Text>
            <View style={styles.reviewRightControls}>
              {files.length > 0 && (
                <Text style={styles.diffSummaryMono}>
                  <Text style={{ color: colors.success }}>+{totalAdditions}</Text>
                  {" "}
                  <Text style={{ color: colors.danger }}>−{totalDeletions}</Text>
                </Text>
              )}
              <Pressable
                onPress={openFullDiffPanel}
                hitSlop={6}
                style={({ pressed }) => [styles.quietAction, pressed && styles.pressed]}
              >
                <Text style={styles.quietActionText}>全屏</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  workspace.refresh();
                  void loadShipPreview();
                }}
                hitSlop={8}
                style={({ pressed }) => [styles.quietAction, pressed && styles.pressed]}
              >
                <Text style={styles.quietActionText}>↻</Text>
              </Pressable>
            </View>
          </View>

          {workspace.info && workspace.stale && (
            <View style={styles.staleBanner}>
              <Text style={styles.staleBannerText} numberOfLines={2}>
                暂未更新（读取失败，显示上次缓存）{workspace.error ? `：${workspace.error}` : ""}
              </Text>
              <Pressable onPress={workspace.refresh} hitSlop={8}>
                <Text style={styles.staleRetryText}>重试</Text>
              </Pressable>
            </View>
          )}

          <ScrollView style={styles.scroll} contentContainerStyle={styles.reviewListContent}>
            {!workspace.info && workspace.stale ? (
              <View style={styles.emptyReview}>
                <Text style={styles.emptyReviewTitle}>无法读取工作区改动</Text>
                <Text style={styles.emptyReviewSub}>
                  {workspace.error || "Git 状态获取失败，当前无法确认工作区内容。"}
                </Text>
                <Pressable
                  onPress={workspace.refresh}
                  style={({ pressed }) => [styles.retryPillBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.retryPillText}>重新加载</Text>
                </Pressable>
              </View>
            ) : !workspace.info && workspace.loading ? (
              <View style={styles.emptyReview}>
                <ActivityIndicator color={colors.textMuted} />
                <Text style={styles.emptyReviewSub}>正在读取工作区改动…</Text>
              </View>
            ) : files.length === 0 ? (
              <View style={styles.emptyReview}>
                <Text style={styles.emptyReviewTitle}>暂无文本改动</Text>
                <Text style={styles.emptyReviewSub}>
                  {shipPreview && (shipPreview.uncommitted > 0 || shipPreview.unpushed > 0)
                    ? "存在二进制、权限或已提交变更，可直接确认下方 Ship 信息。"
                    : "工作区改动和分支提交会汇总展示在这里。"}
                </Text>
              </View>
            ) : (
              files.map((file) => {
                const expanded = expandedDiffPath === file.path;
                const name = file.path.split("/").pop() || file.path;
                const dir = file.path.slice(0, Math.max(0, file.path.length - name.length)).replace(/\/$/, "");
                return (
                  <View key={file.path} style={styles.diffCard}>
                    <Pressable
                      onPress={() => {
                        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                        setExpandedDiffPath(expanded ? null : file.path);
                      }}
                      style={styles.diffCardHeader}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.diffFileName} numberOfLines={1}>
                          {name}
                        </Text>
                        {dir ? (
                          <Text style={styles.diffFileDir} numberOfLines={1} ellipsizeMode="middle">
                            {dir}
                          </Text>
                        ) : null}
                      </View>
                      <Text style={styles.diffStatus}>{file.status}</Text>
                      <Text style={styles.diffAdd}>+{file.additions}</Text>
                      <Text style={styles.diffDel}>−{file.deletions}</Text>
                      <Text style={styles.diffChevron}>{expanded ? "▾" : "▸"}</Text>
                    </Pressable>

                    {expanded && (
                      <View style={styles.diffBody}>
                        {(file.diff ? file.diff.split(/\r?\n/) : ["(无文本差异)"]).map((line, i) => {
                          const isHeader =
                            line.startsWith("+++") ||
                            line.startsWith("---") ||
                            line.startsWith("diff ") ||
                            line.startsWith("index ");
                          const lineStyle = isHeader
                            ? styles.diffHeaderLine
                            : line.startsWith("@@")
                              ? styles.diffHunkLine
                              : line.startsWith("+")
                                ? styles.diffAddLine
                                : line.startsWith("-")
                                  ? styles.diffDelLine
                                  : styles.diffContextLine;
                          return (
                            <Text key={i} selectable style={[styles.diffCodeLine, lineStyle]}>
                              {line || " "}
                            </Text>
                          );
                        })}
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>

          {/* Docked Ship Card */}
          <View style={[styles.shipDock, { paddingBottom: Math.max(insets.bottom, 14) }]}>
            {isArchived ? (
              <Text style={styles.archivedBarText}>
                会话已归档{session.prUrl ? ` · PR (${session.prState ?? "closed"})` : ""}
              </Text>
            ) : !session.branch ? (
              <View style={styles.shipNoteRow}>
                <Text style={styles.shipHint}>当前目录非 Git worktree，不支持 Ship。</Text>
              </View>
            ) : (
              <>
                {session.prUrl && (
                  <Pressable
                    onPress={() => openPr(session.prUrl!)}
                    style={({ pressed }) => [styles.prLinkCard, pressed && styles.pressed]}
                  >
                    <View style={styles.prDot} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.prLinkTitle}>
                        Draft PR ({session.prState ?? "open"})
                      </Text>
                      <Text style={styles.prLinkUrl} numberOfLines={1}>
                        {session.prUrl}
                      </Text>
                    </View>
                    <Text style={styles.prLinkOpen}>打开 ↗</Text>
                  </Pressable>
                )}

                {shipPreviewError ? (
                  <View style={styles.shipErrorRow}>
                    <Text style={styles.shipErrorText} numberOfLines={2}>
                      无法获取 Ship 状态：{shipPreviewError}
                    </Text>
                    <Pressable onPress={() => { void loadShipPreview(); }} hitSlop={8}>
                      <Text style={styles.staleRetryText}>重试</Text>
                    </Pressable>
                  </View>
                ) : !shipPreview ? (
                  <View style={styles.shipLoadingRow}>
                    <ActivityIndicator size="small" color={colors.textMuted} />
                    <Text style={styles.shipHint}>正在检查分支状态…</Text>
                  </View>
                ) : shipPreview.ready ? (
                  <View style={{ gap: 10 }}>
                    <View style={styles.shipMetaRow}>
                      <Text style={styles.shipHint}>
                        {shipPreview.uncommitted} 个未提交 · {shipPreview.unpushed} 个未推送
                      </Text>
                      <Text style={styles.shipBranchTag}>{session.branch}</Text>
                    </View>
                    <TextInput
                      value={shipMessage}
                      onChangeText={(value) => {
                        shipMessageEditedRef.current = true;
                        setShipMessage(value);
                      }}
                      placeholder="Commit & Draft PR title"
                      placeholderTextColor={colors.textFaint}
                      style={styles.commitInput}
                    />
                    {!workspace.info && (
                      <Text style={workspace.stale ? styles.shipErrorText : styles.shipHint}>
                        {workspace.stale
                          ? "Diff 读取失败，请先点击上方「重新加载」核对改动后再 Ship。"
                          : "正在读取工作区改动，加载完成后即可 Ship…"}
                      </Text>
                    )}
                    <Pressable
                      onPress={() => { void handleShip(); }}
                      disabled={controlBusy || !workspace.info}
                      style={({ pressed }) => [
                        styles.shipBtn,
                        (controlBusy || !workspace.info) && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      {controlBusy ? (
                        <ActivityIndicator color={colors.bg} />
                      ) : (
                        <Text style={styles.shipBtnText}>
                          {session.prUrl ? "推送更新到 PR" : "Ship Draft PR"}
                        </Text>
                      )}
                    </Pressable>
                  </View>
                ) : (
                  <Text style={styles.shipHint}>
                    {shipPreview.reason || "当前没有待发布的改动"}
                  </Text>
                )}
              </>
            )}
          </View>
        </View>
      )}

      {/* Full-Screen Single-Column Diff Modal (ported GitDiffPanel) */}
      <GitDiffPanel
        info={workspace.info}
        stale={workspace.stale}
        visible={showChanges}
        onClose={() => setShowChanges(false)}
        onRefresh={workspace.refresh}
      />

      {/* Full File Browser Modal (when opened from overflow menu) */}
      {showFilesModal && (
        <View style={[styles.filesOverlay, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <Text style={[styles.sessionTitle, { flex: 1, paddingHorizontal: 10 }]}>
              工作区文件
            </Text>
            <Pressable onPress={() => setShowFilesModal(false)} style={styles.headerPill}>
              <Text style={styles.headerPillText}>关闭</Text>
            </Pressable>
          </View>
          <View style={{ flex: 1, padding: 12 }}>
            <FileBrowserPanel
              client={client}
              initialPath={activeCwd}
              startDirs={device?.startDirs}
              sessionCwd={activeCwd}
              showFiles={true}
              fullHeight={true}
              onSetSessionCwd={
                isArchived
                  ? undefined
                  : async (newCwd) => {
                      await handleUpdateSessionConfig({ cwd: newCwd });
                    }
              }
              onMentionPath={(token) => handleMentionPath(token)}
            />
          </View>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 8,
    gap: 6,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  backGlyph: { color: colors.text, fontSize: 26, fontWeight: "300", marginTop: -2 },
  moreGlyph: { color: colors.textMuted, fontSize: 16, fontWeight: "700" },
  titleBlock: { flex: 1, minWidth: 0, gap: 2 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  connDot: { width: 6, height: 6, borderRadius: 99 },
  sessionTitle: { color: colors.text, fontSize: font.body, fontWeight: "600", flexShrink: 1 },
  branchSubtitle: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT },
  headerPill: {
    height: 30,
    paddingHorizontal: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  headerPillOn: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  headerPillText: { color: colors.textMuted, fontSize: font.micro, fontWeight: "600" },
  headerPillTextOn: { color: colors.accentText },
  archivedTag: {
    height: 28,
    paddingHorizontal: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    justifyContent: "center",
  },
  archivedTagText: { color: colors.textFaint, fontSize: font.micro, fontWeight: "600" },
  segmentWrap: {
    paddingHorizontal: space.lg,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  segmentTrack: {
    flexDirection: "row",
    padding: 3,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  segmentItem: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 32,
    borderRadius: 6,
  },
  segmentItemActive: { backgroundColor: colors.surfaceHover },
  segmentText: { color: colors.textMuted, fontSize: font.small, fontWeight: "500" },
  segmentTextActive: { color: colors.text, fontWeight: "600" },
  segBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
  },
  segBadgeText: { color: colors.textSecondary, fontSize: 10, fontFamily: MONO_FONT, fontWeight: "600" },
  segBadgeGreen: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: colors.successSoft,
  },
  segBadgeGreenText: { color: colors.success, fontSize: 10, fontFamily: MONO_FONT, fontWeight: "700" },
  popover: {
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: space.lg,
    paddingVertical: 12,
    gap: 10,
  },
  popoverHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  popoverTitle: { color: colors.text, fontSize: font.small, fontWeight: "600" },
  popoverClose: { color: colors.accentText, fontSize: font.caption, fontWeight: "600" },
  popoverMeta: { color: colors.textMuted, fontSize: font.caption, fontFamily: MONO_FONT },
  inlineFormRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  popoverInput: {
    flex: 1,
    height: 38,
    backgroundColor: colors.surfaceSunken,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    paddingHorizontal: 10,
    color: colors.text,
    fontSize: font.small,
  },
  popoverPrimaryBtn: {
    height: 38,
    paddingHorizontal: 14,
    borderRadius: radius.sm,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  popoverPrimaryText: { color: colors.bg, fontSize: font.caption, fontWeight: "600" },
  menuRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  menuItem: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  menuItemText: { color: colors.textSecondary, fontSize: font.caption, fontWeight: "500" },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: space.lg,
    paddingVertical: 9,
    backgroundColor: colors.dangerSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.dangerBorder,
  },
  errorBannerText: { color: colors.dangerText, fontSize: font.caption, flex: 1 },
  errorDismiss: { color: colors.dangerText, fontSize: 18, paddingHorizontal: 4 },
  body: { flex: 1 },
  scroll: { flex: 1 },
  chatContent: { paddingHorizontal: space.lg, paddingVertical: space.lg, gap: 18 },
  emptyChat: { paddingVertical: 64, alignItems: "center" },
  emptyChatText: { color: colors.textFaint, fontSize: font.small },
  userBubbleWrap: { alignItems: "flex-end" },
  userBubble: {
    maxWidth: "86%",
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  userBubbleText: { color: colors.text, fontSize: font.body, lineHeight: 22 },
  assistantBlock: { gap: 10 },
  statusTagRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  streamingTag: { color: colors.accentText, fontSize: font.micro, fontWeight: "600" },
  abortedTag: { color: colors.textFaint, fontSize: font.micro, fontWeight: "600" },
  errorTag: { color: colors.dangerText, fontSize: font.micro, fontWeight: "600" },
  thinkingBox: {
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  thinkingHeader: { paddingHorizontal: 12, paddingVertical: 8 },
  thinkingTitle: { color: colors.textFaint, fontSize: font.caption, fontFamily: MONO_FONT },
  thinkingBody: {
    paddingHorizontal: 12,
    paddingBottom: 10,
    color: colors.textMuted,
    fontSize: font.caption,
    lineHeight: 18,
  },
  toolCallsWrap: { gap: 6 },
  placeholderText: { color: colors.textFaint, fontSize: font.small },
  errorDetailText: {
    color: colors.dangerText,
    fontSize: font.caption,
    fontFamily: MONO_FONT,
    backgroundColor: colors.dangerSoft,
    padding: 10,
    borderRadius: radius.sm,
  },
  systemLine: { alignItems: "center", paddingVertical: 4 },
  systemLineText: { color: colors.textFaint, fontSize: font.micro },
  queuedBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 12,
    gap: 6,
  },
  queuedLabel: { color: colors.textMuted, fontSize: font.micro, fontWeight: "600" },
  queuedRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  queuedText: { color: colors.textSecondary, fontSize: font.caption, flex: 1 },
  queuedWithdraw: { color: colors.dangerText, fontSize: font.caption, fontWeight: "600" },
  jumpLatestBtn: {
    position: "absolute",
    right: 16,
    bottom: 118,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceHover,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
  },
  jumpLatestText: { color: colors.text, fontSize: font.caption, fontWeight: "600" },
  questionDock: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    borderLeftWidth: 2,
    borderLeftColor: colors.warning,
    paddingHorizontal: space.lg,
    paddingVertical: 12,
    gap: 8,
  },
  questionHeadRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  warnDot: { width: 6, height: 6, borderRadius: 99, backgroundColor: colors.warning },
  questionDockLabel: { color: colors.warning, fontSize: font.caption, fontWeight: "600" },
  questionDockText: { color: colors.text, fontSize: font.small, lineHeight: 20 },
  choiceRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choicePill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
  },
  choicePillText: { color: colors.text, fontSize: font.caption, fontWeight: "500" },
  failedBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
    backgroundColor: colors.dangerSoft,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.dangerBorder,
  },
  failedTitle: { color: colors.dangerText, fontSize: font.caption, fontWeight: "600" },
  failedReason: { color: colors.textMuted, fontSize: font.micro },
  failedAction: { paddingHorizontal: 8, paddingVertical: 6 },
  failedActionText: { color: colors.text, fontSize: font.caption, fontWeight: "600" },
  failedActionMuted: { color: colors.textMuted, fontSize: font.caption },
  tray: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingHorizontal: space.lg,
    paddingVertical: 12,
    gap: 10,
  },
  pillRow: { gap: 8 },
  pill: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  pillActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  pillText: { color: colors.textMuted, fontSize: font.caption, fontFamily: MONO_FONT },
  pillTextActive: { color: colors.accentText, fontWeight: "600" },
  mentionRow: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.xs,
    backgroundColor: colors.surfaceSunken,
  },
  mentionText: { color: colors.textSecondary, fontSize: font.caption, fontFamily: MONO_FONT },
  composerWrap: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingHorizontal: space.md,
    paddingTop: 8,
    gap: 8,
  },
  composerMetaBar: { flexDirection: "row", alignItems: "center", gap: 6 },
  metaChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.xs,
    backgroundColor: colors.surfaceRaised,
  },
  metaChipText: { color: colors.textMuted, fontSize: font.micro, fontFamily: MONO_FONT },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  composerInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    backgroundColor: colors.surfaceSunken,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: font.body,
  },
  sendBtn: {
    height: 42,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  sendBtnText: { color: colors.bg, fontSize: font.small, fontWeight: "600" },
  busyActionGroup: { flexDirection: "row", alignItems: "center", gap: 6 },
  queueBtn: {
    height: 42,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  queueBtnText: { color: colors.text, fontSize: font.small, fontWeight: "600" },
  stopBtn: {
    height: 42,
    paddingHorizontal: 13,
    borderRadius: radius.md,
    backgroundColor: colors.danger,
    alignItems: "center",
    justifyContent: "center",
  },
  stopBtnText: { color: "#fff", fontSize: font.small, fontWeight: "600" },
  staleBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: space.lg,
    paddingVertical: 9,
    backgroundColor: colors.warningSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.warningBorder,
  },
  staleBannerText: { color: colors.warning, fontSize: font.caption, flex: 1 },
  staleRetryText: { color: colors.text, fontSize: font.caption, fontWeight: "600" },
  retryPillBtn: {
    marginTop: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
  },
  retryPillText: { color: colors.text, fontSize: font.caption, fontWeight: "600" },
  shipErrorRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  shipErrorText: { color: colors.dangerText, fontSize: font.caption, flex: 1 },
  archivedBar: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 12,
    alignItems: "center",
  },
  archivedBarText: { color: colors.textFaint, fontSize: font.caption },
  reviewTopStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 10,
  },
  reviewRefText: { color: colors.textMuted, fontSize: font.caption, fontFamily: MONO_FONT, flex: 1 },
  reviewRightControls: { flexDirection: "row", alignItems: "center", gap: 10 },
  diffSummaryMono: { fontSize: font.caption, fontFamily: MONO_FONT, fontWeight: "600" },
  quietAction: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.xs,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  quietActionText: { color: colors.textMuted, fontSize: font.caption },
  reviewListContent: { padding: space.lg, gap: 10, paddingBottom: 24 },
  emptyReview: { paddingVertical: 56, alignItems: "center", gap: 6 },
  emptyReviewTitle: { color: colors.text, fontSize: font.body, fontWeight: "600" },
  emptyReviewSub: { color: colors.textFaint, fontSize: font.caption, textAlign: "center" },
  diffCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  diffCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  diffFileName: { color: colors.text, fontSize: font.small, fontFamily: MONO_FONT, fontWeight: "500" },
  diffFileDir: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT },
  diffStatus: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT },
  diffAdd: { color: colors.success, fontSize: font.caption, fontFamily: MONO_FONT },
  diffDel: { color: colors.danger, fontSize: font.caption, fontFamily: MONO_FONT },
  diffChevron: { color: colors.textFaint, fontSize: font.caption, width: 14, textAlign: "center" },
  diffBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surfaceSunken,
    paddingVertical: 8,
  },
  diffCodeLine: { fontFamily: MONO_FONT, fontSize: 12, lineHeight: 19, paddingHorizontal: 12 },
  diffHeaderLine: { color: colors.textFaint },
  diffHunkLine: { color: colors.accentText, backgroundColor: "rgba(91, 141, 239, 0.08)", paddingVertical: 3 },
  diffAddLine: { color: "#b6f0d3", backgroundColor: "rgba(59, 201, 139, 0.10)" },
  diffDelLine: { color: "#f7aba6", backgroundColor: "rgba(229, 96, 90, 0.10)" },
  diffContextLine: { color: colors.textMuted },
  shipDock: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingHorizontal: space.lg,
    paddingTop: 12,
    gap: 10,
  },
  shipNoteRow: { paddingVertical: 4 },
  shipLoadingRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  shipMetaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  shipHint: { color: colors.textMuted, fontSize: font.caption },
  shipBranchTag: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT },
  commitInput: {
    height: 44,
    backgroundColor: colors.surfaceSunken,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: font.small,
    fontFamily: MONO_FONT,
  },
  shipBtn: {
    height: touch,
    borderRadius: radius.sm,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  shipBtnText: { color: colors.bg, fontSize: font.small, fontWeight: "600" },
  prLinkCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.successBorder,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  prDot: { width: 7, height: 7, borderRadius: 99, backgroundColor: colors.success },
  prLinkTitle: { color: colors.text, fontSize: font.small, fontWeight: "600" },
  prLinkUrl: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT },
  prLinkOpen: { color: colors.accentText, fontSize: font.caption, fontWeight: "600" },
  filesOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.bg,
    zIndex: 40,
  },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
});
