require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");

const { fetchXauUsdCandles } = require("./services/twelveDataService");
const {
  buildQuantContext,
  getProvidersConfig,
  generateResilientSignal,
  getTelemetrySnapshot,
  testProviderConnection,
  fetchAvailableModels
} = require("./services/aiFailoverEngine");

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

function checkPasscode(req, res, next) {
  const requiredPass = (process.env.DASHBOARD_PASSCODE || "").trim();
  if (!requiredPass) return next();
  const provided = req.headers["x-dashboard-passcode"] || req.query.passcode || "";
  if (provided !== requiredPass) {
    return res.status(401).json({ ok: false, error: "Passcode dashboard salah atau belum diisi." });
  }
  next();
}

app.get("/api/health", (req, res) => {
  const tdKey = (process.env.TWELVEDATA_API_KEY || "").trim();
  res.json({
    ok: true,
    twelveDataConfigured: Boolean(tdKey),
    passcodeRequired: Boolean((process.env.DASHBOARD_PASSCODE || "").trim()),
    providers: getTelemetrySnapshot()
  });
});

app.get("/api/market", checkPasscode, async (req, res) => {
  try {
    const interval = String(req.query.interval || "15min");
    const overrideTdKey = String(req.headers["x-twelvedata-key"] || "");
    const market = await fetchXauUsdCandles(interval, 120, overrideTdKey);
    const quant = buildQuantContext(market.candles, market.interval);
    res.json({ ok: true, market, quant });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post("/api/test-providers", checkPasscode, async (req, res) => {
  try {
    const overrides = req.body?.overrides || {};
    const [primary, backup] = getProvidersConfig(overrides);
    const [primaryResult, backupResult] = await Promise.all([
      testProviderConnection(primary),
      testProviderConnection(backup)
    ]);
    res.json({
      ok: true,
      primary: primaryResult,
      backup: backupResult,
      providers: getTelemetrySnapshot(overrides)
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/models", checkPasscode, async (req, res) => {
  try {
    const slot = req.body?.slot === "backup" ? "backup" : "primary";
    const overrides = req.body?.overrides || {};
    const [primary, backup] = getProvidersConfig(overrides);
    const target = slot === "backup" ? backup : primary;
    if (!target.apiKey) {
      return res.status(400).json({ ok: false, error: `API Key ${target.name} belum diisi.` });
    }
    const models = await fetchAvailableModels(target.baseUrl, target.apiKey);
    res.json({ ok: true, slot, name: target.name, models });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post("/api/analyze", checkPasscode, async (req, res) => {
  try {
    const interval = String(req.body?.interval || "15min");
    const mode = String(req.body?.mode || process.env.AI_ENGINE_MODE || "failover");
    const overrides = req.body?.overrides || {};
    const overrideTdKey = String(req.headers["x-twelvedata-key"] || "");

    const market = await fetchXauUsdCandles(interval, 120, overrideTdKey);
    const quant = buildQuantContext(market.candles, market.interval);
    const aiResult = await generateResilientSignal(quant, mode, overrides);

    res.json({
      ok: true,
      market,
      quant,
      ai: aiResult,
      providers: getTelemetrySnapshot(overrides)
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Server aktif di port ${PORT}`));
}

module.exports = app;
