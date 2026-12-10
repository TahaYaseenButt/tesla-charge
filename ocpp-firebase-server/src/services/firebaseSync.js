import { db, rtdb } from "../config/firebase.js";
import { doc, setDoc, getDoc, updateDoc, collection, query, where, limit, getDocs, deleteField } from "firebase/firestore";
import { ref, update as fbUpdate, set, get, remove } from "firebase/database";
import {
  shadowApplyLiveUpdates,
  shadowUpsertCharger,
  shadowUpsertTransaction,
  markLocalDbSeeded,
  getLocalDbSnapshot,
} from "./localDb.js";

// Side-by-side shadow wrapper: writes to Firebase RTDB AND localDb RAM+disk snapshot simultaneously
async function update(r, updatesObj) {
  try {
    const base = r?._path?.pieces_?.join?.("/") || "";
    if (base && updatesObj && typeof updatesObj === "object") {
      const prefixed = {};
      for (const [k, v] of Object.entries(updatesObj)) {
        prefixed[`${base}/${k}`] = v;
      }
      shadowApplyLiveUpdates(prefixed);
    } else {
      shadowApplyLiveUpdates(updatesObj);
    }
  } catch (_e) {}
  return fbUpdate(r, updatesObj);
}

// One-time non-blocking seed of localDb from Firebase on startup for side-by-side parity
setTimeout(async () => {
  try {
    const [chSnap, txSnap, liveSnap] = await Promise.all([
      getDocs(collection(db, "chargers")).catch(() => null),
      getDocs(collection(db, "transactions")).catch(() => null),
      get(ref(rtdb, "live")).catch(() => null),
    ]);
    if (chSnap) {
      chSnap.docs.forEach((d) => shadowUpsertCharger(d.id, d.data()));
    }
    if (txSnap) {
      txSnap.docs.forEach((d) => shadowUpsertTransaction(d.id, d.data()));
    }
    if (liveSnap && liveSnap.exists()) {
      const liveAll = liveSnap.val() || {};
      const existingLive = getLocalDbSnapshot().live || {};
      const flat = {};
      for (const [cid, data] of Object.entries(liveAll)) {
        // Never overwrite fresher local disk state with stale Firebase RTDB data on restart
        if (!existingLive[cid]) {
          flat[`live/${cid}`] = data;
        }
      }
      if (Object.keys(flat).length > 0) {
        shadowApplyLiveUpdates(flat);
      }
    }
    markLocalDbSeeded();
    console.log(`[LocalDB] Side-by-side seed complete (${chSnap?.size || 0} chargers, ${txSnap?.size || 0} transactions).`);
  } catch (err) {
    console.warn("[LocalDB] Seed notice:", err.message);
  }
}, 3000);
import fs from "fs";
import path from "path";
import { sendPushNotification } from "./notificationService.js";
import { getKarachiIso } from "../utils/time.js";

/**
 * Fetch push tokens registered for a charger (SQLite + Firestore + RTDB fallback)
 */
async function getSubscribedPushTokens(chargePointId) {
  const cleanId = (chargePointId || "charger1").trim().toLowerCase();
  const tokens = new Set();

  // 1. Fetch from local SQLite push_tokens table (optional if SQLite module exists)
  try {
    const dbMod = await import("../database/db.js").catch(() => null);
    if (dbMod?.db) {
      const rows = dbMod.db.prepare("SELECT token FROM push_tokens WHERE charge_point_id = ? OR charge_point_id = 'charger1'").all(cleanId);
      rows.forEach((r) => { if (r.token) tokens.add(r.token); });
    }
  } catch (_sqlErr) {}

  // 2. Fetch from Firestore chargers/${cleanId}
  try {
    const cSnap = await getDoc(doc(db, "chargers", cleanId));
    if (cSnap.exists()) {
      const cData = cSnap.data();
      if (Array.isArray(cData.pushTokens)) {
        cData.pushTokens.forEach((t) => { if (t) tokens.add(t); });
      }
      if (cData.lastPushToken) tokens.add(cData.lastPushToken);
      if (cData.pushToken) tokens.add(cData.pushToken);

      if (cData.configuredByUserId) {
        try {
          const uSnap = await getDoc(doc(db, "users", cData.configuredByUserId));
          if (uSnap.exists() && uSnap.data().pushToken) {
            tokens.add(uSnap.data().pushToken);
          }
        } catch (_uErr) {}
      }
    }
  } catch (err) {
    console.warn("[Push] Error fetching tokens from Firestore charger:", err.message);
  }

  // 2. Query users assigned to this charger
  try {
    const uQuery = query(collection(db, "users"), where("defaultChargerId", "==", cleanId));
    const uDocs = await getDocs(uQuery);
    uDocs.forEach((d) => {
      const pToken = d.data()?.pushToken;
      if (pToken) tokens.add(pToken);
    });
  } catch (_e) {}

  // 3. Fallback to RTDB
  try {
    const snap = await get(ref(rtdb, `notifications/subscribers/${cleanId}`));
    if (snap.exists()) {
      const data = snap.val();
      Object.values(data).forEach((v) => { if (v?.token) tokens.add(v.token); });
    }
  } catch (_e) {}

  return Array.from(tokens);
}

const LOCAL_DATA_FILE = path.join(process.cwd(), "data", "transactions.json");

export function saveLocalServerTransaction(tx) {
  try {
    const dir = path.dirname(LOCAL_DATA_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let existing = [];
    if (fs.existsSync(LOCAL_DATA_FILE)) {
      try {
        existing = JSON.parse(fs.readFileSync(LOCAL_DATA_FILE, "utf8"));
        if (!Array.isArray(existing)) existing = [];
      } catch (parseErr) {
        console.error("[LocalStorage Error] Corrupted transactions.json, backing up:", parseErr.message);
        try { fs.copyFileSync(LOCAL_DATA_FILE, `${LOCAL_DATA_FILE}.corrupt.${Date.now()}`); } catch (_e) {}
        existing = [];
      }
    }
    const txId = String(tx.transactionId || tx.id);
    const idx = existing.findIndex((t) => String(t.transactionId || t.id) === txId);
    if (idx >= 0) {
      existing[idx] = { ...existing[idx], ...tx };
    } else {
      existing.unshift(tx);
    }
    const tmpFile = `${LOCAL_DATA_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(existing, null, 2), "utf8");
    fs.renameSync(tmpFile, LOCAL_DATA_FILE);
    console.log(`[LocalStorage] Saved session #${txId} to data/transactions.json`);
  } catch (err) {
    console.error("[LocalStorage Error] saveLocalServerTransaction:", err.message);
  }
}

export function getLocalServerTransactions() {
  try {
    if (fs.existsSync(LOCAL_DATA_FILE)) {
      return JSON.parse(fs.readFileSync(LOCAL_DATA_FILE, "utf8"));
    }
  } catch (_e) {}
  return [];
}

/**
 * HYBRID STORAGE LAYOUT
 * ─────────────────────────────────────────────────────────────────────────
 * Realtime Database (cheap, high-frequency, billed by bandwidth):
 *   live/{chargerId}/status              "Online" | "Offline"
 *   live/{chargerId}/lastHeartbeat       ISO string
 *   live/{chargerId}/connectors/{id}     { status, errorCode, info, updatedAt, telemetry{...} }
 *   live/{chargerId}/activeTx/{connId}   { transactionId, idTag, startTime, meterStart, currentPowerKw, currentEnergyWh, socStart, socCurrent }
 *   live/{chargerId}/lastCompletedTx     full summary of the most recently finished session (with socStart, socStop)
 *
 * Firestore (permanent, queryable, billed per document op):
 *   chargers/{chargerId}                 hardware info + setup (model, location)
 *   transactions/{transactionId}         written ONLY on start and stop (with socStart, socStop, cost, energy)
 *
 * Local Server Disk (data/transactions.json):
 *   full json backup of all sessions with start/stop percentages and costs
 * ─────────────────────────────────────────────────────────────────────────
 */

const nowIso = () => getKarachiIso();

// RTDB keys cannot contain . # $ [ ] /
const safeKey = (id) => String(id).replace(/[.#$[\]/]/g, "_");
const livePath = (chargePointId, ...parts) =>
  ["live", safeKey(chargePointId), ...parts.map(safeKey)].join("/");

/**
 * Sync charger registration and boot notification
 * Firestore: hardware info (rare). RTDB: online status.
 */
export async function saveChargerBoot(chargePointId, data) {
  try {
    // Preserve existing user-configured display model
    let existingModel = null;
    try {
      const existingSnap = await getDoc(doc(db, "chargers", chargePointId));
      if (existingSnap.exists()) {
        const exData = existingSnap.data() || {};
        const m = exData.model || exData.displayModel;
        if (m && m !== "Unknown" && m !== "DC_EVSE") {
          existingModel = m;
        }
      }
    } catch (_lookupErr) {}

    const bootDoc = {
      chargePointId,
      vendor: data.chargePointVendor || "Unknown",
      hardwareModel: data.chargePointModel || "Unknown",
      firmwareVersion: data.firmwareVersion || "Unknown",
      meterType: data.meterType || "Unknown",
      lastBootAt: nowIso(),
      updatedAt: nowIso(),
    };

    if (existingModel) {
      bootDoc.model = existingModel;
      bootDoc.displayModel = existingModel;
    } else {
      bootDoc.model = "240kW";
      bootDoc.displayModel = "240kW";
    }

    await setDoc(doc(db, "chargers", chargePointId), bootDoc, { merge: true });

    await update(ref(rtdb, livePath(chargePointId)), {
      chargePointId,
      status: "Online",
      lastHeartbeat: nowIso(),
      updatedAt: nowIso(),
    });
    console.log(`[Hybrid] Boot info saved (Firestore) + Online (RTDB): ${chargePointId} [Model: ${bootDoc.model}]`);
  } catch (err) {
    console.error(`[Hybrid Error] saveChargerBoot for ${chargePointId}:`, err.message);
  }
}

// Track 3-minute power-loss watchdog timers per charger so brief internet drops (Scenario 1)
// are cancelled on reconnect, while permanent power outages (Scenario 2) auto-finalize sessions.
const offlinePowerLossTimers = new Map();

function clearPowerLossTimer(chargePointId) {
  const key = String(chargePointId || "").toLowerCase();
  const existing = offlinePowerLossTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    offlinePowerLossTimers.delete(key);
  }
}

/**
 * Heartbeat -> Local DB ONLY (zero Firebase RTDB/Firestore writes)
 */
export async function saveChargerHeartbeat(chargePointId) {
  clearPowerLossTimer(chargePointId);
  try {
    const base = livePath(chargePointId);
    shadowApplyLiveUpdates({
      [`${base}/chargePointId`]: chargePointId,
      [`${base}/status`]: "Online",
      [`${base}/lastHeartbeat`]: nowIso(),
    });
  } catch (err) {
    console.error(`[LocalDB Error] saveChargerHeartbeat for ${chargePointId}:`, err.message);
  }
}

/**
 * Mark charger offline when its WebSocket closes -> RTDB only.
 * Starts a 3-minute (180s) grace timer:
 * - Scenario 1 (Inverter/router internet drops briefly and reconnects): Timer is cancelled on first packet; session continues seamlessly.
 * - Scenario 2 (Electricity goes off during charging and does not return): After 3 minutes offline, any open 'Charging' session is finalized & saved.
 */
export async function saveChargerOffline(chargePointId) {
  const cleanId = String(chargePointId || "").toLowerCase();
  clearPowerLossTimer(cleanId);
  try {
    await update(ref(rtdb, livePath(chargePointId)), {
      status: "Offline",
      disconnectedAt: nowIso(),
      updatedAt: nowIso(),
    });
    console.log(`[RTDB] Charger ${chargePointId} marked Offline (starting 3-min power-loss grace window)`);

    const timer = setTimeout(async () => {
      offlinePowerLossTimers.delete(cleanId);
      try {
        let liveVal = getLocalDbSnapshot().live?.[cleanId] || null;
        if (!liveVal) {
          const liveSnap = await get(ref(rtdb, livePath(chargePointId)));
          if (liveSnap.exists()) liveVal = liveSnap.val() || {};
        }
        if (!liveVal) return;
        // If charger came back online within the grace period, do nothing
        if (liveVal.status === "Online") return;

        const activeMap = liveVal.activeTx || {};
        for (const [connKey, act] of Object.entries(activeMap)) {
          if (act && act.transactionId && act.status === "Charging") {
            const lastMeterWh =
              Number(act.currentEnergyWh) ||
              (Number(act.meterStart || 0) + Number(act.energyDeliveredWh || 0));
            const stopTs = act.lastTelemetryAt || act.updatedAt || liveVal.disconnectedAt || nowIso();
            console.log(
              `[PowerLoss Watchdog] Charger ${chargePointId} [Gun ${connKey}] remained offline for 3 mins during Tx #${act.transactionId} -> Finalizing session at ${lastMeterWh} Wh`
            );
            await saveStopTransaction(act.transactionId, chargePointId, lastMeterWh, stopTs, "PowerLoss");
          }
        }
      } catch (wErr) {
        console.warn(`[PowerLoss Watchdog] Error checking ${chargePointId}:`, wErr.message);
      }
    }, 180000);

    offlinePowerLossTimers.set(cleanId, timer);
  } catch (err) {
    console.error(`[RTDB Error] saveChargerOffline for ${chargePointId}:`, err.message);
  }
}

/**
 * Connector status change (Available, Preparing, Charging, Faulted...) -> RTDB & Firestore
 */
export async function saveConnectorStatus(chargePointId, connectorId, status, errorCode, info, options = {}) {
  const { suppressPush = false } = options;
  clearPowerLossTimer(chargePointId);
  try {
    const connIdNum = Number(connectorId);
    const updates = {};
    updates[livePath(chargePointId, "status")] = "Online";
    updates[livePath(chargePointId, "lastHeartbeat")] = nowIso();
    updates[livePath(chargePointId, "connectors", connIdNum, "status")] = status;
    updates[livePath(chargePointId, "connectors", connIdNum, "errorCode")] = errorCode || "NoError";
    updates[livePath(chargePointId, "connectors", connIdNum, "info")] = info || "";
    updates[livePath(chargePointId, "connectors", connIdNum, "updatedAt")] = nowIso();

    // Scenario 2: If connector transitions to Available or Faulted while an unclosed Charging session exists
    // (e.g., electricity went off during charging and charger rebooted without sending StopTransaction),
    // automatically finalize and save the interrupted transaction before clearing activeTx!
    if (connIdNum > 0 && (status === "Available" || status === "Faulted")) {
      try {
        const activeSnap = await get(ref(rtdb, livePath(chargePointId, "activeTx", connIdNum)));
        if (activeSnap.exists()) {
          const act = activeSnap.val() || {};
          if (act.transactionId && act.status === "Charging") {
            const lastMeterWh =
              Number(act.currentEnergyWh) ||
              (Number(act.meterStart || 0) + Number(act.energyDeliveredWh || 0));
            const stopTs = act.lastTelemetryAt || act.updatedAt || nowIso();
            console.log(
              `[PowerLoss Recovery] Connector ${connIdNum} reported ${status} while Tx #${act.transactionId} was still Charging -> Auto-completing session at ${lastMeterWh} Wh`
            );
            await saveStopTransaction(act.transactionId, chargePointId, lastMeterWh, stopTs, "PowerLoss");
          }
        }
      } catch (_recErr) {}

      updates[livePath(chargePointId, "connectors", connIdNum, "activeTx")] = null;
      updates[livePath(chargePointId, "activeTx", connIdNum)] = null;
    }

    // StatusNotification -> Local DB ONLY (zero Firebase RTDB/Firestore writes)
    shadowApplyLiveUpdates(updates);

    // Push Notification: When a car is plugged in (status transition to Preparing)
    // Note: "Charging" notification is dispatched once by saveStartTransaction to avoid duplicate alerts.
    if (!suppressPush && status === "Preparing") {
      getSubscribedPushTokens(chargePointId).then((tokens) => {
        const gunName = connIdNum === 2 ? "Gun B" : "Gun A";
        sendPushNotification(tokens, {
          title: "🔌 Vehicle Connected",
          body: `A vehicle was plugged into ${gunName} at ${chargePointId.toUpperCase()}.`,
          data: { chargePointId, connectorId: connIdNum, status: "Preparing" },
        });
      });
    }

    console.log(`[Status] Charger ${chargePointId} Connector ${connectorId} status: ${status}`);
  } catch (err) {
    console.error(`[Status Error] saveConnectorStatus:`, err.message);
  }
}

/**
 * Real-time telemetry (kW, V, A, Wh, SoC) -> RTDB only
 * This was the most expensive Firestore path (1-2 writes every 10-15s per connector).
 */
export async function saveMeterValues(chargePointId, connectorId, transactionId, telemetryData) {
  clearPowerLossTimer(chargePointId);
  try {
    // Drop the raw OCPP payload: it is large and not needed by any client (saves bandwidth)
    const { raw: _raw, ...telemetry } = telemetryData || {};
    const targetConnId = Number(connectorId || 1);

    const updates = {};
    updates[livePath(chargePointId, "status")] = "Online";
    updates[livePath(chargePointId, "lastHeartbeat")] = nowIso();
    updates[livePath(chargePointId, "connectors", targetConnId, "telemetry")] = {
      ...telemetry,
      updatedAt: nowIso(),
    };

    // 1. Resolve transactionId if present or actively running
    let resolvedTxId = transactionId ? Number(transactionId) : null;
    let act = {};
    const txBase = livePath(chargePointId, "activeTx", targetConnId);

    if (resolvedTxId) {
      try {
        const localLive = getLocalDbSnapshot().live?.[String(chargePointId || "").toLowerCase()];
        const localAct = localLive?.activeTx?.[String(targetConnId)];
        if (localAct && typeof localAct === "object") {
          act = { ...localAct };
        }
      } catch (_e) {}

      // Scenario 1 Recovery: If local activeTx lost meterStart/socStart/createdAt during a restart,
      // restore full transaction context from Firestore history so charging resumes seamlessly!
      if (!act.meterStart || !act.createdAt) {
        try {
          const txDocSnap = await getDoc(doc(db, "transactions", String(resolvedTxId)));
          if (txDocSnap.exists()) {
            const fsTx = txDocSnap.data() || {};
            act = { ...fsTx, ...act, meterStart: act.meterStart || fsTx.meterStart, socStart: act.socStart || fsTx.socStart, createdAt: act.createdAt || fsTx.createdAt, startTime: act.startTime || fsTx.startTime };
          }
        } catch (_fsRestoreErr) {}
      }
    } else {
      // If transactionId was omitted by charger, ONLY consider it active if Local DB currently has a Charging session
      try {
        const localLive = getLocalDbSnapshot().live?.[String(chargePointId || "").toLowerCase()];
        const val = localLive?.activeTx?.[String(targetConnId)];
        if (val && val.transactionId && val.status === "Charging") {
          act = { ...val };
          resolvedTxId = Number(val.transactionId);
        }
      } catch (_e) {}

      // Fallback: check Firestore transactions ONLY for currently active status == 'Charging'
      if (!resolvedTxId) {
        try {
          const qActive = query(
            collection(db, "transactions"),
            where("chargePointId", "==", chargePointId),
            where("connectorId", "==", targetConnId),
            where("status", "==", "Charging"),
            limit(1)
          );
          const qSnap = await getDocs(qActive);
          if (!qSnap.empty) {
            const tDoc = qSnap.docs[0].data();
            act = { ...tDoc, ...act };
            resolvedTxId = Number(tDoc.transactionId || qSnap.docs[0].id);
          }
        } catch (_qErr) {}
      }
    }

    // Auto-bootstrap live tracking if power is actively flowing (> 0.5 kW or > 2 A) without an OCPP StartTransaction
    // (e.g., local/offline-started sessions so energy & price persist across app reloads)
    const livePowerKw = Number(telemetry.powerKw || 0);
    const liveCurrentA = Number(telemetry.currentL1 || telemetry.current || 0);
    if (!resolvedTxId && (livePowerKw > 0.5 || liveCurrentA > 2.0)) {
      let chargerTariff = 125;
      try {
        const cSnap = await getDoc(doc(db, "chargers", chargePointId));
        if (cSnap.exists() && Number(cSnap.data()?.tariffRate) > 0) {
          chargerTariff = Number(cSnap.data().tariffRate);
        }
      } catch (_e) {}

      const currentWh = Number(telemetry.energyWh || (telemetry.energyKwh ? Math.round(telemetry.energyKwh * 1000) : 0));
      let baselineWh = currentWh;
      try {
        const prevTelSnap = await get(ref(rtdb, livePath(chargePointId, "connectors", targetConnId, "telemetry")));
        if (prevTelSnap.exists()) {
          const prevWh = Number(prevTelSnap.val()?.energyWh || 0);
          if (prevWh > 0 && prevWh <= currentWh && (currentWh - prevWh) < 250000) {
            baselineWh = prevWh;
          }
        }
      } catch (_e) {}

      resolvedTxId = Math.floor(Date.now() / 1000);
      act = {
        transactionId: resolvedTxId,
        status: "Charging",
        meterStart: baselineWh,
        startTime: nowIso(),
        createdAt: nowIso(),
        tariffRate: chargerTariff,
        socStart: typeof telemetry.soc === "number" && telemetry.soc > 0 ? telemetry.soc : null,
        isAutoTracked: true,
      };
      console.log(`[MeterValues] Auto-bootstrapped live session #${resolvedTxId} for ${chargePointId} Gun ${targetConnId} (power=${livePowerKw}kW, meterStart=${baselineWh}Wh, tariff=${chargerTariff})`);
    }

    // If NO active charging session is found, write idle telemetry to Local DB ONLY (clear stale SoC)
    if (!resolvedTxId) {
      updates[livePath(chargePointId, "connectors", targetConnId, "telemetry")].soc = null;
      shadowApplyLiveUpdates(updates);
      return;
    }

    // Active charging session exists: compute energy and live cost
    let sessionEnergyWh = 0;
    let sessionEnergyKwh = 0;
    let effectiveTariff = act.tariffRate && Number(act.tariffRate) > 0 ? Number(act.tariffRate) : 125;

    const mStart = typeof act.meterStart === 'number' ? act.meterStart : (Number(act.meterStart) || 0);

    // If meterStart is recorded and current telemetry has register value, compute session delta
    if (telemetry.energyWh > 0 && mStart > 0 && telemetry.energyWh >= mStart) {
      sessionEnergyWh = telemetry.energyWh - mStart;
      sessionEnergyKwh = Number((sessionEnergyWh / 1000).toFixed(2));
    } else if (telemetry.energyKwh > 0 && mStart > 0 && (telemetry.energyKwh * 1000) >= mStart) {
      sessionEnergyWh = Math.round(telemetry.energyKwh * 1000) - mStart;
      sessionEnergyKwh = Number((sessionEnergyWh / 1000).toFixed(2));
    } else if (act.energyDeliveredKwh > 0) {
      sessionEnergyKwh = Number(act.energyDeliveredKwh);
      sessionEnergyWh = act.energyDeliveredWh || Math.round(sessionEnergyKwh * 1000);
    }

    const isPeakHourNow = (cfg) => {
      if (!cfg?.peakTariffEnabled) return false;
      const startHr = Number(cfg.peakStartHour ?? 18);
      const endHr = Number(cfg.peakEndHour ?? 22);
      const pktHour = new Date(Date.now() + 5 * 3600 * 1000).getUTCHours();
      if (startHr === endHr) return false;
      return startHr < endHr
        ? pktHour >= startHr && pktHour < endHr
        : pktHour >= startHr || pktHour < endHr;
    };

    const chargerLiveCfg = getLocalDbSnapshot().live?.[String(chargePointId || "").toLowerCase()] || {};
    const offPeakRate = Number(effectiveTariff || chargerLiveCfg.tariffRate || 125);
    const peakRate =
      chargerLiveCfg.peakTariffEnabled && Number(chargerLiveCfg.peakTariffRate) > 0
        ? Number(chargerLiveCfg.peakTariffRate)
        : offPeakRate;

    const prevOffPeakKwh = Number(act.offPeakKwh || 0);
    const prevPeakKwh = Number(act.peakKwh || 0);
    const prevTrackedKwh = prevOffPeakKwh + prevPeakKwh;
    const deltaKwh = Math.max(0, Number((sessionEnergyKwh - prevTrackedKwh).toFixed(4)));
    const inPeak = isPeakHourNow(chargerLiveCfg);
    const offPeakKwh = Number((inPeak ? prevOffPeakKwh : prevOffPeakKwh + deltaKwh).toFixed(3));
    const peakKwh = Number((inPeak ? prevPeakKwh + deltaKwh : prevPeakKwh).toFixed(3));
    const offPeakCost = Number((offPeakKwh * offPeakRate).toFixed(2));
    const peakCost = Number((peakKwh * peakRate).toFixed(2));
    const liveCost = Number((offPeakCost + peakCost).toFixed(2));
    const isActivelyPowering = (telemetry.powerKw || 0) > 0 || (telemetry.current || 0) > 0 || (telemetry.currentL1 || 0) > 0;
    const sessionStatus = (act.status === "Finishing" || act.status === "Completed")
      ? act.status
      : (isActivelyPowering ? "Charging" : (act.status || "Charging"));

    updates[`${txBase}/transactionId`] = resolvedTxId;
    updates[`${txBase}/status`] = sessionStatus;
    updates[`${txBase}/currentPowerKw`] = telemetry.powerKw || 0;
    updates[`${txBase}/currentEnergyWh`] = telemetry.energyWh || (telemetry.energyKwh ? Math.round(telemetry.energyKwh * 1000) : 0);
    updates[`${txBase}/energyDeliveredWh`] = sessionEnergyWh;
    updates[`${txBase}/energyDeliveredKwh`] = sessionEnergyKwh;
    updates[`${txBase}/cost`] = liveCost;
    updates[`${txBase}/tariffRate`] = offPeakRate;
    updates[`${txBase}/offPeakKwh`] = offPeakKwh;
    updates[`${txBase}/peakKwh`] = peakKwh;
    updates[`${txBase}/offPeakRate`] = offPeakRate;
    updates[`${txBase}/peakRate`] = peakRate;
    updates[`${txBase}/offPeakCost`] = offPeakCost;
    updates[`${txBase}/peakCost`] = peakCost;
    updates[`${txBase}/isPeakActive`] = inPeak;
    updates[`${txBase}/lastTelemetryAt`] = nowIso();
    if (mStart > 0) updates[`${txBase}/meterStart`] = mStart;
    if (act.startTime) updates[`${txBase}/startTime`] = act.startTime;
    if (act.createdAt) updates[`${txBase}/createdAt`] = act.createdAt;
    if (sessionStatus === "Charging") {
      updates[livePath(chargePointId, "connectors", targetConnId, "status")] = "Charging";
    }

    // Mirror activeTx into connectors/{targetConnId}/activeTx in RTDB as well
    updates[livePath(chargePointId, "connectors", targetConnId, "activeTx")] = {
      transactionId: resolvedTxId,
      status: sessionStatus,
      meterStart: mStart,
      startTime: act.startTime || null,
      createdAt: act.createdAt || null,
      socStart: act.socStart || null,
      socCurrent: typeof telemetry.soc === "number" && telemetry.soc > 0 ? telemetry.soc : (act.socCurrent || null),
      currentPowerKw: telemetry.powerKw || 0,
      currentEnergyWh: telemetry.energyWh || 0,
      energyDeliveredKwh: sessionEnergyKwh,
      energyDeliveredWh: sessionEnergyWh,
      cost: liveCost,
      tariffRate: effectiveTariff,
      lastTelemetryAt: nowIso(),
      updatedAt: nowIso(),
    };

    const voltage = Number(telemetry.voltage || telemetry.voltageL1 || telemetry.voltageL2 || telemetry.voltageL3 || 0);
    const currentAmp = Number(telemetry.current || telemetry.currentL1 || telemetry.currentL2 || telemetry.currentL3 || 0);
    const powerKw = Number(telemetry.powerKw || 0);
    const isActuallyDelivering = currentAmp >= 0.5 || powerKw >= 0.2 || sessionEnergyWh > 0;
    let capturedStartSoc = null;

    if (typeof telemetry.soc === 'number' && telemetry.soc > 0) {
      updates[`${txBase}/soc`] = telemetry.soc;
      updates[`${txBase}/socCurrent`] = telemetry.soc;

      // Accurately determine starting SoC: Must wait for charging power/current to flow and voltage to raise above 100V
      const isStartSocNeeded = (act.socStart === undefined || act.socStart === null || act.socStart === 0);
      if (isActuallyDelivering && voltage >= 100 && isStartSocNeeded) {
        updates[`${txBase}/socStart`] = telemetry.soc;
        act.socStart = telemetry.soc;
        capturedStartSoc = telemetry.soc;
        console.log(`[SoC Tracking] Confirmed starting SoC: ${telemetry.soc}% (Voltage: ${voltage}V >= 100V, Power: ${powerKw}kW) on session #${resolvedTxId}`);
      }

      // Push Notification: Whenever SoC increases by a 10% milestone (e.g. 30%, 40%, 50%, 60%, 70%, 80%, 90%, 100%)
      const currentSoc = Math.floor(telemetry.soc);
      const lastNotifiedSoc = act.lastNotifiedSoc || act.socStart || 0;
      if (currentSoc >= 10 && currentSoc >= lastNotifiedSoc + 10) {
        updates[`${txBase}/lastNotifiedSoc`] = currentSoc;
        getSubscribedPushTokens(chargePointId).then((tokens) => {
          const gunName = targetConnId === 2 ? "Gun B" : "Gun A";
          const startSocText = act.socStart ? ` (Started at ${act.socStart}%)` : "";
          sendPushNotification(tokens, {
            title: `🔋 Battery reached ${currentSoc}%`,
            body: `${gunName} vehicle reached ${currentSoc}% battery (+${currentSoc - lastNotifiedSoc}% gained)${startSocText}.`,
            data: { chargePointId, connectorId: targetConnId, soc: currentSoc, socStart: act.socStart },
          });
        });
      }
    }

    // Real-time telemetry -> Local DB ONLY (Firebase is reserved for Auth, Control, and History)
    shadowApplyLiveUpdates(updates);

    return {
      resolvedTxId,
      sessionEnergyKwh,
      sessionEnergyWh,
      liveCost,
      powerKw: telemetry.powerKw || 0,
      soc: typeof telemetry.soc === 'number' ? telemetry.soc : null,
      activeTx: act,
      effectiveTariff,
    };
  } catch (err) {
    console.error(`[RTDB Error] saveMeterValues:`, err.message);
    return null;
  }
}

/**
 * Charging session started
 * Firestore: permanent transaction record (1 write). RTDB: live active session.
 */
export async function saveStartTransaction(transactionId, chargePointId, connectorId, idTag, meterStart, timestamp) {
  let startTime = nowIso();
  if (timestamp) {
    const tMs = new Date(timestamp).getTime();
    if (!isNaN(tMs) && Math.abs(Date.now() - tMs) < 24 * 3600 * 1000) {
      startTime = timestamp;
    }
  }
  try {
    // Check if a driver app user started this session
    let userId = null;
    let userEmail = null;
    let targetKwh = null;
    let targetPrice = null;
    let targetMinutes = null;
    let targetSoc = null;
    let limitMode = 'full';
    let limitValue = null;
    let effectiveTariff = 125;
    let socStart = null;

    try {
      const chargerDoc = await getDoc(doc(db, "chargers", chargePointId));
      if (chargerDoc.exists() && chargerDoc.data().tariffRate) {
        effectiveTariff = Number(chargerDoc.data().tariffRate);
      }
    } catch (_e) {}

    try {
      const snap = await get(ref(rtdb, livePath(chargePointId, "activeTx", connectorId)));
      if (snap.exists()) {
        const val = snap.val();
        if (val.userId) userId = val.userId;
        if (val.userEmail) userEmail = val.userEmail;
        if (val.targetKwh) targetKwh = Number(val.targetKwh);
        if (val.targetPrice) targetPrice = Number(val.targetPrice);
        if (val.targetMinutes) targetMinutes = Number(val.targetMinutes);
        if (val.targetSoc) targetSoc = Number(val.targetSoc);
        if (val.limitMode) limitMode = val.limitMode;
        if (val.limitValue) limitValue = Number(val.limitValue);
        if (typeof val.socStart === 'number' && val.socStart > 0) socStart = val.socStart;
      }
    } catch (_e) {}

    try {
      const fsConn = await getDoc(doc(db, "chargers", chargePointId, "connectors", String(connectorId)));
      if (fsConn.exists()) {
        const cData = fsConn.data();
        if (!userId && cData?.activeTx?.userId) userId = cData.activeTx.userId;
        if (!userEmail && cData?.activeTx?.userEmail) userEmail = cData.activeTx.userEmail;
        if (!targetKwh && cData?.activeTx?.targetKwh) targetKwh = Number(cData.activeTx.targetKwh);
        if (!targetPrice && cData?.activeTx?.targetPrice) targetPrice = Number(cData.activeTx.targetPrice);
        if (!targetMinutes && cData?.activeTx?.targetMinutes) targetMinutes = Number(cData.activeTx.targetMinutes);
        if (!limitValue && cData?.activeTx?.limitValue) limitValue = Number(cData.activeTx.limitValue);
        if (cData?.activeTx?.limitMode) limitMode = cData.activeTx.limitMode;
      }
    } catch (_e) {}

    // Derive target limits from limitMode if needed
    if (limitMode === 'price') {
      if (!targetPrice && limitValue) targetPrice = Number(limitValue);
      if (targetPrice && (!targetKwh || targetKwh <= 0) && effectiveTariff > 0) {
        targetKwh = Number((targetPrice / effectiveTariff).toFixed(3));
      }
    } else if (limitMode === 'time') {
      if (!targetMinutes && limitValue) targetMinutes = Number(limitValue);
      if (targetMinutes && (!targetKwh || targetKwh <= 0)) {
        targetKwh = Number(((11 * targetMinutes) / 60).toFixed(2));
      }
    } else if (limitMode === 'energy') {
      if (!targetKwh && limitValue) targetKwh = Number(limitValue);
    } else if (limitMode === 'soc') {
      if (!targetSoc && limitValue) targetSoc = Number(limitValue);
    }

    // Fallback: If idTag is an email address, treat as userEmail
    if (!userEmail && idTag && idTag.includes("@")) {
      userEmail = idTag;
    }

    // Fallback: If userEmail is known, look up userId
    if (!userId && userEmail) {
      try {
        const uQuery = query(collection(db, "users"), where("email", "==", userEmail), limit(1));
        const uSnap = await getDocs(uQuery);
        if (!uSnap.empty) {
          userId = uSnap.docs[0].id;
        } else if (userEmail === "telsa@teksa.cok") {
          userId = "XIiBSAyJdugfkuAH9ceTGhgCBSh2";
        }
      } catch (_e) {}
    }

    const startedBySource =
      userId || userEmail
        ? "App"
        : idTag && idTag !== "Anonymous" && !String(idTag).startsWith("AUTO_")
        ? "RFID"
        : "Charger";

    const txData = {
      transactionId: Number(transactionId),
      chargePointId,
      connectorId: Number(connectorId),
      idTag: idTag || "Anonymous",
      startedBySource,
      userId: userId || null,
      userEmail: userEmail || null,
      targetKwh: targetKwh ? Number(targetKwh) : null,
      targetPrice: targetPrice ? Number(targetPrice) : null,
      targetMinutes: targetMinutes ? Number(targetMinutes) : null,
      targetSoc: targetSoc ? Number(targetSoc) : null,
      limitMode: limitMode || 'full',
      limitValue: limitValue ? Number(limitValue) : null,
      meterStart: Number(meterStart),
      tariffRate: effectiveTariff,
      socStart: typeof socStart === 'number' ? socStart : null,
      socCurrent: typeof socStart === 'number' ? socStart : null,
      socStop: null,
      startTime,
      status: "Charging",
      paymentStatus: "Pending",
      paid: false,
      cost: 0,
      energyDeliveredKwh: 0,
      createdAt: nowIso(),
    };

    await setDoc(doc(db, "transactions", String(transactionId)), txData);
    saveLocalServerTransaction(txData);

    const activeTxPayload = {
      ...txData,
      currentPowerKw: 0,
      currentEnergyWh: Number(meterStart) || 0,
    };

    await update(ref(rtdb), {
      [livePath(chargePointId, "activeTx", connectorId)]: activeTxPayload,
      [livePath(chargePointId, "connectors", connectorId, "activeTx")]: activeTxPayload,
    });

    // Update connector doc in Firestore so both RTDB and Firestore have activeTx and meterStart
    await setDoc(
      doc(db, "chargers", chargePointId, "connectors", String(connectorId)),
      {
        status: "Charging",
        activeTx: txData,
        updatedAt: nowIso(),
      },
      { merge: true }
    );

    await saveConnectorStatus(chargePointId, connectorId, "Charging", "NoError", `Transaction #${transactionId}`);
    
    // Explicit push notification for transaction start
    const gunLabel = Number(connectorId) === 2 ? "Gun B" : "Gun A";
    getSubscribedPushTokens(chargePointId).then((tokens) => {
      sendPushNotification(tokens, {
        title: "⚡ Charging Started",
        body: `Charging session #${transactionId} started on ${gunLabel} at ${chargePointId.toUpperCase()}.`,
        data: { chargePointId, connectorId: Number(connectorId), transactionId: Number(transactionId), status: "Charging" },
      });
    });

    console.log(`[Hybrid] Started transaction #${transactionId} for charger ${chargePointId} [Limit: ${limitMode} (${limitValue || 'unlimited'})] (User: ${userEmail || userId || 'Anonymous'})`);
  } catch (err) {
    console.error(`[Hybrid Error] saveStartTransaction:`, err.message);
  }
}

/**
 * Find the live active session (and its connector) for a transaction id in RTDB
 */
async function findActiveTx(chargePointId, transactionId) {
  try {
    const localLive = getLocalDbSnapshot().live?.[String(chargePointId || "").toLowerCase()];
    const localAll = localLive?.activeTx || {};
    for (const [connId, tx] of Object.entries(localAll)) {
      if (tx && String(tx.transactionId) === String(transactionId)) {
        return { connectorId: connId, tx };
      }
    }
  } catch (_e) {}
  try {
    const snap = await get(ref(rtdb, livePath(chargePointId, "activeTx")));
    if (!snap.exists()) return null;
    const all = snap.val() || {};
    for (const [connId, tx] of Object.entries(all)) {
      if (tx && String(tx.transactionId) === String(transactionId)) {
        return { connectorId: connId, tx };
      }
    }
  } catch (_e) {
    // fall through
  }
  return null;
}

/**
 * Charging session stopped
 * Firestore: final permanent record (1 write, read only if RTDB lacks meterStart).
 * RTDB: clears the active session and publishes lastCompletedTx so apps can update
 *       their local history cache without reading Firestore.
 */
export async function saveStopTransaction(transactionId, chargePointId, meterStop, timestamp, reason, pricePerKwh = null, options = {}) {
  const { suppressPush = false } = options;
  try {
    const txRef = doc(db, "transactions", String(transactionId));
    const live = await findActiveTx(chargePointId, transactionId);

    let meterStart = 0;
    let base = {};
    if (live?.tx) {
      meterStart = Number(live.tx.meterStart) || 0;
      base = live.tx;
    } else {
      // Fallback: server restarted mid-session and RTDB entry is missing
      const txSnap = await getDoc(txRef);
      if (txSnap.exists()) {
        base = txSnap.data();
        meterStart = base.meterStart || 0;
      }
    }

    // Determine effective tariff rate (PKR per kWh)
    let effectivePrice = Number(pricePerKwh);
    if (!effectivePrice || effectivePrice <= 0) {
      try {
        const chargerSnap = await getDoc(doc(db, "chargers", chargePointId));
        if (chargerSnap.exists()) {
          effectivePrice = Number(chargerSnap.data().tariffRate) || 125;
        } else {
          effectivePrice = 125;
        }
      } catch (_e) {
        effectivePrice = 125;
      }
    }

    if (meterStart === 0 && Number(meterStop) > 500000) {
      const trackedWh = Number(live?.tx?.energyDeliveredWh || base?.energyDeliveredWh || 0);
      meterStart = trackedWh > 0 && trackedWh < Number(meterStop)
        ? Number(meterStop) - trackedWh
        : Number(meterStop);
      console.warn(`[StopTransaction Guard] Missing meterStart for ${chargePointId} tx=${transactionId}; clamped meterStart=${meterStart} (meterStop=${meterStop})`);
    }
    const energyDeliveredWh = Math.max(0, Number(meterStop) - Number(meterStart));
    const energyDeliveredKwh = Number((energyDeliveredWh / 1000).toFixed(2));
    const chargerLiveCfg = getLocalDbSnapshot().live?.[String(chargePointId || "").toLowerCase()] || {};
    const offPeakRate = Number(base?.offPeakRate || effectivePrice || 125);
    const peakRate =
      base?.peakRate ||
      (chargerLiveCfg.peakTariffEnabled && Number(chargerLiveCfg.peakTariffRate) > 0
        ? Number(chargerLiveCfg.peakTariffRate)
        : offPeakRate);
    const prevOffPeakKwh = Number(base?.offPeakKwh || 0);
    const prevPeakKwh = Number(base?.peakKwh || 0);
    const prevTrackedKwh = prevOffPeakKwh + prevPeakKwh;
    const remKwh = Math.max(0, Number((energyDeliveredKwh - prevTrackedKwh).toFixed(3)));
    const pktHour = new Date(Date.now() + 5 * 3600 * 1000).getUTCHours();
    const startHr = Number(chargerLiveCfg.peakStartHour ?? 18);
    const endHr = Number(chargerLiveCfg.peakEndHour ?? 22);
    const inPeakStop =
      Boolean(chargerLiveCfg.peakTariffEnabled) &&
      startHr !== endHr &&
      (startHr < endHr ? pktHour >= startHr && pktHour < endHr : pktHour >= startHr || pktHour < endHr);
    const offPeakKwh = Number((inPeakStop ? prevOffPeakKwh : prevOffPeakKwh + remKwh).toFixed(3));
    const peakKwh = Number((inPeakStop ? prevPeakKwh + remKwh : prevPeakKwh).toFixed(3));
    const offPeakCost = Number((offPeakKwh * offPeakRate).toFixed(2));
    const peakCost = Number((peakKwh * peakRate).toFixed(2));
    const totalCost =
      prevTrackedKwh > 0 || chargerLiveCfg.peakTariffEnabled
        ? Number((offPeakCost + peakCost).toFixed(2))
        : Number((energyDeliveredKwh * effectivePrice).toFixed(2));
    let stopTime = nowIso();
    if (timestamp) {
      const tMs = new Date(timestamp).getTime();
      if (!isNaN(tMs) && Math.abs(Date.now() - tMs) < 24 * 3600 * 1000) {
        stopTime = timestamp;
      }
    }

    // Determine start and stop battery percentage (SoC) - strictly non-zero
    let socStart = typeof live?.tx?.socStart === 'number' && live.tx.socStart > 0
      ? live.tx.socStart
      : (typeof base?.socStart === 'number' && base.socStart > 0 ? base.socStart : null);
    let socStop = typeof live?.tx?.socCurrent === 'number' && live.tx.socCurrent > 0
      ? live.tx.socCurrent
      : (typeof live?.tx?.soc === 'number' && live.tx.soc > 0
        ? live.tx.soc
        : (typeof base?.socCurrent === 'number' && base.socCurrent > 0 ? base.socCurrent : null));

    const connIdNum = base.connectorId ?? live?.connectorId ?? 1;

    // Only fall back to connector telemetry SoC if socStop is still null AND this is not a delayed PowerLoss recovery
    if (socStop === null && reason !== "PowerLoss") {
      try {
        const localLive = getLocalDbSnapshot().live?.[String(chargePointId || "").toLowerCase()];
        const localSoc = localLive?.connectors?.[String(connIdNum)]?.telemetry?.soc ?? localLive?.activeTx?.[String(connIdNum)]?.socCurrent;
        if (typeof localSoc === "number" && localSoc > 0) {
          socStop = localSoc;
        }
      } catch (_e) {}

      if (socStop === null) {
        try {
          const connSnap = await get(ref(rtdb, livePath(chargePointId, "connectors", connIdNum, "telemetry")));
          if (connSnap.exists() && typeof connSnap.val()?.soc === 'number' && connSnap.val().soc > 0) {
            socStop = connSnap.val().soc;
          }
        } catch (_e) {}
      }

      try {
        if (socStop === null) {
          const fsConn = await getDoc(doc(db, "chargers", chargePointId, "connectors", String(connIdNum)));
          if (fsConn.exists() && typeof fsConn.data()?.telemetry?.soc === 'number' && fsConn.data().telemetry.soc > 0) {
            socStop = fsConn.data().telemetry.soc;
          }
        }
      } catch (_e) {}
    }

    const socGained = typeof socStart === 'number' && socStart > 0 && typeof socStop === 'number' && socStop >= socStart
      ? Number((socStop - socStart).toFixed(1))
      : null;

    const startedBySource =
      base.startedBySource ||
      (base.userId || base.userEmail
        ? "App"
        : base.idTag && base.idTag !== "Anonymous" && !String(base.idTag).startsWith("AUTO_")
        ? "RFID"
        : "Charger");

    const stoppedBySource =
      base.stoppedBySource ||
      (reason === "Remote"
        ? "App"
        : reason === "EVDisconnected" || reason === "Local"
        ? "Charger"
        : reason || "Charger");

    const finalFields = {
      stopTime,
      meterStop: Number(meterStop),
      energyDeliveredWh,
      energyDeliveredKwh,
      cost: totalCost,
      tariffRate: effectivePrice,
      offPeakKwh,
      peakKwh,
      offPeakRate,
      peakRate,
      offPeakCost,
      peakCost,
      socStart: typeof socStart === 'number' ? socStart : null,
      socStop: typeof socStop === 'number' ? socStop : null,
      socGained,
      startedBySource,
      userId: base.userId || null,
      userEmail: base.userEmail || null,
      stoppedBySource,
      stoppedByUserId: base.stoppedByUserId || null,
      stoppedByEmail: base.stoppedByEmail || null,
      status: "Completed",
      paymentStatus: "Pending",
      reason: reason || "Local",
      updatedAt: nowIso(),
    };

    await setDoc(txRef, finalFields, { merge: true });

    // Publish the finished session to RTDB and clear the live session + reset stale connector SoC/power
    const completed = {
      id: String(transactionId),
      transactionId: Number(transactionId),
      chargePointId,
      connectorId: Number(base.connectorId ?? live?.connectorId ?? 1),
      idTag: base.idTag || "Anonymous",
      meterStart: Number(meterStart),
      startTime: base.startTime || null,
      createdAt: base.createdAt || base.startTime || null,
      ...finalFields,
    };
    shadowApplyLiveUpdates({
      [livePath(chargePointId, "lastCompletedTx")]: completed,
    });
    await set(ref(rtdb, livePath(chargePointId, "lastCompletedTx")), completed);
    saveLocalServerTransaction(completed);
    shadowUpsertTransaction(transactionId, completed);
    const connIdStr = String(base.connectorId ?? live?.connectorId ?? 1);
    const targetConnKey = live?.connectorId || connIdStr;

    await update(ref(rtdb), {
      [livePath(chargePointId, "activeTx", targetConnKey)]: null,
      [livePath(chargePointId, "connectors", targetConnKey, "activeTx")]: null,
      [livePath(chargePointId, "connectors", targetConnKey, "status")]: "Available",
      [livePath(chargePointId, "connectors", targetConnKey, "info")]: "",
      [livePath(chargePointId, "connectors", targetConnKey, "telemetry", "soc")]: null,
      [livePath(chargePointId, "connectors", targetConnKey, "telemetry", "powerKw")]: 0,
      [livePath(chargePointId, "connectors", targetConnKey, "telemetry", "current")]: 0,
    });

    await setDoc(
      doc(db, "chargers", chargePointId, "connectors", connIdStr),
      {
        status: "Available",
        activeTx: deleteField(),
        telemetry: {
          soc: null,
          powerKw: 0,
          current: 0,
          updatedAt: nowIso(),
        },
        updatedAt: nowIso(),
      },
      { merge: true }
    ).catch(() => {});

    await setDoc(
      doc(db, "chargers", chargePointId),
      {
        [`connector_${connIdStr}_status`]: "Available",
        updatedAt: nowIso(),
      },
      { merge: true }
    ).catch(() => {});

    // Push Notification: When charging session has completed / stopped
    if (!suppressPush) {
      getSubscribedPushTokens(chargePointId).then((tokens) => {
        const gunName = Number(connIdStr) === 2 ? "Gun B" : "Gun A";
        const socText = (socStart && socStop)
          ? ` (Battery: ${socStart}% → ${socStop}%${socGained ? ` +${socGained}%` : ''})`
          : (socStop ? ` (Battery: ${socStop}%)` : "");
        const isPowerLoss = reason === "PowerLoss";
        sendPushNotification(tokens, {
          title: isPowerLoss ? "⚠️ Power Lost — Session Saved" : "🛑 Charging Completed",
          body: isPowerLoss
            ? `${gunName} stopped due to power/connection loss: ${energyDeliveredKwh} kWh saved${socText} for PKR ${totalCost}.`
            : `${gunName} finished: ${energyDeliveredKwh} kWh delivered${socText} for PKR ${totalCost}.`,
          data: {
            chargePointId,
            transactionId,
            energyDeliveredKwh,
            cost: totalCost,
            socStart,
            socStop,
            socGained,
            reason: reason || "Local",
            status: "Completed",
          },
        });
      });
    }

    console.log(
      `[Hybrid] Stopped transaction #${transactionId}: ${energyDeliveredKwh} kWh delivered, SoC: ${socStart ?? '--'}% -> ${socStop ?? '--'}%, Total: PKR ${totalCost}`
    );
    return {
      energyDeliveredKwh,
      totalCost,
      connectorId: Number(base.connectorId ?? live?.connectorId ?? 1),
    };
  } catch (err) {
    console.error(`[Hybrid Error] saveStopTransaction:`, err.message);
    return { energyDeliveredKwh: 0, totalCost: 0, connectorId: 1 };
  }
}

/**
 * Update transaction payment status (e.g. from bank webhook) -> Firestore (permanent)
 */
export async function updateTransactionPayment(transactionId, paymentStatus = "Paid", bankRef = "") {
  try {
    await setDoc(
      doc(db, "transactions", String(transactionId)),
      {
        paymentStatus,
        paid: paymentStatus === "Paid",
        bankReference: bankRef,
        paidAt: nowIso(),
      },
      { merge: true }
    );
    console.log(`[Firestore] Transaction #${transactionId} marked as ${paymentStatus}`);
  } catch (err) {
    console.error(`[Firestore Error] updateTransactionPayment:`, err.message);
  }
}

/**
 * Full live state of a charger.
 * Hardware/setup info from Firestore (1 read), everything live from RTDB.
 */
const _lastFsMeterWrite = new Map();
const _chargerInfoCache = new Map();
const CHARGER_INFO_TTL_MS = 5 * 60 * 1000; // 5 minutes

export async function getChargerLiveState(chargePointId) {
  try {
    const cacheKey = String(chargePointId || "").toLowerCase();
    const cached = _chargerInfoCache.get(cacheKey);
    const hasFreshCache = cached && (Date.now() - cached.fetchedAt) < CHARGER_INFO_TTL_MS;

    const localLive = getLocalDbSnapshot().live?.[cacheKey] || null;

    const [chargerInfo, liveSnap] = await Promise.all([
      hasFreshCache
        ? Promise.resolve(cached.data)
        : getDoc(doc(db, "chargers", chargePointId))
            .then((snap) => {
              const data = snap.exists() ? snap.data() : {};
              _chargerInfoCache.set(cacheKey, { data, fetchedAt: Date.now() });
              return data;
            })
            .catch(() => cached?.data || {}),
      localLive ? Promise.resolve(null) : get(ref(rtdb, livePath(chargePointId))).catch(() => null),
    ]);

    const live = localLive || (liveSnap && liveSnap.exists() ? liveSnap.val() : {});

    const activeTxMap = live.activeTx || {};
    const chargerTariff = Number(chargerInfo.tariffRate || live.tariffRate || 125);
    const nowMs = Date.now();

    // Smooth real-time interpolation between meter ticks so reloading never jumps backwards
    const enrichActiveTx = (tx, connStatus, tel) => {
      if (!tx || typeof tx !== "object") return null;
      const pKw = Number(tel?.powerKw ?? tx.currentPowerKw ?? 0);
      const isLiveCharging = (connStatus === "Charging" || tx.status === "Charging") && pKw > 0.2;
      const baseKwh = Number(tx.energyDeliveredKwh || 0);
      const rate = Number(tx.tariffRate || chargerTariff || 125);
      const lastTs = tx.lastTelemetryAt || tel?.updatedAt || tx.updatedAt;
      const hbMs = live.lastHeartbeat ? new Date(live.lastHeartbeat).getTime() : 0;
      const isChargerAlive = live.status === "Online" && (hbMs > 0 ? (nowMs - hbMs) < 180000 : true);
      const maxInterpSec = isChargerAlive ? 600 : 30;
      const elapsedSec = lastTs ? Math.max(0, Math.min(maxInterpSec, (nowMs - new Date(lastTs).getTime()) / 1000)) : 0;
      const liveKwh = isLiveCharging ? Number((baseKwh + (pKw * elapsedSec) / 3600).toFixed(3)) : baseKwh;
      const liveCost = Number((liveKwh * rate).toFixed(2));
      return {
        ...tx,
        tariffRate: rate,
        energyDeliveredKwh: liveKwh,
        energyDeliveredWh: Math.round(liveKwh * 1000),
        cost: liveCost,
      };
    };

    // Normalize connectors (RTDB returns integer-keyed objects as arrays without connectorId)
    const connectedSet = new Set(["Charging", "Preparing", "SuspendedEV", "SuspendedEVSE", "Finishing"]);
    const maskIdleTel = (tel, status) => {
      if (!tel || typeof tel !== "object") return tel;
      return connectedSet.has(status) ? tel : { ...tel, soc: null };
    };
    const rawConnectors = live.connectors || {};
    const normalizedConnectors = [];
    if (Array.isArray(rawConnectors)) {
      rawConnectors.forEach((conn, idx) => {
        if (!conn || typeof conn !== "object") return;
        const cid = Number(conn.connectorId ?? idx);
        const mapTx = activeTxMap[String(cid)] || null;
        const rawTx = (conn.activeTx || mapTx)
          ? { ...(mapTx || {}), ...(conn.activeTx || {}), connectorId: cid }
          : null;
        const enrichedTx = enrichActiveTx(rawTx, conn.status, conn.telemetry);
        normalizedConnectors.push({
          ...conn,
          telemetry: maskIdleTel(conn.telemetry, conn.status),
          connectorId: cid,
          id: cid,
          activeTx: enrichedTx,
        });
      });
    } else if (typeof rawConnectors === "object") {
      Object.entries(rawConnectors).forEach(([key, conn]) => {
        if (!conn || typeof conn !== "object") return;
        const cid = Number(conn.connectorId ?? key);
        const mapTx = activeTxMap[String(cid)] || null;
        const rawTx = (conn.activeTx || mapTx)
          ? { ...(mapTx || {}), ...(conn.activeTx || {}), connectorId: cid }
          : null;
        const enrichedTx = enrichActiveTx(rawTx, conn.status, conn.telemetry);
        normalizedConnectors.push({
          ...conn,
          telemetry: maskIdleTel(conn.telemetry, conn.status),
          connectorId: cid,
          id: cid,
          activeTx: enrichedTx,
        });
      });
    }

    const activeConnector = normalizedConnectors.find((c) => c.status === "Charging" && c.activeTx);
    const activeTransaction = activeConnector?.activeTx || enrichActiveTx(Object.values(activeTxMap)[0] || null, "Charging", null);

    // Self-heal lastCompletedTx: always pick the newest completed non-zero session from local ledger if fresher than live.lastCompletedTx
    let latestCompleted = live.lastCompletedTx || null;
    const latestKwh = latestCompleted
      ? Number(latestCompleted.energyDeliveredKwh) ||
        (Number(latestCompleted.energyDeliveredWh) > 0 ? Number(latestCompleted.energyDeliveredWh) / 1000 : 0)
      : 0;
    if (latestKwh <= 0) latestCompleted = null;
    try {
      const localTxs = Object.values(getLocalDbSnapshot().transactions || {});
      let bestTs = latestCompleted ? new Date(latestCompleted.stopTime || latestCompleted.updatedAt || latestCompleted.startTime || 0).getTime() : 0;
      for (const tx of localTxs) {
        if (!tx || String(tx.chargePointId || "").toLowerCase() !== cacheKey) continue;
        const kwh = Number(tx.energyDeliveredKwh) || (Number(tx.energyDeliveredWh) > 0 ? Number(tx.energyDeliveredWh) / 1000 : 0);
        if (kwh <= 0 || tx.status === "Charging") continue;
        const ts = new Date(tx.stopTime || tx.updatedAt || tx.startTime || 0).getTime();
        if (ts > bestTs) {
          bestTs = ts;
          latestCompleted = tx;
        }
      }
    } catch (_e) {}

    return {
      charger: {
        ...chargerInfo,
        status: live.status || "Offline",
        lastHeartbeat: live.lastHeartbeat || chargerInfo.lastHeartbeat || null,
      },
      connectors: normalizedConnectors,
      activeTransaction,
      activeTransactions: activeTxMap,
      lastCompletedTx: latestCompleted,
      powerLimits: live.powerLimits || {},
      schedules: live.schedules || {},
    };
  } catch (err) {
    console.error(`[Hybrid Error] getChargerLiveState:`, err.message);
    return { charger: null, connectors: [], activeTransaction: null, error: err.message };
  }
}

/**
 * Verify whether an RFID / NFC tag is authorized for this charger
 */
export async function verifyRfidTag(chargePointId, idTag) {
  const cleanTag = String(idTag || "").trim().toUpperCase();
  if (!cleanTag) return { status: "Invalid" };

  try {
    // 1. Check charger-specific authorized tags in Firestore
    const chargerTagSnap = await getDoc(
      doc(db, "chargers", chargePointId, "rfidTags", cleanTag)
    );
    if (chargerTagSnap.exists()) {
      const data = chargerTagSnap.data();
      if (data.status === "Blocked") {
        console.warn(`[OCPP Authorize] Tag ${cleanTag} is BLOCKED for ${chargePointId}`);
        return { status: "Blocked" };
      }
      console.log(`[OCPP Authorize] Tag ${cleanTag} VERIFIED for ${chargePointId}`);
      return { status: "Accepted", expiryDate: data.expiryDate };
    }

    // 2. Check global authorized tags collection
    const globalTagSnap = await getDoc(doc(db, "authorizedTags", cleanTag));
    if (globalTagSnap.exists()) {
      const data = globalTagSnap.data();
      if (data.status === "Blocked") {
        console.warn(`[OCPP Authorize] Tag ${cleanTag} is globally BLOCKED`);
        return { status: "Blocked" };
      }
      console.log(`[OCPP Authorize] Tag ${cleanTag} VERIFIED (Global)`);
      return { status: "Accepted", expiryDate: data.expiryDate };
    }

    // 3. Fallback: default to Accepted
    return { status: "Accepted" };
  } catch (err) {
    console.error(`[OCPP Authorize] Error validating tag ${cleanTag}:`, err.message);
    return { status: "Accepted" };
  }
}
