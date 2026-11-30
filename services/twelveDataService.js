const cacheStore = new Map();
const ALLOWED_INTERVALS = new Set(["1min", "5min", "15min", "30min", "1h", "4h"]);

function generateFallbackCandles(interval = "15min", count = 100) {
  const stepMap = { "1min": 60, "5min": 300, "15min": 900, "30min": 1800, "1h": 3600, "4h": 14400 };
  const step = stepMap[interval] || 900;
  const nowSec = Math.floor(Date.now() / 1000);
  const alignedNow = nowSec - (nowSec % step);

  let price = 2742.5;
  const candles = [];
  for (let i = count; i >= 0; i--) {
    const time = alignedNow - i * step;
    const wave = Math.sin(i / 8) * 3.8 + Math.cos(i / 3) * 1.4;
    const noise = (((i * 17) % 11) - 5) * 0.35;
    const open = Number((price + noise * 0.4).toFixed(2));
    const close = Number((open + wave * 0.35 + noise).toFixed(2));
    const high = Number((Math.max(open, close) + Math.abs(noise) + 1.2).toFixed(2));
    const low = Number((Math.min(open, close) - Math.abs(noise) - 1.1).toFixed(2));
    price = close;
    candles.push({ time, datetime: new Date(time * 1000).toISOString(), open, high, low, close });
  }
  return candles;
}

function parseTwelveDataTime(datetimeStr) {
  const isoStr = datetimeStr.includes("T") ? datetimeStr : datetimeStr.replace(" ", "T") + "Z";
  const ms = Date.parse(isoStr);
  return Number.isNaN(ms) ? Math.floor(Date.now() / 1000) : Math.floor(ms / 1000);
}

async function fetchXauUsdCandles(interval = "15min", outputsize = 120, overrideApiKey = "") {
  const safeInterval = ALLOWED_INTERVALS.has(interval) ? interval : "15min";
  const apiKey = (overrideApiKey || process.env.TWELVEDATA_API_KEY || "").trim();
  const cacheKey = `XAU/USD_${safeInterval}_${outputsize}`;

  const cached = cacheStore.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < 30000) {
    return { ...cached.payload, cached: true };
  }

  if (!apiKey) {
    return {
      symbol: "XAU/USD",
      interval: safeInterval,
      source: "DEMO_SIMULATION",
      warning: "TWELVEDATA_API_KEY belum diisi. Menampilkan data simulasi sementara.",
      candles: generateFallbackCandles(safeInterval, outputsize),
      cached: false
    };
  }

  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", "XAU/USD");
  url.searchParams.set("interval", safeInterval);
  url.searchParams.set("outputsize", String(outputsize));
  url.searchParams.set("timezone", "UTC");
  url.searchParams.set("apikey", apiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  let response;
  try {
    response = await fetch(url.toString(), {
      headers: { Accept: "application/json", "User-Agent": "XAUUSD-AI-Terminal/1.2" },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  const data = await response.json();
  if (!response.ok || data.status === "error" || !Array.isArray(data.values)) {
    if (cached) return { ...cached.payload, cached: true, warning: "Limit Twelve Data, memakai cache." };
    throw new Error(data.message || `Twelve Data HTTP ${response.status}`);
  }

  const candles = data.values.slice().reverse().map((item) => ({
    time: parseTwelveDataTime(item.datetime),
    datetime: item.datetime,
    open: Number(item.open),
    high: Number(item.high),
    low: Number(item.low),
    close: Number(item.close)
  }));

  const payload = { symbol: "XAU/USD", interval: safeInterval, source: "TWELVE_DATA_LIVE", candles, cached: false };
  cacheStore.set(cacheKey, { timestamp: Date.now(), payload });
  return payload;
}

module.exports = { fetchXauUsdCandles };
