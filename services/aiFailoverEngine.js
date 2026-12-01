const cleanUrl = (u) => {
  const s = String(u || "").trim();
  const m = s.match(/\((https?:\/\/[^)]+)\)/i) || s.match(/\[(https?:\/\/[^\]]+)\]/i);
  return (m ? m[1] : s).replace(/[\[\]()]/g, "").trim().replace(/\/+$/, "").replace(/\/chat\/completions$/i, "");
};

const DEFAULT_PRIMARY_URL = cleanUrl("https://api.vengetic.biz.id/v1");
const DEFAULT_BACKUP_URL = cleanUrl("https://openagentic.id/api/v1");

const providerTelemetry = {
  primary: { name: "Vengetic-Main", status: "STANDBY", lastLatencyMs: null, lastError: null },
  backup: { name: "OpenAgentic-Backup", status: "STANDBY", lastLatencyMs: null, lastError: null }
};

function normalizeBaseUrl(rawUrl, fallbackUrl) {
  return cleanUrl(rawUrl) || cleanUrl(fallbackUrl);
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
  for (let i = 1; i < closes.length; i++) {
    arr.push(closes[i] * k + arr[i - 1] * (1 - k));
  }
  return arr;
}

function calculateWMA(values, period) {
  const out = new Array(values.length).fill(null);
  const denom = (period * (period + 1)) / 2;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out[i] = values[i];
      continue;
    }
    let sum = 0;
    for (let j = 0; j < period; j++) {
      sum += values[i - j] * (period - j);
    }
    out[i] = sum / denom;
  }
  return out;
}

function calculateHMA(closes, period = 55) {
  const halfPeriod = Math.max(2, Math.floor(period / 2));
  const sqrtPeriod = Math.max(2, Math.floor(Math.sqrt(period)));
  const wmaHalf = calculateWMA(closes, halfPeriod);
  const wmaFull = calculateWMA(closes, period);
  const diff = closes.map((_, i) => 2 * wmaHalf[i] - wmaFull[i]);
  return calculateWMA(diff, sqrtPeriod);
}

function calculateRSI(closes, period = 14) {
  if (closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(2));
}

function calculateATRSeries(candles, period = 14) {
  const trs = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  const atr = [];
  let sum = 0;
  for (let i = 0; i < trs.length; i++) {
    if (i < period) {
      sum += trs[i];
      atr.push(sum / (i + 1));
    } else {
      atr.push((atr[i - 1] * (period - 1) + trs[i]) / period);
    }
  }
  return atr;
}

function calculateChandelierExit(candles, period = 22, mult = 3.0) {
  const atr22 = calculateATRSeries(candles, period);
  const bullSeries = [];
  const bearSeries = [];
  let dir = 1;
  let longStop = candles[0].close - mult * atr22[0];
  let shortStop = candles[0].close + mult * atr22[0];

  for (let i = 0; i < candles.length; i++) {
    const start = Math.max(0, i - period + 1);
    let highestHigh = -Infinity;
    let lowestLow = Infinity;
    for (let j = start; j <= i; j++) {
      if (candles[j].high > highestHigh) highestHigh = candles[j].high;
      if (candles[j].low < lowestLow) lowestLow = candles[j].low;
    }

    const rawLong = highestHigh - mult * atr22[i];
    const rawShort = lowestLow + mult * atr22[i];

    const prevClose = i > 0 ? candles[i - 1].close : candles[i].close;
    longStop = prevClose > longStop ? Math.max(rawLong, longStop) : rawLong;
    shortStop = prevClose < shortStop ? Math.min(rawShort, shortStop) : rawShort;

    if (candles[i].close > shortStop) dir = 1;
    else if (candles[i].close < longStop) dir = -1;

    if (dir === 1) {
      bullSeries.push({ time: candles[i].time, value: Number(longStop.toFixed(2)) });
      bearSeries.push({ time: candles[i].time });
    } else {
      bullSeries.push({ time: candles[i].time });
      bearSeries.push({ time: candles[i].time, value: Number(shortStop.toFixed(2)) });
    }
  }

  return {
    direction: dir === 1 ? "BULLISH" : "BEARISH",
    activeStop: Number((dir === 1 ? longStop : shortStop).toFixed(2)),
    longStop: Number(longStop.toFixed(2)),
    shortStop: Number(shortStop.toFixed(2)),
    bullSeries,
    bearSeries
  };
}

function detectMarketStructure(candles) {
  const swings = [];
  for (let i = 3; i < candles.length - 3; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const isHigh =
      h >= candles[i - 1].high &&
      h >= candles[i - 2].high &&
      h >= candles[i - 3].high &&
      h > candles[i + 1].high &&
      h > candles[i + 2].high &&
      h > candles[i + 3].high;
    const isLow =
      l <= candles[i - 1].low &&
      l <= candles[i - 2].low &&
      l <= candles[i - 3].low &&
      l < candles[i + 1].low &&
      l < candles[i + 2].low &&
      l < candles[i + 3].low;

    if (isHigh) swings.push({ type: "SH", price: h, index: i, time: candles[i].datetime });
    if (isLow) swings.push({ type: "SL", price: l, index: i, time: candles[i].datetime });
  }

  const lastSH = [...swings].reverse().find((s) => s.type === "SH") || { price: Math.max(...candles.slice(-25).map((c) => c.high)), index: candles.length - 10 };
  const lastSL = [...swings].reverse().find((s) => s.type === "SL") || { price: Math.min(...candles.slice(-25).map((c) => c.low)), index: candles.length - 10 };
  const lastClose = candles[candles.length - 1].close;

  let structureBias = "RANGING_EQUILIBRIUM";
  let lastEvent = "Konsolidasi Internal";

  if (lastClose > lastSH.price) {
    structureBias = "BULLISH_BOS";
    lastEvent = `Bullish BOS tembus Swing High $${lastSH.price.toFixed(2)}`;
  } else if (lastClose < lastSL.price) {
    structureBias = "BEARISH_BOS";
    lastEvent = `Bearish BOS tembus Swing Low $${lastSL.price.toFixed(2)}`;
  } else if (lastSH.index > lastSL.index) {
    structureBias = "BULLISH_PULLBACK";
    lastEvent = `Higher High di $${lastSH.price.toFixed(2)} (Retracement)`;
  } else {
    structureBias = "BEARISH_PULLBACK";
    lastEvent = `Lower Low di $${lastSL.price.toFixed(2)} (Retracement)`;
  }

  return {
    bias: structureBias,
    lastEvent,
    swingHigh: Number(lastSH.price.toFixed(2)),
    swingLow: Number(lastSL.price.toFixed(2))
  };
}

function detectSMCZones(candles, atr14) {
  const lastPrice = candles[candles.length - 1].close;
  const zones = [];

  for (let i = Math.max(2, candles.length - 45); i < candles.length - 1; i++) {
    const c1 = candles[i - 2];
    const c2 = candles[i - 1];
    const c3 = candles[i];
    if (c3.low > c1.high && c2.close > c2.open && c3.low - c1.high >= Math.max(0.35, atr14 * 0.2)) {
      const mitigated = candles.slice(i + 1).some((f) => f.low <= c1.high);
      if (!mitigated) {
        zones.push({
          category: "FVG",
          type: "BULLISH_FVG",
          top: Number(c3.low.toFixed(2)),
          bottom: Number(c1.high.toFixed(2)),
          mid: Number(((c3.low + c1.high) / 2).toFixed(2)),
          time: c2.datetime
        });
      }
    }
    if (c3.high < c1.low && c2.close < c2.open && c1.low - c3.high >= Math.max(0.35, atr14 * 0.2)) {
      const mitigated = candles.slice(i + 1).some((f) => f.high >= c1.low);
      if (!mitigated) {
        zones.push({
          category: "FVG",
          type: "BEARISH_FVG",
          top: Number(c1.low.toFixed(2)),
          bottom: Number(c3.high.toFixed(2)),
          mid: Number(((c1.low + c3.high) / 2).toFixed(2)),
          time: c2.datetime
        });
      }
    }
  }

  for (let i = Math.max(2, candles.length - 50); i < candles.length - 2; i++) {
    const ob = candles[i];
    const imp1 = candles[i + 1];
    const imp2 = candles[i + 2];
    const bullDisplacement = imp1.close > imp1.open && imp2.close > ob.high && imp2.close - ob.low >= atr14 * 1.3;
    const bearDisplacement = imp1.close < imp1.open && imp2.close < ob.low && ob.high - imp2.close >= atr14 * 1.3;

    if (ob.close < ob.open && bullDisplacement) {
      const invalidated = candles.slice(i + 3).some((f) => f.close < ob.low);
      if (!invalidated) {
        zones.push({
          category: "OB",
          type: "BULLISH_OB",
          top: Number(ob.high.toFixed(2)),
          bottom: Number(ob.low.toFixed(2)),
          mid: Number(((ob.high + ob.low) / 2).toFixed(2)),
          time: ob.datetime
        });
      }
    }

    if (ob.close > ob.open && bearDisplacement) {
      const invalidated = candles.slice(i + 3).some((f) => f.close > ob.high);
      if (!invalidated) {
        zones.push({
          category: "OB",
          type: "BEARISH_OB",
          top: Number(ob.high.toFixed(2)),
          bottom: Number(ob.low.toFixed(2)),
          mid: Number(((ob.high + ob.low) / 2).toFixed(2)),
          time: ob.datetime
        });
      }
    }
  }

  for (let i = Math.max(1, candles.length - 30); i < candles.length; i++) {
    const c = candles[i];
    const fullRange = c.high - c.low;
    if (fullRange < atr14 * 0.85) continue;
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const upperWick = c.high - Math.max(c.open, c.close);

    if (lowerWick / fullRange >= 0.58) {
      zones.push({
        category: "RB",
        type: "BULLISH_RB",
        top: Number(Math.min(c.open, c.close).toFixed(2)),
        bottom: Number(c.low.toFixed(2)),
        mid: Number(((Math.min(c.open, c.close) + c.low) / 2).toFixed(2)),
        time: c.datetime
      });
    } else if (upperWick / fullRange >= 0.58) {
      zones.push({
        category: "RB",
        type: "BEARISH_RB",
        top: Number(c.high.toFixed(2)),
        bottom: Number(Math.max(c.open, c.close).toFixed(2)),
        mid: Number(((c.high + Math.max(c.open, c.close)) / 2).toFixed(2)),
        time: c.datetime
      });
    }
  }

  return zones
    .map((z) => {
      const dist = Number(Math.abs(lastPrice - z.mid).toFixed(2));
      return { ...z, distanceDollars: dist, distancePips: Number((dist * 10).toFixed(1)) };
    })
    .sort((a, b) => a.distanceDollars - b.distanceDollars)
    .slice(0, 8);
}

function calculateFibonacci(candles, structure) {
  const high = structure.swingHigh;
  const low = structure.swingLow;
  const range = Math.max(0.5, high - low);
  const lastPrice = candles[candles.length - 1].close;
  const isBullLeg = structure.bias.startsWith("BULLISH");

  const levels = isBullLeg
    ? {
        "0.000": Number(high.toFixed(2)),
        "0.236": Number((high - range * 0.236).toFixed(2)),
        "0.382": Number((high - range * 0.382).toFixed(2)),
        "0.500_EQ": Number((high - range * 0.5).toFixed(2)),
        "0.618_GP": Number((high - range * 0.618).toFixed(2)),
        "0.786_OTE": Number((high - range * 0.786).toFixed(2)),
        "1.000": Number(low.toFixed(2)),
        "-0.272_EXT": Number((high + range * 0.272).toFixed(2))
      }
    : {
        "0.000": Number(low.toFixed(2)),
        "0.236": Number((low + range * 0.236).toFixed(2)),
        "0.382": Number((low + range * 0.382).toFixed(2)),
        "0.500_EQ": Number((low + range * 0.5).toFixed(2)),
        "0.618_GP": Number((low + range * 0.618).toFixed(2)),
        "0.786_OTE": Number((low + range * 0.786).toFixed(2)),
        "1.000": Number(high.toFixed(2)),
        "-0.272_EXT": Number((low - range * 0.272).toFixed(2))
      };

  const eq = Number(((high + low) / 2).toFixed(2));
  const pct = Number((((lastPrice - low) / range) * 100).toFixed(1));
  const zoneLabel = lastPrice < eq ? `DISCOUNT (${pct}%)` : lastPrice > eq ? `PREMIUM (${pct}%)` : "EQUILIBRIUM (50%)";

  return {
    legDirection: isBullLeg ? "BULLISH_LEG" : "BEARISH_LEG",
    equilibrium: eq,
    zoneLabel,
    levels
  };
}

function getTradingSessionInfo() {
  const wibHour = (new Date().getUTCHours() + 7) % 24;
  if (wibHour >= 19 && wibHour < 23) {
    return { session: "LONDON_NY_OVERLAP", quality: "PRIME", note: "Likuiditas tertinggi & volume institusi puncak (19:00-23:00 WIB)." };
  }
  if (wibHour >= 14 && wibHour < 19) {
    return { session: "LONDON_SESSION", quality: "GOOD", note: "Sesi London aktif, sering membentuk ekspansi tren (14:00-19:00 WIB)." };
  }
  if (wibHour >= 4 && wibHour < 6) {
    return { session: "DAILY_ROLLOVER", quality: "AVOID_WIDE_SPREAD", note: "Jam rollover broker (04:00-06:00 WIB), spread melebar — tahan entry." };
  }
  if (wibHour >= 6 && wibHour < 14) {
    return { session: "ASIAN_SESSION", quality: "RANGING", note: "Sesi Asia akumulasi range (06:00-14:00 WIB), fokus scalp ekstrem OB/FVG." };
  }
  return { session: "NEW_YORK_LATE", quality: "MODERATE", note: "Sesi New York akhir (23:00-04:00 WIB), waspadai profit-taking." };
}

function buildQuantContext(candles, interval) {
  const closes = candles.map((c) => c.close);
  const ema20Arr = calculateEMA(closes, 20);
  const ema50Arr = calculateEMA(closes, 50);
  const hma55Arr = calculateHMA(closes, 55);
  const atr14Arr = calculateATRSeries(candles, 14);
  const chandelier = calculateChandelierExit(candles, 22, 3.0);

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2] || last;
  const ema20 = Number(ema20Arr[ema20Arr.length - 1].toFixed(2));
  const ema50 = Number(ema50Arr[ema50Arr.length - 1].toFixed(2));
  const hma55 = Number(hma55Arr[hma55Arr.length - 1].toFixed(2));
  const hma55Prev = Number((hma55Arr[hma55Arr.length - 2] || hma55).toFixed(2));
  const hmaSlope = hma55 >= hma55Prev ? "RISING" : "FALLING";

  const rsi14 = calculateRSI(closes, 14);
  const atr14 = Number(atr14Arr[atr14Arr.length - 1].toFixed(2));

  const recentRanges = candles.slice(-21, -1).map((c) => c.high - c.low);
  const avgRange = recentRanges.length ? recentRanges.reduce((a, b) => a + b, 0) / recentRanges.length : atr14;
  const lastRange = last.high - last.low;
  const rvr = Number((avgRange > 0 ? lastRange / avgRange : 1.0).toFixed(2));

  const structure = detectMarketStructure(candles);
  const smcZones = detectSMCZones(candles, atr14);
  const fibonacci = calculateFibonacci(candles, structure);
  const sessionInfo = getTradingSessionInfo();

  let trendBias = "SIDEWAYS / CHOPPY";
  if (last.close > hma55 && ema20 > ema50 && chandelier.direction === "BULLISH") {
    trendBias = "STRONG_BULLISH";
  } else if (last.close < hma55 && ema20 < ema50 && chandelier.direction === "BEARISH") {
    trendBias = "STRONG_BEARISH";
  } else if (last.close > ema20 && ema20 > ema50) {
    trendBias = "BULLISH_UPTREND";
  } else if (last.close < ema20 && ema20 < ema50) {
    trendBias = "BEARISH_DOWNTREND";
  }

  let score = 45;
  const checklist = [];
  if (trendBias.includes("STRONG")) {
    score += 18;
    checklist.push({ label: "HMA 55 + EMA + Chandelier Searah", ok: true });
  } else if (trendBias.includes("TREND")) {
    score += 10;
    checklist.push({ label: "Trend EMA 20/50 Terkonfirmasi", ok: true });
  } else {
    checklist.push({ label: "Trend Campuran / Konsolidasi", ok: false });
  }

  const nearestZone = smcZones[0];
  if (nearestZone && nearestZone.distanceDollars <= atr14 * 1.2) {
    score += 17;
    checklist.push({ label: `Harga Dekat ${nearestZone.type} ($${nearestZone.mid})`, ok: true });
  } else {
    checklist.push({ label: "Belum Menyentuh Zona OB/FVG Terdekat", ok: false });
  }

  if ((trendBias.includes("BULLISH") && fibonacci.zoneLabel.startsWith("DISCOUNT")) ||
      (trendBias.includes("BEARISH") && fibonacci.zoneLabel.startsWith("PREMIUM"))) {
    score += 12;
    checklist.push({ label: `Posisi Ideal ${fibonacci.zoneLabel}`, ok: true });
  } else {
    checklist.push({ label: `Zona Fib ${fibonacci.zoneLabel}`, ok: false });
  }

  if (sessionInfo.quality === "PRIME" || sessionInfo.quality === "GOOD") {
    score += 8;
    checklist.push({ label: `Likuiditas Optimal (${sessionInfo.session})`, ok: true });
  } else {
    score -= 8;
    checklist.push({ label: `Likuiditas Sesi ${sessionInfo.session}`, ok: false });
  }

  score = Math.min(98, Math.max(15, score));

  return {
    symbol: "XAU/USD",
    interval,
    currentPrice: last.close,
    priceChange: Number((last.close - prev.close).toFixed(2)),
    lastCandleTime: last.datetime,
    indicators: {
      ema20,
      ema50,
      hma55,
      hmaSlope,
      rsi14,
      atr14,
      rvr,
      chandelierDirection: chandelier.direction,
      chandelierStop: chandelier.activeStop,
      trendBias
    },
    structure,
    smc: {
      zones: smcZones,
      nearestZone: nearestZone || null
    },
    fibonacci,
    confluence: {
      score,
      checklist
    },
    sessionInfo,
    recent20Candles: candles.slice(-20).map((c) => ({
      t: c.datetime,
      o: c.open,
      h: c.high,
      l: c.low,
      c: c.close
    })),
    chartOverlays: {
      ema20Series: candles.map((c, i) => ({ time: c.time, value: Number(ema20Arr[i].toFixed(2)) })),
      ema50Series: candles.map((c, i) => ({ time: c.time, value: Number(ema50Arr[i].toFixed(2)) })),
      hma55Series: candles.map((c, i) => ({ time: c.time, value: Number(hma55Arr[i].toFixed(2)) })),
      chandelierBullSeries: chandelier.bullSeries,
      chandelierBearSeries: chandelier.bearSeries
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

function extractMessageText(choice) {
  if (!choice) return "";
  const msg = choice.message || choice.delta || {};
  if (typeof msg.content === "string" && msg.content.trim()) return msg.content;
  if (Array.isArray(msg.content)) {
    const joined = msg.content.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
    if (joined.trim()) return joined;
  }
  if (typeof choice.text === "string" && choice.text.trim()) return choice.text;
  if (typeof msg.reasoning_content === "string" && msg.reasoning_content.trim()) return msg.reasoning_content;
  return "";
}

function parseOpenAiCompatibleBody(rawBody) {
  const trimmed = (rawBody || "").trim();
  if (!trimmed) throw new Error("Respons AI kosong");
  try {
    return JSON.parse(trimmed);
  } catch (_) {}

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
      return {
        ...(lastObj || {}),
        choices: [{ message: { content: combined || extractMessageText(lastObj?.choices?.[0]) } }]
      };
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
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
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

function normalizeActionWord(rawAction) {
  const up = String(rawAction || "").trim().toUpperCase();
  if (up.includes("BUY") || up.includes("LONG")) return "BUY";
  if (up.includes("SELL") || up.includes("SHORT")) return "SELL";
  if (["WAIT", "HOLD", "NEUTRAL", "NO_TRADE", "NO TRADE", "SIDELINE"].some((w) => up.includes(w))) return "WAIT";
  return null;
}

function extractSignalJson(rawText) {
  if (!rawText) throw new Error("Konten balasan AI kosong");
  let cleaned = String(rawText)
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  if (cleaned.toLowerCase().includes("<think>")) {
    const firstBrace = cleaned.indexOf("{");
    if (firstBrace !== -1) cleaned = cleaned.slice(firstBrace);
  }

  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        try {
          const parsed = JSON.parse(cleaned.slice(start, i + 1));
          const normAct = normalizeActionWord(parsed.action ?? parsed.signal ?? parsed.decision ?? parsed.recommendation);
          if (normAct) {
            return { ...parsed, action: normAct };
          }
        } catch (_) {}
        start = -1;
      }
    }
  }

  // Fallback jika JSON terpotong di akhir respons
  const actMatch = cleaned.match(/"(?:action|signal|decision)"\s*:\s*"([^"]+)"/i);
  if (actMatch) {
    const normAct = normalizeActionWord(actMatch[1]);
    if (normAct) {
      const numField = (k) => {
        const m = cleaned.match(new RegExp(`"${k}"\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`, "i"));
        return m ? Number(m[1]) : undefined;
      };
      const strField = (k) => {
        const m = cleaned.match(new RegExp(`"${k}"\\s*:\\s*"([^"]+)"`, "i"));
        return m ? m[1] : undefined;
      };
      return {
        action: normAct,
        confidence: numField("confidence") || 60,
        setupType: strField("setupType") || "SMC & HMA 55",
        entryPrice: numField("entryPrice"),
        stopLoss: numField("stopLoss"),
        takeProfit1: numField("takeProfit1"),
        takeProfit2: numField("takeProfit2"),
        reasoning: ["Output JSON dipulihkan otomatis dari respons panjang model."]
      };
    }
  }

  throw new Error(`JSON sinyal tidak ditemukan. Preview output: ${cleaned.slice(0, 140)}`);
}

function sanitizeSignal(sig, quant) {
  const price = quant.currentPrice;
  const atr = Math.max(1.0, quant.indicators.atr14 || 2.5);
  const entry = Number(sig.entryPrice) || price;
  const out = {
    action: sig.action || "WAIT",
    confidence: Math.min(100, Math.max(0, Number(sig.confidence) || 50)),
    setupType: String(sig.setupType || "SMC Order Block & HMA 55"),
    marketPhase: String(sig.marketPhase || quant.structure.lastEvent),
    entryPrice: entry,
    entryZoneLow: Number(sig.entryZoneLow) || Number((entry - atr * 0.25).toFixed(2)),
    entryZoneHigh: Number(sig.entryZoneHigh) || Number((entry + atr * 0.25).toFixed(2)),
    stopLoss: Number(sig.stopLoss) || Number((entry - atr * 1.5).toFixed(2)),
    takeProfit1: Number(sig.takeProfit1) || Number((entry + atr * 2.5).toFixed(2)),
    takeProfit2: Number(sig.takeProfit2) || Number((entry + atr * 3.8).toFixed(2)),
    takeProfit3: Number(sig.takeProfit3) || Number((entry + atr * 5.2).toFixed(2)),
    reasoning: Array.isArray(sig.reasoning) ? sig.reasoning.slice(0, 4) : ["Evaluasi struktur SMC & HMA 55 selesai."],
    invalidationNote: String(sig.invalidationNote || "Setup batal jika candle close menembus Stop Loss."),
    alternativeScenario: String(sig.alternativeScenario || "Jika struktur berbalik (CHoCH), tunggu retest zona OB/FVG berlawanan."),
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
  out.tp1Pips = Number((reward * 10).toFixed(1));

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

async function callSingleProvider(provider, quant, timeoutMs = 25000) {
  if (!provider.apiKey) throw new Error(`API Key ${provider.name} belum diisi`);
  const startTime = Date.now();
  const prompt = `Output ONLY valid raw JSON (no markdown, no explanation, no <think>).
Analyze XAU/USD SMC data and return:
{
  "action": "BUY" | "SELL" | "WAIT",
  "confidence": 0-100,
  "setupType": "Nama pola SMC spesifik",
  "marketPhase": "Fase struktur market",
  "entryPrice": number,
  "entryZoneLow": number,
  "entryZoneHigh": number,
  "stopLoss": number,
  "takeProfit1": number,
  "takeProfit2": number,
  "takeProfit3": number,
  "reasoning": ["Alasan SMC & OB/FVG", "Alasan HMA 55 & Chandelier Exit", "Alasan Fibonacci", "Alasan Sesi & ATR"],
  "invalidationNote": "Harga pembatalan setup",
  "alternativeScenario": "Skenario cadangan"
}
Rules: If market is sideways/choppy or Risk:Reward TP1 < 1.8 set action="WAIT".
Market Data: ${JSON.stringify({
    timeframe: quant.interval,
    price: quant.currentPrice,
    indicators: quant.indicators,
    structure: quant.structure,
    smcZones: quant.smc.zones.slice(0, 4),
    fibonacci: quant.fibonacci,
    session: quant.sessionInfo,
    recentCandles: quant.recent20Candles.slice(-10)
  })}`;

  const res = await fetchWithTimeout(
    `${provider.baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "XAUUSD-AI-Terminal/2.1",
        Authorization: `Bearer ${provider.apiKey}`
      },
      body: JSON.stringify({
        model: provider.model,
        stream: false,
        temperature: 0.1,
        max_tokens: 2500,
        messages: [
          { role: "system", content: "You are an institutional XAU/USD SMC trading JSON API. Output strictly one valid JSON object and nothing else." },
          { role: "user", content: prompt }
        ]
      })
    },
    timeoutMs
  );

  const latencyMs = Date.now() - startTime;
  const raw = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 140)}`);

  const data = parseOpenAiCompatibleBody(raw);
  if (data.error) throw new Error(typeof data.error === "string" ? data.error : data.error.message || "API Error");

  const contentText = extractMessageText(data?.choices?.[0]);
  const parsed = extractSignalJson(contentText);
  const signal = sanitizeSignal(parsed, quant);

  providerTelemetry[provider.slot].status = "ONLINE";
  providerTelemetry[provider.slot].lastLatencyMs = latencyMs;
  providerTelemetry[provider.slot].lastError = null;

  return {
    providerSlot: provider.slot,
    providerName: provider.name,
    model: provider.model,
    latencyMs,
    signal
  };
}

async function generateResilientSignal(quant, mode = "failover", overrides = {}) {
  const [primary, backup] = getProvidersConfig(overrides);
  const events = [];

  if (mode === "primary-only") {
    try {
      const pRes = await callSingleProvider(primary, quant, 30000);
      return { mode, activeProvider: pRes.providerName, model: pRes.model, latencyMs: pRes.latencyMs, failoverUsed: false, failoverEvents: [], signal: pRes.signal };
    } catch (e1) {
      providerTelemetry.primary.status = "DOWN";
      events.push(`Main (${primary.name}) error: ${e1.message}`);
    }
  } else if (mode === "backup-only") {
    try {
      const bRes = await callSingleProvider(backup, quant, 25000);
      return { mode, activeProvider: bRes.providerName, model: bRes.model, latencyMs: bRes.latencyMs, failoverUsed: false, failoverEvents: [], signal: bRes.signal };
    } catch (e2) {
      providerTelemetry.backup.status = "DOWN";
      events.push(`Backup (${backup.name}) error: ${e2.message}`);
    }
  } else if (mode === "consensus") {
    const [r1, r2] = await Promise.allSettled([
      callSingleProvider(primary, quant, 25000),
      callSingleProvider(backup, quant, 25000)
    ]);
    const pRes = r1.status === "fulfilled" ? r1.value : null;
    const bRes = r2.status === "fulfilled" ? r2.value : null;
    if (!pRes) {
      providerTelemetry.primary.status = "DOWN";
      events.push(`Main gagal: ${r1.reason?.message}`);
    }
    if (!bRes) {
      providerTelemetry.backup.status = "DOWN";
      events.push(`Backup gagal: ${r2.reason?.message}`);
    }

    if (pRes && bRes) {
      const sig = { ...pRes.signal };
      if (pRes.signal.action !== bRes.signal.action) {
        sig.action = "WAIT";
        sig.guardrailTriggered = `Consensus: ${primary.name} (${pRes.signal.action}) vs ${backup.name} (${bRes.signal.action}) tidak sepakat -> ditahan.`;
      }
      return {
        mode: "consensus",
        activeProvider: `${primary.name} + ${backup.name}`,
        model: `${pRes.model} + ${bRes.model}`,
        latencyMs: Math.max(pRes.latencyMs, bRes.latencyMs),
        failoverUsed: false,
        failoverEvents: events,
        signal: sig
      };
    }
    if (pRes || bRes) {
      const s = pRes || bRes;
      return {
        mode: "single-fallback",
        activeProvider: s.providerName,
        model: s.model,
        latencyMs: s.latencyMs,
        failoverUsed: !pRes,
        failoverEvents: events,
        signal: s.signal
      };
    }
  } else {
    try {
      const pRes = await callSingleProvider(primary, quant, 15000);
      return {
        mode: "failover",
        activeProvider: pRes.providerName,
        model: pRes.model,
        latencyMs: pRes.latencyMs,
        failoverUsed: false,
        failoverEvents: [],
        signal: pRes.signal
      };
    } catch (e1) {
      providerTelemetry.primary.status = "DOWN";
      events.push(`Main (${primary.name}) error: ${e1.message}`);
      try {
        const bRes = await callSingleProvider(backup, quant, 25000);
        return {
          mode: "failover",
          activeProvider: bRes.providerName,
          model: bRes.model,
          latencyMs: bRes.latencyMs,
          failoverUsed: true,
          failoverEvents: events,
          signal: bRes.signal
        };
      } catch (e2) {
        providerTelemetry.backup.status = "DOWN";
        events.push(`Backup (${backup.name}) error: ${e2.message}`);
      }
    }
  }

  return {
    mode: "offline-guard",
    activeProvider: "Offline-Guard",
    model: "local-quant",
    latencyMs: 0,
    failoverUsed: true,
    failoverEvents: events,
    signal: sanitizeSignal(
      {
        action: "WAIT",
        confidence: 40,
        setupType: "Provider AI Belum Terhubung",
        reasoning: ["Periksa API Key Vengetic & OpenAgentic di tombol Konfigurasi API atau Environment Variables Vercel."],
        invalidationNote: "Klik Test Koneksi AI untuk diagnosa."
      },
      quant
    )
  };
}

async function testProviderConnection(provider) {
  if (!provider.apiKey) return { ok: false, name: provider.name, error: "API Key belum diisi" };
  const t0 = Date.now();
  try {
    const res = await fetchWithTimeout(
      `${provider.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "XAUUSD-AI-Terminal/2.1",
          Authorization: `Bearer ${provider.apiKey}`
        },
        body: JSON.stringify({
          model: provider.model,
          stream: false,
          max_tokens: 150,
          messages: [{ role: "user", content: "Reply with exact word: OK" }]
        })
      },
      20000
    );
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
  const res = await fetchWithTimeout(
    `${normalizeBaseUrl(baseUrl, DEFAULT_PRIMARY_URL)}/models`,
    {
      headers: {
        Accept: "application/json",
        "User-Agent": "XAUUSD-AI-Terminal/2.1",
        Authorization: `Bearer ${apiKey.trim()}`
      }
    },
    12000
  );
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
