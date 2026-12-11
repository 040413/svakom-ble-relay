const http = require("http");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const RELAY_TOKEN = (process.env.RELAY_TOKEN || "").trim();

const app = express();
app.use(cors({ origin: "*", methods: ["GET", "POST", "OPTIONS"], allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id"] }));
app.use(express.json({ limit: "1mb" }));

// ==================== Relay State ====================
const relayClients = new Set();
let deviceState = {
  relayConnected: false,
  bleConnected: false,
  deviceName: null,
  model: "SVAKOM ST462D",
  lastCommandHex: null,
  lastNotifyHex: null,
  lastUpdated: null,
};

// Pending command promises keyed by requestId
const pendingCommands = new Map();

function checkToken(req) {
  if (!RELAY_TOKEN) return true;
  const queryToken = req.query?.token;
  const authHeader = req.headers?.authorization || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  return queryToken === RELAY_TOKEN || bearer === RELAY_TOKEN;
}

function getActiveRelaySocket() {
  for (const ws of relayClients) {
    if (ws.readyState === 1) return ws;
  }
  return null;
}

function sendCommandToRelay(payload, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const ws = getActiveRelaySocket();
    if (!ws) {
      return reject(new Error("Bluefy 中继网页未连接到服务器，请先在手机 Bluefy 中打开中继页面并连接服务器。"));
    }
    if (!deviceState.bleConnected) {
      return reject(new Error("Bluefy 已连接服务器，但蓝牙玩具尚未连接，请先在 Bluefy 页面点击「连接蓝牙」。"));
    }

    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => {
      pendingCommands.delete(requestId);
      reject(new Error("蓝牙指令发送超时，请检查手机 Bluefy 是否仍在运行且蓝牙未断开。"));
    }, timeoutMs);

    pendingCommands.set(requestId, { resolve, reject, timer });

    ws.send(JSON.stringify({
      type: "ble_command",
      requestId,
      ...payload,
    }));
  });
}

// ==================== SVAKOM Protocol Helpers ====================
// Classic SVAKOM 6-byte command format (over safe FFE0/FFE1 channel):
//   Pattern/Mode: 55 03 [channel] 00 [mode] [speed]
//   Direct Speed: 55 04 [channel] 00 00 [speed]
// Note: ST462D supports multi-function (vibration/suction/thrusting).
// Users can also override protocol mode in the Bluefy UI or send raw hex via toy_send_hex.
function toHexByte(num, min = 0, max = 255) {
  const clamped = Math.max(min, Math.min(max, Math.round(Number(num) || 0)));
  return clamped.toString(16).padStart(2, "0").toUpperCase();
}

function buildSpeedHex(speedPercent, channel = 3, protocol = "5503") {
  const pct = Math.max(0, Math.min(100, Math.round(Number(speedPercent) || 0)));
  if (pct === 0) {
    return protocol === "5504"
      ? `55 04 ${toHexByte(channel)} 00 00 00`
      : `55 03 ${toHexByte(channel)} 00 00 00`;
  }
  if (protocol === "5504") {
    return `55 04 ${toHexByte(channel)} 00 00 ${toHexByte(pct, 0, 100)}`;
  }
  // Map 1-100% -> 1-10 (0x01 - 0x0A) for classic SVAKOM 55 03
  const level = Math.max(1, Math.min(10, Math.ceil(pct / 10)));
  return `55 03 ${toHexByte(channel)} 00 01 ${toHexByte(level, 1, 10)}`;
}

function buildPatternHex(pattern, speedPercent = 50, channel = 3) {
  const p = Math.max(1, Math.min(10, Math.round(Number(pattern) || 1)));
  const level = Math.max(1, Math.min(10, Math.ceil(Math.max(1, Math.min(100, Number(speedPercent) || 50)) / 10)));
  return `55 03 ${toHexByte(channel)} 00 ${toHexByte(p, 1, 10)} ${toHexByte(level, 1, 10)}`;
}

function normalizeHex(hexStr) {
  const clean = String(hexStr || "").replace(/[^0-9a-fA-F]/g, "");
  if (!clean || clean.length % 2 !== 0) {
    throw new Error("无效的十六进制指令格式，请输入偶数位十六进制字符（如 55 03 03 00 01 05）。");
  }
  return clean.match(/.{2}/g).join(" ").toUpperCase();
}

// ==================== MCP Tool Definitions ====================
const MCP_SERVER_INFO = {
  name: "svakom-ble-relay",
  version: "1.0.0",
};

const MCP_TOOLS = [
  {
    name: "toy_status",
    description: "查询蓝牙中继服务器与 SVAKOM 玩具当前的连接状态、设备名称及最近指令记录。",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "toy_set_speed",
    description: "控制 SVAKOM 玩具的持续强度（0-100%）。0 表示停止。可指定通道号以控制不同马达（如震动/吮吸/伸缩）。",
    inputSchema: {
      type: "object",
      properties: {
        speed: {
          type: "number",
          description: "强度百分比，范围 0 到 100（0 为停止）",
          minimum: 0,
          maximum: 100,
        },
        channel: {
          type: "number",
          description: "通道/功能编号，默认 3（主马达）；多马达设备可尝试 1、2、3、4 等",
          default: 3,
        },
        protocol: {
          type: "string",
          enum: ["5503", "5504"],
          description: "指令前缀协议：5503（经典 SVAKOM 1-10 档）或 5504（直驱 0-100 档），默认 5503",
          default: "5503",
        },
      },
      required: ["speed"],
    },
  },
  {
    name: "toy_set_pattern",
    description: "切换 SVAKOM 玩具的预设花样/频率模式（模式 1-10）。",
    inputSchema: {
      type: "object",
      properties: {
        pattern: {
          type: "number",
          description: "预设模式编号，范围 1 到 10",
          minimum: 1,
          maximum: 10,
        },
        speed: {
          type: "number",
          description: "强度百分比，范围 1 到 100，默认 50",
          minimum: 1,
          maximum: 100,
          default: 50,
        },
        channel: {
          type: "number",
          description: "通道/功能编号，默认 3",
          default: 3,
        },
      },
      required: ["pattern"],
    },
  },
  {
    name: "toy_stop",
    description: "立即停止玩具所有马达运行。",
    inputSchema: {
      type: "object",
      properties: {
        channel: {
          type: "number",
          description: "可选：指定停止的通道号，不填则向常见通道发送停止指令",
        },
      },
    },
  },
  {
    name: "toy_send_hex",
    description: "向玩具安全控制通道（FFE1）发送自定义十六进制指令，适合已抓包指令或 ST462D 特定功能测试。",
    inputSchema: {
      type: "object",
      properties: {
        hex: {
          type: "string",
          description: "十六进制字节串，例如 '55 03 03 00 01 05' 或 '550303000105'",
        },
      },
      required: ["hex"],
    },
  },
];

async function executeTool(name, args = {}) {
  try {
    if (name === "toy_status") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                relayConnected: relayClients.size > 0,
                bleConnected: deviceState.bleConnected,
                deviceName: deviceState.deviceName,
                model: deviceState.model,
                lastCommandHex: deviceState.lastCommandHex,
                lastNotifyHex: deviceState.lastNotifyHex,
                lastUpdated: deviceState.lastUpdated,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    if (name === "toy_set_speed") {
      const hex = buildSpeedHex(args.speed, args.channel ?? 3, args.protocol || "5503");
      const result = await sendCommandToRelay({ action: "write_hex", hex });
      deviceState.lastCommandHex = hex;
      deviceState.lastUpdated = new Date().toISOString();
      return {
        content: [{ type: "text", text: `已发送强度指令：speed=${args.speed}% (channel=${args.channel ?? 3}, hex=${hex})。设备响应：${result.message || "OK"}` }],
      };
    }

    if (name === "toy_set_pattern") {
      const hex = buildPatternHex(args.pattern, args.speed ?? 50, args.channel ?? 3);
      const result = await sendCommandToRelay({ action: "write_hex", hex });
      deviceState.lastCommandHex = hex;
      deviceState.lastUpdated = new Date().toISOString();
      return {
        content: [{ type: "text", text: `已切换预设模式：pattern=${args.pattern}, speed=${args.speed ?? 50}% (hex=${hex})。设备响应：${result.message || "OK"}` }],
      };
    }

    if (name === "toy_stop") {
      const hexList = args.channel !== undefined
        ? [`55 03 ${toHexByte(args.channel)} 00 00 00`]
        : ["55 03 03 00 00 00", "55 03 01 00 00 00", "55 03 02 00 00 00", "55 04 00 00 00 00"];
      const result = await sendCommandToRelay({ action: "write_hex_batch", hexList });
      deviceState.lastCommandHex = hexList[0];
      deviceState.lastUpdated = new Date().toISOString();
      return {
        content: [{ type: "text", text: `已发送停止指令。设备响应：${result.message || "OK"}` }],
      };
    }

    if (name === "toy_send_hex") {
      const hex = normalizeHex(args.hex);
      const result = await sendCommandToRelay({ action: "write_hex", hex });
      deviceState.lastCommandHex = hex;
      deviceState.lastUpdated = new Date().toISOString();
      return {
        content: [{ type: "text", text: `已发送自定义指令：${hex}。设备响应：${result.message || "OK"}` }],
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `未知工具：${name}` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: `执行失败：${err.message}` }],
    };
  }
}

// ==================== JSON-RPC / MCP Handler ====================
async function handleJsonRpc(msg) {
  if (!msg || msg.jsonrpc !== "2.0") {
    return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid Request" } };
  }

  const { id, method, params } = msg;

  // Notifications (no id) do not require a response
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: {
          tools: {},
        },
        serverInfo: MCP_SERVER_INFO,
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (method === "tools/call") {
    const toolResult = await executeTool(params?.name, params?.arguments || {});
    return {
      jsonrpc: "2.0",
      id,
      result: toolResult,
    };
  }

  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

// ==================== HTTP Endpoints ====================
// 1. Health check
app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "svakom-ble-mcp-relay",
    relayClients: relayClients.size,
    bleConnected: deviceState.bleConnected,
    deviceName: deviceState.deviceName,
    mcpEndpoints: {
      sse: "/sse",
      streamableHttp: "/mcp",
      websocket: "/ws",
    },
  });
});

// 2. MCP Streamable HTTP endpoint (POST /mcp)
app.post("/mcp", async (req, res) => {
  if (!checkToken(req)) return res.status(401).json({ error: "Unauthorized" });
  try {
    const body = req.body;
    if (Array.isArray(body)) {
      const responses = (await Promise.all(body.map(handleJsonRpc))).filter(Boolean);
      return res.json(responses);
    }
    const response = await handleJsonRpc(body);
    if (!response) return res.status(202).end();
    return res.json(response);
  } catch (err) {
    return res.status(500).json({
      jsonrpc: "2.0",
      id: req.body?.id ?? null,
      error: { code: -32603, message: err.message },
    });
  }
});

// 3. MCP Legacy SSE transport (GET /sse + POST /messages)
const sseSessions = new Map();

app.get("/sse", (req, res) => {
  if (!checkToken(req)) return res.status(401).json({ error: "Unauthorized" });

  const sessionId = crypto.randomUUID();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  sseSessions.set(sessionId, res);

  const tokenParam = req.query?.token ? `&token=${encodeURIComponent(req.query.token)}` : "";
  res.write(`event: endpoint\ndata: /messages?sessionId=${sessionId}${tokenParam}\n\n`);

  const keepAlive = setInterval(() => {
    res.write(": ping\n\n");
  }, 20000);

  req.on("close", () => {
    clearInterval(keepAlive);
    sseSessions.delete(sessionId);
  });
});

app.post("/messages", async (req, res) => {
  if (!checkToken(req)) return res.status(401).json({ error: "Unauthorized" });

  const sessionId = req.query?.sessionId;
  const sseRes = sseSessions.get(sessionId);
  if (!sseRes) {
    return res.status(404).json({ error: "SSE session not found" });
  }

  try {
    const response = await handleJsonRpc(req.body);
    if (response) {
      sseRes.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
    }
    return res.status(202).send("Accepted");
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== WebSocket Server for Bluefy ====================
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const token = url.searchParams.get("token") || "";
  if (RELAY_TOKEN && token !== RELAY_TOKEN) {
    ws.close(1008, "Invalid token");
    return;
  }

  relayClients.add(ws);
  deviceState.relayConnected = true;
  ws.isAlive = true;

  ws.send(JSON.stringify({ type: "welcome", message: "Connected to Railway MCP Relay" }));

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());

      if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        return;
      }

      if (msg.type === "ble_status") {
        deviceState.bleConnected = Boolean(msg.connected);
        deviceState.deviceName = msg.deviceName || null;
        deviceState.lastUpdated = new Date().toISOString();
        return;
      }

      if (msg.type === "ble_notify") {
        deviceState.lastNotifyHex = msg.hex || null;
        deviceState.lastUpdated = new Date().toISOString();
        return;
      }

      if (msg.type === "ble_result" && msg.requestId) {
        const pending = pendingCommands.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingCommands.delete(msg.requestId);
          if (msg.ok) {
            pending.resolve(msg);
          } else {
            pending.reject(new Error(msg.error || "BLE 写入失败"));
          }
        }
      }
    } catch {
      // ignore malformed messages
    }
  });

  ws.on("close", () => {
    relayClients.delete(ws);
    if (relayClients.size === 0) {
      deviceState.relayConnected = false;
      deviceState.bleConnected = false;
      deviceState.deviceName = null;
    }
  });
});

// Heartbeat interval to drop dead sockets
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SVAKOM BLE MCP Relay listening on port ${PORT}`);
});
