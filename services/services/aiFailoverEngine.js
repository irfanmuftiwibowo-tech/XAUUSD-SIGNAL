const DEFAULT_PRIMARY_URL = "https://api.vengetic.biz.id/v1";
const DEFAULT_BACKUP_URL = "https://openagentic.id/api/v1";

const providerTelemetry = {
  primary: { name: "Vengetic-Main", status: "STANDBY", lastLatencyMs: null, lastError: null },
  backup: { name: "OpenAgentic-Backup", status: "STANDBY", lastLatencyMs: null, lastError: null }
};

function normalizeBaseUrl(rawUrl, fallbackUrl) {
  return (rawUrl || fallbackUrl || "").trim().replace(/\/+$/, "").replace(/\/chat\/completions$/i, "");
}

function getProvidersConfig(overrides = {}) {
  const p = overrides.primary || {};
  const b = overrides.backup || {};
  return [
    {
      slot: "primary",
      name: (p.name || process.env.AI_PRIMARY_NAME || "Vengetic-Main").trim(),
      baseUrl: normalizeBaseUrl(p.baseUrl || process.env.AI_PRIMARY_BASE_URL, DEFAULT_PRIMARY_URL),
      apiKey: (p.apiKey || process.env.AI_PRIMARY_API_KEY || "").trim(),
      model: (p.model || process.env.AI_PRIMARY_MODEL || "gpt-5.6-terracotta").trim()
    },
    {
      slot: "backup",
      name: (b.name || process.env.AI_BACKUP_NAME || "OpenAgentic-Backup").trim(),
      baseUrl: normalizeBaseUrl(b.baseUrl || process.env.AI_BACKUP_BASE_URL, DEFAULT_BACKUP_URL),
      apiKey: (b.apiKey || process.env.AI_BACKUP_API_KEY || "").trim(),
      model: (b.model || process.env.AI_BACKUP_MODEL || "glm-5.3-flash").trim()
    }
  ];
}

function calculateEMA(closes, period) {
  const k = 2 / (period + 1);
  const arr = [closes[0]];
  for (let i = 1; i < closes.length; i++) arr.push(closes[i] * k + arr[i - 1] * (1 - k));
  return arr;
}

function calculateRSI(closes, period = 14) {
  if (closes.length <= period) return 50;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  let avgGain = gains / period, avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(2));
}

function calculateATR(candles, period = 14) {
  if (candles.length < 2) return 2.5;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  const slice = trs.slice(-period);
  return Number((slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(2));
}

function detectFVGs(candles) {
  const fvgs = [];
  for (let i = Math.max(2, candles.length - 30); i < candles.length; i++) {
    const c1 = candles[i - 2], c2 = candles[i - 1], c3 = candles[i];
    if (c3.low > c1.high && c2.close > c2.open && c3.low - c1.high >= 0.4) {
      fvgs.push({ type: "BULLISH_FVG", top: c3.low, bottom: c1.high });
    }
    if (c3.high < c1.low && c2.close < c2.open && c1.low - c3.high >= 0.4) {
      fvgs.push({ type: "BEARISH_FVG", top: c1.low, bottom: c3.high });
    }
  }
  return fvgs.slice(-4);
}

function getTradingSessionInfo() {
  const wibHour = (new Date().getUTCHours() + 7) % 24;
  if (wibHour >= 19 && wibHour < 23) return { session: "LONDON_NY_OVERLAP", quality: "PRIME", note: "Likuiditas tertinggi (19:00-23:00 WIB)." };
  if (wibHour >= 14 && wibHour < 19) return { session: "LONDON_SESSION", quality: "GOOD", note: "Sesi London (14:00-19:00 WIB)." };
  if (wibHour >= 4 && wibHour < 6) return { session: "DAILY_ROLLOVER", quality: "AVOID_WIDE_SPREAD", note: "Spread melebar (04:00-06:00 WIB), hindari entry." };
  if (wibHour >= 6 && wibHour < 14) return { session: "ASIAN_SESSION", quality: "RANGING", note: "Sesi Asia (06:00-14:00 WIB)." };
  return { session: "NEW_YORK_LATE", quality: "MODERATE", note: "Sesi New York akhir (23:00-04:00 WIB)." };
}

function buildQuantContext(candles, interval) {
  const closes = candles.map((c) => c.close);
  const ema20Arr = calculateEMA(closes, 20);
  const ema50Arr = calculateEMA(closes, 50);
  const last = candles[candles.length - 1];
  const ema20 = Number(ema20Arr[ema20Arr.length - 1].toFixed(2));
  const ema50 = Number(ema50Arr[ema50Arr.length - 1].toFixed(2));
  const rsi14 = calculateRSI(closes, 14);
  const atr14 = calculateATR(candles, 14);
  const sessionInfo = getTradingSessionInfo();

  let trendBias = "SIDEWAYS / CHOPPY";
  if (last.close > ema20 && ema20 > ema50) trendBias = "BULLISH_UPTREND";
  else if (last.close < ema20 && ema20 < ema50) trendBias = "BEARISH_DOWNTREND";

  return {
    symbol: "XAU/USD",
    interval,
    currentPrice: last.close,
    lastCandleTime: last.datetime,
    indicators: { ema20, ema50, rsi14, atr14, trendBias },
    smc: { unmitigatedFvgs: detectFVGs(candles) },
    sessionInfo,
    recent20Candles: candles.slice(-20).map((c) => ({ t: c.datetime, o: c.open, h: c.high, l: c.low, c: c.close })),
    chartOverlays: {
      ema20Series: candles.map((c, i) => ({ time: c.time, value: Number(ema20Arr[i].toFixed(2)) })),
      ema50Series: candles.map((c, i) => ({ time: c.time, value: Number(ema50Arr[i].toFixed(2)) }))
    }
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err.name === "AbortError") throw new Error(`Timeout ${Math.round(timeoutMs / 1000)} detik`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseOpenAiCompatibleBody(rawBody) {
  const trimmed = (rawBody || "").trim();
  if (!trimmed) throw new Error("Respons AI kosong");
  try { return JSON.parse(trimmed); } catch (_) {}

  if (trimmed.includes("data:")) {
    let combined = "";
    let lastObj = null;
    for (const line of trimmed.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean.startsWith("data:")) continue;
      const payload = clean.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const chunk = JSON.parse(payload);
        lastObj = chunk;
        const d = chunk?.choices?.[0]?.delta?.content;
        const m = chunk?.choices?.[0]?.message?.content;
        if (typeof d === "string") combined += d;
        else if (typeof m === "string") combined = m;
      } catch (_) {}
    }
    if (combined || lastObj) {
      return { ...(lastObj || {}), choices: [{ message: { content: combined || lastObj?.choices?.[0]?.message?.content || "" } }] };
    }
  }

  const objects = [];
  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") { if (depth === 0) start = i; depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        try { objects.push(JSON.parse(trimmed.slice(start, i + 1))); } catch (_) {}
        start = -1;
      }
    }
  }
  if (objects.length > 0) {
    let merged = "";
    for (const o of objects) {
      const d = o?.choices?.[0]?.delta?.content;
      const m = o?.choices?.[0]?.message?.content;
      if (typeof d === "string") merged += d;
      else if (typeof m === "string") merged = m;
    }
    const base = objects.find((o) => o.choices || o.error) || objects[0];
    return merged ? { ...base, choices: [{ message: { content: merged } }] } : base;
  }
  throw new Error(`Format respons AI tidak dikenali: ${trimmed.slice(0, 120)}`);
}

function extractSignalJson(rawText) {
  if (!rawText) throw new Error("Konten balasan AI kosong");
  const cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/```json/gi, "").replace(/```/g, "").trim();
  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") { if (depth === 0) start = i; depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        const parsed = JSON.parse(cleaned.slice(start, i + 1));
        if (["BUY", "SELL", "WAIT"].includes(parsed.action)) return parsed;
      }
    }
  }
  throw new Error("JSON sinyal tidak ditemukan pada output AI");
}

function sanitizeSignal(sig, quant) {
  const price = quant.currentPrice;
  const atr = Math.max(1.0, quant.indicators.atr14 || 2.5);
  const out = {
    action: sig.action || "WAIT",
    confidence: Math.min(100, Math.max(0, Number(sig.confidence) || 50)),
    setupType: String(sig.setupType || "SMC & Price Action"),
    entryPrice: Number(sig.entryPrice) || price,
    stopLoss: Number(sig.stopLoss) || Number((price - atr * 1.5).toFixed(2)),
    takeProfit1: Number(sig.takeProfit1) || Number((price + atr * 2.5).toFixed(2)),
    takeProfit2: Number(sig.takeProfit2) || Number((price + atr * 3.8).toFixed(2)),
    reasoning: Array.isArray(sig.reasoning) ? sig.reasoning.slice(0, 4) : ["Evaluasi selesai."],
    invalidationNote: String(sig.invalidationNote || "Tutup posisi jika menembus Stop Loss."),
    guardrailTriggered: null
  };

  if (out.action === "BUY" && (out.stopLoss >= out.entryPrice || out.takeProfit1 <= out.entryPrice)) {
    out.action = "WAIT";
    out.guardrailTriggered = "Level SL/TP BUY tidak valid -> dialihkan ke WAIT.";
  } else if (out.action === "SELL" && (out.stopLoss <= out.entryPrice || out.takeProfit1 >= out.entryPrice)) {
    out.action = "WAIT";
    out.guardrailTriggered = "Level SL/TP SELL tidak valid -> dialihkan ke WAIT.";
  }

  const risk = Math.abs(out.entryPrice - out.stopLoss);
  const reward = Math.abs(out.takeProfit1 - out.entryPrice);
  const rr = risk > 0 ? Number((reward / risk).toFixed(2)) : 0;
  out.riskRewardRatio = rr;
  out.slPips = Number((risk * 10).toFixed(1));

  if ((out.action === "BUY" || out.action === "SELL") && rr < 1.6) {
    out.action = "WAIT";
    out.guardrailTriggered = `Risk:Reward 1:${rr} di bawah minimum 1:1.6 -> ditahan demi keamanan modal.`;
  }
  if (quant.sessionInfo.quality === "AVOID_WIDE_SPREAD" && out.action !== "WAIT") {
    out.action = "WAIT";
    out.guardrailTriggered = "Jam Daily Rollover (04:00-06:00 WIB) spread melebar -> ditahan.";
  }
  return out;
}

async function callSingleProvider(provider, quant) {
  if (!provider.apiKey) throw new Error(`API Key ${provider.name} belum diisi`);
  const startTime = Date.now();
  const prompt = `Analis SMC XAU/USD. Jawab HANYA JSON valid tanpa markdown:
{"action":"BUY"|"SELL"|"WAIT","confidence":0-100,"setupType":"string","entryPrice":number,"stopLoss":number,"takeProfit1":number,"takeProfit2":number,"reasoning":["poin 1","poin 2"],"invalidationNote":"string"}
Aturan: Jika sideways atau Risk:Reward < 1.8 wajib action="WAIT".
Data: ${JSON.stringify({ price: quant.currentPrice, indicators: quant.indicators, smc: quant.smc, session: quant.sessionInfo, candles: quant.recent20Candles })}`;

  const res = await fetchWithTimeout(
    `${provider.baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "XAUUSD-AI-Terminal/1.2",
        Authorization: `Bearer ${provider.apiKey}`
      },
      body: JSON.stringify({
        model: provider.model,
        stream: false,
        temperature: 0.15,
        max_tokens: 800,
        messages: [{ role: "user", content: prompt }]
      })
    },
    25000
  );

  const latencyMs = Date.now() - startTime;
  const raw = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 140)}`);

  const data = parseOpenAiCompatibleBody(raw);
  if (data.error) throw new Error(typeof data.error === "string" ? data.error : data.error.message || "API Error");

  const parsed = extractSignalJson(data?.choices?.[0]?.message?.content);
  const signal = sanitizeSignal(parsed, quant);

  providerTelemetry[provider.slot].status = "ONLINE";
  providerTelemetry[provider.slot].lastLatencyMs = latencyMs;
  providerTelemetry[provider.slot].lastError = null;

  return { providerSlot: provider.slot, providerName: provider.name, model: provider.model, latencyMs, signal };
}

async function generateResilientSignal(quant, mode = "failover", overrides = {}) {
  const [primary, backup] = getProvidersConfig(overrides);
  const events = [];

  if (mode === "consensus") {
    const [r1, r2] = await Promise.allSettled([callSingleProvider(primary, quant), callSingleProvider(backup, quant)]);
    const pRes = r1.status === "fulfilled" ? r1.value : null;
    const bRes = r2.status === "fulfilled" ? r2.value : null;
    if (!pRes) { providerTelemetry.primary.status = "DOWN"; events.push(`Main gagal: ${r1.reason?.message}`); }
    if (!bRes) { providerTelemetry.backup.status = "DOWN"; events.push(`Backup gagal: ${r2.reason?.message}`); }

    if (pRes && bRes) {
      const sig = { ...pRes.signal };
      if (pRes.signal.action !== bRes.signal.action) {
        sig.action = "WAIT";
        sig.guardrailTriggered = `Consensus: ${primary.name} (${pRes.signal.action}) vs ${backup.name} (${bRes.signal.action}) tidak sepakat.`;
      }
      return { mode: "consensus", activeProvider: `${primary.name} + ${backup.name}`, failoverUsed: false, failoverEvents: events, signal: sig };
    }
    if (pRes || bRes) {
      const s = pRes || bRes;
      return { mode: "single-fallback", activeProvider: s.providerName, failoverUsed: !pRes, failoverEvents: events, signal: s.signal };
    }
  } else {
    try {
      const pRes = await callSingleProvider(primary, quant);
      return { mode: "failover", activeProvider: pRes.providerName, failoverUsed: false, failoverEvents: [], signal: pRes.signal };
    } catch (e1) {
      providerTelemetry.primary.status = "DOWN";
      events.push(`Main (${primary.name}) error: ${e1.message}`);
      try {
        const bRes = await callSingleProvider(backup, quant);
        return { mode: "failover", activeProvider: bRes.providerName, failoverUsed: true, failoverEvents: events, signal: bRes.signal };
      } catch (e2) {
        providerTelemetry.backup.status = "DOWN";
        events.push(`Backup (${backup.name}) error: ${e2.message}`);
      }
    }
  }

  return {
    mode: "offline-guard",
    activeProvider: "Offline-Guard",
    failoverUsed: true,
    failoverEvents: events,
    signal: sanitizeSignal({
      action: "WAIT",
      confidence: 40,
      setupType: "Provider AI Belum Terhubung",
      reasoning: ["Periksa API Key Vengetic & OpenAgentic di tombol Konfigurasi API."],
      invalidationNote: "Klik Test Koneksi AI untuk diagnosa."
    }, quant)
  };
}

async function testProviderConnection(provider) {
  if (!provider.apiKey) return { ok: false, name: provider.name, error: "API Key belum diisi" };
  const t0 = Date.now();
  try {
    const res = await fetchWithTimeout(`${provider.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "XAUUSD-AI-Terminal/1.2", Authorization: `Bearer ${provider.apiKey}` },
      body: JSON.stringify({ model: provider.model, stream: false, max_tokens: 15, messages: [{ role: "user", content: "Reply: OK" }] })
    }, 15000);
    const ms = Date.now() - t0;
    const raw = await res.text();
    if (!res.ok) {
      providerTelemetry[provider.slot].status = "DOWN";
      return { ok: false, name: provider.name, latencyMs: ms, error: `HTTP ${res.status}: ${raw.slice(0, 140)}` };
    }
    const parsed = parseOpenAiCompatibleBody(raw);
    if (parsed.error) throw new Error(parsed.error.message || JSON.stringify(parsed.error));
    providerTelemetry[provider.slot].status = "ONLINE";
    providerTelemetry[provider.slot].lastLatencyMs = ms;
    return { ok: true, name: provider.name, model: provider.model, latencyMs: ms };
  } catch (err) {
    providerTelemetry[provider.slot].status = "DOWN";
    return { ok: false, name: provider.name, latencyMs: Date.now() - t0, error: err.message };
  }
}

async function fetchAvailableModels(baseUrl, apiKey) {
  const res = await fetchWithTimeout(`${normalizeBaseUrl(baseUrl, DEFAULT_PRIMARY_URL)}/models`, {
    headers: { Accept: "application/json", "User-Agent": "XAUUSD-AI-Terminal/1.2", Authorization: `Bearer ${apiKey.trim()}` }
  }, 12000);
  const raw = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 140)}`);
  const json = parseOpenAiCompatibleBody(raw);
  return Array.isArray(json.data) ? json.data.map((m) => m.id).filter(Boolean) : [];
}

function getTelemetrySnapshot(overrides = {}) {
  const [primary, backup] = getProvidersConfig(overrides);
  return {
    primary: { ...providerTelemetry.primary, name: primary.name, configured: Boolean(primary.apiKey) },
    backup: { ...providerTelemetry.backup, name: backup.name, configured: Boolean(backup.apiKey) }
  };
}

module.exports = {
  buildQuantContext,
  getProvidersConfig,
  generateResilientSignal,
  getTelemetrySnapshot,
  testProviderConnection,
  fetchAvailableModels
};
