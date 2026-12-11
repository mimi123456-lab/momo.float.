// lib/chat-offline-cg.ts
// 线下模式（聊天室）自动 CG：每轮回复后根据剧情生成一张双人同框画面，
// 结果以 mediaRef 挂在对应 turn 上，只用于展示，不进入提示词。

import { generateImageFromConfiguredApi } from "./image-generation-service";
import { loadChatOfflineTurns, updateChatOfflineTurn } from "./chat-offline-storage";
import {
    buildAutoCgDescriptionFromText,
    looksLikeContentPolicyError,
    rewriteDescriptionTasteful,
    softenDescriptionForPolicy,
} from "./story-auto-cg";

function clip(value: string, limit: number): string {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length > limit ? text.slice(-limit) : text;
}

const CONTEXT_TURNS = 3;

/** 参考图只负责脸，衣服和动作必须以文字为准，否则会沿用立绘里的穿搭。 */
const REFERENCE_INSTRUCTION = "【参考图用途】参考图只用于锁定两个人的面部特征、发型与发色。服装、配饰、鞋袜、动作、姿势、场景光线一律以文字描述为准，不要沿用参考图中的衣着，不要按参考图摆姿势。";

type CgParams = {
    sessionId: string;
    characterId: string;
    turnId: string;
    userContent: string;
    assistantContent: string;
    signal?: AbortSignal;
};

/** 单次出图；失败时返回 null 并带回错误，交给上层决定是否软化重试。 */
async function tryGenerate(description: string, params: CgParams): Promise<{ mediaRef: string | null; error: unknown }> {
    try {
        const result = await generateImageFromConfiguredApi({
            description,
            characterId: params.characterId,
            appId: "chat",
            useReferenceImage: true,
            includeUserReferenceImage: true,
            extraInstruction: REFERENCE_INSTRUCTION,
            signal: params.signal,
        });
        return { mediaRef: result?.mediaRef || null, error: result ? null : new Error("empty result") };
    } catch (error) {
        return { mediaRef: null, error };
    }
}

/**
 * 生成一张线下 CG 并写回 turn.imageRef。
 * 出图被拦截/失败时依次降级：
 *   1. 原描述
 *   2. 本地软化（直白词换含蓄表达 + 克制光影约束）
 *   3. 模型重写成可过审版本（仅当失败原因为内容审核）
 * 全部失败则这一轮不出图，不影响正文。
 */
export async function generateChatOfflineCg(params: CgParams): Promise<string | null> {
    // 不要在这里查全局 enabled：生图方案可能走「角色 > APP > 全局」绑定，
    // 全局关着但角色绑定方案开着时，线上能出图、线下会被这道前置检查误杀。
    // enabled 的统一判断交给 generateImageFromConfiguredApi（它会先套用绑定再判断）。

    const turns = loadChatOfflineTurns(params.sessionId);
    const currentIndex = turns.findIndex((turn) => turn.id === params.turnId);
    const previousTurns = currentIndex >= 0
        ? turns.slice(Math.max(0, currentIndex - CONTEXT_TURNS), currentIndex)
        : turns.slice(-CONTEXT_TURNS - 1, -1);

    // 上一张画面：优先取最近一轮的 imageDesc，用来延续穿搭与动作。
    const previousDescription = [...previousTurns].reverse().find((turn) => turn.imageDesc)?.imageDesc || "";

    const contextLines = previousTurns
        .map((turn) => [
            turn.userContent ? `用户：${clip(turn.userContent, 200)}` : "",
            turn.assistantContent ? `她：${clip(turn.assistantContent, 400)}` : "",
        ].filter(Boolean).join("\n"))
        .filter(Boolean);

    const digest = [
        contextLines.length ? `【前情】\n${contextLines.join("\n")}` : "",
        `【本轮】\n用户：${clip(params.userContent, 400)}\n她：${clip(params.assistantContent, 1600)}`,
    ].filter(Boolean).join("\n\n");
    if (!digest.trim()) return null;

    const description = await buildAutoCgDescriptionFromText({
        characterId: params.characterId,
        digest,
        previousDescription,
        appId: "chat",
        signal: params.signal,
    });
    if (!description) return null;

    let mediaRef: string | null = null;
    let lastError: unknown = null;

    // 第 1 次：原描述
    ({ mediaRef, error: lastError } = await tryGenerate(description, params));

    // 第 2 次：本地软化
    if (!mediaRef) {
        const softened = softenDescriptionForPolicy(description);
        ({ mediaRef, error: lastError } = await tryGenerate(softened, params));
    }

    // 第 3 次：仅在疑似内容审核拦截时，让模型重写成含蓄版
    if (!mediaRef && looksLikeContentPolicyError(lastError)) {
        const rewritten = await rewriteDescriptionTasteful({
            characterId: params.characterId,
            description,
            appId: "chat",
            signal: params.signal,
        });
        if (rewritten) {
            ({ mediaRef } = await tryGenerate(rewritten, params));
        }
    }

    if (!mediaRef) {
        // 三次都失败要把真实原因抛出去：之前是静默 return null，
        // 界面什么都不显示，排查时根本分不清是"没开"还是"报错"。
        if (lastError) throw (lastError instanceof Error ? lastError : new Error(String(lastError)));
        return null;
    }

    updateChatOfflineTurn(params.sessionId, params.turnId, {
        imageRef: mediaRef,
        imageDesc: description,
    });
    return mediaRef;
}
