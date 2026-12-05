import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, "../../data");
const LIVE_FILE = path.join(DATA_DIR, "local_live_state.json");
const DB_FILE = path.join(DATA_DIR, "local_ledger_db.json");

let liveStore = {};
let ledgerStore = {
  chargers: {},
  transactions: {},
};

let liveDirty = false;
let ledgerDirty = false;
let liveTimer = null;
let ledgerTimer = null;

const stats = {
  startedAt: new Date().toISOString(),
  liveWrites: 0,
  liveFlushes: 0,
  ledgerWrites: 0,
  ledgerFlushes: 0,
  seededFromFirebase: false,
  seededAt: null,
};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadFromDisk() {
  try {
    ensureDir();
    if (fs.existsSync(LIVE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LIVE_FILE, "utf8"));
      if (parsed && typeof parsed === "object") liveStore = parsed;
    }
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      if (parsed && typeof parsed === "object") {
        ledgerStore.chargers = parsed.chargers || {};
        ledgerStore.transactions = parsed.transactions || {};
      }
    }
    console.log(
      `[LocalDB] Restored from disk: ${Object.keys(liveStore).length} live chargers, ${Object.keys(ledgerStore.chargers).length} chargers, ${Object.keys(ledgerStore.transactions).length} transactions`
    );
  } catch (err) {
    console.warn(`[LocalDB] Load notice:`, err.message);
  }
}

loadFromDisk();

function atomicWrite(filePath, obj) {
  ensureDir();
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, filePath);
}

export function flushLocalDb() {
  if (liveDirty) {
    try {
      atomicWrite(LIVE_FILE, liveStore);
      liveDirty = false;
      stats.liveFlushes++;
    } catch (err) {
      console.warn("[LocalDB] Live flush error:", err.message);
    }
  }
  if (ledgerDirty) {
    try {
      atomicWrite(DB_FILE, ledgerStore);
      ledgerDirty = false;
      stats.ledgerFlushes++;
    } catch (err) {
      console.warn("[LocalDB] Ledger flush error:", err.message);
    }
  }
}

function scheduleLiveFlush() {
  liveDirty = true;
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    flushLocalDb();
  }, 2500);
}

function scheduleLedgerFlush() {
  ledgerDirty = true;
  if (ledgerTimer) return;
  ledgerTimer = setTimeout(() => {
    ledgerTimer = null;
    flushLocalDb();
  }, 1000);
}

process.on("SIGINT", () => { flushLocalDb(); process.exit(0); });
process.on("SIGTERM", () => { flushLocalDb(); process.exit(0); });

function setNested(root, pathParts, val) {
  let cur = root;
  for (let i = 0; i < pathParts.length - 1; i++) {
    const k = pathParts[i];
    if (cur[k] == null || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k];
  }
  const last = pathParts[pathParts.length - 1];
  if (val === null || val === undefined) {
    delete cur[last];
  } else {
    cur[last] = val;
  }
}

/**
 * Mirror RTDB multi-path updates into local RAM + disk snapshot
 * Accepts keys like "live/charger1/connectors/1/status"
 */
export function shadowApplyLiveUpdates(updatesObj) {
  if (!updatesObj || typeof updatesObj !== "object") return;
  for (const [rawKey, val] of Object.entries(updatesObj)) {
    const parts = String(rawKey || "")
      .replace(/^\/+/, "")
      .split("/")
      .filter(Boolean);
    if (parts.length < 2) continue;
    // Strip leading "live" segment if present
    const rel = parts[0] === "live" ? parts.slice(1) : parts;
    if (rel.length === 0) continue;
    setNested(liveStore, rel, val);
    stats.liveWrites++;
  }
  scheduleLiveFlush();
}

export function shadowSetChargerLive(chargePointId, patch) {
  const id = String(chargePointId || "").trim().toLowerCase();
  if (!id || !patch) return;
  liveStore[id] = { ...(liveStore[id] || {}), ...patch };
  stats.liveWrites++;
  scheduleLiveFlush();
}

export function shadowUpsertCharger(chargePointId, data) {
  const id = String(chargePointId || "").trim().toLowerCase();
  if (!id || !data) return;
  ledgerStore.chargers[id] = { ...(ledgerStore.chargers[id] || {}), ...data, chargePointId: id };
  stats.ledgerWrites++;
  scheduleLedgerFlush();
}

export function shadowUpsertTransaction(txId, data) {
  const key = String(txId || data?.transactionId || data?.id || "").trim();
  if (!key || !data) return;
  ledgerStore.transactions[key] = { ...(ledgerStore.transactions[key] || {}), ...data, id: key };
  stats.ledgerWrites++;
  scheduleLedgerFlush();
}

export function markLocalDbSeeded() {
  stats.seededFromFirebase = true;
  stats.seededAt = new Date().toISOString();
  flushLocalDb();
}

export function getLocalDbSnapshot() {
  const liveBytes = fs.existsSync(LIVE_FILE) ? fs.statSync(LIVE_FILE).size : 0;
  const dbBytes = fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0;
  return {
    stats: {
      ...stats,
      liveFileKB: Number((liveBytes / 1024).toFixed(2)),
      ledgerFileKB: Number((dbBytes / 1024).toFixed(2)),
    },
    live: liveStore,
    chargers: ledgerStore.chargers,
    transactions: ledgerStore.transactions,
  };
}
