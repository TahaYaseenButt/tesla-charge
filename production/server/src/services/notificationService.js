/**
 * Expo Push Notification Service
 * Sends remote push notifications directly to user devices via Expo Push API
 */

const recentNotifCache = new Map();
const chargerBurstWindow = new Map();

export async function sendPushNotification(pushTokens, { title, body, data = {} }) {
  if (!pushTokens || pushTokens.length === 0) return;

  const validTokens = pushTokens.filter(
    (t) => typeof t === "string" && (t.startsWith("ExponentPushToken[") || t.startsWith("ExpoPushToken["))
  );

  if (validTokens.length === 0) return;

  const now = Date.now();
  const cpId = String(data?.chargePointId || "global").toLowerCase();
  const dedupeKey = `${cpId}::${title}::${data?.connectorId || ""}::${data?.transactionId || ""}`;

  // Deduplicate identical alerts within 20 seconds
  const lastSent = recentNotifCache.get(dedupeKey);
  if (lastSent && now - lastSent < 20000) {
    return;
  }

  // Burst protection: max 3 push notifications per charger in any 15-second window
  const burst = chargerBurstWindow.get(cpId) || { count: 0, windowStart: now };
  if (now - burst.windowStart > 15000) {
    burst.count = 0;
    burst.windowStart = now;
  }
  if (burst.count >= 3) {
    console.warn(`[Push RateLimit] Suppressed burst notification "${title}" for [${cpId}]`);
    return;
  }
  burst.count += 1;
  chargerBurstWindow.set(cpId, burst);
  recentNotifCache.set(dedupeKey, now);

  const messages = validTokens.map((to) => ({
    to,
    sound: "default",
    title,
    body,
    data,
    priority: "high",
    channelId: "charging-status",
    badge: 1,
    interruptionLevel: "time-sensitive",
    android: {
      channelId: "charging-status",
      priority: "max",
      sound: true,
      vibrate: [0, 250, 250, 250],
    },
  }));

  try {
    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Accept-encoding": "gzip, deflate",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(messages),
    });

    const result = await response.json();
    console.log(`[Push Notification] Sent "${title}" to ${validTokens.length} device(s):`, result?.data?.[0]?.status || "OK");
  } catch (err) {
    console.error("[Push Notification Error]:", err.message);
  }
}
