import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MyPiClient, SendMessageRequest } from "@mypi/shared";

interface FailedSubmissionDraft extends SendMessageRequest {
  error: string;
  /** The question this message answered, even if Retry happens after another question arrives. */
  answers?: number;
}

export interface SessionViewState {
  draft: string;
  failedDraft: FailedSubmissionDraft | null;
  offset: number;
  following: boolean;
  advanceKey: string;
}

export type ChatSubmission = "retry"
  | { draft: string; whenBusy: "steer" | "followUp"; answers?: number }
  | { choice: string; answers?: number };

const STORAGE_KEY = "@mypi/session_views_v1";

export function sessionViewKey(serverId: string, sessionId: string): string {
  return JSON.stringify([serverId, sessionId]);
}

export function createSessionViewStore(storage: Pick<typeof AsyncStorage, "getItem" | "setItem">) {
  const views: Record<string, SessionViewState> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writes = Promise.resolve();

  async function loadSessionViews(): Promise<void> {
    try {
      const raw = await storage.getItem(STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (value && typeof value.draft === "string" && Number.isFinite(value.offset) && typeof value.following === "boolean") {
            views[key] = { ...value, advanceKey: typeof value.advanceKey === "string" ? value.advanceKey : "0" };
          }
        }
      }
    } catch {
      // Local storage failure must not prevent using a session.
    }
  }

  function getSessionView(key: string): SessionViewState {
    return views[key] ?? { draft: "", failedDraft: null, offset: 0, following: true, advanceKey: "0" };
  }

  function saveSessionView(key: string, patch: Partial<SessionViewState>): void {
    views[key] = { ...getSessionView(key), ...patch };
    clearTimeout(timer);
    timer = setTimeout(flushSessionViews, 300);
  }

  function persistSessionViews(): Promise<void> {
    clearTimeout(timer);
    const serialized = JSON.stringify(views);
    const write = writes.then(() => storage.setItem(STORAGE_KEY, serialized));
    writes = write.catch(() => {}); // A failed write must not block later saves.
    return write;
  }

  function flushSessionViews(): Promise<void> {
    return persistSessionViews().catch(() => {
      console.warn("MyPi: session drafts could not be saved to local storage");
    });
  }

  function removeSessionView(serverId: string, sessionId: string): void {
    delete views[sessionViewKey(serverId, sessionId)];
    void flushSessionViews();
  }

  function resolveSessionDraft(key: string, action: "restore" | "dismiss"): string {
    const { draft, failedDraft } = getSessionView(key);
    if (!failedDraft) return draft;
    let text = draft;
    if (action === "restore") text = draft.trim() ? `${failedDraft.content}\n${draft}` : failedDraft.content;
    saveSessionView(key, { draft: text, failedDraft: null });
    return text;
  }

  /** Returns an attempt only if it started. A superseded attempt settles without a result. */
  function submitSessionDraft(serverId: string, sessionId: string, client: Pick<MyPiClient, "sendMessage">, action: ChatSubmission) {
    const key = sessionViewKey(serverId, sessionId);
    const { draft, failedDraft } = getSessionView(key);
    if (action !== "retry" && failedDraft) return;
    const fromEditor = action !== "retry" && "draft" in action;
    const message = action === "retry" ? failedDraft : {
      requestId: `mobile-${sessionId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      content: fromEditor ? action.draft.trim() : action.choice,
      whenBusy: fromEditor ? action.whenBusy : "steer" as const,
      answers: action.answers,
    };
    if (!message?.content) return;
    const { requestId, content, whenBusy, answers } = message;
    const request = { requestId, content, whenBusy };
    // Retry has the same daemon request ID, but its own local attempt identity.
    const pending = { ...request, answers, error: "发送结果尚未确认" };
    const consumeDraft = fromEditor && draft === action.draft;
    saveSessionView(key, { failedDraft: pending, ...(consumeDraft ? { draft: "" } : {}) });
    return deliver();

    async function deliver() {
      let persisted = false;
      try {
        await persistSessionViews();
        persisted = true;
        if (getSessionView(key).failedDraft !== pending) return;
        const sent = await client.sendMessage(sessionId, request);
        if (getSessionView(key).failedDraft !== pending) return;
        saveSessionView(key, { failedDraft: null });
        return { sent, answers };
      } catch (err) {
        if (getSessionView(key).failedDraft !== pending) return;
        const detail = err instanceof Error ? err.message : String(err);
        const failure = { ...pending, error: persisted ? detail : `无法保存消息，本次未发送。请检查设备存储后重试：${detail}` };
        saveSessionView(key, { failedDraft: failure });
        return { failedDraft: failure };
      }
    }
  }

  return { loadSessionViews, getSessionView, saveSessionView, flushSessionViews, removeSessionView, resolveSessionDraft, submitSessionDraft };
}

export const {
  loadSessionViews, getSessionView, saveSessionView, flushSessionViews, removeSessionView, resolveSessionDraft, submitSessionDraft,
} = createSessionViewStore(AsyncStorage);
