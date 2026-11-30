import { DOUDIZHU_GAME_HTML, TRUTH_OR_DARE_GAME_HTML, INFINITE_DUNGEON_GAME_HTML, INFINITE_DUNGEON_CHAT_GAME_HTML, INFINITE_DRAMA_CHAT_GAME_HTML, VALORANT_CLONE_GAME_HTML } from "./game-builtin-html";
import type { GameTemplate } from "./game-types";

const now = "2026-06-06T00:00:00.000Z";

const EMPTY_PICKER_HTML = "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"></head><body></body></html>";

function template(input: Omit<GameTemplate, "playNote" | "authorId" | "authorName" | "authorAvatar" | "source" | "version" | "purchaseCount" | "rating" | "likeCount" | "favoriteCount" | "commentCount" | "createdAt" | "updatedAt"> & Partial<Pick<GameTemplate, "playNote" | "version">>): GameTemplate {
  return {
    ...input,
    playNote: input.playNote || "系统内置小游戏，可直接安装试玩。",
    authorId: "builtin",
    authorName: "系统内置",
    authorAvatar: "",
    source: "builtin",
    version: input.version ?? 1,
    purchaseCount: 0,
    rating: 5,
    likeCount: 0,
    favoriteCount: 0,
    commentCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export const GAME_BUILTIN_TEMPLATES: GameTemplate[] = [
  template({
    id: "builtin_game_doudizhu",
    title: "欢乐斗地主",
    codeName: "DOUDIZHU",
    subtitle: "AI 角色陪玩的经典牌局",
    synopsis: "选择小手机里的角色一起入座，叫地主、出牌、记牌，在一局斗地主里和角色自然互动。",
    playNote: "内置斗地主小游戏。游戏自带选人页，会读取可选角色、保存牌局进度，并可在关键节点写入小游戏记忆。",
    coverImage: "/game-covers/doudizhu.webp",
    tags: ["休闲", "互动"],
    roleSlots: [],
    pickerHtml: EMPTY_PICKER_HTML,
    gameHtml: DOUDIZHU_GAME_HTML,
    allowExternalControl: true,
  }),
  template({
    id: "builtin_game_truth_or_dare",
    title: "真心话大冒险",
    codeName: "TRUTH_OR_DARE",
    subtitle: "夜色派对问答互动",
    synopsis: "选择几位角色围坐一桌，让真心话和大冒险推动暧昧、玩笑、试探和临场反应。",
    playNote: "内置真心话大冒险小游戏。游戏自带选人页，会调用角色轻量包、生成题目和回应，并可记录本局重要事件。",
    coverImage: "/game-covers/truth-or-dare.webp",
    tags: ["剧情", "互动"],
    roleSlots: [],
    pickerHtml: EMPTY_PICKER_HTML,
    gameHtml: TRUTH_OR_DARE_GAME_HTML,
    allowExternalControl: true,
  }),
  template({
    id: "builtin_game_infinite_dungeon",
    title: "无限副本",
    codeName: "INFINITE_DUNGEON",
    subtitle: "Roguelike 探险 + 角色组队 + 带入记忆",
    synopsis: "带 1–3 位角色组队闯无限副本。战斗、解谜、剧情事件随机生成，每一层结束自动写入角色长期记忆，下次进游戏还能想起上次栽在哪。支持粘贴 JSON 导入自定义副本。",
    playNote: "无限副本 roguelike。每层 3 节点（战斗/解谜/剧情），程序化生成也可导入 JSON 自定义。游戏启动时会弹出简易选人界面，从本机角色里选 1-3 位队友。角色会在战斗前后、解谜、剧情里自动说话（调用 LLM）。通关/倒下会自动写 gameEvent，角色下次聊天和进新副本时会想起这次探险。",
    coverImage: "",
    tags: ["roguelike", "战斗", "解谜", "剧情", "无限"],
    roleSlots: [],
    pickerHtml: EMPTY_PICKER_HTML,
    gameHtml: INFINITE_DUNGEON_GAME_HTML,
    allowExternalControl: true,
  }),
  template({
    id: "builtin_game_dungeon_chat",
    title: "无限副本 · 聊天版",
    codeName: "DUNGEON_CHAT",
    subtitle: "纯文本聊天 roguelike · 摸鱼隐身款",
    synopsis: "界面长得完全像正常聊天窗口，老板凑过来一眼看不出是游戏。邀请角色组队（角色会在聊天里回复同意），然后以消息气泡形式走完每层 3 个节点——战斗、解谜、剧情、随机事件，全在对话框里用按钮点选项推进。",
    playNote: "纯文本竖屏 roguelike，摸鱼隐身。启动后先弹选人面板邀请 1-3 位角色，每个被邀角色会用自己的语气回复一句同意的话。随后进入聊天气泡式游戏流：旁白发系统消息，队友会说话，玩家点按钮选行动。每走完一层自动回血回蓝并写入角色长期记忆。",
    coverImage: "",
    tags: ["摸鱼", "roguelike", "聊天", "隐身"],
    roleSlots: [],
    pickerHtml: EMPTY_PICKER_HTML,
    gameHtml: INFINITE_DUNGEON_CHAT_GAME_HTML,
    allowExternalControl: true,
  }),
  template({
    id: "builtin_game_drama_chat",
    title: "无限流短剧 · 聊天版",
    codeName: "DRAMA_CHAT",
    subtitle: "每次换剧本、换身份、换穿搭",
    synopsis: "每进一次就是新的剧本：民国茶馆、赛博公寓、魔法学院、朝堂风云……你邀请的角色会自动分配剧中身份（如「茶馆老板娘」「风系学姐」）和一套随机穿搭。慢节奏剧情节拍，每一个选择都会推进故事走向好/坏结局。剧本结束自动写角色长期记忆。",
    playNote: "无限流短剧模式。内置 4 套剧本（可随时换），每套有自己的场景、NPC、剧情大纲。启动时先选剧本 → 邀请角色 → 系统自动分配身份和穿搭（每次都不一样）→ 角色轮流用剧中身份说话。支持打字自由发挥、存档读档、查看全员穿搭。每集好感度 3 以上向好结局，反之坏结局。",
    coverImage: "",
    tags: ["剧本", "扮演", "换装", "剧情", "无限流"],
    roleSlots: [],
    pickerHtml: EMPTY_PICKER_HTML,
    gameHtml: INFINITE_DRAMA_CHAT_GAME_HTML,
    allowExternalControl: true,
  }),
  template({
    id: "builtin_game_valorant_clone",
    title: "Valorant Clone · 和角色一起打",
    codeName: "VALORANT_CLONE",
    subtitle: "Canvas 2D 枪战 · 角色开麦当 AI 队友",
    synopsis: "简化版无畏契约。WASD 移动、鼠标瞄准、买枪（Phantom/Vandal/Operator 等 8 种）、释放技能（Dash/Heal/Smoke/Nuke）、小地图、回合制 5v5、击杀赚金币。你的 momo-float 角色会自动绑定成一位蓝方队友，在战斗中开麦用她自己的语气说战况反馈（「B 连接有动静」「我们冲！」）。每回合结束写入角色长期记忆。",
    playNote: "浏览器 Canvas 2D 枪战，和 Valorant 核心循环对齐：回合制 → 购买阶段 → 战斗 → 结算。玩家是蓝方，4 位 AI 队友里第 1 位会被替换成你选的角色（通过 A.listAvailableCharacters 获取），该队友每隔几秒/在关键节点会用 LLM 生成一句话（战况/建议）。敌人是 5 个 AI（状态机：patrol/fight/retreat）。简化 Bind 风格地图，A/B 两个 site。",
    coverImage: "",
    tags: ["枪战", "FPS", "Valorant", "图形", "实时"],
    roleSlots: [],
    pickerHtml: EMPTY_PICKER_HTML,
    gameHtml: VALORANT_CLONE_GAME_HTML,
    allowExternalControl: true,
  }),
];

export function getGameBuiltinTemplate(id: string): GameTemplate | undefined {
  return GAME_BUILTIN_TEMPLATES.find(game => game.id === id);
}
