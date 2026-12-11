require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const nodemailer = require("nodemailer");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ACCESS_CODE = process.env.ACCESS_CODE || "";
const LOGIN_USERNAME = process.env.LOGIN_USERNAME || "admin";
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN || "";
const ALLOW_LIVE_TRADING = process.env.ALLOW_LIVE_TRADING === "true";
const ALLOW_AI_LIVE_TRADING = process.env.ALLOW_AI_LIVE_TRADING === "true";
const AI_API_URL = process.env.AI_API_URL || "";
const AI_API_KEY = process.env.AI_API_KEY || "";
const AI_MODEL = process.env.AI_MODEL || "";
const MARKET_FEED_URL = process.env.MARKET_FEED_URL || "";
const MARKET_FEED_TOKEN = process.env.MARKET_FEED_TOKEN || "";
const AI_MIN_CONFIDENCE = Math.min(1, Math.max(0, Number(process.env.AI_MIN_CONFIDENCE || 0.7)));
const AI_POLL_SECONDS = Math.max(0, Number(process.env.AI_POLL_SECONDS || 60));
const AI_COOLDOWN_SECONDS = Math.max(10, Number(process.env.AI_COOLDOWN_SECONDS || 60));
const AI_CONFIGURED = Boolean(AI_API_URL && AI_API_KEY && AI_MODEL);
const DATA_DIR = path.join(__dirname, "data");
const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");
const SMTP_HOST = process.env.SMTP_HOST || "smtp.gmail.com";
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_SECURE = process.env.SMTP_SECURE !== "false";
const SMTP_USER = process.env.SMTP_USER || "";
const SMTP_PASS = process.env.SMTP_PASS || "";
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;
const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || "";
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || "";
const TWILIO_FROM = process.env.TWILIO_FROM || "";
const SMTP_CONFIGURED = Boolean(
  SMTP_USER && SMTP_PASS &&
  !SMTP_USER.includes("your-gmail") &&
  !SMTP_PASS.includes("your-gmail")
);
const SMS_CONFIGURED = Boolean(
  TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM &&
  !TWILIO_ACCOUNT_SID.includes("your-") &&
  !TWILIO_AUTH_TOKEN.includes("your-")
);

if (ACCESS_CODE.length < 12 || BRIDGE_TOKEN.length < 24) {
  console.error("Set ACCESS_CODE (12+ chars) and BRIDGE_TOKEN (24+ chars) in .env");
  process.exit(1);
}

app.use(helmet({ contentSecurityPolicy: false }));
// Permit the packaged Capacitor app origins. Browser dashboard remains same-origin.
app.use((req, res, next) => {
  const origin = req.headers.origin || "";
  const allowed = ["capacitor://localhost", "http://localhost", "https://localhost", "ionic://localhost"];
  if (allowed.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Bridge-Token");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

const sessions = new Map();
const logs = [];
const queue = [];
const loginAttempts = new Map();
const resetRequests = new Map();
let settings = { symbol: "XAUUSDm", lot: 0.01, maxDailyLoss: 20, stopLossPoints: 500, takeProfitPoints: 1000 };
let autoEnabled = process.env.AI_AUTO_ENABLED === "true";
let lastBridgeSeenAt = 0;
let lastMarket = null;
let lastAIAnalysis = null;
let aiLastError = "";
let lastAIOrderAt = 0;

function loadAccounts() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(ACCOUNTS_FILE)) {
    fs.writeFileSync(ACCOUNTS_FILE, "[]\n", "utf8");
  }
  const parsed = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("Invalid accounts database");
  return parsed;
}
function saveAccounts(accounts) {
  const temp = `${ACCOUNTS_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(accounts, null, 2), "utf8");
  fs.renameSync(temp, ACCOUNTS_FILE);
}
function normalizeIdentifier(value) {
  const input = String(value || "").trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input)) return { type: "email", value: input.toLowerCase() };
  const phone = input.replace(/[^\d+]/g, "");
  if (/^\+\d{8,15}$/.test(phone)) return { type: "phone", value: phone };
  throw new Error("Enter a valid Gmail/email address or phone number with country code");
}
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}
function verifyPassword(password, account) {
  const actual = crypto.scryptSync(password, account.salt, 64);
  const expected = Buffer.from(account.passwordHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function createResetCode(identifier) {
  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAt = Date.now() + 10 * 60 * 1000;
  resetRequests.set(identifier, {
    codeHash: crypto.createHash("sha256").update(code).digest("hex"),
    expiresAt,
    attempts: 0
  });
  return code;
}
async function sendVerificationCode(identifier, code) {
  if (identifier.type === "email") {
    if (!SMTP_CONFIGURED) throw new Error("Email verification is not configured");
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: { user: SMTP_USER, pass: SMTP_PASS }
    });
    await transporter.sendMail({
      from: SMTP_FROM,
      to: identifier.value,
      subject: "Your AI Trading Dashboard verification code",
      text: `Your verification code is ${code}. It expires in 10 minutes.`,
      html: `<p>Your verification code is <b>${code}</b>.</p><p>It expires in 10 minutes.</p>`
    });
    return;
  }
  if (!SMS_CONFIGURED)
    throw new Error("SMS verification is not configured");
  const body = new URLSearchParams({
    To: identifier.value,
    From: TWILIO_FROM,
    Body: `Your AI Trading Dashboard verification code is ${code}. It expires in 10 minutes.`
  });
  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    }
  );
  if (!response.ok) throw new Error("SMS provider rejected the verification request");
}

function log(message) {
  logs.unshift({ time: new Date().toISOString(), message: String(message).slice(0, 300) });
  if (logs.length > 200) logs.pop();
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function loginRateLimit(req, res, next) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = forwarded || req.headers["cf-connecting-ip"] || req.ip || "unknown";
  const identifier = String(req.body && (req.body.identifier || req.body.username || "")).trim().toLowerCase();
  const key = `${ip}:${identifier}`;
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now - entry.resetAt > 60000) {
    loginAttempts.set(key, { count: 1, resetAt: now });
    return next();
  }
  entry.count += 1;
  if (entry.count > 5) return res.status(429).json({ error: "Login attempts exceeded. Try again later." });
  next();
}
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const expiry = sessions.get(token);
  if (!expiry || expiry < Date.now()) {
    sessions.delete(token);
    return res.status(401).json({ error: "សម័យ Login ផុតកំណត់ ឬមិនត្រឹមត្រូវ" });
  }
  next();
}
function bridgeAuth(req, res, next) {
  if (!safeEqual(req.headers["x-bridge-token"], BRIDGE_TOKEN))
    return res.status(401).json({ error: "Bridge authentication failed" });
  next();
}
function normalizeMarket(raw) {
  const source = raw || {};
  const bid = Number(source.bid || source.price);
  const ask = Number(source.ask || source.price);
  const price = Number(source.price || (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : NaN));
  const symbol = String(source.symbol || settings.symbol).trim().toUpperCase();
  const history = Array.isArray(source.history) ? source.history.slice(-60).map(item => ({
    time: Number(item.time),
    open: Number(item.open),
    high: Number(item.high),
    low: Number(item.low),
    close: Number(item.close)
  })).filter(item =>
    Number.isFinite(item.time) && Number.isFinite(item.open) && Number.isFinite(item.high) &&
    Number.isFinite(item.low) && Number.isFinite(item.close) &&
    item.high >= item.low && item.open > 0 && item.close > 0
  ) : undefined;
  if (!/^[A-Z0-9._-]{3,20}$/.test(symbol) || !Number.isFinite(bid) || !Number.isFinite(ask) ||
      !Number.isFinite(price) || bid <= 0 || ask <= 0 || price <= 0) {
    throw new Error("Invalid market data");
  }
  return {
    symbol, bid, ask, price,
    history,
    high: Number.isFinite(Number(source.high)) ? Number(source.high) : undefined,
    low: Number.isFinite(Number(source.low)) ? Number(source.low) : undefined,
    changePercent: Number.isFinite(Number(source.changePercent)) ? Number(source.changePercent) : undefined,
    receivedAt: new Date().toISOString()
  };
}
async function fetchJson(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${data && data.error ? data.error : "provider request failed"}`);
    if (!data) throw new Error("Provider returned invalid JSON");
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Provider request timed out");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
async function fetchMarket() {
  if (lastMarket && Date.now() - Date.parse(lastMarket.receivedAt) < 15000)
    return { ...lastMarket, receivedAt: new Date().toISOString() };
  if (MARKET_FEED_URL) {
    const headers = {};
    if (MARKET_FEED_TOKEN) headers.Authorization = `Bearer ${MARKET_FEED_TOKEN}`;
    return normalizeMarket(await fetchJson(MARKET_FEED_URL, { headers }));
  }
  if (lastMarket) return { ...lastMarket, receivedAt: new Date().toISOString() };
  throw new Error("No market feed configured. Set MARKET_FEED_URL or connect MT5 bridge.");
}
function parseAIResponse(content) {
  const cleaned = String(content || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  const signal = String(parsed.signal || "").trim().toUpperCase();
  const confidence = Number(parsed.confidence);
  if (!["BUY", "SELL", "HOLD"].includes(signal) || !Number.isFinite(confidence) ||
      confidence < 0 || confidence > 1) {
    throw new Error("AI returned an invalid signal schema");
  }
  return { signal, confidence, reason: String(parsed.reason || "").slice(0, 300) };
}
async function callAI(market) {
  const prompt = "Analyze this market snapshot. Return JSON only: " +
    '{"signal":"BUY|SELL|HOLD","confidence":0-1,"reason":"short reason"}';
  const headers = { "Content-Type": "application/json" };
  if (AI_API_KEY && AI_API_KEY !== "public") headers.Authorization = `Bearer ${AI_API_KEY}`;
  const response = await fetchJson(AI_API_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [
        { role: "system", content: prompt },
        { role: "user", content: JSON.stringify(market) }
      ]
    })
  }, 15000);
  const content = response.choices && response.choices[0] && response.choices[0].message &&
    response.choices[0].message.content;
  if (!content) throw new Error("AI provider returned no content");
  return parseAIResponse(content);
}
function fallbackAnalysis(market) {
  const history = Array.isArray(market.history) ? market.history : [];
  const recent = history.slice(-5);
  const previous = history.slice(-10, -5);
  const recentAverage = recent.length ?
    recent.reduce((sum, item) => sum + item.close, 0) / recent.length : market.price;
  const previousAverage = previous.length ?
    previous.reduce((sum, item) => sum + item.close, 0) / previous.length : market.price;
  const momentum = recentAverage - previousAverage;
  const threshold = Math.max(0.0001, market.price * 0.00005);
  let signal = "HOLD";
  if (momentum > threshold) signal = "BUY";
  if (momentum < -threshold) signal = "SELL";
  return {
    signal,
    confidence: signal === "HOLD" ? 0.55 : 0.62,
    reason: `Rule-based fallback (${signal === "HOLD" ? "no clear momentum" : `${signal} momentum`}).`
  };
}
function queueOrderForSignal(signal) {
  const id = crypto.randomUUID();
  queue.push({ id, signal, symbol: settings.symbol, lot: settings.lot,
    slPoints: settings.stopLossPoints, tpPoints: settings.takeProfitPoints,
    createdAt: new Date().toISOString() });
  log(`Approved order queued: ${signal} ${settings.symbol} ${settings.lot}`);
  return id;
}
async function analyzeMarket(queueOrder = false) {
  if (!AI_CONFIGURED) throw new Error("AI API is not configured");
  try {
    const market = await fetchMarket();
    let ai;
    let providerError = "";
    try {
      ai = await callAI(market);
    } catch (error) {
      providerError = String(error.message || error).slice(0, 300);
      ai = fallbackAnalysis(market);
      ai.reason = `AI provider unavailable (${providerError}); ${ai.reason}`;
    }
    const result = { ...ai, market, analyzedAt: new Date().toISOString(), queued: false };
    lastAIAnalysis = result;
    aiLastError = "";
    const now = Date.now();
    if (queueOrder && autoEnabled && ALLOW_LIVE_TRADING && ALLOW_AI_LIVE_TRADING &&
        ["BUY", "SELL"].includes(ai.signal) && ai.confidence >= AI_MIN_CONFIDENCE &&
        now - lastAIOrderAt >= AI_COOLDOWN_SECONDS * 1000) {
      result.queued = true;
      result.orderId = queueOrderForSignal(ai.signal);
      lastAIOrderAt = now;
    }
    return result;
  } catch (error) {
    aiLastError = String(error.message || error).slice(0, 300);
    throw error;
  }
}

app.post("/api/login", loginRateLimit, (req, res) => {
  const identifierInput = req.body && (req.body.identifier || req.body.username);
  const password = req.body && (req.body.password || req.body.code);
  let account = null;
  try {
    const identifier = normalizeIdentifier(identifierInput);
    account = loadAccounts().find(item => item.identifier === identifier.value);
  } catch {
    account = null;
  }
  const legacy = identifierInput === LOGIN_USERNAME && safeEqual(password, ACCESS_CODE);
  if ((!account || !verifyPassword(password, account)) && !legacy)
    return res.status(401).json({ error: "Username or password is incorrect" });
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
  log("Dashboard login");
  res.json({ token, expiresIn: 43200 });
});
app.post("/api/account/register", loginRateLimit, (req, res) => {
  try {
    const identifier = normalizeIdentifier(req.body && req.body.identifier);
    const password = String(req.body && req.body.password || "");
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
    const accounts = loadAccounts();
    if (accounts.some(item => item.identifier === identifier.value))
      return res.status(409).json({ error: "An account already exists for this email/phone" });
    const passwordData = hashPassword(password);
    accounts.push({
      identifier: identifier.value,
      type: identifier.type,
      passwordHash: passwordData.hash,
      salt: passwordData.salt,
      createdAt: new Date().toISOString()
    });
    saveAccounts(accounts);
    log(`Account created: ${identifier.type}`);
    res.status(201).json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.post("/api/account/reset/request", loginRateLimit, async (req, res) => {
  try {
    const identifier = normalizeIdentifier(req.body && req.body.identifier);
    const account = loadAccounts().find(item => item.identifier === identifier.value);
    if (account) {
      const code = createResetCode(identifier.value);
      await sendVerificationCode(identifier, code);
    }
    res.json({ ok: true, message: "If the account exists, a verification code was sent." });
  } catch (error) {
    res.status(503).json({ error: error.message });
  }
});
app.post("/api/account/reset/confirm", loginRateLimit, (req, res) => {
  try {
    const identifier = normalizeIdentifier(req.body && req.body.identifier);
    const code = String(req.body && req.body.code || "");
    const password = String(req.body && req.body.password || "");
    const request = resetRequests.get(identifier.value);
    if (!request || request.expiresAt < Date.now())
      return res.status(400).json({ error: "Verification code expired or invalid" });
    request.attempts += 1;
    if (request.attempts > 5) return res.status(429).json({ error: "Too many verification attempts" });
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");
    if (!safeEqual(codeHash, request.codeHash))
      return res.status(400).json({ error: "Verification code is incorrect" });
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
    const accounts = loadAccounts();
    const account = accounts.find(item => item.identifier === identifier.value);
    if (!account) return res.status(400).json({ error: "Account not found" });
    const passwordData = hashPassword(password);
    account.passwordHash = passwordData.hash;
    account.salt = passwordData.salt;
    account.updatedAt = new Date().toISOString();
    saveAccounts(accounts);
    resetRequests.delete(identifier.value);
    log("Password reset completed");
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.get("/api/status", auth, (req, res) => res.json({
  online: true, autoEnabled, liveTradingAllowed: ALLOW_LIVE_TRADING,
  mt5Bridge: lastBridgeSeenAt && Date.now() - lastBridgeSeenAt < 15000 ? "connected" : "waiting_for_terminal",
  queuedOrders: queue.length,
  aiConfigured: AI_CONFIGURED, aiLiveAllowed: ALLOW_AI_LIVE_TRADING,
  aiLastError, settings, serverTime: new Date().toISOString()
}));
app.get("/api/settings", auth, (req, res) => res.json(settings));
app.put("/api/settings", auth, (req, res) => {
  const b = req.body || {};
  const lot = Number(b.lot), loss = Number(b.maxDailyLoss);
  const sl = Number(b.stopLossPoints), tp = Number(b.takeProfitPoints);
  const symbol = String(b.symbol || "").trim().toUpperCase();
  if (!/^[A-Z0-9._-]{3,20}$/.test(symbol) || !Number.isFinite(lot) || lot < 0.01 || lot > 1 ||
      !Number.isFinite(loss) || loss < 1 || loss > 10000 ||
      !Number.isInteger(sl) || sl < 50 || sl > 100000 ||
      !Number.isInteger(tp) || tp < 50 || tp > 100000) {
    return res.status(400).json({ error: "សូមពិនិត្យ Symbol, Lot, Daily Loss, SL និង TP" });
  }
  settings = { symbol, lot, maxDailyLoss: loss, stopLossPoints: sl, takeProfitPoints: tp };
  log(`Settings updated: ${symbol}, lot ${lot}`);
  res.json({ ok: true, settings });
});
app.post("/api/auto", auth, (req, res) => {
  autoEnabled = Boolean(req.body && req.body.enabled);
  log(`AI auto mode ${autoEnabled ? "enabled" : "disabled"}`);
  res.json({ autoEnabled, note: "AI auto mode analyzes configured market data and queues approved signals." });
});
app.post("/api/order", auth, (req, res) => {
  const { signal, confirmDemo, confirmLive } = req.body || {};
  if (!confirmDemo) return res.status(400).json({ error: "ត្រូវបញ្ជាក់ថាបានសាកល្បង Demo ជាមុន" });
  if (ALLOW_LIVE_TRADING && !confirmLive)
    return res.status(400).json({ error: "ត្រូវបញ្ជាក់ថាអាចទទួលហានិភ័យនៃគណនីពិត" });
  if (!["BUY", "SELL"].includes(signal)) return res.status(400).json({ error: "Signal must be BUY or SELL" });
  if (!ALLOW_LIVE_TRADING) {
    // The server is intentionally configured as demo-only by default.
    log(`Blocked order request (${signal}): live trading disabled`);
    return res.status(403).json({ error: "ការបញ្ជាទិញត្រូវបានបិទ។ កំណត់ ALLOW_LIVE_TRADING តែបន្ទាប់ពីសាកល្បង និងពិនិត្យសុវត្ថិភាព។" });
  }
  const id = queueOrderForSignal(signal);
  res.json({ ok: true, id, message: "Order queued for MT5 bridge" });
});
app.get("/api/ai/status", auth, (req, res) => res.json({
  configured: AI_CONFIGURED,
  marketFeedConfigured: Boolean(MARKET_FEED_URL),
  marketSource: lastMarket && Date.now() - Date.parse(lastMarket.receivedAt) < 15000 ?
    "mt5_bridge" : MARKET_FEED_URL ? "http_feed" : lastMarket ? "mt5_bridge" : "none",
  liveTradingAllowed: ALLOW_LIVE_TRADING,
  aiLiveAllowed: ALLOW_AI_LIVE_TRADING,
  autoEnabled,
  minConfidence: AI_MIN_CONFIDENCE,
  lastAnalysis: lastAIAnalysis,
  lastError: aiLastError
}));
app.post("/api/ai/analyze", auth, async (req, res) => {
  try {
    const result = await analyzeMarket(false);
    res.json(result);
  } catch (error) {
    res.status(503).json({ error: error.message });
  }
});
app.get("/api/logs", auth, (req, res) => res.json(logs));
app.get("/api/bridge/next", bridgeAuth, (req, res) => {
  lastBridgeSeenAt = Date.now();
  const item = queue.shift();
  res.json(item || { empty: true });
});
app.post("/api/bridge/report", bridgeAuth, (req, res) => {
  const { status, message, market } = req.body || {};
  lastBridgeSeenAt = Date.now();
  if (market) {
    try {
      lastMarket = normalizeMarket(market);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  }
  log(`MT5 bridge: ${String(status || "unknown")} — ${String(message || "").slice(0, 200)}`);
  res.json({ ok: true });
});
app.get("/api/health", (req, res) => res.json({ ok: true }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

if (AI_CONFIGURED && AI_POLL_SECONDS > 0) {
  setInterval(() => {
    if (!autoEnabled) return;
    analyzeMarket(true).catch(error => {
      aiLastError = String(error.message || error).slice(0, 300);
      log(`AI analysis failed: ${aiLastError}`);
    });
  }, AI_POLL_SECONDS * 1000);
}

app.listen(PORT, process.env.HOST || "0.0.0.0", () => {
  console.log(`Dashboard listening on http://localhost:${PORT}`);
  console.log("Keep this server private; use HTTPS and a firewall before remote access.");
});
require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const nodemailer = require("nodemailer");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ACCESS_CODE = process.env.ACCESS_CODE || "";
const LOGIN_USERNAME = process.env.LOGIN_USERNAME || "admin";
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN || "";
const ALLOW_LIVE_TRADING = process.env.ALLOW_LIVE_TRADING === "true";
const ALLOW_AI_LIVE_TRADING = process.env.ALLOW_AI_LIVE_TRADING === "true";
const AI_API_URL = process.env.AI_API_URL || "";
const AI_API_KEY = process.env.AI_API_KEY || "";
const AI_MODEL = process.env.AI_MODEL || "";
const MARKET_FEED_URL = process.env.MARKET_FEED_URL || "";
const MARKET_FEED_TOKEN = process.env.MARKET_FEED_TOKEN || "";
const AI_MIN_CONFIDENCE = Math.min(1, Math.max(0, Number(process.env.AI_MIN_CONFIDENCE || 0.7)));
const AI_POLL_SECONDS = Math.max(0, Number(process.env.AI_POLL_SECONDS || 60));
const AI_COOLDOWN_SECONDS = Math.max(10, Number(process.env.AI_COOLDOWN_SECONDS || 60));
const AI_CONFIGURED = Boolean(AI_API_URL && AI_API_KEY && AI_MODEL);
const DATA_DIR = path.join(__dirname, "data");
const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");
const SMTP_HOST = process.env.SMTP_HOST || "smtp.gmail.com";
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_SECURE = process.env.SMTP_SECURE !== "false";
const SMTP_USER = process.env.SMTP_USER || "";
const SMTP_PASS = process.env.SMTP_PASS || "";
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;
const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || "";
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || "";
const TWILIO_FROM = process.env.TWILIO_FROM || "";
const SMTP_CONFIGURED = Boolean(
  SMTP_USER && SMTP_PASS &&
  !SMTP_USER.includes("your-gmail") &&
  !SMTP_PASS.includes("your-gmail")
);
const SMS_CONFIGURED = Boolean(
  TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM &&
  !TWILIO_ACCOUNT_SID.includes("your-") &&
  !TWILIO_AUTH_TOKEN.includes("your-")
);

if (ACCESS_CODE.length < 12 || BRIDGE_TOKEN.length < 24) {
  console.error("Set ACCESS_CODE (12+ chars) and BRIDGE_TOKEN (24+ chars) in .env");
  process.exit(1);
}

app.use(helmet({ contentSecurityPolicy: false }));
// Permit the packaged Capacitor app origins. Browser dashboard remains same-origin.
app.use((req, res, next) => {
  const origin = req.headers.origin || "";
  const allowed = ["capacitor://localhost", "http://localhost", "https://localhost", "ionic://localhost"];
  if (allowed.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Bridge-Token");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

const sessions = new Map();
const logs = [];
const queue = [];
const loginAttempts = new Map();
const resetRequests = new Map();
let settings = { symbol: "XAUUSDm", lot: 0.01, maxDailyLoss: 20, stopLossPoints: 500, takeProfitPoints: 1000 };
let autoEnabled = process.env.AI_AUTO_ENABLED === "true";
let lastBridgeSeenAt = 0;
let lastMarket = null;
let lastAIAnalysis = null;
let aiLastError = "";
let lastAIOrderAt = 0;

function loadAccounts() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(ACCOUNTS_FILE)) {
    fs.writeFileSync(ACCOUNTS_FILE, "[]\n", "utf8");
  }
  const parsed = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("Invalid accounts database");
  return parsed;
}
function saveAccounts(accounts) {
  const temp = `${ACCOUNTS_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(accounts, null, 2), "utf8");
  fs.renameSync(temp, ACCOUNTS_FILE);
}
function normalizeIdentifier(value) {
  const input = String(value || "").trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input)) return { type: "email", value: input.toLowerCase() };
  const phone = input.replace(/[^\d+]/g, "");
  if (/^\+\d{8,15}$/.test(phone)) return { type: "phone", value: phone };
  throw new Error("Enter a valid Gmail/email address or phone number with country code");
}
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}
function verifyPassword(password, account) {
  const actual = crypto.scryptSync(password, account.salt, 64);
  const expected = Buffer.from(account.passwordHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function createResetCode(identifier) {
  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAt = Date.now() + 10 * 60 * 1000;
  resetRequests.set(identifier, {
    codeHash: crypto.createHash("sha256").update(code).digest("hex"),
    expiresAt,
    attempts: 0
  });
  return code;
}
async function sendVerificationCode(identifier, code) {
  if (identifier.type === "email") {
    if (!SMTP_CONFIGURED) throw new Error("Email verification is not configured");
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: { user: SMTP_USER, pass: SMTP_PASS }
    });
    await transporter.sendMail({
      from: SMTP_FROM,
      to: identifier.value,
      subject: "Your AI Trading Dashboard verification code",
      text: `Your verification code is ${code}. It expires in 10 minutes.`,
      html: `<p>Your verification code is <b>${code}</b>.</p><p>It expires in 10 minutes.</p>`
    });
    return;
  }
  if (!SMS_CONFIGURED)
    throw new Error("SMS verification is not configured");
  const body = new URLSearchParams({
    To: identifier.value,
    From: TWILIO_FROM,
    Body: `Your AI Trading Dashboard verification code is ${code}. It expires in 10 minutes.`
  });
  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    }
  );
  if (!response.ok) throw new Error("SMS provider rejected the verification request");
}

function log(message) {
  logs.unshift({ time: new Date().toISOString(), message: String(message).slice(0, 300) });
  if (logs.length > 200) logs.pop();
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function loginRateLimit(req, res, next) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = forwarded || req.headers["cf-connecting-ip"] || req.ip || "unknown";
  const identifier = String(req.body && (req.body.identifier || req.body.username || "")).trim().toLowerCase();
  const key = `${ip}:${identifier}`;
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now - entry.resetAt > 60000) {
    loginAttempts.set(key, { count: 1, resetAt: now });
    return next();
  }
  entry.count += 1;
  if (entry.count > 5) return res.status(429).json({ error: "Login attempts exceeded. Try again later." });
  next();
}
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const expiry = sessions.get(token);
  if (!expiry || expiry < Date.now()) {
    sessions.delete(token);
    return res.status(401).json({ error: "សម័យ Login ផុតកំណត់ ឬមិនត្រឹមត្រូវ" });
  }
  next();
}
function bridgeAuth(req, res, next) {
  if (!safeEqual(req.headers["x-bridge-token"], BRIDGE_TOKEN))
    return res.status(401).json({ error: "Bridge authentication failed" });
  next();
}
function normalizeMarket(raw) {
  const source = raw || {};
  const bid = Number(source.bid || source.price);
  const ask = Number(source.ask || source.price);
  const price = Number(source.price || (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : NaN));
  const symbol = String(source.symbol || settings.symbol).trim().toUpperCase();
  const history = Array.isArray(source.history) ? source.history.slice(-60).map(item => ({
    time: Number(item.time),
    open: Number(item.open),
    high: Number(item.high),
    low: Number(item.low),
    close: Number(item.close)
  })).filter(item =>
    Number.isFinite(item.time) && Number.isFinite(item.open) && Number.isFinite(item.high) &&
    Number.isFinite(item.low) && Number.isFinite(item.close) &&
    item.high >= item.low && item.open > 0 && item.close > 0
  ) : undefined;
  if (!/^[A-Z0-9._-]{3,20}$/.test(symbol) || !Number.isFinite(bid) || !Number.isFinite(ask) ||
      !Number.isFinite(price) || bid <= 0 || ask <= 0 || price <= 0) {
    throw new Error("Invalid market data");
  }
  return {
    symbol, bid, ask, price,
    history,
    high: Number.isFinite(Number(source.high)) ? Number(source.high) : undefined,
    low: Number.isFinite(Number(source.low)) ? Number(source.low) : undefined,
    changePercent: Number.isFinite(Number(source.changePercent)) ? Number(source.changePercent) : undefined,
    receivedAt: new Date().toISOString()
  };
}
async function fetchJson(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${data && data.error ? data.error : "provider request failed"}`);
    if (!data) throw new Error("Provider returned invalid JSON");
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Provider request timed out");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
async function fetchMarket() {
  if (lastMarket && Date.now() - Date.parse(lastMarket.receivedAt) < 15000)
    return { ...lastMarket, receivedAt: new Date().toISOString() };
  if (MARKET_FEED_URL) {
    const headers = {};
    if (MARKET_FEED_TOKEN) headers.Authorization = `Bearer ${MARKET_FEED_TOKEN}`;
    return normalizeMarket(await fetchJson(MARKET_FEED_URL, { headers }));
  }
  if (lastMarket) return { ...lastMarket, receivedAt: new Date().toISOString() };
  throw new Error("No market feed configured. Set MARKET_FEED_URL or connect MT5 bridge.");
}
function parseAIResponse(content) {
  const cleaned = String(content || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  const signal = String(parsed.signal || "").trim().toUpperCase();
  const confidence = Number(parsed.confidence);
  if (!["BUY", "SELL", "HOLD"].includes(signal) || !Number.isFinite(confidence) ||
      confidence < 0 || confidence > 1) {
    throw new Error("AI returned an invalid signal schema");
  }
  return { signal, confidence, reason: String(parsed.reason || "").slice(0, 300) };
}
async function callAI(market) {
  const prompt = "Analyze this market snapshot. Return JSON only: " +
    '{"signal":"BUY|SELL|HOLD","confidence":0-1,"reason":"short reason"}';
  const headers = { "Content-Type": "application/json" };
  if (AI_API_KEY && AI_API_KEY !== "public") headers.Authorization = `Bearer ${AI_API_KEY}`;
  const response = await fetchJson(AI_API_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [
        { role: "system", content: prompt },
        { role: "user", content: JSON.stringify(market) }
      ]
    })
  }, 15000);
  const content = response.choices && response.choices[0] && response.choices[0].message &&
    response.choices[0].message.content;
  if (!content) throw new Error("AI provider returned no content");
  return parseAIResponse(content);
}
function fallbackAnalysis(market) {
  const history = Array.isArray(market.history) ? market.history : [];
  const recent = history.slice(-5);
  const previous = history.slice(-10, -5);
  const recentAverage = recent.length ?
    recent.reduce((sum, item) => sum + item.close, 0) / recent.length : market.price;
  const previousAverage = previous.length ?
    previous.reduce((sum, item) => sum + item.close, 0) / previous.length : market.price;
  const momentum = recentAverage - previousAverage;
  const threshold = Math.max(0.0001, market.price * 0.00005);
  let signal = "HOLD";
  if (momentum > threshold) signal = "BUY";
  if (momentum < -threshold) signal = "SELL";
  return {
    signal,
    confidence: signal === "HOLD" ? 0.55 : 0.62,
    reason: `Rule-based fallback (${signal === "HOLD" ? "no clear momentum" : `${signal} momentum`}).`
  };
}
function queueOrderForSignal(signal) {
  const id = crypto.randomUUID();
  queue.push({ id, signal, symbol: settings.symbol, lot: settings.lot,
    slPoints: settings.stopLossPoints, tpPoints: settings.takeProfitPoints,
    createdAt: new Date().toISOString() });
  log(`Approved order queued: ${signal} ${settings.symbol} ${settings.lot}`);
  return id;
}
async function analyzeMarket(queueOrder = false) {
  if (!AI_CONFIGURED) throw new Error("AI API is not configured");
  try {
    const market = await fetchMarket();
    let ai;
    let providerError = "";
    try {
      ai = await callAI(market);
    } catch (error) {
      providerError = String(error.message || error).slice(0, 300);
      ai = fallbackAnalysis(market);
      ai.reason = `AI provider unavailable (${providerError}); ${ai.reason}`;
    }
    const result = { ...ai, market, analyzedAt: new Date().toISOString(), queued: false };
    lastAIAnalysis = result;
    aiLastError = "";
    const now = Date.now();
    if (queueOrder && autoEnabled && ALLOW_LIVE_TRADING && ALLOW_AI_LIVE_TRADING &&
        ["BUY", "SELL"].includes(ai.signal) && ai.confidence >= AI_MIN_CONFIDENCE &&
        now - lastAIOrderAt >= AI_COOLDOWN_SECONDS * 1000) {
      result.queued = true;
      result.orderId = queueOrderForSignal(ai.signal);
      lastAIOrderAt = now;
    }
    return result;
  } catch (error) {
    aiLastError = String(error.message || error).slice(0, 300);
    throw error;
  }
}

app.post("/api/login", loginRateLimit, (req, res) => {
  const identifierInput = req.body && (req.body.identifier || req.body.username);
  const password = req.body && (req.body.password || req.body.code);
  let account = null;
  try {
    const identifier = normalizeIdentifier(identifierInput);
    account = loadAccounts().find(item => item.identifier === identifier.value);
  } catch {
    account = null;
  }
  const legacy = identifierInput === LOGIN_USERNAME && safeEqual(password, ACCESS_CODE);
  if ((!account || !verifyPassword(password, account)) && !legacy)
    return res.status(401).json({ error: "Username or password is incorrect" });
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
  log("Dashboard login");
  res.json({ token, expiresIn: 43200 });
});
app.post("/api/account/register", loginRateLimit, (req, res) => {
  try {
    const identifier = normalizeIdentifier(req.body && req.body.identifier);
    const password = String(req.body && req.body.password || "");
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
    const accounts = loadAccounts();
    if (accounts.some(item => item.identifier === identifier.value))
      return res.status(409).json({ error: "An account already exists for this email/phone" });
    const passwordData = hashPassword(password);
    accounts.push({
      identifier: identifier.value,
      type: identifier.type,
      passwordHash: passwordData.hash,
      salt: passwordData.salt,
      createdAt: new Date().toISOString()
    });
    saveAccounts(accounts);
    log(`Account created: ${identifier.type}`);
    res.status(201).json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.post("/api/account/reset/request", loginRateLimit, async (req, res) => {
  try {
    const identifier = normalizeIdentifier(req.body && req.body.identifier);
    const account = loadAccounts().find(item => item.identifier === identifier.value);
    if (account) {
      const code = createResetCode(identifier.value);
      await sendVerificationCode(identifier, code);
    }
    res.json({ ok: true, message: "If the account exists, a verification code was sent." });
  } catch (error) {
    res.status(503).json({ error: error.message });
  }
});
app.post("/api/account/reset/confirm", loginRateLimit, (req, res) => {
  try {
    const identifier = normalizeIdentifier(req.body && req.body.identifier);
    const code = String(req.body && req.body.code || "");
    const password = String(req.body && req.body.password || "");
    const request = resetRequests.get(identifier.value);
    if (!request || request.expiresAt < Date.now())
      return res.status(400).json({ error: "Verification code expired or invalid" });
    request.attempts += 1;
    if (request.attempts > 5) return res.status(429).json({ error: "Too many verification attempts" });
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");
    if (!safeEqual(codeHash, request.codeHash))
      return res.status(400).json({ error: "Verification code is incorrect" });
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
    const accounts = loadAccounts();
    const account = accounts.find(item => item.identifier === identifier.value);
    if (!account) return res.status(400).json({ error: "Account not found" });
    const passwordData = hashPassword(password);
    account.passwordHash = passwordData.hash;
    account.salt = passwordData.salt;
    account.updatedAt = new Date().toISOString();
    saveAccounts(accounts);
    resetRequests.delete(identifier.value);
    log("Password reset completed");
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.get("/api/status", auth, (req, res) => res.json({
  online: true, autoEnabled, liveTradingAllowed: ALLOW_LIVE_TRADING,
  mt5Bridge: lastBridgeSeenAt && Date.now() - lastBridgeSeenAt < 15000 ? "connected" : "waiting_for_terminal",
  queuedOrders: queue.length,
  aiConfigured: AI_CONFIGURED, aiLiveAllowed: ALLOW_AI_LIVE_TRADING,
  aiLastError, settings, serverTime: new Date().toISOString()
}));
app.get("/api/settings", auth, (req, res) => res.json(settings));
app.put("/api/settings", auth, (req, res) => {
  const b = req.body || {};
  const lot = Number(b.lot), loss = Number(b.maxDailyLoss);
  const sl = Number(b.stopLossPoints), tp = Number(b.takeProfitPoints);
  const symbol = String(b.symbol || "").trim().toUpperCase();
  if (!/^[A-Z0-9._-]{3,20}$/.test(symbol) || !Number.isFinite(lot) || lot < 0.01 || lot > 1 ||
      !Number.isFinite(loss) || loss < 1 || loss > 10000 ||
      !Number.isInteger(sl) || sl < 50 || sl > 100000 ||
      !Number.isInteger(tp) || tp < 50 || tp > 100000) {
    return res.status(400).json({ error: "សូមពិនិត្យ Symbol, Lot, Daily Loss, SL និង TP" });
  }
  settings = { symbol, lot, maxDailyLoss: loss, stopLossPoints: sl, takeProfitPoints: tp };
  log(`Settings updated: ${symbol}, lot ${lot}`);
  res.json({ ok: true, settings });
});
app.post("/api/auto", auth, (req, res) => {
  autoEnabled = Boolean(req.body && req.body.enabled);
  log(`AI auto mode ${autoEnabled ? "enabled" : "disabled"}`);
  res.json({ autoEnabled, note: "AI auto mode analyzes configured market data and queues approved signals." });
});
app.post("/api/order", auth, (req, res) => {
  const { signal, confirmDemo, confirmLive } = req.body || {};
  if (!confirmDemo) return res.status(400).json({ error: "ត្រូវបញ្ជាក់ថាបានសាកល្បង Demo ជាមុន" });
  if (ALLOW_LIVE_TRADING && !confirmLive)
    return res.status(400).json({ error: "ត្រូវបញ្ជាក់ថាអាចទទួលហានិភ័យនៃគណនីពិត" });
  if (!["BUY", "SELL"].includes(signal)) return res.status(400).json({ error: "Signal must be BUY or SELL" });
  if (!ALLOW_LIVE_TRADING) {
    // The server is intentionally configured as demo-only by default.
    log(`Blocked order request (${signal}): live trading disabled`);
    return res.status(403).json({ error: "ការបញ្ជាទិញត្រូវបានបិទ។ កំណត់ ALLOW_LIVE_TRADING តែបន្ទាប់ពីសាកល្បង និងពិនិត្យសុវត្ថិភាព។" });
  }
  const id = queueOrderForSignal(signal);
  res.json({ ok: true, id, message: "Order queued for MT5 bridge" });
});
app.get("/api/ai/status", auth, (req, res) => res.json({
  configured: AI_CONFIGURED,
  marketFeedConfigured: Boolean(MARKET_FEED_URL),
  marketSource: lastMarket && Date.now() - Date.parse(lastMarket.receivedAt) < 15000 ?
    "mt5_bridge" : MARKET_FEED_URL ? "http_feed" : lastMarket ? "mt5_bridge" : "none",
  liveTradingAllowed: ALLOW_LIVE_TRADING,
  aiLiveAllowed: ALLOW_AI_LIVE_TRADING,
  autoEnabled,
  minConfidence: AI_MIN_CONFIDENCE,
  lastAnalysis: lastAIAnalysis,
  lastError: aiLastError
}));
app.post("/api/ai/analyze", auth, async (req, res) => {
  try {
    const result = await analyzeMarket(false);
    res.json(result);
  } catch (error) {
    res.status(503).json({ error: error.message });
  }
});
app.get("/api/logs", auth, (req, res) => res.json(logs));
app.get("/api/bridge/next", bridgeAuth, (req, res) => {
  lastBridgeSeenAt = Date.now();
  const item = queue.shift();
  res.json(item || { empty: true });
});
app.post("/api/bridge/report", bridgeAuth, (req, res) => {
  const { status, message, market } = req.body || {};
  lastBridgeSeenAt = Date.now();
  if (market) {
    try {
      lastMarket = normalizeMarket(market);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  }
  log(`MT5 bridge: ${String(status || "unknown")} — ${String(message || "").slice(0, 200)}`);
  res.json({ ok: true });
});
app.get("/api/health", (req, res) => res.json({ ok: true }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

if (AI_CONFIGURED && AI_POLL_SECONDS > 0) {
  setInterval(() => {
    if (!autoEnabled) return;
    analyzeMarket(true).catch(error => {
      aiLastError = String(error.message || error).slice(0, 300);
      log(`AI analysis failed: ${aiLastError}`);
    });
  }, AI_POLL_SECONDS * 1000);
}

app.listen(PORT, process.env.HOST || "0.0.0.0", () => {
  console.log(`Dashboard listening on http://localhost:${PORT}`);
  console.log("Keep this server private; use HTTPS and a firewall before remote access.");
});
