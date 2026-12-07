import express from "express";
import os from "os";
import { ocppServer } from "../ocpp/OCPPServer.js";
import { updateTransactionPayment, getChargerLiveState, getLocalServerTransactions } from "../services/firebaseSync.js";
import { getLocalDbSnapshot, shadowApplyLiveUpdates } from "../services/localDb.js";
import { db, rtdb } from "../config/firebase.js";
import { collection, getDocs, doc, getDoc, setDoc, query, where, orderBy, limit } from "firebase/firestore";
import { ref, get, set, update } from "firebase/database";
import { getKarachiIso, getKarachiDateString, getClockStatus, syncTrueInternetTime } from "../utils/time.js";

export const apiRouter = express.Router();

/**
 * GET /api/admin/users
 * Returns all logged-in/registered users paired with their OCPP charger ID, model, and live status
 */
apiRouter.get("/admin/users", async (_req, res) => {
  try {
    const snap = await getDocs(collection(db, "users"));
    const localSnap = getLocalDbSnapshot();
    const localChargers = localSnap.chargers || {};
    const localLive = localSnap.live || {};
    const connectedIds = new Set(ocppServer.getConnectedChargers().map((c) => c.chargePointId.toLowerCase()));

    const users = snap.docs
      .map((d) => {
        const u = d.data() || {};
        const uid = u.uid || d.id;
        const chargerId = String(u.defaultChargerId || u.stationId || u.lastUsedChargerId || "").trim();
        const cleanChargerId = chargerId.toLowerCase();
        const chMeta = localChargers[cleanChargerId] || {};
        const chLive = localLive[cleanChargerId] || {};

        const model =
          u.defaultChargerModel ||
          chMeta.model ||
          chMeta.displayModel ||
          chLive.model ||
          (chMeta.powerRatingKw ? `${chMeta.powerRatingKw}kW` : "") ||
          "--";

        const isOnline = Boolean(
          cleanChargerId &&
            (connectedIds.has(cleanChargerId) || chLive.status === "Online")
        );

        const providers = Array.isArray(u.authProviders) ? u.authProviders : [];
        const authProvider =
          u.authProvider ||
          (providers.includes("google.com") && !providers.includes("password") ? "google" : "email");

        return {
          uid,
          email: u.email || "--",
          displayName: u.displayName || "",
          role: u.role || "driver",
          authProvider,
          chargerId: chargerId || "--",
          stationId: u.stationId || "",
          model,
          chargerOnline: cleanChargerId ? isOnline : false,
          setupCompleted: Boolean(u.setupCompleted),
          hasPushToken: Boolean(u.pushToken),
          lastLoginAt: u.lastLoginAt || null,
          pushTokenUpdatedAt: u.pushTokenUpdatedAt || null,
          createdAt: u.createdAt || null,
        };
      })
      .sort((a, b) => {
        const ta = new Date(a.lastLoginAt || a.pushTokenUpdatedAt || a.createdAt || 0).getTime();
        const tb = new Date(b.lastLoginAt || b.pushTokenUpdatedAt || b.createdAt || 0).getTime();
        return tb - ta;
      });

    return res.json({
      success: true,
      serverTime: getKarachiIso(),
      count: users.length,
      users,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/chargers/:chargePointId/logs
 * Returns live OCPP logs filtered for a specific charger
 */
apiRouter.get("/chargers/:chargePointId/logs", (req, res) => {
  try {
    const cleanId = String(req.params.chargePointId || "").trim().toLowerCase();
    const q = String(req.query.q || "").trim().toLowerCase();
    const allLogs = Array.isArray(ocppServer.logs) ? ocppServer.logs : [];
    const filtered = allLogs.filter((entry) => {
      const text = typeof entry === "string" ? entry : JSON.stringify(entry);
      const lower = text.toLowerCase();
      if (cleanId && !lower.includes(cleanId)) return false;
      if (q && !lower.includes(q)) return false;
      return true;
    });
    res.json({
      success: true,
      chargePointId: cleanId,
      serverTime: getKarachiIso(),
      count: filtered.length,
      logs: filtered,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/system/local-db
 * Returns live RAM + disk snapshot of Local DB for the Firebase-Console-style viewer
 */
apiRouter.get("/system/local-db", (_req, res) => {
  try {
    const snap = getLocalDbSnapshot();
    res.json({
      success: true,
      serverTime: getKarachiIso(),
      ...snap,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/system/db-compare
 * Side-by-side parity check between Local DB (RAM + disk) and Firebase (Firestore + RTDB)
 */
apiRouter.get("/system/db-compare", async (_req, res) => {
  try {
    const localSnap = getLocalDbSnapshot();
    const localTxList = Object.values(localSnap.transactions || {});
    const localChargers = Object.keys(localSnap.chargers || {});
    const localLiveKeys = Object.keys(localSnap.live || {});

    const [fsChargersSnap, fsTxSnap, rtdbLiveSnap] = await Promise.all([
      getDocs(collection(db, "chargers")).catch(() => null),
      getDocs(collection(db, "transactions")).catch(() => null),
      get(ref(rtdb, "live")).catch(() => null),
    ]);

    const fbChargers = fsChargersSnap ? fsChargersSnap.docs.map((d) => d.id) : [];
    const fbTxList = fsTxSnap ? fsTxSnap.docs.map((d) => ({ id: d.id, ...d.data() })) : [];
    const fbLive = rtdbLiveSnap && rtdbLiveSnap.exists() ? rtdbLiveSnap.val() : {};

    const sumKwh = (arr) =>
      Number(arr.reduce((s, t) => s + (Number(t.energyDeliveredKwh) || (Number(t.energyDeliveredWh) ? Number(t.energyDeliveredWh) / 1000 : 0)), 0).toFixed(2));
    const sumCost = (arr) =>
      Math.round(arr.reduce((s, t) => s + (Number(t.cost) || 0), 0));

    const localKwh = sumKwh(localTxList);
    const fbKwh = sumKwh(fbTxList);
    const localCost = sumCost(localTxList);
    const fbCost = sumCost(fbTxList);

    const anomalies = [];
    if (localChargers.length !== fbChargers.length) {
      anomalies.push(`Charger count mismatch: local=${localChargers.length} vs firebase=${fbChargers.length}`);
    }
    if (localTxList.length !== fbTxList.length) {
      anomalies.push(`Transaction count mismatch: local=${localTxList.length} vs firebase=${fbTxList.length}`);
    }
    if (Math.abs(localKwh - fbKwh) > 0.5) {
      anomalies.push(`Total kWh mismatch: local=${localKwh} vs firebase=${fbKwh}`);
    }
    for (const cid of fbChargers) {
      const lStatus = localSnap.live?.[cid]?.status || "Offline";
      const fStatus = fbLive?.[cid]?.status || "Offline";
      if (lStatus !== fStatus) {
        anomalies.push(`Live status mismatch on ${cid}: local=${lStatus} vs firebase=${fStatus}`);
      }
    }

    return res.json({
      success: true,
      parityOk: anomalies.length === 0,
      anomalies,
      local: {
        chargersCount: localChargers.length,
        liveChargers: localLiveKeys,
        transactionsCount: localTxList.length,
        totalKwh: localKwh,
        totalRevenuePkr: localCost,
        stats: localSnap.stats,
      },
      firebase: {
        chargersCount: fbChargers.length,
        liveChargers: Object.keys(fbLive || {}),
        transactionsCount: fbTxList.length,
        totalKwh: fbKwh,
        totalRevenuePkr: fbCost,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/auth/check-reset-method
 * Checks if an email exists in users collection and whether it uses Google or Password
 */
apiRouter.post("/auth/check-reset-method", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    return res.status(400).json({ success: false, error: "Valid email is required." });
  }
  try {
    const snap = await getDocs(collection(db, "users"));
    const match = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .find((u) => String(u.email || "").trim().toLowerCase() === email);

    if (!match) {
      return res.json({ success: true, exists: false, authProvider: null, providers: [] });
    }
    const providers = Array.isArray(match.authProviders) ? match.authProviders : [];
    const authProvider = match.authProvider || (providers.includes("google.com") && !providers.includes("password") ? "google" : "password");
    return res.json({
      success: true,
      exists: true,
      authProvider,
      providers,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Bank Payment Webhook:
 * When bank confirms customer has paid the QR code:
 * 1. Mark transaction as Paid in Firestore
 * 2. Automatically sends UnlockConnector to charger!
 */
apiRouter.post("/payment-webhook", async (req, res) => {
  const { transactionId, chargePointId, connectorId, status, bankReference } = req.body;

  console.log(`[Bank Webhook] Payment notification received:`, req.body);

  if (!chargePointId) {
    return res.status(400).json({ error: "Missing chargePointId" });
  }

  try {
    // 1. Mark transaction paid in Firestore
    if (transactionId) {
      await updateTransactionPayment(transactionId, "Paid", bankReference || "BANK_WEBHOOK");
    }

    // 2. Automatically unlock the charger cable
    let unlockResult = null;
    try {
      unlockResult = await ocppServer.unlockConnector(chargePointId, connectorId || 1);
      console.log(`[Bank Webhook] Cable automatically UNLOCKED on [${chargePointId}]`);
    } catch (unlockErr) {
      console.warn(`[Bank Webhook] Failed to auto-unlock: ${unlockErr.message}`);
    }

    return res.json({
      success: true,
      message: "Payment recorded and cable unlocked successfully",
      unlockResult,
    });
  } catch (err) {
    console.error(`[Bank Webhook Error]:`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Direct API to unlock connector
 */
apiRouter.post("/chargers/:chargePointId/unlock", async (req, res) => {
  const { chargePointId } = req.params;
  const connectorId = req.body.connectorId || 1;

  try {
    const result = await ocppServer.unlockConnector(chargePointId, connectorId);
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to reboot charger
 */
apiRouter.post("/chargers/:chargePointId/reset", async (req, res) => {
  const { chargePointId } = req.params;
  const type = req.body.type || "Soft";

  try {
    const result = await ocppServer.reset(chargePointId, type);
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to remote stop transaction
 */
apiRouter.post("/chargers/:chargePointId/stop", async (req, res) => {
  const { chargePointId } = req.params;
  const connectorId = Number(req.body?.connectorId || 1);
  let transactionId = req.body?.transactionId;

  try {
    if (!transactionId) {
      const live = await getChargerLiveState(chargePointId);
      const connectorsArr = Array.isArray(live?.connectors) ? live.connectors : [];
      const targetConn = connectorsArr.find((c) => Number(c?.connectorId) === connectorId) || connectorsArr[connectorId];
      const anyActiveConn = connectorsArr.find((c) => c?.activeTx?.transactionId);
      transactionId =
        targetConn?.activeTx?.transactionId ||
        live?.activeTransactions?.[String(connectorId)]?.transactionId ||
        live?.activeTransaction?.transactionId ||
        anyActiveConn?.activeTx?.transactionId ||
        live?.activeTx?.[String(connectorId)]?.transactionId ||
        live?.activeTx?.["1"]?.transactionId ||
        live?.activeTx?.["2"]?.transactionId ||
        live?.activeTx?.transactionId;
    }

    const numericTxId = Number(transactionId);
    if (!numericTxId || Number.isNaN(numericTxId)) {
      return res.status(400).json({ success: false, error: "No active transaction found to stop" });
    }

    const result = await ocppServer.remoteStopTransaction(chargePointId, numericTxId);
    // Auto-unlock connector immediately on stop (no payment required)
    setTimeout(async () => {
      try {
        await ocppServer.unlockConnector(chargePointId, connectorId);
      } catch (_e) {}
    }, 1000);
    return res.json({ success: true, result, stoppedTransactionId: numericTxId });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API for Mobile App Remote Commands (/api/commands/dispatch)
 * Supports RemoteStartTransaction, RemoteStopTransaction, UnlockConnector, Reset, TriggerMessage
 */
apiRouter.post("/commands/dispatch", async (req, res) => {
  const body = req.body || {};
  const params = body.parameters || {};
  const action = body.action || body.command;
  const rawId = body.chargePointId || params.chargePointId || "";
  const safeId = String(rawId).trim().toLowerCase();
  const connId = Number(body.connectorId ?? params.connectorId ?? 1) || 1;
  const passedTxId = body.transactionId ?? params.transactionId;
  const idTag = body.idTag || params.idTag;
  const userId = body.userId || params.userId || null;
  const userEmail = body.userEmail || params.userEmail || null;
  const targetKwh = body.targetKwh ?? params.targetKwh ?? null;
  const targetPrice = body.targetPrice ?? params.targetPrice ?? null;
  const targetMinutes = body.targetMinutes ?? params.targetMinutes ?? null;
  const targetSoc = body.targetSoc ?? params.targetSoc ?? null;
  const limitMode = body.limitMode || params.limitMode || "full";
  const limitValue = body.limitValue ?? params.limitValue ?? null;

  if (!safeId || !action) {
    return res.status(400).json({ success: false, error: "chargePointId and action are required." });
  }

  const safeKey = (id) => String(id).replace(/[.#$[\]/]/g, "_");
  console.log(`[Command Dispatch] Action: ${action} on [${safeId}] Gun ${connId} by ${userEmail || userId || "App"}`);

  try {
    // Check charger WebSocket connection
    const connectedList = ocppServer.getConnectedChargers();
    const matchedConn = connectedList.find((c) => c.chargePointId.toLowerCase() === safeId);
    if (!matchedConn) {
      return res.status(400).json({ success: false, error: `Charger [${safeId}] is currently offline.` });
    }
    const exactId = matchedConn.chargePointId;

    if (action === "UnlockConnector") {
      const connSnap = await get(ref(rtdb, `live/${safeKey(safeId)}/connectors/${connId}`)).catch(() => null);
      const connData = connSnap?.exists() ? connSnap.val() : {};
      const powerKw = Number(connData?.telemetry?.powerKw || 0);
      const currentA = Number(connData?.telemetry?.currentL1 || connData?.telemetry?.current || 0);
      if (connData?.status === "Charging" && (powerKw > 1.0 || currentA > 2.0)) {
        return res.status(400).json({
          success: false,
          error: "Safety Interlock: Cannot unlock cable while electricity is actively flowing. Stop charging first.",
        });
      }
      const result = await ocppServer.unlockConnector(exactId, connId);
      if (result?.status === "UnlockFailed") {
        return res.status(400).json({ success: false, error: "Cable latch could not be released. Relieve tension on cable and retry." });
      }
      if (result?.status === "NotSupported") {
        return res.status(400).json({ success: false, error: "UnlockConnector is not supported on this charger." });
      }
      return res.json({ success: true, result, response: result });
    }

    if (action === "RemoteStartTransaction") {
      const live = await getChargerLiveState(safeId).catch(() => null);
      const connectorsArr = Array.isArray(live?.connectors) ? live.connectors : Object.values(live?.connectors || {});
      const targetConn = connectorsArr.find((c) => Number(c?.connectorId) === connId) || live?.connectors?.[String(connId)];
      const currentStatus = targetConn?.status || "Available";

      if (currentStatus === "Charging") {
        return res.status(400).json({ success: false, error: `Gun ${connId} is already charging another vehicle.` });
      }
      if (currentStatus === "Faulted") {
        return res.status(400).json({ success: false, error: `Gun ${connId} is Faulted. Unplug and inspect equipment.` });
      }
      if (currentStatus === "Unavailable") {
        return res.status(400).json({ success: false, error: `Gun ${connId} is currently unavailable.` });
      }

      // Prefer registered physical RFID tag if present on this charger
      let effectiveIdTag = idTag || "AppUser";
      try {
        const rfidTagsSnap = await getDocs(collection(db, "chargers", safeId, "rfidTags"));
        if (!rfidTagsSnap.empty) {
          const cardDoc =
            rfidTagsSnap.docs.find((d) => {
              const td = d.data();
              return td.status === "Accepted" && ((userEmail && td.createdBy === userEmail) || (userId && td.userId === userId));
            }) || rfidTagsSnap.docs[0];
          if (cardDoc && cardDoc.id) {
            effectiveIdTag = cardDoc.id;
          }
        }
      } catch (_e) {}

      // Pre-seed session limits & user metadata in RTDB + Local DB
      try {
        const effectivePrice = targetPrice || (limitMode === "price" ? limitValue : null);
        const effectiveMinutes = targetMinutes || (limitMode === "time" ? limitValue : null);
        const effectiveSoc = targetSoc || (limitMode === "soc" ? limitValue : null);
        const preSeed = {
          [`live/${safeKey(safeId)}/activeTx/${connId}/targetKwh`]: targetKwh,
          [`live/${safeKey(safeId)}/activeTx/${connId}/targetPrice`]: effectivePrice || null,
          [`live/${safeKey(safeId)}/activeTx/${connId}/targetMinutes`]: effectiveMinutes || null,
          [`live/${safeKey(safeId)}/activeTx/${connId}/targetSoc`]: effectiveSoc || null,
          [`live/${safeKey(safeId)}/activeTx/${connId}/limitMode`]: limitMode,
          [`live/${safeKey(safeId)}/activeTx/${connId}/limitValue`]: limitValue,
          [`live/${safeKey(safeId)}/activeTx/${connId}/userId`]: userId,
          [`live/${safeKey(safeId)}/activeTx/${connId}/userEmail`]: userEmail,
          [`live/${safeKey(safeId)}/connectors/${connId}/activeTx/targetKwh`]: targetKwh,
          [`live/${safeKey(safeId)}/connectors/${connId}/activeTx/targetPrice`]: effectivePrice || null,
          [`live/${safeKey(safeId)}/connectors/${connId}/activeTx/targetMinutes`]: effectiveMinutes || null,
          [`live/${safeKey(safeId)}/connectors/${connId}/activeTx/targetSoc`]: effectiveSoc || null,
          [`live/${safeKey(safeId)}/connectors/${connId}/activeTx/limitMode`]: limitMode,
          [`live/${safeKey(safeId)}/connectors/${connId}/activeTx/limitValue`]: limitValue,
        };
        shadowApplyLiveUpdates(preSeed);
        await update(ref(rtdb), preSeed);
      } catch (_preSeedErr) {}

      const result = await ocppServer.remoteStartTransaction(exactId, connId, effectiveIdTag);
      if (result?.status === "Rejected") {
        return res.status(400).json({
          success: false,
          error: "Station rejected remote start. Check that the connector is securely plugged into the vehicle.",
          result,
        });
      }
      return res.json({ success: true, result, response: result });
    }

    if (action === "RemoteStopTransaction") {
      let targetTxId = null;
      const isRealOcppId = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 && n < 1000000000000;
      };

      // 1. Resolve from live state (supports all RTDB/memory shapes)
      const live = await getChargerLiveState(safeId).catch(() => null);
      if (live) {
        const connectorsArr = Array.isArray(live.connectors) ? live.connectors : Object.values(live.connectors || {});
        const targetConn = connectorsArr.find((c) => Number(c?.connectorId) === connId) || live.connectors?.[String(connId)];
        const anyActiveConn = connectorsArr.find((c) => isRealOcppId(c?.activeTx?.transactionId));
        const candidates = [
          targetConn?.activeTx?.transactionId,
          live?.activeTransactions?.[String(connId)]?.transactionId,
          live?.activeTx?.[String(connId)]?.transactionId,
          live?.activeTransaction?.transactionId,
          anyActiveConn?.activeTx?.transactionId,
          live?.activeTx?.["1"]?.transactionId,
          live?.activeTx?.["2"]?.transactionId,
          live?.activeTx?.transactionId,
        ];
        const found = candidates.find(isRealOcppId);
        if (found) targetTxId = Number(found);
      }

      // 2. Fallback: Firestore connector activeTx
      if (!targetTxId) {
        try {
          const fsConn = await getDoc(doc(db, "chargers", safeId, "connectors", String(connId)));
          if (fsConn.exists() && isRealOcppId(fsConn.data()?.activeTx?.transactionId)) {
            targetTxId = Number(fsConn.data().activeTx.transactionId);
          }
        } catch (_e) {}
      }

      // 3. Fallback: Active Charging transaction in Firestore
      if (!targetTxId) {
        try {
          const qActive = query(
            collection(db, "transactions"),
            where("chargePointId", "==", safeId),
            where("status", "==", "Charging"),
            limit(5)
          );
          const qSnap = await getDocs(qActive);
          const matchDoc =
            qSnap.docs.find((d) => Number(d.data().connectorId) === connId && isRealOcppId(d.data().transactionId)) ||
            qSnap.docs.find((d) => isRealOcppId(d.data().transactionId));
          if (matchDoc) {
            targetTxId = Number(matchDoc.data().transactionId);
          }
        } catch (_e) {}
      }

      // 4. Fallback: Passed transactionId if valid real OCPP ID
      if (!targetTxId && isRealOcppId(passedTxId)) {
        targetTxId = Number(passedTxId);
      }

      if (!targetTxId) {
        return res.status(400).json({ success: false, error: `No active charging session found on Gun ${connId} to stop.` });
      }

      // Record who triggered RemoteStopTransaction from the App so StopTransaction saves attribution
      try {
        shadowApplyLiveUpdates({
          [`live/${safeKey(safeId)}/activeTx/${connId}/stoppedBySource`]: "App",
          [`live/${safeKey(safeId)}/activeTx/${connId}/stoppedByUserId`]: userId || null,
          [`live/${safeKey(safeId)}/activeTx/${connId}/stoppedByEmail`]: userEmail || null,
        });
      } catch (_e) {}

      let result = await ocppServer.remoteStopTransaction(exactId, targetTxId);
      if (result?.status === "Rejected") {
        const localTel = getLocalDbSnapshot().live?.[safeId]?.connectors?.[String(connId)]?.telemetry || null;
        const tel = localTel || ((await get(ref(rtdb, `live/${safeKey(safeId)}/connectors/${connId}/telemetry`)).catch(() => null))?.val() || {});
        const isStillPowering = (tel.powerKw || 0) > 0.5 || (tel.current || tel.currentL1 || 0) > 1.0;
        if (!isStillPowering) {
          result = { status: "Accepted", note: "Session already ended locally" };
        } else {
          return res.status(400).json({ success: false, error: "Station rejected remote stop.", result });
        }
      }

      setTimeout(async () => {
        try {
          await ocppServer.unlockConnector(exactId, connId);
        } catch (_e) {}
      }, 1000);

      return res.json({ success: true, result, response: result, stoppedTransactionId: targetTxId });
    }

    if (action === "Reset") {
      const result = await ocppServer.reset(exactId, body.type || params.type || "Soft");
      return res.json({ success: true, result, response: result });
    }

    if (action === "TriggerMessage") {
      const result = await ocppServer.triggerMessage(exactId, body.requestedMessage || params.requestedMessage || "MeterValues", connId);
      return res.json({ success: true, result, response: result });
    }

    if (action === "SetChargingProfile") {
      const rawKw = body.limitKw ?? params.limitKw;
      const rawWatts = body.limitWatts ?? params.limitWatts;
      const rawAmps = body.limitAmps ?? params.limitAmps ?? body.limit ?? params.limit;

      const isWattsMode = rawKw !== undefined || rawWatts !== undefined || String(body.unit || params.unit || "").toUpperCase() === "W";
      let rateUnit = "A";
      let scheduleLimit = 0;

      if (isWattsMode) {
        const watts = rawWatts !== undefined ? Number(rawWatts) : Math.round(Number(rawKw) * 1000);
        if (!Number.isFinite(watts) || watts < 5000 || watts > 360000) {
          return res.status(400).json({ success: false, error: "DC power limit must be between 5 kW and 360 kW." });
        }
        rateUnit = "W";
        scheduleLimit = Math.round(watts);
      } else {
        const amps = Number(rawAmps);
        if (!Number.isFinite(amps) || amps < 6 || amps > 80) {
          return res.status(400).json({ success: false, error: "limitAmps must be between 6 and 80 A." });
        }
        rateUnit = "A";
        scheduleLimit = Math.round(amps);
      }

      // 1. Always set persistent TxDefaultProfile on this connector so EVERY future session (online & offline) stays capped
      const defaultProfilePayload = {
        connectorId: connId,
        csChargingProfiles: {
          chargingProfileId: 1,
          stackLevel: 1,
          chargingProfilePurpose: "TxDefaultProfile",
          chargingProfileKind: "Relative",
          chargingSchedule: {
            chargingRateUnit: rateUnit,
            chargingSchedulePeriod: [{ startPeriod: 0, limit: scheduleLimit }],
          },
        },
      };
      const result = await ocppServer.sendCall(exactId, "SetChargingProfile", defaultProfilePayload);
      if (result?.status && result.status !== "Accepted") {
        const label = rateUnit === "W" ? `${Math.round(scheduleLimit / 1000)} kW` : `${scheduleLimit} A`;
        return res.status(400).json({ success: false, error: `Charger returned ${result.status} for ${label} limit.`, result });
      }

      // 2. If a session is currently active on this gun, also apply TxProfile immediately to the running transaction
      let activeTxId = null;
      const isRealOcppId = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 && n < 1000000000000;
      };
      const live = await getChargerLiveState(safeId).catch(() => null);
      if (live) {
        const connectorsArr = Array.isArray(live.connectors) ? live.connectors : Object.values(live.connectors || {});
        const targetConn = connectorsArr.find((c) => Number(c?.connectorId) === connId);
        const candidates = [
          targetConn?.activeTx?.transactionId,
          live?.activeTransactions?.[String(connId)]?.transactionId,
          live?.activeTransaction?.transactionId,
        ];
        const found = candidates.find(isRealOcppId);
        if (found) activeTxId = Number(found);
      }
      if (activeTxId) {
        await ocppServer
          .sendCall(exactId, "SetChargingProfile", {
            connectorId: connId,
            csChargingProfiles: {
              chargingProfileId: 2,
              transactionId: activeTxId,
              stackLevel: 2,
              chargingProfilePurpose: "TxProfile",
              chargingProfileKind: "Relative",
              chargingSchedule: {
                chargingRateUnit: rateUnit,
                chargingSchedulePeriod: [{ startPeriod: 0, limit: scheduleLimit }],
              },
            },
          })
          .catch(() => {});
      }

      // Persist selected per-gun power limit in Local DB + RTDB so mobile app reflects it immediately across reloads
      try {
        const limitObj = {
          unit: rateUnit,
          limit: scheduleLimit,
          limitKw: rateUnit === "W" ? Number((scheduleLimit / 1000).toFixed(1)) : null,
          limitAmps: rateUnit === "A" ? scheduleLimit : null,
          updatedAt: getKarachiIso(),
        };
        shadowApplyLiveUpdates({
          [`live/${safeKey(safeId)}/powerLimits/${connId}`]: limitObj,
        });
        await update(ref(rtdb, `live/${safeKey(safeId)}/powerLimits/${connId}`), limitObj);
      } catch (_e) {}

      return res.json({
        success: true,
        result,
        response: result,
        unit: rateUnit,
        limit: scheduleLimit,
        limitKw: rateUnit === "W" ? Math.round(scheduleLimit / 1000) : undefined,
        limitAmps: rateUnit === "A" ? scheduleLimit : undefined,
        persistent: true,
      });
    }

    return res.status(400).json({ success: false, error: `Unsupported command action: ${action}` });
  } catch (err) {
    console.error(`[Command Dispatch] Error executing ${action} on ${safeId}:`, err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/chargers/:chargePointId/active-limit
 * Update stop condition (Full / Time / Total kWh / Total PKR / Target SoC %) mid-session
 * Works for sessions started via App OR RFID/Offline!
 */
apiRouter.post("/chargers/:chargePointId/active-limit", async (req, res) => {
  try {
    const cleanId = String(req.params.chargePointId || "").trim().toLowerCase();
    const connId = Number(req.body?.connectorId || 1);
    const limitMode = String(req.body?.limitMode || "full").toLowerCase();
    const rawVal = req.body?.limitValue !== undefined && req.body?.limitValue !== null ? Number(req.body.limitValue) : null;

    if (!cleanId) return res.status(400).json({ success: false, error: "chargePointId is required" });

    let targetKwh = null;
    let targetPrice = null;
    let targetMinutes = null;
    let targetSoc = null;

    if (limitMode === "energy" && rawVal && rawVal > 0) targetKwh = rawVal;
    else if (limitMode === "price" && rawVal && rawVal > 0) targetPrice = rawVal;
    else if (limitMode === "time" && rawVal && rawVal > 0) targetMinutes = rawVal;
    else if (limitMode === "soc" && rawVal && rawVal >= 10 && rawVal <= 100) targetSoc = Math.round(rawVal);

    const localLive = getLocalDbSnapshot().live?.[cleanId] || {};
    const act = localLive?.activeTx?.[String(connId)] || localLive?.connectors?.[String(connId)]?.activeTx || null;
    if (!act || !act.transactionId) {
      return res.status(400).json({ success: false, error: `No active charging session on Gun ${connId}.` });
    }

    const patch = {
      limitMode,
      limitValue: limitMode === "full" ? null : rawVal,
      targetKwh,
      targetPrice,
      targetMinutes,
      targetSoc,
      updatedAt: getKarachiIso(),
    };

    shadowApplyLiveUpdates({
      [`live/${cleanId}/activeTx/${connId}/limitMode`]: patch.limitMode,
      [`live/${cleanId}/activeTx/${connId}/limitValue`]: patch.limitValue,
      [`live/${cleanId}/activeTx/${connId}/targetKwh`]: patch.targetKwh,
      [`live/${cleanId}/activeTx/${connId}/targetPrice`]: patch.targetPrice,
      [`live/${cleanId}/activeTx/${connId}/targetMinutes`]: patch.targetMinutes,
      [`live/${cleanId}/activeTx/${connId}/targetSoc`]: patch.targetSoc,
      [`live/${cleanId}/connectors/${connId}/activeTx/limitMode`]: patch.limitMode,
      [`live/${cleanId}/connectors/${connId}/activeTx/limitValue`]: patch.limitValue,
      [`live/${cleanId}/connectors/${connId}/activeTx/targetKwh`]: patch.targetKwh,
      [`live/${cleanId}/connectors/${connId}/activeTx/targetPrice`]: patch.targetPrice,
      [`live/${cleanId}/connectors/${connId}/activeTx/targetMinutes`]: patch.targetMinutes,
      [`live/${cleanId}/connectors/${connId}/activeTx/targetSoc`]: patch.targetSoc,
    });

    try {
      await setDoc(doc(db, "transactions", String(act.transactionId)), patch, { merge: true });
    } catch (_e) {}

    return res.json({
      success: true,
      transactionId: act.transactionId,
      connectorId: connId,
      ...patch,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to remote start transaction
 */
apiRouter.post("/chargers/:chargePointId/start", async (req, res) => {
  const { chargePointId } = req.params;
  const connectorId = req.body.connectorId || 1;
  const idTag = req.body.idTag || "USER_APP_01";

  try {
    const result = await ocppServer.remoteStartTransaction(chargePointId, connectorId, idTag);
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to change configuration on charger
 */
apiRouter.post("/chargers/:chargePointId/config", async (req, res) => {
  const { chargePointId } = req.params;
  const { key, value } = req.body;

  try {
    const result = await ocppServer.changeConfiguration(chargePointId, key, value);
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to query configuration from charger
 */
apiRouter.get("/chargers/:chargePointId/config", async (req, res) => {
  const { chargePointId } = req.params;

  try {
    const result = await ocppServer.getConfiguration(chargePointId, []);
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to send any OCPP 1.6 command (TriggerMessage, GetDiagnostics, SetChargingProfile, ClearCache, ChangeAvailability, etc.)
 */
apiRouter.post("/chargers/:chargePointId/command", async (req, res) => {
  const { chargePointId } = req.params;
  const { action, payload } = req.body;
  if (!action) {
    return res.status(400).json({ success: false, error: "Missing OCPP action name" });
  }

  try {
    const result = await ocppServer.sendCall(chargePointId, action, payload || {});
    return res.json({ success: true, action, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to update tariff with tenant ownership check
 */
apiRouter.post("/chargers/:chargePointId/tariff", async (req, res) => {
  const { chargePointId } = req.params;
  const {
    tariffRate,
    peakTariffEnabled,
    peakTariffRate,
    peakStartHour,
    peakEndHour,
    userId,
    userEmail,
  } = req.body;
  if (!tariffRate || Number(tariffRate) <= 0) {
    return res.status(400).json({ success: false, error: "Valid tariffRate required" });
  }

  const cleanId = chargePointId.trim().toLowerCase();
  const baseRate = Number(tariffRate);
  const peakEnabled = Boolean(peakTariffEnabled);
  const peakRate =
    peakTariffRate !== undefined && peakTariffRate !== null && Number(peakTariffRate) > 0
      ? Number(peakTariffRate)
      : baseRate;
  const startHr =
    peakStartHour !== undefined && peakStartHour !== null
      ? Math.max(0, Math.min(23, Math.floor(Number(peakStartHour))))
      : 18;
  const endHr =
    peakEndHour !== undefined && peakEndHour !== null
      ? Math.max(0, Math.min(23, Math.floor(Number(peakEndHour))))
      : 22;

  try {
    const chargerSnap = await getDoc(doc(db, "chargers", cleanId));
    if (chargerSnap.exists()) {
      const cData = chargerSnap.data();
      if (userId && cData.configuredByUserId && cData.configuredByUserId !== userId) {
        console.warn(`[Security Alert] User ${userEmail || userId} attempted unauthorized tariff change on [${cleanId}]`);
        return res.status(403).json({ success: false, error: "Forbidden: You do not own this charger." });
      }
    }

    const tariffFields = {
      tariffRate: baseRate,
      peakTariffEnabled: peakEnabled,
      peakTariffRate: peakRate,
      peakStartHour: startHr,
      peakEndHour: endHr,
      tariffUpdatedAt: getKarachiIso(),
    };

    await setDoc(doc(db, "chargers", cleanId), tariffFields, { merge: true });
    shadowApplyLiveUpdates({
      [`live/${cleanId}/tariffRate`]: baseRate,
      [`live/${cleanId}/peakTariffEnabled`]: peakEnabled,
      [`live/${cleanId}/peakTariffRate`]: peakRate,
      [`live/${cleanId}/peakStartHour`]: startHr,
      [`live/${cleanId}/peakEndHour`]: endHr,
      [`live/${cleanId}/tariffUpdatedAt`]: tariffFields.tariffUpdatedAt,
    });
    try {
      await update(ref(rtdb, `live/${cleanId}`), tariffFields);
    } catch (_e) {}

    console.log(
      `[Tariff Updated] Station [${cleanId}] base=${baseRate} PKR/kWh, peak=${peakEnabled ? `${peakRate} (${startHr}:00-${endHr}:00)` : "off"}`
    );
    return res.json({ success: true, chargePointId: cleanId, ...tariffFields });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to save station variant/model & optional location/tariff
 */
apiRouter.post("/chargers/:chargePointId/setup", async (req, res) => {
  const { chargePointId } = req.params;
  const { model, location, tariffRate } = req.body || {};
  const cleanId = String(chargePointId || "").trim().toLowerCase();
  if (!cleanId) {
    return res.status(400).json({ success: false, error: "chargePointId required" });
  }

  try {
    const patch = {
      chargePointId: cleanId,
      updatedAt: getKarachiIso(),
    };
    if (model && String(model).trim()) {
      const m = String(model).trim();
      patch.model = m;
      patch.displayModel = m;
      const lower = m.toLowerCase();
      patch.powerRatingKw =
        lower.includes("21") || lower.includes("ac")
          ? 21
          : lower.includes("30")
          ? 30
          : lower.includes("240") || lower.includes("220")
          ? 240
          : 60;
    }
    if (location !== undefined) {
      patch.location = location;
    }
    if (tariffRate !== undefined && Number(tariffRate) > 0) {
      patch.tariffRate = Number(tariffRate);
      patch.tariffUpdatedAt = getKarachiIso();
    }

    await setDoc(doc(db, "chargers", cleanId), patch, { merge: true });
    try {
      const rtdbPatch = {};
      if (patch.model) {
        rtdbPatch.model = patch.model;
        rtdbPatch.displayModel = patch.displayModel;
        rtdbPatch.powerRatingKw = patch.powerRatingKw;
      }
      if (patch.tariffRate) rtdbPatch.tariffRate = patch.tariffRate;
      if (Object.keys(rtdbPatch).length > 0) {
        await update(ref(rtdb, `live/${cleanId}`), rtdbPatch);
      }
    } catch (_e) {}

    console.log(`[Station Setup] Station [${cleanId}] updated: model=${patch.model || "unchanged"}, tariff=${patch.tariffRate || "unchanged"}`);
    return res.json({ success: true, chargePointId: cleanId, ...patch });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to trigger message (MeterValues, StatusNotification, etc.)
 */
apiRouter.post("/chargers/:chargePointId/trigger", async (req, res) => {
  const { chargePointId } = req.params;
  const { requestedMessage = "MeterValues", connectorId = 1 } = req.body;

  try {
    const result = await ocppServer.triggerMessage(chargePointId, requestedMessage, connectorId);
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Fetch live charger state including telemetry and active transaction from Firestore
 */
apiRouter.get("/chargers/:chargePointId/live", async (req, res) => {
  const { chargePointId } = req.params;
  const data = await getChargerLiveState(chargePointId);
  return res.json({ success: true, ...data });
});

/**
 * Server status, connected chargers list, and live telemetry + Hardware Diagnostics
 */
apiRouter.get("/status", async (req, res) => {
  const cpus = os.cpus() || [];
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  let totalIdle = 0, totalTick = 0;
  cpus.forEach((cpu) => {
    for (const type in cpu.times) { totalTick += cpu.times[type]; }
    totalIdle += cpu.times.idle;
  });
  const cpuUsagePercent = Math.max(0, Math.min(100, Math.round((1 - totalIdle / (totalTick || 1)) * 100)));
  const procMem = process.memoryUsage();
  const loadAvg = os.loadavg();

  const targetChargerId = String(req.query.chargerId || "charger1").toLowerCase();
  const conn = ocppServer.connections.get(targetChargerId);
  const isConnected = Boolean(conn && conn.ws && conn.ws.readyState === 1);
  const live = await getChargerLiveState(targetChargerId);

  return res.json({
    server: "OCPP 1.6-J Firebase Server",
    status: "Online",
    targetChargerId,
    isConnected,
    live,
    connectedChargers: ocppServer.getConnectedChargers(),
    recentLogs: ocppServer.logs,
    system: {
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      uptimeSeconds: Math.round(os.uptime()),
      cpuModel: cpus[0]?.model || "Generic CPU",
      cpuCores: cpus.length,
      cpuUsagePercent,
      loadAverage: {
        "1m": parseFloat(loadAvg[0].toFixed(2)),
        "5m": parseFloat(loadAvg[1].toFixed(2)),
        "15m": parseFloat(loadAvg[2].toFixed(2)),
      },
      ramTotalMB: Math.round(totalMem / (1024 * 1024)),
      ramUsedMB: Math.round(usedMem / (1024 * 1024)),
      ramFreeMB: Math.round(freeMem / (1024 * 1024)),
      ramUsagePercent: Math.round((usedMem / totalMem) * 100),
      pid: process.pid,
      nodeVersion: process.version,
      procUptimeSeconds: Math.round(process.uptime()),
      rssMB: Math.round(procMem.rss / (1024 * 1024)),
      heapUsedMB: Math.round(procMem.heapUsed / (1024 * 1024)),
      heapTotalMB: Math.round(procMem.heapTotal / (1024 * 1024)),
      totalConnections: ocppServer.connections.size,
    },
  });
});

/**
 * Fetch historical transactions stored locally on the server
 */
apiRouter.get("/chargers/:chargePointId/transactions", (req, res) => {
  const { chargePointId } = req.params;
  const cleanId = String(chargePointId || "charger1").toLowerCase();
  const allTx = getLocalServerTransactions();
  const filtered = allTx.filter((t) => !t.chargePointId || String(t.chargePointId).toLowerCase() === cleanId);
  return res.json({ success: true, count: filtered.length, transactions: filtered });
});

/**
 * Fine-grained Server Hardware, Load, Memory, and Network Metrics
 */
apiRouter.get("/system/metrics", (_req, res) => {
  const cpus = os.cpus() || [];
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const memUsagePercent = Math.round((usedMem / totalMem) * 100);

  // Calculate overall CPU usage across cores
  let totalIdle = 0;
  let totalTick = 0;
  cpus.forEach((cpu) => {
    for (const type in cpu.times) {
      totalTick += cpu.times[type];
    }
    totalIdle += cpu.times.idle;
  });
  const cpuUsagePercent = Math.max(0, Math.min(100, Math.round((1 - totalIdle / (totalTick || 1)) * 100)));

  const procMem = process.memoryUsage();
  const loadAvg = os.loadavg();

  return res.json({
    status: "Healthy",
    timestamp: getKarachiIso(),
    os: {
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      uptimeSeconds: Math.round(os.uptime()),
    },
    hardware: {
      cpuModel: cpus[0]?.model || "Generic CPU",
      cpuCores: cpus.length,
      cpuUsagePercent,
      loadAverage: {
        "1m": parseFloat(loadAvg[0].toFixed(2)),
        "5m": parseFloat(loadAvg[1].toFixed(2)),
        "15m": parseFloat(loadAvg[2].toFixed(2)),
      },
      ramTotalMB: Math.round(totalMem / (1024 * 1024)),
      ramUsedMB: Math.round(usedMem / (1024 * 1024)),
      ramFreeMB: Math.round(freeMem / (1024 * 1024)),
      ramUsagePercent: memUsagePercent,
    },
    process: {
      pid: process.pid,
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      rssMB: Math.round(procMem.rss / (1024 * 1024)),
      heapUsedMB: Math.round(procMem.heapUsed / (1024 * 1024)),
      heapTotalMB: Math.round(procMem.heapTotal / (1024 * 1024)),
    },
    ocpp: {
      totalConnections: ocppServer.connections.size,
      connectedChargers: ocppServer.getConnectedChargers(),
      recentLogsCount: ocppServer.logs.length,
    },
    timeSync: getClockStatus(),
  });
});

/**
 * Real-Time Atomic Clock Synchronization Status Endpoint
 */
apiRouter.get("/system/time", (_req, res) => {
  const clock = getClockStatus();
  return res.json({
    success: true,
    ...clock,
    connectedChargers: ocppServer.getConnectedChargers(),
  });
});

/**
 * Force Trigger Immediate Internet Time Re-Sync
 */
apiRouter.post("/system/time/sync", async (_req, res) => {
  const result = await syncTrueInternetTime();
  const clock = getClockStatus();
  return res.json({
    success: result.success,
    result,
    ...clock,
    connectedChargers: ocppServer.getConnectedChargers(),
  });
});

/**
 * Helper to determine charger category and images
 */
function resolveChargerImages(modelStr, isConnectedA, isConnectedB) {
  const m = String(modelStr || "").toLowerCase();
  const is21kW = m.includes("21") || m.includes("ac");
  const is30kW = !is21kW && (m.includes("30") || m.includes("single"));
  const isSingleGun = is21kW || is30kW;
  const is60kW = !isSingleGun && m.includes("60");
  const is240kW = !isSingleGun && !is60kW;

  let category = "240kW";
  let powerKw = 240;
  let modelImage = "/assets/images/models/charger_240kw.png";
  let stateImage = "/assets/images/states/state_240kw_idle.png";

  if (is21kW) {
    category = "21kW";
    powerKw = 21;
    modelImage = "/assets/images/models/charger_21kw.png";
    stateImage = isConnectedA ? "/assets/images/states/state_21kw_connected.png" : "/assets/images/states/state_21kw_idle.png";
  } else if (is30kW) {
    category = "30kW";
    powerKw = 30;
    modelImage = "/assets/images/models/charger_30kw.png";
    stateImage = isConnectedA ? "/assets/images/states/state_30kw_connected.png" : "/assets/images/states/state_30kw_idle.png";
  } else if (is60kW) {
    category = "60kW";
    powerKw = 60;
    modelImage = "/assets/images/models/charger_60kw.png";
    if (isConnectedA && isConnectedB) stateImage = "/assets/images/states/state_both.png";
    else if (isConnectedA) stateImage = "/assets/images/states/state_left.png";
    else if (isConnectedB) stateImage = "/assets/images/states/state_right.png";
    else stateImage = "/assets/images/states/state_idle.png";
  } else {
    // 240kW Ultra-Fast
    category = "240kW";
    powerKw = 240;
    modelImage = "/assets/images/models/charger_240kw.png";
    if (isConnectedA && isConnectedB) stateImage = "/assets/images/states/state_240kw_both.png";
    else if (isConnectedA) stateImage = "/assets/images/states/state_240kw_left.png";
    else if (isConnectedB) stateImage = "/assets/images/states/state_240kw_right.png";
    else stateImage = "/assets/images/states/state_240kw_idle.png";
  }

  return { category, powerKw, modelImage, stateImage, is21kW, is30kW, isSingleGun, is60kW, is240kW };
}

/**
 * GET /api/chargers
 * Returns all active and configured chargers with live telemetry, connectors, and images
 */
apiRouter.get("/chargers", async (_req, res) => {
  try {
    const chargersSnap = await getDocs(collection(db, "chargers"));
    const allLive = getLocalDbSnapshot().live || {};
    const ocppConnected = ocppServer.getConnectedChargers();

    const validDocs = chargersSnap.docs.filter(
      (d) => !d.id.startsWith("stress_charger_") && !d.id.startsWith("traffic_check")
    );

    const result = await Promise.all(
      validDocs.map(async (d) => {
        const data = d.data();
        const id = d.id;

        const [c1Snap, c2Snap] = await Promise.all([
          getDoc(doc(db, "chargers", id, "connectors", "1")).catch(() => null),
          getDoc(doc(db, "chargers", id, "connectors", "2")).catch(() => null),
        ]);
        const c1 = c1Snap && c1Snap.exists() ? c1Snap.data() : null;
        const c2 = c2Snap && c2Snap.exists() ? c2Snap.data() : null;
        const live = allLive[id] || allLive[id.toLowerCase()] || {};

        const wsClient = ocppConnected.find((c) => c.chargePointId.toLowerCase() === id.toLowerCase());
        const isConnectedToWs = Boolean(wsClient);
        const lastHb = live.lastHeartbeat || data.lastHeartbeat;
        const elapsedMs = lastHb ? Date.now() - new Date(lastHb).getTime() : null;
        const isOnline = Boolean(isConnectedToWs || (elapsedMs !== null && elapsedMs >= 0 && elapsedMs < 60000));

        const status1 = live?.connectors?.["1"]?.status || c1?.status || data.connector_1_status || "Available";
        const status2 = live?.connectors?.["2"]?.status || c2?.status || data.connector_2_status || "Available";

        const isConnectedA = ["Charging", "Preparing", "SuspendedEV", "SuspendedEVSE", "Finishing"].includes(status1);
        const isConnectedB = ["Charging", "Preparing", "SuspendedEV", "SuspendedEVSE", "Finishing"].includes(status2);

        const images = resolveChargerImages(data.model, isConnectedA, isConnectedB);
        const t1 = live?.connectors?.["1"]?.telemetry || c1?.telemetry || {};
        const t2 = live?.connectors?.["2"]?.telemetry || c2?.telemetry || {};

        return {
          id,
          chargePointId: id,
          name: data.name || id.toUpperCase(),
          model: data.model || `${images.category} DC Charger`,
          hardwareModel: data.hardwareModel || "DC_EVSE",
          firmwareVersion: data.firmwareVersion || live.firmwareVersion || "--",
          lastBootAt: data.lastBootAt || null,
          clientIp: wsClient?.clientIp || null,
          firmwareStatus: live.firmwareStatus || null,
          firmwareStatusUpdatedAt: live.firmwareStatusUpdatedAt || null,
          diagnosticsStatus: live.diagnosticsStatus || null,
          diagnosticsStatusUpdatedAt: live.diagnosticsStatusUpdatedAt || null,
          vendor: data.vendor || "TeslaCharge",
          tariffRate: data.tariffRate || 125,
          currency: data.currency || "PKR",
          location: data.location || "Central Station",
          status: isOnline ? "Online" : "Offline",
          isOnline,
          lastHeartbeat: lastHb,
          category: images.category,
          powerRatingKw: data.powerRatingKw || images.powerKw,
          powerLimits: live.powerLimits || {},
          modelImage: images.modelImage,
          stateImage: images.stateImage,
          connectors: {
            "1": {
              id: 1,
              status: status1,
              powerKw: t1.powerKw || 0,
              energyKwh: t1.energyKwh || (t1.energyWh ? t1.energyWh / 1000 : 0),
              voltage: t1.voltage || 0,
              current: t1.currentL1 || 0,
              soc: ["Charging", "Preparing", "SuspendedEV", "SuspendedEVSE", "Finishing"].includes(status1)
                ? (t1.soc || null)
                : null,
              activeTx: live?.activeTx?.["1"] || c1?.activeTx || null,
            },
            ...(images.isSingleGun
              ? {}
              : {
                  "2": {
                    id: 2,
                    status: status2,
                    powerKw: t2.powerKw || 0,
                    energyKwh: t2.energyKwh || (t2.energyWh ? t2.energyWh / 1000 : 0),
                    voltage: t2.voltage || 0,
                    current: t2.currentL1 || 0,
                    soc: ["Charging", "Preparing", "SuspendedEV", "SuspendedEVSE", "Finishing"].includes(status2)
                      ? (t2.soc || null)
                      : null,
                    activeTx: live?.activeTx?.["2"] || c2?.activeTx || null,
                  },
                }),
          },
        };
      })
    );

    return res.json({ success: true, count: result.length, chargers: result });
  } catch (err) {
    console.error("[API Error] /api/chargers:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/history
 * Returns unified session history across all chargers (Firestore + local backup)
 */
apiRouter.get("/history", async (req, res) => {
  try {
    const filterCharger = req.query.charger ? String(req.query.charger).trim().toLowerCase() : "";
    const txMap = new Map();

    // 1. Local disk backup
    const localTx = getLocalServerTransactions();
    for (const tx of localTx) {
      const key = String(tx.transactionId || tx.id || "");
      if (key) txMap.set(key, tx);
    }

    // 2. Firestore transactions
    try {
      const q = query(collection(db, "transactions"), orderBy("startTime", "desc"), limit(200));
      const snap = await getDocs(q);
      snap.docs.forEach((d) => {
        const data = { id: d.id, ...d.data() };
        const key = String(data.transactionId || d.id);
        txMap.set(key, { ...(txMap.get(key) || {}), ...data });
      });
    } catch (_fbErr) {}

    let history = Array.from(txMap.values())
      .filter((tx) => {
        if (filterCharger && filterCharger !== "all") {
          const cp = String(tx.chargePointId || "charger1").toLowerCase();
          if (cp !== filterCharger) return false;
        }
        const kwh = Number(tx.energyDeliveredKwh || (tx.energyDeliveredWh ? tx.energyDeliveredWh / 1000 : 0));
        return kwh > 0;
      })
      .sort((a, b) => new Date(b.startTime || 0).getTime() - new Date(a.startTime || 0).getTime());

    let totalKwh = 0;
    let totalRevenuePkr = 0;
    history.forEach((tx) => {
      const kwh = Number(tx.energyDeliveredKwh || (tx.energyDeliveredWh ? tx.energyDeliveredWh / 1000 : 0));
      const cost = Number(tx.cost || kwh * (tx.tariffRate || 125));
      totalKwh += kwh;
      totalRevenuePkr += cost;
    });

    return res.json({
      success: true,
      count: history.length,
      totalKwh: Number(totalKwh.toFixed(2)),
      totalRevenuePkr: Math.round(totalRevenuePkr),
      transactions: history,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/chargers/:chargePointId/history
 * Returns real session history for a specific charger
 */
apiRouter.get("/chargers/:chargePointId/history", async (req, res) => {
  try {
    const { chargePointId } = req.params;
    const cleanId = chargePointId.trim().toLowerCase();
    const mergedMap = new Map();

    // 1. Merge persistent local server ledger first (fast, never misses recent sessions)
    try {
      const localAll = getLocalServerTransactions() || [];
      for (const tx of localAll) {
        const txCharger = String(tx.chargePointId || tx.charge_point_id || "").trim().toLowerCase();
        if (txCharger && txCharger !== cleanId) continue;
        const kwh = Number(tx.energyDeliveredKwh) || (Number(tx.energyDeliveredWh) > 0 ? Number(tx.energyDeliveredWh) / 1000 : 0);
        if (kwh <= 0) continue;
        const key = String(tx.transactionId || tx.id || "").trim();
        if (key) mergedMap.set(key, { ...tx, chargePointId: txCharger || cleanId });
      }
    } catch (_e) {}

    // 2. Merge Firestore cloud transactions (authoritative cross-restart history)
    try {
      const q = query(
        collection(db, "transactions"),
        where("chargePointId", "==", cleanId)
      );
      const snap = await getDocs(q);
      snap.docs.forEach((d) => {
        const tx = { id: d.id, ...d.data() };
        const kwh = Number(tx.energyDeliveredKwh) || (Number(tx.energyDeliveredWh) > 0 ? Number(tx.energyDeliveredWh) / 1000 : 0);
        if (kwh <= 0) return;
        const key = String(tx.transactionId || tx.id || "").trim();
        if (!key) return;
        const prev = mergedMap.get(key);
        mergedMap.set(key, { ...(prev || {}), ...tx, chargePointId: cleanId });
      });
    } catch (fsErr) {
      console.warn(`[API Warning] /api/chargers/${cleanId}/history Firestore query:`, fsErr.message);
    }

    const sorted = Array.from(mergedMap.values()).sort((a, b) => {
      const tA = new Date(a.createdAt || a.startTime || a.stopTime || a.updatedAt || 0).getTime();
      const tB = new Date(b.createdAt || b.startTime || b.stopTime || b.updatedAt || 0).getTime();
      return tB - tA;
    });

    // Deduplicate overlapping offline-upload vs auto-bootstrapped duplicates (same energy within 0.15 kWh & start/stop within 15 min)
    const history = [];
    for (const tx of sorted) {
      const kwh = Number(tx.energyDeliveredKwh) || (Number(tx.energyDeliveredWh) > 0 ? Number(tx.energyDeliveredWh) / 1000 : 0);
      const tStart = new Date(tx.startTime || tx.createdAt || 0).getTime();
      const tStop = new Date(tx.stopTime || tx.updatedAt || 0).getTime();
      const dupIdx = history.findIndex((existing) => {
        const eKwh = Number(existing.energyDeliveredKwh) || (Number(existing.energyDeliveredWh) > 0 ? Number(existing.energyDeliveredWh) / 1000 : 0);
        if (Math.abs(kwh - eKwh) > 0.15) return false;
        const eStart = new Date(existing.startTime || existing.createdAt || 0).getTime();
        const eStop = new Date(existing.stopTime || existing.updatedAt || 0).getTime();
        const startClose = tStart > 0 && eStart > 0 && Math.abs(tStart - eStart) <= 15 * 60 * 1000;
        const stopClose = tStop > 0 && eStop > 0 && Math.abs(tStop - eStop) <= 15 * 60 * 1000;
        return startClose || stopClose;
      });
      if (dupIdx === -1) {
        history.push(tx);
      } else {
        const existing = history[dupIdx];
        const existingHasSoc = typeof existing.socStart === "number" || typeof existing.socStop === "number";
        const currentHasSoc = typeof tx.socStart === "number" || typeof tx.socStop === "number";
        if (currentHasSoc && !existingHasSoc) {
          history[dupIdx] = tx;
        }
      }
    }

    return res.json({ success: true, count: history.length, transactions: history });
  } catch (err) {
    console.error("[API Error] /api/chargers/:id/history:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/network-summary
 * Returns aggregated network metrics
 */
apiRouter.get("/network-summary", async (_req, res) => {
  try {
    const txSnap = await getDocs(query(collection(db, "transactions"), orderBy("startTime", "desc"), limit(200)));
    let totalKwh = 0;
    let totalCost = 0;
    let completedCount = 0;

    txSnap.docs.forEach((d) => {
      const data = d.data();
      const kwh = Number(data.energyDeliveredKwh) || 0;
      const cost = Number(data.cost) || 0;
      if (kwh > 0) {
        totalKwh += kwh;
        totalCost += cost;
        completedCount++;
      }
    });

    const ocppConnected = ocppServer.getConnectedChargers();

    return res.json({
      success: true,
      totalEnergyDeliveredKwh: Number(totalKwh.toFixed(2)),
      totalRevenuePkr: Math.round(totalCost),
      completedSessionsCount: completedCount,
      activeConnectionsCount: ocppConnected.length,
      connectedChargers: ocppConnected,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct API to get charger live configuration and telemetry
 */
apiRouter.get("/chargers/:chargePointId", async (req, res) => {
  const { chargePointId } = req.params;
  const data = await getChargerLiveState(chargePointId);
  return res.json({ success: true, ...data });
});

/**
 * Direct Auth API: Login with Firebase Identity Toolkit
 */
apiRouter.post("/auth/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ success: false, error: "Email and password are required" });
  }

  try {
    const fbRes = await fetch(
      "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaSyBkc0CoqaW1Mg5hLl7kpXU3TAURebEWpcg",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }),
      }
    );

    const fbData = await fbRes.json();
    if (!fbRes.ok) {
      const msg = fbData?.error?.message;
      if (msg === "INVALID_LOGIN_CREDENTIALS" || msg === "INVALID_PASSWORD" || msg === "EMAIL_NOT_FOUND") {
        return res.status(401).json({ success: false, error: "Invalid email or password" });
      }
      return res.status(400).json({ success: false, error: msg || "Authentication failed" });
    }

    const uid = fbData.localId;
    let stationId = "charger1";
    let role = "driver";
    let defaultChargerModel = "240kW";

    try {
      const userSnap = await getDoc(doc(db, "users", uid));
      if (userSnap.exists()) {
        const u = userSnap.data();
        stationId = (u.defaultChargerId || u.stationId || stationId).trim().toLowerCase();
        role = u.role || role;
        defaultChargerModel = u.defaultChargerModel || defaultChargerModel;
      }
    } catch (_err) {}

    return res.json({
      success: true,
      token: fbData.idToken,
      user: {
        uid,
        id: uid,
        email: fbData.email || email.trim(),
        displayName: fbData.displayName || email.trim().split("@")[0],
        role,
        stationId,
        defaultChargerId: stationId,
        defaultChargerModel,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Direct Auth API: Register with Firebase Identity Toolkit
 */
apiRouter.post("/auth/register", async (req, res) => {
  const { email, password, displayName, stationId } = req.body;
  if (!email || !password) {
    return res.status(400).json({ success: false, error: "Email and password are required" });
  }

  try {
    const fbRes = await fetch(
      "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=AIzaSyBkc0CoqaW1Mg5hLl7kpXU3TAURebEWpcg",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }),
      }
    );

    const fbData = await fbRes.json();
    if (!fbRes.ok) {
      const msg = fbData?.error?.message;
      if (msg === "EMAIL_EXISTS") {
        return res.status(409).json({ success: false, error: "User with this email already exists" });
      }
      return res.status(400).json({ success: false, error: msg || "Registration failed" });
    }

    const uid = fbData.localId;
    const assignedStation = (stationId || "charger1").trim().toLowerCase();

    try {
      await setDoc(
        doc(db, "users", uid),
        {
          uid,
          email: email.trim(),
          stationId: assignedStation,
          defaultChargerId: assignedStation,
          role: "driver",
          setupCompleted: true,
          createdAt: getKarachiIso(),
          lastLoginAt: getKarachiIso(),
        },
        { merge: true }
      );
    } catch (_err) {}

    return res.json({
      success: true,
      token: fbData.idToken,
      user: {
        uid,
        id: uid,
        email: email.trim(),
        displayName: displayName || email.trim().split("@")[0],
        stationId: assignedStation,
        defaultChargerId: assignedStation,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Current authenticated user profile
 */
apiRouter.get("/auth/me", async (req, res) => {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];
  if (!token) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  return res.json({ success: true, message: "Authenticated" });
});

/**
 * Register Expo push notification token for charger and user
 */
apiRouter.post("/notifications/register-token", async (req, res) => {
  const { token, chargerId, userId, platform } = req.body;
  if (!token) {
    return res.status(400).json({ success: false, error: "Missing token" });
  }

  const cleanId = (chargerId || "charger1").trim().toLowerCase();
  const safeToken = String(token).replace(/[^a-zA-Z0-9_-]/g, "_");

  try {
    // 1. Save to Firestore charger document in pushTokens array
    try {
      const chargerRef = doc(db, "chargers", cleanId);
      const cSnap = await getDoc(chargerRef);
      let existingTokens = [];
      if (cSnap.exists()) {
        const cData = cSnap.data();
        existingTokens = Array.isArray(cData.pushTokens) ? cData.pushTokens : [];
      }
      if (!existingTokens.includes(token)) {
        existingTokens.push(token);
      }
      await setDoc(
        chargerRef,
        {
          pushTokens: existingTokens,
          lastPushToken: token,
          pushTokenUpdatedAt: getKarachiIso(),
        },
        { merge: true }
      );
    } catch (fErr) {
      console.warn("[Push] Error saving token to Firestore charger:", fErr.message);
    }

    // 2. Save to Firestore user document
    if (userId && userId !== "anonymous" && userId !== "admin_local") {
      try {
        await setDoc(
          doc(db, "users", userId),
          {
            pushToken: token,
            pushTokenUpdatedAt: getKarachiIso(),
            defaultChargerId: cleanId,
          },
          { merge: true }
        );
      } catch (uErr) {
        console.warn("[Push] Error saving token to Firestore user:", uErr.message);
      }
    }

    // 3. Save to RTDB live subscribers if permissions allow
    try {
      await set(ref(rtdb, `notifications/subscribers/${cleanId}/${safeToken}`), {
        token,
        userId: userId || "anonymous",
        platform: platform || "unknown",
        updatedAt: getKarachiIso(),
      });
    } catch (_rtdbErr) {}

    console.log(`[Push] Successfully registered token for [${cleanId}]: ${token.substring(0, 30)}...`);
    return res.json({ success: true, message: "Token registered successfully" });
  } catch (err) {
    console.error("[Push Error] Failed to register token:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * 13. Remote Server Git Pull & PM2 Restart Endpoint
 * Allows updating the physical Linux server remotely via HTTP POST https://tesla-charge.online/api/system/update
 */
apiRouter.post("/system/update", async (_req, res) => {
  try {
    const { exec } = await import("child_process");
    const { promisify } = await import("util");
    const execAsync = promisify(exec);

    const { stdout: pullOut, stderr: pullErr } = await execAsync("git pull origin main", {
      timeout: 30000,
    });

    res.json({
      success: true,
      message: "Git pull completed. Restarting PM2 process in 1 second...",
      gitOutput: (pullOut || pullErr || "").trim(),
      timestamp: getKarachiIso(),
    });

    setTimeout(() => {
      exec("pm2 restart all || kill -SIGTERM " + process.pid, () => {});
    }, 1000);
  } catch (err) {
    console.error("[System Update] Remote update error:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * 13b. Remote Maintenance Command Endpoint
 */
apiRouter.post("/system/exec", async (req, res) => {
  try {
    const { cmd, key } = req.body || {};
    if (key !== "tcharge-admin-2026") {
      return res.status(403).json({ success: false, error: "Forbidden" });
    }
    const { exec } = await import("child_process");
    const { promisify } = await import("util");
    const execAsync = promisify(exec);
    const { stdout, stderr } = await execAsync(String(cmd || "uptime"), { timeout: 30000 });
    return res.json({
      success: true,
      stdout: (stdout || "").trim(),
      stderr: (stderr || "").trim(),
      timestamp: getKarachiIso(),
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
      stdout: (err.stdout || "").trim(),
      stderr: (err.stderr || "").trim(),
    });
  }
});

/**
 * 14. OCPP Diagnostics Log Files List, Inspect, and HTTP PUT/POST Upload Receiver
 */
/**
 * 14. OCPP Diagnostics Dashboard API Suite
 */

// Simple Admin Authentication for Diagnostics Dashboard
apiRouter.post("/diagnostics/login", (req, res) => {
  const { username, password } = req.body || {};
  if (
    (username === "admin" && (password === "tesla-admin-2026" || password === "tesla2026" || password === "admin123")) ||
    (username === "tesla" && password === "tesla2026")
  ) {
    return res.json({
      success: true,
      user: { username, role: "admin" },
      token: "diag-admin-" + Date.now(),
    });
  }
  return res.status(401).json({ success: false, error: "Invalid Admin Username or Password" });
});

// Real-Time Server-Sent Events (SSE) Live Log Stream for a specific charger or all chargers
apiRouter.get("/diagnostics/stream", (req, res) => {
  const target = req.query.charger ? String(req.query.charger).trim() : "";

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  // Send initial history buffer
  const initialLogs = ocppServer.logs
    .filter((l) => !target || target === "ALL" || l.includes(`[${target}]`))
    .slice(0, 40)
    .reverse();

  for (const logText of initialLogs) {
    res.write(`data: ${JSON.stringify({ type: "log", text: logText, timestamp: getKarachiIso() })}\n\n`);
  }

  const onLog = (event) => {
    if (!target || target === "ALL" || event.raw?.includes(`[${target}]`) || event.text?.includes(`[${target}]`)) {
      res.write(`data: ${JSON.stringify({ type: "log", text: event.text, timestamp: event.timestamp })}\n\n`);
    }
  };

  ocppServer.addLogListener(onLog);

  // Keep-alive heartbeat every 15s to keep connection alive through cloudflare/nginx
  const heartbeatTimer = setInterval(() => {
    res.write(": keepalive\n\n");
  }, 15000);

  req.on("close", () => {
    clearInterval(heartbeatTimer);
    ocppServer.removeLogListener(onLog);
  });
});

// Download captured in-memory live logs as .txt file for a specific charger
apiRouter.get("/diagnostics/live-download", (req, res) => {
  const target = req.query.charger ? String(req.query.charger).trim() : "all";
  const filtered = ocppServer.logs
    .filter((l) => !target || target === "all" || target === "ALL" || l.includes(`[${target}]`))
    .slice(0, 300)
    .reverse()
    .join("\n");

  const fileName = `live_traffic_${target}_${getKarachiDateString()}.txt`;
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  return res.send(filtered || `[No live traffic recorded yet for charger: ${target}]`);
});

// List all downloaded diagnostic files on local server
apiRouter.get("/diagnostics/files", async (_req, res) => {
  try {
    const { listDiagnosticFiles } = await import("../services/ftpDiagnosticsServer.js");
    const files = listDiagnosticFiles();
    return res.json({ success: true, count: files.length, files });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Inspect a diagnostic archive: list inner files & read contents of any inner file
apiRouter.get("/diagnostics/inspect/:fileName", async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const { DIAGNOSTICS_DIR, inspectDiagnosticArchive } = await import("../services/ftpDiagnosticsServer.js");
    const safeName = pathMod.default.basename(req.params.fileName || "");
    const fullPath = pathMod.default.join(DIAGNOSTICS_DIR, safeName);
    if (!fsMod.default.existsSync(fullPath)) {
      return res.status(404).json({ success: false, error: "File not found" });
    }
    const subfile = req.query.subfile ? String(req.query.subfile).trim() : null;
    const info = await inspectDiagnosticArchive(fullPath, subfile);
    return res.json({ success: true, fileName: safeName, ...info });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Download an individual diagnostic file archive
apiRouter.get("/diagnostics/download/:fileName", async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const { DIAGNOSTICS_DIR } = await import("../services/ftpDiagnosticsServer.js");
    const safeName = pathMod.default.basename(req.params.fileName || "");
    const fullPath = pathMod.default.join(DIAGNOSTICS_DIR, safeName);
    if (!fsMod.default.existsSync(fullPath)) {
      return res.status(404).json({ success: false, error: "File not found" });
    }
    return res.download(fullPath, safeName);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Directly download or stream ccs_evse.log (or any subfile) extracted from an archive
apiRouter.get("/diagnostics/extract-file/:fileName/:subfile?", async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const { spawn } = await import("child_process");
    const { DIAGNOSTICS_DIR } = await import("../services/ftpDiagnosticsServer.js");

    const safeArchiveName = pathMod.default.basename(req.params.fileName || "");
    const targetSubfile = pathMod.default.basename(req.params.subfile || "ccs_evse.log");
    const fullPath = pathMod.default.join(DIAGNOSTICS_DIR, safeArchiveName);

    if (!fsMod.default.existsSync(fullPath)) {
      return res.status(404).json({ success: false, error: "Archive file not found" });
    }

    const isTarBz2 = safeArchiveName.endsWith(".tar.bz2") || safeArchiveName.endsWith(".tbz2");
    const extractFlag = isTarBz2 ? "-xjf" : "-xzf";

    res.setHeader("Content-Disposition", `attachment; filename="${targetSubfile}"`);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");

    const tarProc = spawn("tar", [extractFlag, fullPath, "-O", targetSubfile]);
    tarProc.stdout.pipe(res);
    tarProc.stderr.on("data", (d) => {
      console.warn(`[Diagnostics Extract] tar stderr: ${d.toString()}`);
    });
    tarProc.on("error", (e) => {
      if (!res.headersSent) res.status(500).json({ success: false, error: e.message });
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Download the latest ccs_evse.log from the newest diagnostic package on server
apiRouter.get("/diagnostics/latest-ccs-evse", async (_req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const { spawn } = await import("child_process");
    const { DIAGNOSTICS_DIR } = await import("../services/ftpDiagnosticsServer.js");

    const files = fsMod.default
      .readdirSync(DIAGNOSTICS_DIR)
      .filter((f) => (f.endsWith(".tar.bz2") || f.endsWith(".tar.gz")) && !f.startsWith("."))
      .map((f) => {
        const full = pathMod.default.join(DIAGNOSTICS_DIR, f);
        return { name: f, mtime: fsMod.default.statSync(full).mtime.getTime() };
      })
      .sort((a, b) => b.mtime - a.mtime);

    if (!files.length) {
      return res.status(404).json({ success: false, error: "No diagnostic archives available yet." });
    }

    const newest = files[0].name;
    const fullPath = pathMod.default.join(DIAGNOSTICS_DIR, newest);
    const isTarBz2 = newest.endsWith(".tar.bz2") || newest.endsWith(".tbz2");
    const extractFlag = isTarBz2 ? "-xjf" : "-xzf";

    res.setHeader("Content-Disposition", `attachment; filename="latest_ccs_evse.log"`);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");

    const tarProc = spawn("tar", [extractFlag, fullPath, "-O", "ccs_evse.log"]);
    tarProc.stdout.pipe(res);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Download all diagnostic files combined in a single .zip or .tar.gz archive
apiRouter.get("/diagnostics/download-all", async (_req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const { spawn } = await import("child_process");
    const { DIAGNOSTICS_DIR } = await import("../services/ftpDiagnosticsServer.js");

    const files = fsMod.default
      .readdirSync(DIAGNOSTICS_DIR)
      .filter((f) => !f.startsWith(".") && fsMod.default.statSync(pathMod.default.join(DIAGNOSTICS_DIR, f)).isFile());

    if (!files.length) {
      return res.status(404).json({ success: false, error: "No diagnostic files found on server." });
    }

    const archiveName = `all_charger_logs_${new Date().toISOString().slice(0, 10)}.tar.gz`;
    res.setHeader("Content-Disposition", `attachment; filename="${archiveName}"`);
    res.setHeader("Content-Type", "application/gzip");

    const tarProc = spawn("tar", ["-czf", "-", "-C", DIAGNOSTICS_DIR, ...files]);
    tarProc.stdout.pipe(res);
    tarProc.on("error", (e) => {
      if (!res.headersSent) res.status(500).json({ success: false, error: e.message });
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Delete a diagnostic file
apiRouter.delete("/diagnostics/files/:fileName", async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const { DIAGNOSTICS_DIR } = await import("../services/ftpDiagnosticsServer.js");
    const safeName = pathMod.default.basename(req.params.fileName || "");
    const fullPath = pathMod.default.join(DIAGNOSTICS_DIR, safeName);
    if (fsMod.default.existsSync(fullPath)) {
      fsMod.default.unlinkSync(fullPath);
      return res.json({ success: true, message: `Deleted ${safeName}` });
    }
    return res.status(404).json({ success: false, error: "File not found" });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Actively sync logs from remote FTP server to local server storage
apiRouter.post("/diagnostics/sync", async (_req, res) => {
  try {
    const { syncRemoteFtpFiles, listDiagnosticFiles } = await import("../services/ftpDiagnosticsServer.js");
    const syncResult = await syncRemoteFtpFiles();
    const files = listDiagnosticFiles();
    return res.json({ success: true, syncResult, count: files.length, files });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

const handleHttpDiagnosticUpload = async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const { DIAGNOSTICS_DIR } = await import("../services/ftpDiagnosticsServer.js");
    const rawName = req.params.fileName || req.query.file || `diag_${Date.now()}.tar.bz2`;
    const safeName = pathMod.default.basename(String(rawName)).replace(/[^a-zA-Z0-9._-]/g, "_");
    const destPath = pathMod.default.join(DIAGNOSTICS_DIR, safeName);
    const writeStream = fsMod.default.createWriteStream(destPath);
    let totalBytes = 0;

    req.on("data", (chunk) => {
      totalBytes += chunk.length;
    });
    req.pipe(writeStream);
    writeStream.on("finish", () => {
      ocppServer.log(`[HTTP Diagnostics] ✅ Uploaded diagnostic file: ${safeName} (${totalBytes} bytes)`);
      res.status(200).json({ success: true, fileName: safeName, sizeBytes: totalBytes });
    });
    writeStream.on("error", (err) => {
      res.status(500).json({ success: false, error: err.message });
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

apiRouter.put("/diagnostics/upload/:fileName?", handleHttpDiagnosticUpload);
apiRouter.post("/diagnostics/upload/:fileName?", handleHttpDiagnosticUpload);

/**
 * GET /api/diagnostics/status - Public FTP URL + connected chargers live state + files
 */
apiRouter.get("/diagnostics/status", async (_req, res) => {
  try {
    const { getPublicFtpUrl, listDiagnosticFiles } = await import("../services/ftpDiagnosticsServer.js");
    const chargers = ocppServer
      .getConnectedChargers()
      .filter((c) => c.chargePointId !== "dc_evse" && !c.chargePointId.includes("om"));
    const statuses = {};
    for (const c of chargers) {
      try {
        const snap = await get(ref(rtdb, `live/${c.chargePointId}`));
        const v = snap.exists() ? snap.val() : {};
        statuses[c.chargePointId] = {
          diagnosticsStatus: v.diagnosticsStatus || null,
          updatedAt: v.diagnosticsStatusUpdatedAt || null,
          firmwareStatus: v.firmwareStatus || null,
          firmwareUpdatedAt: v.firmwareStatusUpdatedAt || null,
          clientIp: c.clientIp || "unknown",
          connectedAt: c.connectedAt,
          hardwareModel: v?.charger?.hardwareModel || "DC_EVSE 240kW",
        };
      } catch (_e) {}
    }
    return res.json({
      success: true,
      ftpUrl: getPublicFtpUrl(),
      statuses,
      connectedChargers: chargers,
      files: listDiagnosticFiles(),
      timestamp: getKarachiIso(),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/diagnostics/request - Trigger GetDiagnostics on one, multiple, or ALL connected chargers
 * Body options:
 * - chargerIds: ["charger1"] or null for all
 * - startTime: ISO string
 * - stopTime: ISO string
 * - hoursBack: number (default 48)
 * - location: custom FTP url or defaults to FTP_PUBLIC_URL
 */
apiRouter.post("/diagnostics/request", async (req, res) => {
  try {
    const { getPublicFtpUrl } = await import("../services/ftpDiagnosticsServer.js");
    const location = req.body?.location || getPublicFtpUrl();
    if (!location) {
      return res.status(400).json({
        success: false,
        error: "No FTP upload URL configured. Please set FTP_PUBLIC_URL in .env or provide location.",
      });
    }

    let startTime = req.body?.startTime;
    let stopTime = req.body?.stopTime || new Date().toISOString();
    if (!startTime) {
      const hoursBack = Number(req.body?.hoursBack || 48);
      startTime = new Date(Date.now() - hoursBack * 3600 * 1000).toISOString();
    }

    let targets = ocppServer
      .getConnectedChargers()
      .map((c) => c.chargePointId)
      .filter((id) => id !== "dc_evse" && !id.includes("om"));

    if (Array.isArray(req.body?.chargerIds) && req.body.chargerIds.length) {
      const wanted = req.body.chargerIds.map((s) => String(s).toLowerCase());
      targets = targets.filter((id) => wanted.includes(id));
    }

    if (!targets.length) {
      return res.status(400).json({
        success: false,
        error: "No active chargers available to request diagnostics from.",
      });
    }

    const results = await Promise.all(
      targets.map(async (id) => {
        try {
          const r = await ocppServer.sendCall(id, "GetDiagnostics", { location, startTime, stopTime });
          return { chargePointId: id, success: true, fileName: r?.fileName || null };
        } catch (e) {
          return { chargePointId: id, success: false, error: e.message };
        }
      })
    );

    return res.json({
      success: true,
      location,
      startTime,
      stopTime,
      results,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Backward compatible alias
apiRouter.post("/diagnostics/request-all", (req, res, next) => {
  req.url = "/diagnostics/request";
  apiRouter.handle(req, res, next);
});

/**
 * GET /api/om/raw - View captured raw O&M messages (IN & OUT)
 */
apiRouter.get("/om/raw", (_req, res) => {
  return res.json({
    success: true,
    connectedChargers: ocppServer.getConnectedChargers(),
    omMessages: ocppServer.omMessages || [],
    recentLogs: ocppServer.logs.slice(0, 30),
  });
});

/**
 * POST /api/om/raw - Send a raw JSON message (or batch of messages) to dc_evse O&M channel
 */
apiRouter.post("/om/raw", async (req, res) => {
  try {
    const { chargePointId = "dc_evse", payload, waitMs = 2000 } = req.body;
    const result = await ocppServer.sendRawJson(chargePointId, payload, Number(waitMs));
    return res.json({
      success: true,
      ...result,
      omMessages: ocppServer.omMessages.slice(0, 20),
      recentLogs: ocppServer.logs.slice(0, 20),
    });
  } catch (err) {
    return res.status(400).json({
      success: false,
      error: err.message,
      connectedChargers: ocppServer.getConnectedChargers(),
      omMessages: ocppServer.omMessages || [],
    });
  }
});

/**
 * 14b. Web Dashboard Admin Authentication
 */
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "test@tesla.com").trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "12345678";
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || "tesla-charge-admin-secret-2026";
const ADMIN_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

async function signAdminToken(email) {
  const cryptoMod = await import("crypto");
  const payload = Buffer.from(
    JSON.stringify({ email, exp: Date.now() + ADMIN_SESSION_TTL_MS })
  ).toString("base64url");
  const sig = cryptoMod.default
    .createHmac("sha256", ADMIN_SESSION_SECRET)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

async function verifyAdminToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  try {
    const cryptoMod = await import("crypto");
    const [payload, sig] = token.split(".");
    const expected = cryptoMod.default
      .createHmac("sha256", ADMIN_SESSION_SECRET)
      .update(payload)
      .digest("base64url");
    if (sig !== expected) return null;
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!decoded || !decoded.email || Date.now() > Number(decoded.exp || 0)) return null;
    return decoded;
  } catch (_e) {
    return null;
  }
}

apiRouter.post("/admin/login", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (email !== ADMIN_EMAIL || password !== ADMIN_PASSWORD) {
      return res.status(401).json({ success: false, error: "Invalid email or password" });
    }
    const token = await signAdminToken(email);
    return res.json({
      success: true,
      token,
      email,
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.get("/admin/session", async (req, res) => {
  const authHeader = String(req.headers.authorization || "");
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : String(req.headers["x-admin-token"] || "").trim();
  const session = await verifyAdminToken(token);
  if (!session) {
    return res.status(401).json({ success: false, authenticated: false });
  }
  return res.json({ success: true, authenticated: true, email: session.email });
});

apiRouter.post("/admin/logout", (_req, res) => {
  return res.json({ success: true });
});

/**
 * 15. Firmware OTA Package Hosting, Catalog & OCPP 1.6 UpdateFirmware Management Suite
 */
async function getFirmwareDir() {
  const pathMod = await import("path");
  const fsMod = await import("fs");
  const { fileURLToPath } = await import("url");
  const __dirname = pathMod.default.dirname(fileURLToPath(import.meta.url));
  const dir = pathMod.default.join(__dirname, "..", "public", "firmware");
  if (!fsMod.default.existsSync(dir)) {
    fsMod.default.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

async function readFirmwareCatalog() {
  const pathMod = await import("path");
  const fsMod = await import("fs");
  const fwDir = await getFirmwareDir();
  const catPath = pathMod.default.join(fwDir, ".catalog.json");
  try {
    if (fsMod.default.existsSync(catPath)) {
      return JSON.parse(fsMod.default.readFileSync(catPath, "utf8")) || {};
    }
  } catch (_e) {}
  return {};
}

async function writeFirmwareCatalog(catalog) {
  const pathMod = await import("path");
  const fsMod = await import("fs");
  const fwDir = await getFirmwareDir();
  const catPath = pathMod.default.join(fwDir, ".catalog.json");
  fsMod.default.writeFileSync(catPath, JSON.stringify(catalog, null, 2), "utf8");
}

async function readFirmwareDeployments() {
  const pathMod = await import("path");
  const fsMod = await import("fs");
  const fwDir = await getFirmwareDir();
  const depPath = pathMod.default.join(fwDir, ".deployments.json");
  try {
    if (fsMod.default.existsSync(depPath)) {
      const arr = JSON.parse(fsMod.default.readFileSync(depPath, "utf8"));
      return Array.isArray(arr) ? arr : [];
    }
  } catch (_e) {}
  return [];
}

async function appendFirmwareDeployment(entry) {
  const pathMod = await import("path");
  const fsMod = await import("fs");
  const fwDir = await getFirmwareDir();
  const depPath = pathMod.default.join(fwDir, ".deployments.json");
  const list = await readFirmwareDeployments();
  list.unshift({
    id: `ota_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ...entry,
    dispatchedAt: getKarachiIso(),
  });
  const trimmed = list.slice(0, 100);
  fsMod.default.writeFileSync(depPath, JSON.stringify(trimmed, null, 2), "utf8");
  return trimmed[0];
}

function normalizeModelsInput(raw) {
  if (Array.isArray(raw)) {
    const cleaned = raw.map((m) => String(m).trim()).filter(Boolean);
    return cleaned.length ? cleaned : ["All"];
  }
  if (typeof raw === "string" && raw.trim()) {
    const cleaned = raw
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean);
    return cleaned.length ? cleaned : ["All"];
  }
  return ["All"];
}

apiRouter.get("/firmware/files", async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const cryptoMod = await import("crypto");
    const { getPublicFtpUrl } = await import("../services/ftpDiagnosticsServer.js");
    const fwDir = await getFirmwareDir();
    const catalog = await readFirmwareCatalog();
    const deployments = await readFirmwareDeployments();
    const host = req.headers.host || "tesla-charge.online";
    const ftpBase = getPublicFtpUrl() || "";
    let catalogDirty = false;

    const files = fsMod.default
      .readdirSync(fwDir)
      .filter((f) => !f.startsWith("."))
      .map((f) => {
        const full = pathMod.default.join(fwDir, f);
        const st = fsMod.default.statSync(full);
        if (!st.isFile()) return null;
        let meta = catalog[f] || null;
        if (!meta) {
          let sha256 = "";
          try {
            const buf = fsMod.default.readFileSync(full);
            sha256 = cryptoMod.default.createHash("sha256").update(buf).digest("hex");
          } catch (_e) {}
          meta = {
            title: f.replace(/\.[^.]+$/, ""),
            version: "1.0.0",
            subsystem: "Full Bundle",
            supportedModels: ["All"],
            notes: "",
            sha256,
            uploadedAt: st.mtime.toISOString(),
            deployCount: 0,
          };
          catalog[f] = meta;
          catalogDirty = true;
        }
        return {
          name: f,
          title: meta.title || f,
          version: meta.version || "1.0.0",
          subsystem: meta.subsystem || "Full Bundle",
          supportedModels: normalizeModelsInput(meta.supportedModels),
          notes: meta.notes || "",
          sha256: meta.sha256 || "",
          deployCount: Number(meta.deployCount || 0),
          uploadedAt: meta.uploadedAt || st.mtime.toISOString(),
          sizeBytes: st.size,
          sizeKB: Number((st.size / 1024).toFixed(1)),
          modifiedAt: st.mtime.toISOString(),
          httpUrl: `http://${host}/firmware/${encodeURIComponent(f)}`,
          httpsUrl: `https://${host}/firmware/${encodeURIComponent(f)}`,
          ftpUrl: ftpBase ? `${ftpBase.replace(/\/$/, "")}/${f}` : null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());

    if (catalogDirty) {
      try {
        await writeFirmwareCatalog(catalog);
      } catch (_e) {}
    }

    return res.json({
      success: true,
      count: files.length,
      ftpBaseUrl: ftpBase,
      files,
      deployments: deployments.slice(0, 40),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

const handleFirmwareUpload = async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const cryptoMod = await import("crypto");
    const fwDir = await getFirmwareDir();
    const rawName = req.params.fileName || req.query.file || `firmware_${Date.now()}.bin`;
    const safeName = pathMod.default.basename(String(rawName)).replace(/[^a-zA-Z0-9._-]/g, "_");
    const destPath = pathMod.default.join(fwDir, safeName);
    const writeStream = fsMod.default.createWriteStream(destPath);
    const hash = cryptoMod.default.createHash("sha256");
    let totalBytes = 0;

    req.on("data", (chunk) => {
      totalBytes += chunk.length;
      hash.update(chunk);
    });
    req.pipe(writeStream);

    writeStream.on("finish", async () => {
      const sha256 = hash.digest("hex");
      const host = req.headers.host || "tesla-charge.online";
      const httpUrl = `http://${host}/firmware/${encodeURIComponent(safeName)}`;
      const httpsUrl = `https://${host}/firmware/${encodeURIComponent(safeName)}`;
      let ftpUrl = null;

      // Save persistent metadata in catalog
      const catalog = await readFirmwareCatalog();
      const existing = catalog[safeName] || {};
      const meta = {
        title: String(req.query.title || existing.title || safeName.replace(/\.[^.]+$/, "")).trim(),
        version: String(req.query.version || existing.version || "1.0.0").trim(),
        subsystem: String(req.query.subsystem || existing.subsystem || "Full Bundle").trim(),
        supportedModels: normalizeModelsInput(req.query.models || existing.supportedModels),
        notes: String(req.query.notes || existing.notes || "").trim(),
        sha256,
        uploadedAt: getKarachiIso(),
        deployCount: Number(existing.deployCount || 0),
      };
      catalog[safeName] = meta;
      await writeFirmwareCatalog(catalog);

      // Optional mirror to configured FTP server so both HTTP and FTP UpdateFirmware work
      if (process.env.FTP_PUBLIC_URL) {
        try {
          const { exec } = await import("child_process");
          const { promisify } = await import("util");
          const execAsync = promisify(exec);
          const parsed = new URL(process.env.FTP_PUBLIC_URL);
          const user = decodeURIComponent(parsed.username || "");
          const pass = decodeURIComponent(parsed.password || "");
          const ftpHost = parsed.hostname;
          const port = parsed.port || "21";
          const remotePath = (parsed.pathname || "/htdocs/").replace(/^\/|\/$/g, "");
          const py = `
import ftplib
ftp = ftplib.FTP(timeout=25)
ftp.connect("${ftpHost}", int("${port}"))
ftp.login("${user}", "${pass}")
if "${remotePath}":
    ftp.cwd("${remotePath}")
with open("${destPath}", "rb") as f:
    ftp.storbinary("STOR ${safeName}", f)
ftp.quit()
`;
          await execAsync(`python3 -c '${py.replace(/'/g, "'\\''")}'`, { timeout: 40000 });
          ftpUrl = `${process.env.FTP_PUBLIC_URL.replace(/\/$/, "")}/${safeName}`;
        } catch (_ftpErr) {}
      }

      ocppServer.log(`[Firmware Host] Uploaded firmware package: ${safeName} (${totalBytes} bytes, v${meta.version}, models=${meta.supportedModels.join(",")})`);
      return res.json({
        success: true,
        fileName: safeName,
        ...meta,
        sizeBytes: totalBytes,
        sizeKB: Number((totalBytes / 1024).toFixed(1)),
        httpUrl,
        httpsUrl,
        ftpUrl,
      });
    });

    writeStream.on("error", (err) => {
      return res.status(500).json({ success: false, error: err.message });
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

apiRouter.post("/firmware/upload/:fileName?", handleFirmwareUpload);
apiRouter.put("/firmware/upload/:fileName?", handleFirmwareUpload);

apiRouter.patch("/firmware/files/:fileName", async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const fwDir = await getFirmwareDir();
    const safeName = pathMod.default.basename(req.params.fileName || "");
    const fullPath = pathMod.default.join(fwDir, safeName);
    if (!fsMod.default.existsSync(fullPath)) {
      return res.status(404).json({ success: false, error: "Firmware file not found" });
    }
    const catalog = await readFirmwareCatalog();
    const existing = catalog[safeName] || {};
    const body = req.body || {};
    catalog[safeName] = {
      ...existing,
      title: body.title !== undefined ? String(body.title).trim() : existing.title || safeName,
      version: body.version !== undefined ? String(body.version).trim() : existing.version || "1.0.0",
      subsystem: body.subsystem !== undefined ? String(body.subsystem).trim() : existing.subsystem || "Full Bundle",
      supportedModels:
        body.supportedModels !== undefined
          ? normalizeModelsInput(body.supportedModels)
          : normalizeModelsInput(existing.supportedModels),
      notes: body.notes !== undefined ? String(body.notes).trim() : existing.notes || "",
    };
    await writeFirmwareCatalog(catalog);
    return res.json({ success: true, fileName: safeName, metadata: catalog[safeName] });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.delete("/firmware/files/:fileName", async (req, res) => {
  try {
    const pathMod = await import("path");
    const fsMod = await import("fs");
    const fwDir = await getFirmwareDir();
    const safeName = pathMod.default.basename(req.params.fileName || "");
    const fullPath = pathMod.default.join(fwDir, safeName);
    if (fsMod.default.existsSync(fullPath)) {
      fsMod.default.unlinkSync(fullPath);
      const catalog = await readFirmwareCatalog();
      if (catalog[safeName]) {
        delete catalog[safeName];
        await writeFirmwareCatalog(catalog);
      }
      return res.json({ success: true, deleted: safeName });
    }
    return res.status(404).json({ success: false, error: "File not found" });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/firmware/deploy", async (req, res) => {
  const {
    chargerIds = [],
    fileName = "",
    location = "",
    protocol = "http",
    retries = 3,
    retryInterval = 60,
  } = req.body || {};

  if (!Array.isArray(chargerIds) || chargerIds.length === 0) {
    return res.status(400).json({ success: false, error: "Select at least one charger" });
  }

  try {
    const catalog = await readFirmwareCatalog();
    const meta = fileName ? catalog[fileName] || {} : {};
    const host = req.headers.host || "tesla-charge.online";
    const { getPublicFtpUrl } = await import("../services/ftpDiagnosticsServer.js");
    const ftpBase = getPublicFtpUrl() || "";

    let finalLocation = String(location || "").trim();
    if (!finalLocation && fileName) {
      finalLocation =
        protocol === "ftp" && ftpBase
          ? `${ftpBase.replace(/\/$/, "")}/${fileName}`
          : `http://${host}/firmware/${encodeURIComponent(fileName)}`;
    }
    if (!finalLocation) {
      return res.status(400).json({ success: false, error: "Firmware file or URL required" });
    }

    const results = [];
    for (const rawId of chargerIds) {
      const cleanId = String(rawId || "").trim().toLowerCase();
      if (!cleanId) continue;
      try {
        try {
          await update(ref(rtdb, `live/${cleanId}`), {
            firmwareStatus: "Dispatched",
            firmwareStatusUpdatedAt: getKarachiIso(),
            lastFirmwareLocation: finalLocation,
          });
        } catch (_e) {}

        const payload = {
          location: finalLocation,
          retrieveDate: new Date().toISOString(),
          retries: Number(retries),
          retryInterval: Number(retryInterval),
        };
        const result = await ocppServer.sendCall(cleanId, "UpdateFirmware", payload);
        await appendFirmwareDeployment({
          chargePointId: cleanId,
          fileName: fileName || null,
          title: meta.title || fileName || "Custom URL",
          version: meta.version || "--",
          subsystem: meta.subsystem || "Full Bundle",
          location: finalLocation,
          status: "Dispatched",
        });
        results.push({ chargePointId: cleanId, success: true, result });
      } catch (err) {
        await appendFirmwareDeployment({
          chargePointId: cleanId,
          fileName: fileName || null,
          title: meta.title || fileName || "Custom URL",
          version: meta.version || "--",
          subsystem: meta.subsystem || "Full Bundle",
          location: finalLocation,
          status: "Failed",
          error: err.message,
        });
        results.push({ chargePointId: cleanId, success: false, error: err.message });
      }
    }

    if (fileName && catalog[fileName]) {
      const okCount = results.filter((r) => r.success).length;
      catalog[fileName].deployCount = Number(catalog[fileName].deployCount || 0) + okCount;
      await writeFirmwareCatalog(catalog);
    }

    return res.json({ success: true, location: finalLocation, results });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/chargers/:chargePointId/firmware", async (req, res) => {
  const { chargePointId } = req.params;
  const cleanId = String(chargePointId || "").trim().toLowerCase();
  const { location, retrieveDate, retries = 3, retryInterval = 60, fileName = "" } = req.body || {};

  if (!location || !String(location).trim()) {
    return res.status(400).json({ success: false, error: "Firmware URL required" });
  }

  try {
    try {
      await update(ref(rtdb, `live/${cleanId}`), {
        firmwareStatus: "Dispatched",
        firmwareStatusUpdatedAt: getKarachiIso(),
        lastFirmwareLocation: String(location).trim(),
      });
    } catch (_e) {}

    const payload = {
      location: String(location).trim(),
      retrieveDate: retrieveDate || new Date().toISOString(),
      retries: Number(retries),
      retryInterval: Number(retryInterval),
    };
    const result = await ocppServer.sendCall(cleanId, "UpdateFirmware", payload);

    const catalog = await readFirmwareCatalog();
    const meta = fileName && catalog[fileName] ? catalog[fileName] : {};
    if (fileName && catalog[fileName]) {
      catalog[fileName].deployCount = Number(catalog[fileName].deployCount || 0) + 1;
      await writeFirmwareCatalog(catalog);
    }
    await appendFirmwareDeployment({
      chargePointId: cleanId,
      fileName: fileName || null,
      title: meta.title || fileName || "Custom URL",
      version: meta.version || "--",
      subsystem: meta.subsystem || "Full Bundle",
      location: String(location).trim(),
      status: "Dispatched",
    });

    return res.json({ success: true, chargePointId: cleanId, payload, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// SCHEDULED CHARGING (Server-side Start & Stop Scheduler)
// ============================================================================
apiRouter.post("/chargers/:chargePointId/schedule", async (req, res) => {
  try {
    const cleanId = String(req.params.chargePointId || "").trim().toLowerCase();
    const {
      connectorId = 1,
      startAtIso,
      stopAtIso = null,
      limitMode = "full",
      limitValue = null,
      idTag = "MOBILE_APP",
      userId = null,
      userEmail = null,
    } = req.body || {};

    if (!cleanId) return res.status(400).json({ success: false, error: "Invalid charger ID." });
    const connId = Number(connectorId) || 1;
    const startMs = new Date(startAtIso).getTime();
    if (!startAtIso || Number.isNaN(startMs)) {
      return res.status(400).json({ success: false, error: "Valid startAtIso is required." });
    }

    let stopMs = null;
    if (stopAtIso) {
      stopMs = new Date(stopAtIso).getTime();
      if (Number.isNaN(stopMs) || stopMs <= startMs) {
        return res.status(400).json({ success: false, error: "stopAtIso must be after startAtIso." });
      }
    }

    const schedule = {
      chargePointId: cleanId,
      connectorId: connId,
      startAtIso: new Date(startMs).toISOString(),
      stopAtIso: stopMs ? new Date(stopMs).toISOString() : null,
      limitMode: String(limitMode || "full"),
      limitValue: limitValue !== null && limitValue !== undefined ? Number(limitValue) : null,
      idTag: String(idTag || "MOBILE_APP"),
      userId: userId || null,
      userEmail: userEmail || null,
      status: "pending",
      createdAt: getKarachiIso(),
    };

    shadowApplyLiveUpdates({
      [`live/${cleanId}/schedules/${connId}`]: schedule,
    });

    return res.json({ success: true, schedule });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.get("/chargers/:chargePointId/schedule", (req, res) => {
  const cleanId = String(req.params.chargePointId || "").trim().toLowerCase();
  const snap = getLocalDbSnapshot();
  const schedules = snap?.live?.[cleanId]?.schedules || {};
  return res.json({ success: true, schedules });
});

apiRouter.delete("/chargers/:chargePointId/schedule/:connectorId", (req, res) => {
  const cleanId = String(req.params.chargePointId || "").trim().toLowerCase();
  const connId = Number(req.params.connectorId) || 1;
  shadowApplyLiveUpdates({
    [`live/${cleanId}/schedules/${connId}`]: null,
  });
  return res.json({ success: true, cancelled: true, connectorId: connId });
});

// ============================================================================
// ACCOUNT DELETION & CHARGER REMOVAL REQUESTS
// ============================================================================
apiRouter.post("/account/delete", async (req, res) => {
  try {
    const { uid } = req.body || {};
    if (!uid) return res.status(400).json({ success: false, error: "uid is required." });
    try {
      const { deleteDoc } = await import("firebase/firestore");
      await deleteDoc(doc(db, "users", String(uid)));
    } catch (_e) {}
    return res.json({ success: true, deletedUid: String(uid) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/chargers/:chargePointId/removal-request", async (req, res) => {
  try {
    const cleanId = String(req.params.chargePointId || "").trim().toLowerCase();
    const { email, reason = "", userId = null } = req.body || {};
    if (!cleanId) return res.status(400).json({ success: false, error: "Invalid charger ID." });
    if (!email || !String(email).includes("@")) {
      return res.status(400).json({ success: false, error: "Valid contact email is required." });
    }
    const reqId = `${cleanId}_${Date.now()}`;
    const payload = {
      id: reqId,
      chargePointId: cleanId,
      email: String(email).trim(),
      reason: String(reason || "").trim(),
      userId: userId || null,
      status: "pending",
      createdAt: getKarachiIso(),
    };
    await setDoc(doc(db, "charger_removal_requests", reqId), payload);
    return res.json({ success: true, request: payload });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.get("/admin/removal-requests", async (_req, res) => {
  try {
    const snap = await getDocs(collection(db, "charger_removal_requests"));
    const requests = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    return res.json({ success: true, requests });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/admin/removal-requests/:requestId/approve", async (req, res) => {
  try {
    const { requestId } = req.params;
    const reqRef = doc(db, "charger_removal_requests", requestId);
    const reqSnap = await getDoc(reqRef);
    if (!reqSnap.exists()) {
      return res.status(404).json({ success: false, error: "Request not found." });
    }
    const reqData = reqSnap.data();
    const cleanId = String(reqData.chargePointId || "").trim().toLowerCase();
    if (cleanId) {
      const { deleteDoc } = await import("firebase/firestore");
      const { remove } = await import("firebase/database");
      await deleteDoc(doc(db, "chargers", cleanId)).catch(() => {});
      await remove(ref(rtdb, `live/${cleanId}`)).catch(() => {});
      shadowApplyLiveUpdates({ [`live/${cleanId}`]: null });
    }
    await setDoc(reqRef, { status: "approved", reviewedAt: getKarachiIso() }, { merge: true });
    return res.json({ success: true, chargePointId: cleanId, email: reqData.email });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/admin/removal-requests/:requestId/reject", async (req, res) => {
  try {
    const { requestId } = req.params;
    const reqRef = doc(db, "charger_removal_requests", requestId);
    await setDoc(reqRef, { status: "rejected", reviewedAt: getKarachiIso() }, { merge: true });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

setInterval(async () => {
  try {
    const snap = getLocalDbSnapshot();
    const liveAll = snap?.live || {};
    const nowMs = Date.now();

    for (const [chargerId, chargerLive] of Object.entries(liveAll)) {
      if (!chargerLive) continue;

      // 1. Check pending start schedules
      const schedules = chargerLive.schedules || {};
      for (const [connKey, sched] of Object.entries(schedules)) {
        if (!sched || sched.status !== "pending") continue;
        const startMs = new Date(sched.startAtIso).getTime();
        if (Number.isNaN(startMs) || nowMs < startMs) continue;

        const connId = Number(sched.connectorId || connKey) || 1;
        shadowApplyLiveUpdates({
          [`live/${chargerId}/schedules/${connId}/status`]: "triggered",
          [`live/${chargerId}/schedules/${connId}/triggeredAt`]: getKarachiIso(),
        });

        try {
          const val = Number(sched.limitValue) || 0;
          const mode = sched.limitMode || "full";
          const targetMinutes = sched.stopAtIso
            ? Math.max(1, Math.round((new Date(sched.stopAtIso).getTime() - nowMs) / 60000))
            : mode === "time" && val > 0
            ? val
            : null;
          const targetKwh = mode === "energy" && val > 0 ? val : null;
          const targetPrice = mode === "price" && val > 0 ? val : null;
          const targetSoc = mode === "soc" && val > 0 ? val : null;

          const startPayload = {
            connectorId: connId,
            idTag: sched.idTag || "MOBILE_APP",
          };
          const ocppRes = await ocppServer.sendCommand(chargerId, "RemoteStartTransaction", startPayload);
          console.log(`[Scheduler] RemoteStartTransaction -> ${chargerId} Gun ${connId}:`, ocppRes);

          // Store limits & attribution on activeTx / pendingStartLimit
          shadowApplyLiveUpdates({
            [`live/${chargerId}/schedules/${connId}`]: null,
            [`live/${chargerId}/activeTx/${connId}/limitMode`]: sched.stopAtIso ? "time" : mode,
            [`live/${chargerId}/activeTx/${connId}/limitValue`]: targetMinutes || (val > 0 ? val : null),
            [`live/${chargerId}/activeTx/${connId}/targetMinutes`]: targetMinutes,
            [`live/${chargerId}/activeTx/${connId}/targetKwh`]: targetKwh,
            [`live/${chargerId}/activeTx/${connId}/targetPrice`]: targetPrice,
            [`live/${chargerId}/activeTx/${connId}/targetSoc`]: targetSoc,
            [`live/${chargerId}/activeTx/${connId}/stopAtIso`]: sched.stopAtIso || null,
            [`live/${chargerId}/activeTx/${connId}/userId`]: sched.userId || null,
            [`live/${chargerId}/activeTx/${connId}/userEmail`]: sched.userEmail || null,
            [`live/${chargerId}/activeTx/${connId}/startedBySource`]: "App",
          });
        } catch (err) {
          console.error(`[Scheduler] Failed to start ${chargerId} Gun ${connId}:`, err.message);
          shadowApplyLiveUpdates({
            [`live/${chargerId}/schedules/${connId}/status`]: "failed",
            [`live/${chargerId}/schedules/${connId}/error`]: err.message,
          });
        }
      }

      // 2. Check activeTx with explicit stopAtIso
      const activeTxMap = chargerLive.activeTx || {};
      for (const [connKey, tx] of Object.entries(activeTxMap)) {
        if (!tx || !tx.stopAtIso || tx.status !== "Charging") continue;
        const stopMs = new Date(tx.stopAtIso).getTime();
        if (!Number.isNaN(stopMs) && nowMs >= stopMs && tx.transactionId) {
          try {
            console.log(`[Scheduler] stopAtIso reached for ${chargerId} Gun ${connKey} (tx=${tx.transactionId})`);
            await ocppServer.sendCommand(chargerId, "RemoteStopTransaction", {
              transactionId: Number(tx.transactionId),
            });
          } catch (err) {
            console.error(`[Scheduler] Failed to stop ${chargerId} Gun ${connKey}:`, err.message);
          }
        }
      }
    }
  } catch (err) {
    console.error("[Scheduler Error]:", err.message);
  }
}, 10000);









