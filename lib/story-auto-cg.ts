// lib/story-auto-cg.ts
// 自动 CG 的画面描述生成：读一段剧情文本，让模型总结成一条可直接生图的画面描述。
// 目前只服务线下模式（聊天室），剧情 App 不使用自动 CG。

import {
    loadApiConfigs,
    loadBindingConfig,
    loadPresets,
    resolveBinding,
} from "./settings-storage";
import type { ApiConfig, PresetConfig } from "./settings-types";
import { loadCharacters } from "./character-storage";
import { sendLLMRequestPreferStream, ChatEngineError } from "./chat-engine";
import type { LLMMessage } from "./llm-prompt-assembler";

const AUTO_CG_SYSTEM_PROMPT = [
    "你是影视分镜师。请阅读最近一段剧情，写一条用于 AI 绘图的画面描述。",
    "要求：",
    "1. 必须是双人同框：画面里同时出现「她」和「用户」两个人，两个不同的真人，正脸清晰、五官正常、比例正常，不要混脸、不要只画一个人。",
    "2. 只写这一瞬间正在发生的画面：地点、时间与光线、两人的姿势与相对位置、手在做什么、表情、视线方向。",
    "3. 必须先锁定两人的当前穿搭，再写动作。分别写出「她」和「用户」身上每一件可见衣物：颜色 + 款式 + 材质，逐件列，不许省略、不许用「穿着」「搭配」一笔带过。",
    "4. 穿搭与动作只能取自剧情：剧情里已经穿着的衣服、正在做的动作，必须原样延续；剧情写明换了衣服或换了动作，才允许变。剧情没写的部分，沿用最近剧情里已出现的穿着与状态，不许凭空换装、不许跳到下一个动作。",
    "5. 场景一致：地点、时间、光线、天气必须与当前剧情一致，不得切换到没有发生过的场景。",
    "6. 一句大白话，120—200 字，中文。",
    "7. 不要对白，不要心理描写，不要「画面中」「这张图」这类元话语，不要分点，不要加引号。",
    "只输出这条描述本身。",
].join("\n");

function resolveStoryApi(characterId: string, appId: "story" | "chat" = "chat"): { apiConfig: ApiConfig; preset: PresetConfig | null; characterName: string } {
    const character = loadCharacters().find((item) => item.id === characterId);
    if (!character) throw new ChatEngineError(`Character not found: ${characterId}`);
    const binding = resolveBinding(loadBindingConfig(), characterId, appId);
    if (!binding.apiConfigId) throw new ChatEngineError(`No API Configuration bound for ${character.name}.`);
    const apiConfig = loadApiConfigs().find((item) => item.id === binding.apiConfigId);
    if (!apiConfig) throw new ChatEngineError(`API Configuration not found for ${character.name}.`);
    const presets = loadPresets();
    const preset = binding.presetId
        ? presets.find((item) => item.id === binding.presetId) || null
        : null;
    return { apiConfig, preset, characterName: character.name };
}

/** 让模型读一段剧情文本，总结出一条可用于生图的画面描述。失败返回空串。 */
export async function buildAutoCgDescriptionFromText(params: {
    characterId: string;
    digest: string;
    previousDescription?: string;
    appId?: "story" | "chat";
    signal?: AbortSignal;
}): Promise<string> {
    const digest = String(params.digest || "").trim();
    if (!digest) return "";
    const { apiConfig, preset, characterName } = resolveStoryApi(params.characterId, params.appId || "chat");
    const previous = String(params.previousDescription || "").trim();
    const llmMessages: LLMMessage[] = [
        { role: "system", content: AUTO_CG_SYSTEM_PROMPT },
        {
            role: "user",
            content: [
                previous ? `上一张画面（用于延续穿搭与动作，剧情没变就保持一致）：\n${previous}\n` : "",
                `最近剧情：\n${digest}\n`,
                "请写这一瞬间的双人同框画面描述。",
            ].filter(Boolean).join("\n"),
        },
    ];
    const raw = await sendLLMRequestPreferStream(
        apiConfig,
        preset,
        llmMessages,
        [],
        { characterName },
        { skipOutputRegex: true, includeReasoning: false, appId: params.appId || "chat", appTags: ["chat", "offline"], signal: params.signal },
    );
    return String(raw || "")
        .replace(/^["'「『]+|["'」』]+$/g, "")
        .replace(/\s*\n+\s*/g, " ")
        .replace(/\s{2,}/g, " ")
        .trim()
        .slice(0, 400);
}

/** 判断一次生图失败是否像「内容审核拦截」，用于决定要不要走改写重试。 */
export function looksLikeContentPolicyError(error: unknown): boolean {
    const message = error instanceof Error ? `${error.name} ${error.message}` : String(error || "");
    return /(policy|safety|content[_\s-]?filter|nsfw|sexual|explicit|inappropriate|violat|blocked|censor|审核|违规|敏感|内容不|判断失败|判定失败|内容判断|拒绝|无法生成)/i.test(message);
}

// 过于直白的词 → 含蓄替代表达。只在被拦截后的重试里使用，保留场景与穿搭，不新增剧情。
const SOFTEN_RULES: Array<[RegExp, string]> = [
    [/一丝不挂|全裸|赤裸|裸体|裸露/g, "只穿着宽松的浅色衬衫，衣襟随意系着"],
    [/乳房|胸部|乳头/g, "胸膛与锁骨线条"],
    [/性器|阴茎|阴道|下体|私处/g, "被衣物遮挡的腰腹"],
    [/做爱|性交|口交|交合|内射|射精|精液|湿透的/g, "两人靠得极近，呼吸交错"],
    [/情欲|色情|淫|欲望高涨/g, "暧昧而克制的氛围"],
    [/舔|吮吸|舔舐/g, "凑近"],
    [/大腿内侧|胯下|臀缝/g, "腰线与衣料褶皱"],
];

/** 本地软化：把直白词替换成含蓄表达，并追加克制、电影感的约束。 */
export function softenDescriptionForPolicy(description: string): string {
    let text = String(description || "");
    for (const [pattern, replacement] of SOFTEN_RULES) {
        text = text.replace(pattern, replacement);
    }
    text = text.replace(/\s{2,}/g, " ").trim();
    return `${text}\n画面处理克制含蓄，电影感，柔光与阴影遮挡，只表现眼神、距离、手部与衣料细节，不出现任何性器官、性行为或体液，不出现裸露。`;
}

/** 让模型把描述改写成可过审的含蓄版本；失败返回空串。 */
export async function rewriteDescriptionTasteful(params: {
    characterId: string;
    description: string;
    appId?: "story" | "chat";
    signal?: AbortSignal;
}): Promise<string> {
    const source = String(params.description || "").trim();
    if (!source) return "";
    try {
        const { apiConfig, preset, characterName } = resolveStoryApi(params.characterId, params.appId || "chat");
        const llmMessages: LLMMessage[] = [
            {
                role: "system",
                content: [
                    "你是电影剧照摄影师，擅长把露骨画面改写成含蓄、可公开的镜头描述。",
                    "要求：保留人物、两人的穿搭、地点、时间、光线、相对位置和情绪；",
                    "删除一切性行为、性器官、体液、裸露的直接描写，改为眼神、距离、呼吸、手部动作、衣料褶皱、局部特写与氛围光。",
                    "不新增剧情，不改变服装，一句话，80—160 字中文，只输出改写结果。",
                ].join("\n"),
            },
            { role: "user", content: `原描述：${source}` },
        ];
        const raw = await sendLLMRequestPreferStream(
            apiConfig,
            preset,
            llmMessages,
            [],
            { characterName },
            { skipOutputRegex: true, includeReasoning: false, appId: params.appId || "chat", appTags: ["chat", "offline"], signal: params.signal },
        );
        return String(raw || "")
            .replace(/^["'「『]+|["'」』]+$/g, "")
            .replace(/\s*\n+\s*/g, " ")
            .replace(/\s{2,}/g, " ")
            .trim()
            .slice(0, 400);
    } catch {
        return "";
    }
}
