import { loadChatSessions } from "./chat-storage";
import { formatChatTimestamp } from "./llm-prompt-assembler";
import { kvGet, kvRemove, kvSet, registerDynamicPrefix } from "./kv-db";

const CHAT_OFFLINE_TURNS_PREFIX = "ai_phone_chat_offline_turns:";
const CHAT_OFFLINE_MIGRATED_SUMMARIES_PREFIX = "ai_phone_chat_offline_migrated_summaries:";
registerDynamicPrefix(CHAT_OFFLINE_TURNS_PREFIX);
registerDynamicPrefix(CHAT_OFFLINE_MIGRATED_SUMMARIES_PREFIX);

export type ChatOfflineTurn = {
    id: string;
    sessionId: string;
    userContent: string;
    assistantContent: string;
    summary: string;
    summaryTag: string;
    rawText?: string;
    reasoningText?: string;
    thinkingText?: string;
    thinkingTag?: string;
    /** 线下模式自动 CG：media-store 引用，仅用于展示，不进提示词 */
    imageRef?: string;
    /** 线下模式自动 CG：本轮画面描述，用于下一轮延续穿搭与动作，不进提示词 */
    imageDesc?: string;
    /** 用户线下发图：dataUrl，写入提示词 user 消息让模型真的看到 */
    userImageDataUrl?: string;
    /** 用户线下发图的短标注，例如 "海边日落" */
    userImageLabel?: string;
    createdAt: string;
};

export type ChatOfflineProjectionEntry = {
    id: string;
    sessionId: string;
    groupSessionId?: string;
    timestamp: string;
    content: string;
};

export type ParsedOfflineResponse = {
    rawText: string;
    content: string;
    summary: string;
    summaryTag: string;
    thinking?: string; // 预设格式 <thinking> 标签内容（与模型 API 原生 reasoning 无关）
    thinkingTag?: string; // 实际用于提取思维链的标签名
};

function storageKey(sessionId: string): string {
    return `${CHAT_OFFLINE_TURNS_PREFIX}${sessionId}`;
}

function migratedSummaryKey(sessionId: string): string {
    return `${CHAT_OFFLINE_MIGRATED_SUMMARIES_PREFIX}${sessionId}`;
}

function loadMigratedSummaryEntries(sessionId: string): ChatOfflineProjectionEntry[] {
    try {
        const parsed = JSON.parse(kvGet(migratedSummaryKey(sessionId)) || "[]") as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item): item is ChatOfflineProjectionEntry => Boolean(
            item && typeof item === "object"
            && typeof (item as ChatOfflineProjectionEntry).id === "string"
            && typeof (item as ChatOfflineProjectionEntry).timestamp === "string"
            && typeof (item as ChatOfflineProjectionEntry).content === "string",
        ));
    } catch {
        return [];
    }
}

/** 清空旧线下正文前，把已有摘要转成独立的短期事件投影。 */
export function preserveChatOfflineSummaries(sessionId: string): number {
    const existing = loadMigratedSummaryEntries(sessionId);
    const known = new Set(existing.map((item) => item.id));
    const additions = loadChatOfflineTurns(sessionId).flatMap((turn): ChatOfflineProjectionEntry[] => {
        const summaryText = compactProjectionText(turn.summary, 500);
        const id = `chat_offline_migrated_${turn.id}`;
        if (!summaryText || known.has(id)) return [];
        return [{
            id,
            sessionId,
            timestamp: turn.createdAt,
            content: `[事件 ${formatChatTimestamp(turn.createdAt)}] ${summaryText}`,
        }];
    });
    if (additions.length) kvSet(migratedSummaryKey(sessionId), JSON.stringify([...existing, ...additions]));
    return additions.length;
}

function createTurnId(): string {
    return `offline_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeTurn(value: unknown): ChatOfflineTurn | null {
    if (!value || typeof value !== "object") return null;
    const item = value as Partial<ChatOfflineTurn>;
    if (typeof item.id !== "string" || typeof item.sessionId !== "string") return null;
    if (typeof item.userContent !== "string" || typeof item.assistantContent !== "string") return null;
    if (typeof item.createdAt !== "string") return null;
    return {
        id: item.id,
        sessionId: item.sessionId,
        userContent: item.userContent,
        assistantContent: item.assistantContent,
        summary: typeof item.summary === "string" ? item.summary : "",
        summaryTag: typeof item.summaryTag === "string" && item.summaryTag.trim() ? item.summaryTag.trim() : "summary",
        rawText: typeof item.rawText === "string" ? item.rawText : undefined,
        reasoningText: typeof item.reasoningText === "string" ? item.reasoningText : undefined,
        thinkingText: typeof item.thinkingText === "string" ? item.thinkingText : undefined,
        thinkingTag: typeof item.thinkingTag === "string" ? item.thinkingTag : undefined,
        createdAt: item.createdAt,
    };
}

export function loadChatOfflineTurns(sessionId: string): ChatOfflineTurn[] {
    try {
        const raw = kvGet(storageKey(sessionId));
        const parsed = raw ? JSON.parse(raw) as unknown : [];
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map(normalizeTurn)
            .filter((turn): turn is ChatOfflineTurn => Boolean(turn))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    } catch {
        return [];
    }
}

export function saveChatOfflineTurns(sessionId: string, turns: ChatOfflineTurn[]): void {
    const normalized = turns
        .map(normalizeTurn)
        .filter((turn): turn is ChatOfflineTurn => Boolean(turn))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    kvSet(storageKey(sessionId), JSON.stringify(normalized));
}

export function clearChatOfflineTurns(sessionId: string): void {
    kvRemove(storageKey(sessionId));
}

export function appendChatOfflineTurn(input: {
    sessionId: string;
    userContent: string;
    assistantContent: string;
    summary: string;
    summaryTag: string;
    rawText?: string;
    reasoningText?: string;
    thinkingText?: string;
    thinkingTag?: string;
}): ChatOfflineTurn {
    // 模型偶尔不吐 summary 标签；这里兜底用正文压缩一句，保证记忆投影不会整轮丢失。
    const fallbackSummary = compactProjectionText(
        [input.userContent, input.assistantContent].filter(Boolean).join(" "),
        180,
    );
    const turn: ChatOfflineTurn = {
        id: createTurnId(),
        sessionId: input.sessionId,
        userContent: input.userContent,
        assistantContent: input.assistantContent,
        summary: input.summary.trim() || fallbackSummary,
        summaryTag: input.summaryTag.trim() || "summary",
        rawText: input.rawText,
        reasoningText: input.reasoningText,
        thinkingText: input.thinkingText,
        thinkingTag: input.thinkingTag,
        createdAt: new Date().toISOString(),
    };
    saveChatOfflineTurns(input.sessionId, [...loadChatOfflineTurns(input.sessionId), turn]);
    return turn;
}

export function updateChatOfflineTurn(
    sessionId: string,
    turnId: string,
    patch: Partial<Pick<ChatOfflineTurn, "userContent" | "assistantContent" | "summary" | "summaryTag" | "rawText" | "reasoningText" | "thinkingText" | "thinkingTag" | "imageRef" | "imageDesc">>,
): ChatOfflineTurn | null {
    let updated: ChatOfflineTurn | null = null;
    const turns = loadChatOfflineTurns(sessionId).map((turn) => {
        if (turn.id !== turnId) return turn;
        updated = {
            ...turn,
            ...patch,
            summaryTag: patch.summaryTag?.trim() || turn.summaryTag || "summary",
        };
        return updated;
    });
    if (updated) saveChatOfflineTurns(sessionId, turns);
    return updated;
}

export function deleteChatOfflineTurn(sessionId: string, turnId: string): ChatOfflineTurn[] {
    const next = loadChatOfflineTurns(sessionId).filter((turn) => turn.id !== turnId);
    saveChatOfflineTurns(sessionId, next);
    return next;
}

export function deleteChatOfflineTurnsFrom(sessionId: string, turnId: string): ChatOfflineTurn[] {
    const turns = loadChatOfflineTurns(sessionId);
    const idx = turns.findIndex((turn) => turn.id === turnId);
    if (idx < 0) return turns;
    const next = turns.slice(0, idx);
    saveChatOfflineTurns(sessionId, next);
    return next;
}

function compactProjectionText(text: string, maxLen: number): string {
    const plain = text
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/[#>*_`-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!plain) return "";
    return plain.length > maxLen ? `${plain.slice(0, maxLen)}...` : plain;
}

export function loadChatOfflineProjectionEntries(
    characterId: string,
    options?: { afterTimestamp?: string; excludeSessionId?: string; chatAccountId?: string | null; includeOfflineSessionIds?: string[] },
): ChatOfflineProjectionEntry[] {
    // 强制纳入的会话（退出线下写记忆时指定当前会话）：不受 excludeSessionId / afterTimestamp 过滤。
    const includeIds = new Set(options?.includeOfflineSessionIds ?? []);
    const sessions = loadChatSessions().filter((session) => {
        if (includeIds.has(session.id)) return true;
        if (session.id === options?.excludeSessionId) return false;
        if (
            options?.chatAccountId !== undefined
            && (session.chatAccountId || null) !== options.chatAccountId
        ) return false;
        if (session.isGroup) return session.participantIds?.includes(characterId);
        return session.contactId === characterId;
    });

    const entries: ChatOfflineProjectionEntry[] = [];
    for (const session of sessions) {
        entries.push(...loadMigratedSummaryEntries(session.id));
        for (const turn of loadChatOfflineTurns(session.id)) {
            // 强制纳入的会话跳过时间过滤，保证「这次线下见面」一定进总结池。
            if (!includeIds.has(session.id) && options?.afterTimestamp && turn.createdAt <= options.afterTimestamp) continue;
            // 老数据可能没有 summary：退回正文摘要，避免历史剧情永远进不了记忆。
            const summaryText = compactProjectionText(turn.summary || turn.assistantContent, 500);
            if (!summaryText) continue;
            const ts = formatChatTimestamp(turn.createdAt);
            entries.push({
                id: `chat_offline_projection_${turn.id}`,
                sessionId: session.id,
                ...(session.isGroup ? { groupSessionId: session.id } : {}),
                timestamp: turn.createdAt,
                content: `[事件 ${ts}] ${summaryText}`,
            });
        }
    }

    return entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * 线上聊天用：把最近几轮线下剧情压缩成一段进度摘要，避免线上角色「不知道剧情在做什么」。
 * 老数据没有 summary 时回退到当轮正文，保证早期剧情也算进去。
 */
export function buildOfflineStoryDigest(sessionId: string, limit = 3): string {
    const turns = loadChatOfflineTurns(sessionId).slice(-limit);
    const lines = turns
        .map(turn => compactProjectionText(turn.summary || turn.assistantContent, 140))
        .filter(Boolean);
    return lines.map((line, index) => `${index + 1}. ${line}`).join("\n");
}

function escapeTagName(tag: string): string {
    return tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractXmlField(rawText: string, tags: string[]): string {
    const candidates = tags
        .map((tag) => tag.trim())
        .filter(Boolean)
        .filter((tag, index, list) => list.indexOf(tag) === index);
    for (const tag of candidates) {
        const escaped = escapeTagName(tag);
        const match = rawText.match(new RegExp(`<${escaped}>([\\s\\S]*?)</${escaped}>`, "i"));
        const content = match?.[1]?.trim();
        if (content) return content;
    }
    return "";
}

function stripXmlField(rawText: string, tag: string): string {
    if (!tag.trim()) return rawText;
    const escaped = escapeTagName(tag.trim());
    return rawText.replace(new RegExp(`<${escaped}>[\\s\\S]*?</${escaped}>`, "gi"), "").trim();
}

/** 从原始输出中提取指定标签包裹的思维链（仅当预设开启标签解析时调用）。
 *  默认标签 thinking 时兼容 thought / think（DeepSeek R1 系模型输出 <think>）。 */
export function extractThinkingTag(rawText: string, tag?: string): string {
    const effective = (tag || "thinking").trim() || "thinking";
    const tags = effective === "thinking" ? ["thinking", "thought", "think"] : [effective];
    return extractXmlField(rawText.trim(), tags).trim();
}

export function parseOfflineResponse(rawText: string, summaryTag: string): ParsedOfflineResponse {
    const trimmed = rawText.trim();
    const effectiveSummaryTag = summaryTag.trim() || "summary";
    const summary = extractXmlField(trimmed, [effectiveSummaryTag, "summary"]);
    let content = extractXmlField(trimmed, ["content"]);
    if (!content) {
        // 无 <content> 标签时回退到剥掉摘要标签后的全文。
        // 关键：必须同时剥掉 [状态栏]...[/状态栏] 块——
        // 否则模型只输出状态栏、没写正文时，状态栏文字会被误当成聊天正文存进去，
        // 表现为「只有状态、生不出正文」。
        content = stripXmlField(stripXmlField(trimmed, effectiveSummaryTag), "summary")
            .replace(/\[状态栏\][\s\S]*?\[\/状态栏\]/g, "")
            .trim();
    }
    return {
        rawText: trimmed,
        content: content.trim(),
        summary: summary.trim(),
        summaryTag: effectiveSummaryTag,
    };
}

// ── 聊天列表用：最后一条线下记录 ─────────────────────────────
// 聊天列表在每次渲染时都会逐会话读取，这里按原始 JSON 串缓存解析结果，
// 避免把整段线下记录反复 parse。
const lastTurnCache = new Map<string, { raw: string; turn: ChatOfflineTurn | null }>();

export function getLastChatOfflineTurn(sessionId: string): ChatOfflineTurn | null {
    let raw = "";
    try {
        raw = kvGet(storageKey(sessionId)) || "";
    } catch {
        return null;
    }
    const cached = lastTurnCache.get(sessionId);
    if (cached && cached.raw === raw) return cached.turn;
    const turns = raw ? loadChatOfflineTurns(sessionId) : [];
    const turn = turns.length ? turns[turns.length - 1] : null;
    lastTurnCache.set(sessionId, { raw, turn });
    return turn;
}

// 线下记录没有普通消息那样的 preview 字段，这里从摘要/正文里压一条出来，
// 并带上「线下」标记，方便在列表里跟线上消息区分。
export function getChatOfflineTurnPreview(turn: ChatOfflineTurn | null): string {
    if (!turn) return "";
    const source = turn.summary.trim() || turn.assistantContent.trim() || turn.userContent.trim();
    const text = compactProjectionText(source, 60);
    return text ? `[线下] ${text}` : "";
}
