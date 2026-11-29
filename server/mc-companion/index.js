// Minecraft AI 队友 · M1
// 能力：进服、跟随玩家、游戏内聊天（LLM 回复）、控制面板实时状态。
// 只暴露固定动作白名单，不执行任意游戏指令。

require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");

const CONFIG = {
    host: (process.env.MC_HOST || "").trim(),
    port: Number(process.env.MC_PORT || 25565),
    version: (process.env.MC_VERSION || "").trim() || undefined,
    username: (process.env.MC_USERNAME || "Momo").trim(),
    auth: (process.env.MC_AUTH || "offline").trim(),
    password: process.env.MC_PASSWORD || undefined,
    ownerName: (process.env.OWNER_NAME || "").trim(),
    characterName: (process.env.CHARACTER_NAME || "桃桃").trim(),
    persona: (process.env.CHARACTER_PERSONA || "你是一个喜欢冒险、说话简短的队友。").trim(),
    llmBaseUrl: (process.env.LLM_BASE_URL || "").trim().replace(/\/+$/, ""),
    llmApiKey: (process.env.LLM_API_KEY || "").trim(),
    llmModel: (process.env.LLM_MODEL || "").trim(),
    llmIntervalMs: Math.max(0, Number(process.env.LLM_MIN_INTERVAL_MS || 5000)),
    webPort: Number(process.env.PORT || 8787),
    bindHost: (process.env.BIND_HOST || "127.0.0.1").trim(),
    authToken: (process.env.AUTH_TOKEN || "").trim(),
};

const FOOD_RE = /(bread|cooked_|apple|carrot|potato|beetroot|beef|porkchop|chicken|mutton|rabbit|melon_slice|sweet_berries|glow_berries|golden_|cookie|pumpkin_pie|mushroom_stew|stew|soup|tropical_fish|salmon|cod|kelp|honey_bottle)/;
const BLOCKED_FOOD_RE = /(seeds|bone|spider_eye|poisonous|pufferfish|rotten_flesh)/;

let bot = null;
let connected = false;
let lastError = "";
let followTarget = "";
let connectionSeq = 0;
let reconnectTimer = null;
let replyTimer = null;
let llmBusy = false;
let lastLlmAt = 0;
let eating = false;
let chatLog = [];
let pendingMessages = [];
let wss = null;

// ────────────────────────────── 机器人 ──────────────────────────────

function connectBot() {
    if (!CONFIG.host) {
        lastError = "未配置 MC_HOST，机器人不会连接";
        return;
    }
    if (bot) {
        try { bot.quit(); } catch { /* ignore */ }
        bot = null;
    }
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    const runId = ++connectionSeq;
    connected = false;
    lastError = "";
    console.log(`[mc-companion] 正在连接 ${CONFIG.host}:${CONFIG.port}（${CONFIG.username}）`);

    const options = {
        host: CONFIG.host,
        port: CONFIG.port,
        username: CONFIG.username,
        auth: CONFIG.auth,
    };
    if (CONFIG.version) options.version = CONFIG.version;
    if (CONFIG.password) options.password = CONFIG.password;

    bot = mineflayer.createBot(options);
    bot.loadPlugin(pathfinder);

    bot.on("spawn", () => {
        if (runId !== connectionSeq) return;
        connected = true;
        lastError = "";
        try {
            bot.pathfinder.setMovements(new Movements(bot));
        } catch (error) {
            console.warn("[mc-companion] 初始化寻路失败：", error?.message || error);
        }
        if (CONFIG.ownerName) startFollow(CONFIG.ownerName);
        console.log("[mc-companion] 已进入服务器");
        broadcast({ type: "system", message: `${CONFIG.characterName} 已进入服务器` });
    });

    bot.on("chat", (username, message) => {
        if (runId !== connectionSeq || !bot || username === bot.username) return;
        pushChat(username, message);
        if (isOwner(username) || mentionsBot(message)) queueReply(username, message);
    });

    bot.on("playerJoined", (player) => {
        if (runId !== connectionSeq) return;
        if (CONFIG.ownerName && player.username === CONFIG.ownerName) startFollow(CONFIG.ownerName);
    });

    bot.on("death", () => {
        if (runId !== connectionSeq) return;
        followTarget = "";
        lastError = "机器人死亡，正在等待重生";
        broadcast({ type: "system", message: `${CONFIG.characterName} 死亡了` });
    });

    bot.on("kicked", (reason) => {
        if (runId !== connectionSeq) return;
        connected = false;
        lastError = `被服务器踢出：${formatReason(reason)}`;
        console.warn("[mc-companion]", lastError);
        scheduleReconnect();
    });

    bot.on("error", (error) => {
        if (runId !== connectionSeq) return;
        lastError = `连接错误：${error?.message || error}`;
        console.warn("[mc-companion]", lastError);
    });

    bot.on("end", (reason) => {
        if (runId !== connectionSeq) return;
        connected = false;
        if (!lastError) lastError = `连接已断开：${formatReason(reason)}`;
        console.warn("[mc-companion]", lastError);
        scheduleReconnect();
    });
}

function scheduleReconnect() {
    if (!CONFIG.host || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectBot();
    }, 10000);
}

function formatReason(reason) {
    if (!reason) return "未知原因";
    if (typeof reason === "string") return reason;
    try { return JSON.stringify(reason); } catch { return String(reason); }
}

function isOwner(username) {
    return Boolean(CONFIG.ownerName) && String(username).toLowerCase() === CONFIG.ownerName.toLowerCase();
}

function mentionsBot(message) {
    const text = String(message || "");
    return text.includes(CONFIG.username) || text.includes(CONFIG.characterName);
}

function pushChat(username, message) {
    const entry = { username, message, at: Date.now() };
    chatLog.push(entry);
    if (chatLog.length > 50) chatLog.shift();
    broadcast({ type: "chat", data: entry });
}

function nearestPlayerEntity() {
    if (!bot || !bot.entity) return null;
    const me = bot.entity.position;
    let best = null;
    let bestDistance = Infinity;
    for (const player of Object.values(bot.players)) {
        if (!player.entity || player.username === bot.username) continue;
        const distance = player.entity.position.distanceTo(me);
        if (distance < bestDistance) {
            best = player.entity;
            bestDistance = distance;
        }
    }
    return best;
}

function resolvePlayerEntity(name) {
    if (!bot) return null;
    if (name && bot.players[name]?.entity) return bot.players[name].entity;
    return nearestPlayerEntity();
}

function startFollow(name) {
    if (!bot || !connected) return false;
    const entity = resolvePlayerEntity(name);
    if (!entity) return false;
    followTarget = name || entity.username || "";
    bot.pathfinder.setGoal(new goals.GoalFollow(entity, 2), true);
    return true;
}

function comeTo(name) {
    if (!bot || !connected) return false;
    const entity = resolvePlayerEntity(name);
    if (!entity) return false;
    const position = entity.position;
    followTarget = "";
    bot.pathfinder.setGoal(new goals.GoalNear(position.x, position.y, position.z, 2));
    return true;
}

function stopMoving() {
    followTarget = "";
    if (bot) bot.pathfinder.setGoal(null);
}

function findFood() {
    if (!bot) return null;
    return bot.inventory.items().find(item => !BLOCKED_FOOD_RE.test(item.name) && FOOD_RE.test(item.name)) || null;
}

async function tryEat() {
    if (!bot || !connected || eating) return false;
    if (Number(bot.food ?? 20) >= 18) return false;
    const food = findFood();
    if (!food) return false;
    eating = true;
    try {
        await bot.equip(food, "hand");
        await bot.consume();
        return true;
    } catch {
        return false;
    } finally {
        eating = false;
    }
}

function applyAction(action) {
    if (!action || !bot || !connected) return;
    const type = String(action.type || "none");
    if (type === "follow") startFollow(action.player || CONFIG.ownerName || "");
    else if (type === "come") comeTo(action.player || CONFIG.ownerName || "");
    else if (type === "stop") stopMoving();
    else if (type === "eat") void tryEat();
}

// ────────────────────────────── AI 回复 ──────────────────────────────

function queueReply(username, message) {
    pendingMessages.push({ username, message });
    if (pendingMessages.length > 3) pendingMessages.splice(0, pendingMessages.length - 3);
    scheduleReply(0);
}

function scheduleReply(delay) {
    if (replyTimer) return;
    replyTimer = setTimeout(async () => {
        replyTimer = null;
        await handleReplyQueue();
    }, Math.max(0, delay));
}

async function handleReplyQueue() {
    if (llmBusy) return;
    if (!CONFIG.llmBaseUrl || !CONFIG.llmModel) {
        pendingMessages.length = 0;
        return;
    }
    if (!pendingMessages.length) return;
    const wait = CONFIG.llmIntervalMs - (Date.now() - lastLlmAt);
    if (wait > 0) {
        scheduleReply(wait);
        return;
    }

    const item = pendingMessages.shift();
    llmBusy = true;
    lastLlmAt = Date.now();
    try {
        const reply = await askLLM(item);
        if (reply.say && bot && connected) {
            bot.chat(String(reply.say).replace(/\s+/g, " ").slice(0, 200));
        }
        applyAction(reply.action);
    } catch (error) {
        lastError = `AI 回复失败：${error?.message || error}`;
        console.warn("[mc-companion]", lastError);
        broadcast({ type: "system", message: lastError });
    } finally {
        llmBusy = false;
        if (pendingMessages.length) scheduleReply(CONFIG.llmIntervalMs);
    }
}

function buildSystemPrompt() {
    return [
        `你是《我的世界》里的 AI 队友，名字叫「${CONFIG.characterName}」。`,
        CONFIG.persona,
        "像真人玩家一样自然聊天，不要解释自己是 AI，不要长篇大论。",
        "只输出 JSON，不要 Markdown 代码块，格式：",
        '{"say":"要对玩家说的话","action":{"type":"follow|come|stop|eat|none","player":"玩家ID"}}',
        "只有玩家明确要求时才使用 action，平时用 none。",
    ].join("\n");
}

async function askLLM({ username, message }) {
    const recent = chatLog.slice(-8).map(item => `${item.username}: ${item.message}`).join("\n");
    const body = {
        model: CONFIG.llmModel,
        temperature: 0.8,
        max_tokens: 220,
        messages: [
            { role: "system", content: buildSystemPrompt() },
            {
                role: "user",
                content: [
                    `当前状态：${describeState()}`,
                    `最近聊天：\n${recent || "（无）"}`,
                    `${username} 对你说：${message}`,
                    "请用一句简短的话回复，并按格式输出 JSON。",
                ].join("\n\n"),
            },
        ],
    };

    const response = await fetch(`${CONFIG.llmBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(CONFIG.llmApiKey ? { Authorization: `Bearer ${CONFIG.llmApiKey}` } : {}),
        },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 200);
        throw new Error(`大模型返回 ${response.status} ${detail}`.trim());
    }
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content ?? "";
    return parseReply(text);
}

function parseReply(text) {
    const cleaned = String(text).replace(/```json/gi, "```").replace(/```/g, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end <= start) {
        return { say: cleaned.slice(0, 200), action: null };
    }
    try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        return {
            say: typeof parsed.say === "string" ? parsed.say : "",
            action: parsed.action && typeof parsed.action === "object" ? parsed.action : null,
        };
    } catch {
        return { say: cleaned.slice(0, 200), action: null };
    }
}

// ────────────────────────────── 状态 ──────────────────────────────

function describeState() {
    if (!bot || !connected || !bot.entity) return "尚未进入服务器";
    const position = bot.entity.position;
    const inventory = bot.inventory.items().map(item => `${item.name}x${item.count}`).join("、") || "空";
    const nearby = Object.values(bot.players)
        .filter(player => player.entity && player.username !== bot.username)
        .map(player => player.username)
        .join("、") || "无";
    return `坐标 ${position.x.toFixed(0)},${position.y.toFixed(0)},${position.z.toFixed(0)}；血量 ${Math.round(Number(bot.health ?? 0))}/20；饥饿 ${Math.round(Number(bot.food ?? 0))}/20；背包：${inventory}；附近玩家：${nearby}`;
}

function getState() {
    const base = {
        connected,
        username: CONFIG.username,
        characterName: CONFIG.characterName,
        followTarget,
        lastError,
        chat: chatLog.slice(-20),
    };
    if (!bot || !connected || !bot.entity) {
        return { ...base, health: null, food: null, position: null, inventory: [], nearby: [] };
    }
    const position = bot.entity.position;
    return {
        ...base,
        health: Math.round(Number(bot.health ?? 0)),
        food: Math.round(Number(bot.food ?? 0)),
        position: { x: Math.round(position.x), y: Math.round(position.y), z: Math.round(position.z) },
        inventory: bot.inventory.items().map(item => `${item.name}×${item.count}`),
        nearby: Object.values(bot.players)
            .filter(player => player.entity && player.username !== bot.username)
            .map(player => player.username),
    };
}

// ────────────────────────────── 面板 / 接口 ──────────────────────────────

function authorized(req, url) {
    if (!CONFIG.authToken) return true;
    const header = req.headers["x-auth-token"];
    return header === CONFIG.authToken || url.searchParams.get("token") === CONFIG.authToken;
}

function sendJson(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type, X-Auth-Token",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    res.end(JSON.stringify(data));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let raw = "";
        let size = 0;
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > 64 * 1024) {
                reject(new Error("请求体过大"));
                req.destroy();
                return;
            }
            raw += chunk;
        });
        req.on("end", () => {
            if (!raw) return resolve({});
            try { resolve(JSON.parse(raw)); } catch { reject(new Error("JSON 解析失败")); }
        });
        req.on("error", reject);
    });
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (req.method === "OPTIONS") return sendJson(res, 204, {});

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        try {
            const html = fs.readFileSync(path.join(__dirname, "public", "index.html"));
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            return res.end(html);
        } catch {
            return sendJson(res, 500, { error: "面板文件缺失" });
        }
    }

    if (req.method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, { ok: true, connected });
    }

    if (url.pathname.startsWith("/api/") && !authorized(req, url)) {
        return sendJson(res, 401, { error: "令牌无效" });
    }

    try {
        if (req.method === "GET" && url.pathname === "/api/state") {
            return sendJson(res, 200, getState());
        }

        if (req.method === "POST" && url.pathname === "/api/action") {
            const body = await readBody(req);
            const type = String(body.type || "");
            if (type === "follow") startFollow(body.player || CONFIG.ownerName || "");
            else if (type === "come") comeTo(body.player || CONFIG.ownerName || "");
            else if (type === "stop") stopMoving();
            else if (type === "eat") void tryEat();
            else return sendJson(res, 400, { error: "未知动作" });
            return sendJson(res, 200, { ok: true, state: getState() });
        }

        if (req.method === "POST" && url.pathname === "/api/say") {
            const body = await readBody(req);
            const text = String(body.text || "").replace(/\s+/g, " ").trim().slice(0, 200);
            if (!text) return sendJson(res, 400, { error: "内容为空" });
            if (!bot || !connected) return sendJson(res, 409, { error: "机器人尚未连接服务器" });
            bot.chat(text);
            return sendJson(res, 200, { ok: true });
        }

        if (req.method === "POST" && url.pathname === "/api/talk") {
            const body = await readBody(req);
            const text = String(body.text || "").trim();
            if (!text) return sendJson(res, 400, { error: "内容为空" });
            const speaker = CONFIG.ownerName || "玩家";
            pushChat(speaker, text);
            queueReply(speaker, text);
            return sendJson(res, 200, { ok: true });
        }

        if (req.method === "POST" && url.pathname === "/api/connect") {
            if (!CONFIG.host) return sendJson(res, 400, { error: "未配置 MC_HOST" });
            connectBot();
            return sendJson(res, 200, { ok: true });
        }

        if (req.method === "POST" && url.pathname === "/api/disconnect") {
            if (bot) {
                try { bot.quit(); } catch { /* ignore */ }
            }
            return sendJson(res, 200, { ok: true });
        }

        return sendJson(res, 404, { error: "Not found" });
    } catch (error) {
        return sendJson(res, 400, { error: error?.message || String(error) });
    }
});

wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname !== "/ws" || !authorized(req, url)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

wss.on("connection", (ws) => {
    ws.send(JSON.stringify({ type: "state", data: getState() }));
});

function broadcast(payload) {
    if (!wss) return;
    const data = JSON.stringify(payload);
    for (const client of wss.clients) {
        if (client.readyState === 1) client.send(data);
    }
}

setInterval(() => broadcast({ type: "state", data: getState() }), 2000);

// 反射层：饥饿自动吃、跟随目标丢失时重新跟随。
setInterval(() => {
    if (!bot || !connected) return;
    if (Number(bot.food ?? 20) <= 16) void tryEat();
    if (followTarget && !bot.pathfinder.goal) startFollow(followTarget);
}, 5000);

server.listen(CONFIG.webPort, CONFIG.bindHost, () => {
    console.log(`[mc-companion] 控制面板：http://${CONFIG.bindHost}:${CONFIG.webPort}/`);
    if (!CONFIG.authToken && CONFIG.bindHost !== "127.0.0.1") {
        console.warn("[mc-companion] 警告：对外开放但没有设置 AUTH_TOKEN");
    }
    if (!CONFIG.host) {
        console.warn("[mc-companion] 未配置 MC_HOST，机器人不会自动连接");
        return;
    }
    connectBot();
});
