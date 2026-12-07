import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  Platform,
} from 'react-native';
import { useAuth } from '@/config/auth';
import { apiRequest, subscribeToLiveStatus } from '@/config/api';
import {
  fetchTransactionsWithCacheStrategy,
  getLocalTransactions,
  mergeLocalTransaction,
} from '@/services/storage';
import { HistorySkeleton } from '@/components/skeleton';
import { SwipeableTabScreen, PullScrollView } from '@/components/SwipeableTabScreen';
import {
  UI,
  GLASS_CARD,
  GLASS_PILL,
  GLASS_SEGMENT_BAR,
  GLASS_SEGMENT_ACTIVE,
  useHeaderTopPadding,
  useBottomDockInset,
} from '@/constants/theme';

type FilterMode = 'all' | 'today' | 'day' | 'range' | 'month';

const DAYS_OF_WEEK = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function getKarachiDateParts(date: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  dateStr: string;
} {
  // Deterministic UTC+5 (Asia/Karachi, no DST) — identical across all iOS & Android devices
  const karachiMs = date.getTime() + 5 * 60 * 60 * 1000;
  const k = new Date(karachiMs);
  const year = k.getUTCFullYear();
  const month = k.getUTCMonth();
  const day = k.getUTCDate();
  return {
    year,
    month,
    day,
    dateStr: `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

function formatDateKey(date: Date): string {
  return getKarachiDateParts(date).dateStr;
}

export default function HistoryScreen() {
  const headerTop = useHeaderTopPadding();
  const bottomDockInset = useBottomDockInset();
  const { chargerId, user } = useAuth();
  const CHARGER_ID = (chargerId || user?.stationId || user?.defaultChargerId || '')
    .trim()
    .toLowerCase();

  const [transactions, setTransactions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const [attributionExpandedTxId, setAttributionExpandedTxId] = useState<string | null>(null);

  const todayParts = useMemo(() => getKarachiDateParts(), []);
  const todayKey = todayParts.dateStr;

  const [filterMode, setFilterMode] = useState<FilterMode>('today');
  const [selectedDate, setSelectedDate] = useState<string>(todayKey);
  const [rangeStart, setRangeStart] = useState<string | null>(null);
  const [rangeEnd, setRangeEnd] = useState<string | null>(null);
  const [viewDate, setViewDate] = useState<Date>(() => new Date(todayParts.year, todayParts.month, 1));
  const [showCalendar, setShowCalendar] = useState<boolean>(false);

  const mergeLiveUpdates = useCallback(
    (statusRes: any) => {
      if (!statusRes) return;
      const cleanId = CHARGER_ID;
      const live = statusRes.live || {};
      const connectors = statusRes.connectors || live.connectors || [];

      const activeList: any[] = [];
      const activeTxMap = statusRes.activeTransactions || live.activeTransactions || {};
      if (Array.isArray(connectors)) {
        connectors.forEach((c: any, idx: number) => {
          const cid = Number(c?.connectorId ?? c?.id ?? idx);
          const mapTx = activeTxMap[String(cid)] || null;
          if ((c?.activeTx || mapTx) && ((c?.activeTx?.transactionId || c?.activeTx?.id) || (mapTx?.transactionId || mapTx?.id))) {
            activeList.push({
              ...(mapTx || {}),
              ...(c?.activeTx || {}),
              connectorId: cid || c?.activeTx?.connectorId || mapTx?.connectorId || 1,
            });
          }
        });
      } else if (connectors && typeof connectors === 'object') {
        Object.entries(connectors).forEach(([connKey, c]: [string, any]) => {
          const cid = Number(c?.connectorId ?? connKey);
          const mapTx = activeTxMap[String(cid)] || null;
          if ((c?.activeTx || mapTx) && ((c?.activeTx?.transactionId || c?.activeTx?.id) || (mapTx?.transactionId || mapTx?.id))) {
            activeList.push({
              ...(mapTx || {}),
              ...(c?.activeTx || {}),
              connectorId: cid || c?.activeTx?.connectorId || mapTx?.connectorId || 1,
            });
          }
        });
      }

      const singleActive = statusRes.activeTransaction || live.activeTransaction;
      if (singleActive && (singleActive.transactionId || singleActive.id)) {
        const sId = String(singleActive.transactionId || singleActive.id).trim();
        if (!activeList.some((a) => String(a.transactionId || a.id).trim() === sId)) {
          activeList.push(singleActive);
        }
      }

      const lastDone = statusRes.lastCompletedTx || live.lastCompletedTx;

      setTransactions((prev) => {
        const next = [...prev];
        let changed = false;

        for (const act of activeList) {
          const actId = String(act.transactionId || act.id || '').trim();
          if (!actId) continue;

          const formatted = {
            ...act,
            id: actId,
            transactionId: act.transactionId || actId,
            connectorId: act.connectorId || 1,
            status: act.status || 'Charging',
            energyDeliveredKwh:
              act.energyDeliveredKwh || (act.energyDeliveredWh ? act.energyDeliveredWh / 1000 : 0) || 0,
            cost: act.cost || 0,
            socStart: typeof act.socStart === 'number' ? act.socStart : null,
            socCurrent:
              typeof act.socCurrent === 'number'
                ? act.socCurrent
                : typeof act.soc === 'number'
                ? act.soc
                : null,
            socStop: null,
            startTime: act.startTime || act.createdAt || new Date().toISOString(),
            createdAt: act.createdAt || act.startTime || new Date().toISOString(),
          };

          const idx = next.findIndex((t: any) => String(t.transactionId || t.id).trim() === actId);
          if (idx >= 0) {
            if (
              next[idx].status !== formatted.status ||
              next[idx].energyDeliveredKwh !== formatted.energyDeliveredKwh ||
              next[idx].cost !== formatted.cost ||
              next[idx].socCurrent !== formatted.socCurrent ||
              next[idx].connectorId !== formatted.connectorId ||
              next[idx].idTag !== formatted.idTag
            ) {
              next[idx] = { ...next[idx], ...formatted };
              changed = true;
            }
          } else {
            next.unshift(formatted);
            mergeLocalTransaction(cleanId, formatted, user?.uid);
            changed = true;
          }
        }

        if (lastDone && (lastDone.transactionId || lastDone.id)) {
          const doneId = String(lastDone.transactionId || lastDone.id).trim();
          const doneKwh =
            Number(lastDone.energyDeliveredKwh) ||
            Number(lastDone.energy_kwh) ||
            (Number(lastDone.energyDeliveredWh) > 0 ? Number(lastDone.energyDeliveredWh) / 1000 : 0) ||
            0;
          if (doneId && doneId !== '275384' && doneId !== '72089' && doneKwh > 0) {
            const formattedDone: any = {
              ...lastDone,
              id: doneId,
              transactionId: lastDone.transactionId || doneId,
              status: 'Completed',
              energyDeliveredKwh: lastDone.energyDeliveredKwh || lastDone.energy_kwh || 0,
              cost: lastDone.cost || 0,
              socStart: typeof lastDone.socStart === 'number' ? lastDone.socStart : null,
              socStop: typeof lastDone.socStop === 'number' ? lastDone.socStop : null,
              startTime: lastDone.startTime || lastDone.start_time,
              stopTime: lastDone.stopTime || lastDone.stop_time,
            };
            if (lastDone.createdAt) formattedDone.createdAt = lastDone.createdAt;

            const idx = next.findIndex((t: any) => String(t.transactionId || t.id).trim() === doneId);
            if (idx >= 0) {
              if (next[idx].status !== 'Completed' || next[idx].socStop !== formattedDone.socStop) {
                next[idx] = { ...next[idx], ...formattedDone };
                mergeLocalTransaction(cleanId, next[idx], user?.uid);
                changed = true;
              }
            } else {
              next.unshift(formattedDone);
              mergeLocalTransaction(cleanId, formattedDone, user?.uid);
              changed = true;
            }
          }
        }

        return changed ? next : prev;
      });
    },
    [CHARGER_ID, user?.uid]
  );

  const loadHistory = useCallback(
    async (forceRefresh: boolean = false) => {
      if (forceRefresh) setRefreshing(true);
      try {
        const res = await fetchTransactionsWithCacheStrategy(CHARGER_ID, forceRefresh, user?.uid);
        const rawList = [...(res.data || [])];
        const list = rawList.filter((t: any) => {
          const kwh =
            Number(t.energyDeliveredKwh) ||
            Number(t.energy_kwh) ||
            (Number(t.energyDeliveredWh) > 0 ? Number(t.energyDeliveredWh) / 1000 : 0) ||
            0;
          return !(t.status === 'Completed' && kwh <= 0);
        });

        try {
          const liveRes = await apiRequest<any>(`/api/chargers/${encodeURIComponent(CHARGER_ID)}/live`);
          if (liveRes) {
            const activeSessions: any[] = [];
            const connectors = liveRes.connectors || [];
            const liveActiveMap = liveRes.activeTransactions || {};
            const connArr = Array.isArray(connectors)
              ? connectors
              : Object.entries(connectors).map(([k, v]: [string, any]) => ({ ...v, connectorId: Number(v?.connectorId ?? k) }));
            connArr.forEach((c: any) => {
              const cid = Number(c?.connectorId ?? c?.id ?? 0);
              const mapTx = liveActiveMap[String(cid)] || null;
              if ((c?.activeTx || mapTx) && ((c?.activeTx?.transactionId || c?.activeTx?.id) || (mapTx?.transactionId || mapTx?.id))) {
                activeSessions.push({
                  ...(mapTx || {}),
                  ...(c?.activeTx || {}),
                  connectorId: cid || c?.activeTx?.connectorId || mapTx?.connectorId || 1,
                });
              }
            });
            if (
              liveRes.activeTransaction &&
              (liveRes.activeTransaction.transactionId || liveRes.activeTransaction.id)
            ) {
              const sId = String(liveRes.activeTransaction.transactionId || liveRes.activeTransaction.id).trim();
              if (!activeSessions.some((a) => String(a.transactionId || a.id).trim() === sId)) {
                activeSessions.push(liveRes.activeTransaction);
              }
            }

            for (const active of activeSessions) {
              const activeTxId = String(active.transactionId || active.id || '').trim();
              if (activeTxId) {
                const formattedActive = {
                  ...active,
                  id: activeTxId,
                  transactionId: active.transactionId || activeTxId,
                  status: active.status || 'Charging',
                  energyDeliveredKwh:
                    active.energyDeliveredKwh ||
                    (active.energyDeliveredWh ? active.energyDeliveredWh / 1000 : 0) ||
                    0,
                  cost: active.cost || 0,
                  startTime: active.startTime || active.createdAt || new Date().toISOString(),
                  createdAt: active.createdAt || active.startTime || new Date().toISOString(),
                };
                const idx = list.findIndex((t: any) => String(t.transactionId || t.id).trim() === activeTxId);
                if (idx >= 0) list[idx] = { ...list[idx], ...formattedActive };
                else list.unshift(formattedActive);
                mergeLocalTransaction(CHARGER_ID, formattedActive, user?.uid);
              }
            }
          }
        } catch {}

        setTransactions(list);
      } catch (err) {
        console.warn('History load error:', err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [CHARGER_ID, user?.uid]
  );

  useEffect(() => {
    setTransactions([]);
    if (!CHARGER_ID) {
      setLoading(false);
      return;
    }
    let isMounted = true;

    getLocalTransactions(CHARGER_ID, user?.uid).then((cached) => {
      if (isMounted && cached && cached.length > 0) {
        setTransactions(cached);
        setLoading(false);
      }
    });

    loadHistory(true);

    const unsubLive = subscribeToLiveStatus(CHARGER_ID, (statusRes) => {
      if (isMounted) mergeLiveUpdates(statusRes);
    });

    const interval = setInterval(() => {
      if (isMounted) loadHistory(false);
    }, 8000);

    return () => {
      isMounted = false;
      unsubLive();
      clearInterval(interval);
    };
  }, [CHARGER_ID, user?.uid, loadHistory, mergeLiveUpdates]);

  const scopedTransactions = useMemo(() => {
    const map = new Map<string, any>();
    for (const tx of transactions) {
      const txId = tx.transactionId ? String(tx.transactionId).trim() : null;
      const timeKey = tx.startTime ? tx.startTime.substring(0, 16) : String(tx.createdAt || '').substring(0, 16);
      const key = txId ? `id_${txId}` : `conn_${tx.connectorId || 1}_${timeKey}`;
      const kwh =
        Number(tx.energyDeliveredKwh) ||
        (Number(tx.energyDeliveredWh) ? Number(tx.energyDeliveredWh) / 1000 : 0) ||
        (tx.meterStop && tx.meterStart && Number(tx.meterStop) > Number(tx.meterStart)
          ? (Number(tx.meterStop) - Number(tx.meterStart)) / 1000
          : 0);

      const existing = map.get(key);
      if (!existing) {
        map.set(key, { ...tx, computedKwh: kwh });
      } else {
        const existKwh = Number(existing.computedKwh) || 0;
        const existCost = Number(existing.cost) || 0;
        const curCost = Number(tx.cost) || 0;
        const isCompleted = tx.status === 'Completed' || existing.status === 'Completed';
        const validCreatedAt =
          existing.createdAt && existing.createdAt !== existing.updatedAt
            ? existing.createdAt
            : tx.createdAt && tx.createdAt !== tx.updatedAt
            ? tx.createdAt
            : existing.createdAt || tx.createdAt;
        map.set(key, {
          ...existing,
          ...tx,
          ...(validCreatedAt ? { createdAt: validCreatedAt } : {}),
          status: isCompleted ? 'Completed' : tx.status || existing.status,
          computedKwh: Math.max(kwh, existKwh),
          cost: Math.max(curCost, existCost),
          socStart: typeof tx.socStart === 'number' && tx.socStart > 0 ? tx.socStart : existing.socStart,
          socStop: typeof tx.socStop === 'number' && tx.socStop > 0 ? tx.socStop : existing.socStop,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const timeA = new Date(a.createdAt || a.startTime || a.stopTime || a.updatedAt || 0).getTime();
      const timeB = new Date(b.createdAt || b.startTime || b.stopTime || b.updatedAt || 0).getTime();
      if (timeA !== timeB) return timeB - timeA;
      const idA = Number(a.transactionId || a.id) || 0;
      const idB = Number(b.transactionId || b.id) || 0;
      return idB - idA;
    });
  }, [transactions]);

  const getTxDateKey = (tx: any): string => {
    const ts = tx.createdAt || tx.updatedAt || tx.startTime || tx.stopTime;
    if (!ts) return '';
    const d = new Date(ts);
    return isNaN(d.getTime()) ? '' : formatDateKey(d);
  };

  const dayCountMap = useMemo(() => {
    const countMap: Record<string, number> = {};
    scopedTransactions.forEach((tx) => {
      const key = getTxDateKey(tx);
      if (key) countMap[key] = (countMap[key] || 0) + 1;
    });
    return countMap;
  }, [scopedTransactions]);

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const monthName = viewDate.toLocaleString('default', { month: 'short', year: 'numeric' });
  const firstDayOfWeek = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const handleDayPress = (dayNum: number) => {
    const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    if (filterMode === 'range') {
      if (!rangeStart || (rangeStart && rangeEnd)) {
        setRangeStart(dateStr);
        setRangeEnd(null);
      } else if (dateStr < rangeStart) {
        setRangeEnd(rangeStart);
        setRangeStart(dateStr);
      } else {
        setRangeEnd(dateStr);
      }
    } else {
      setSelectedDate(dateStr);
      setFilterMode(dateStr === todayKey ? 'today' : 'day');
    }
  };

  const filteredTransactions = useMemo(() => {
    if (filterMode === 'all') return scopedTransactions;
    return scopedTransactions.filter((tx) => {
      const txKey = getTxDateKey(tx);
      if (!txKey) return false;
      if (filterMode === 'today') return txKey === todayKey;
      if (filterMode === 'day') return txKey === selectedDate;
      if (filterMode === 'range') {
        if (!rangeStart) return true;
        if (rangeStart && !rangeEnd) return txKey === rangeStart;
        return txKey >= (rangeStart || '') && txKey <= (rangeEnd || '');
      }
      if (filterMode === 'month') {
        const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
        return txKey.startsWith(prefix);
      }
      return true;
    });
  }, [scopedTransactions, filterMode, selectedDate, rangeStart, rangeEnd, todayKey, year, month]);

  const { totalEnergy, totalCost } = useMemo(() => {
    let e = 0;
    let c = 0;
    for (const tx of filteredTransactions) {
      const kwh =
        Number(tx.computedKwh) ||
        Number(tx.energyDeliveredKwh) ||
        (Number(tx.energyDeliveredWh) ? Number(tx.energyDeliveredWh) / 1000 : 0);
      const rate = tx.tariffRate && Number(tx.tariffRate) > 0 ? Number(tx.tariffRate) : 125;
      const cost = Number(tx.cost) > 0 ? Number(tx.cost) : energyToCost(kwh, rate);
      e += kwh;
      c += cost;
    }
    return { totalEnergy: e, totalCost: Math.round(c) };
  }, [filteredTransactions]);

  if (loading) return <HistorySkeleton />;

  const calendarVisible = showCalendar || filterMode === 'day' || filterMode === 'range' || filterMode === 'month';

  return (
    <SwipeableTabScreen
      currentTab="history"
      onRefresh={() => loadHistory(true)}
    >
      <View style={styles.container}>
        {/* Unified Top Bar */}
        <View style={[styles.topBar, { paddingTop: headerTop }]}>
          <Text style={styles.topTitle}>History</Text>
          <TouchableOpacity
            style={[styles.pill, showCalendar && styles.pillActive]}
            onPress={() => setShowCalendar((v) => !v)}
            activeOpacity={0.7}
          >
            <Text style={[styles.pillText, showCalendar && styles.pillTextActive]}>Calendar</Text>
          </TouchableOpacity>
        </View>

        <PullScrollView
          contentContainerStyle={[styles.content, { paddingBottom: bottomDockInset }]}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
        >
          {/* Segmented Filter */}
          <View style={styles.segmentedBar}>
            {(
              [
                ['today', 'Today'],
                ['day', 'Day'],
                ['range', 'Range'],
                ['month', 'Month'],
                ['all', 'All'],
              ] as [FilterMode, string][]
            ).map(([key, label]) => {
              const active = filterMode === key;
              return (
                <TouchableOpacity
                  key={key}
                  style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                  onPress={() => {
                    setFilterMode(key);
                    if (key === 'today') setSelectedDate(todayKey);
                    if (key === 'range') {
                      setRangeStart(null);
                      setRangeEnd(null);
                    }
                  }}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                    {label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Compact Minimalist Calendar */}
          {calendarVisible && (
            <View style={styles.calendarBox}>
              <View style={styles.calHeader}>
                <TouchableOpacity
                  onPress={() => setViewDate(new Date(year, month - 1, 1))}
                  style={styles.calNavBtn}
                >
                  <Text style={styles.calNavText}>‹</Text>
                </TouchableOpacity>
                <Text style={styles.calMonth}>{monthName}</Text>
                <TouchableOpacity
                  onPress={() => setViewDate(new Date(year, month + 1, 1))}
                  style={styles.calNavBtn}
                >
                  <Text style={styles.calNavText}>›</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.weekRow}>
                {DAYS_OF_WEEK.map((d, idx) => (
                  <Text key={idx} style={styles.weekLabel}>
                    {d}
                  </Text>
                ))}
              </View>

              <View style={styles.daysGrid}>
                {Array.from({ length: firstDayOfWeek }).map((_, i) => (
                  <View key={`b-${i}`} style={styles.dayCell} />
                ))}

                {Array.from({ length: daysInMonth }).map((_, i) => {
                  const dayNum = i + 1;
                  const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                  const isToday = dateStr === todayKey;
                  const isSelected =
                    ((filterMode === 'day' || filterMode === 'today') && selectedDate === dateStr) ||
                    (filterMode === 'range' &&
                      ((rangeStart && dateStr === rangeStart) ||
                        (rangeEnd && dateStr === rangeEnd) ||
                        (rangeStart && rangeEnd && dateStr >= rangeStart && dateStr <= rangeEnd)));
                  const hasData = (dayCountMap[dateStr] || 0) > 0;

                  return (
                    <TouchableOpacity
                      key={dayNum}
                      style={[styles.dayCell, isSelected && styles.dayCellSelected]}
                      onPress={() => handleDayPress(dayNum)}
                      activeOpacity={0.6}
                    >
                      <Text
                        style={[
                          styles.dayNum,
                          isToday && !isSelected && { color: UI.blue, fontWeight: '700' },
                          isSelected && styles.dayNumSelected,
                        ]}
                      >
                        {dayNum}
                      </Text>
                      {hasData && (
                        <View
                          style={[
                            styles.calDot,
                            isSelected && { backgroundColor: UI.bg },
                          ]}
                        />
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* Summary Strip */}
          <View style={styles.summaryStrip}>
            <View style={styles.summaryCell}>
              <Text style={styles.summaryVal}>PKR {totalCost.toLocaleString()}</Text>
            </View>
            <View style={styles.stripDivider} />
            <View style={styles.summaryCell}>
              <Text style={styles.summaryVal}>{totalEnergy.toFixed(1)} kWh</Text>
            </View>
            <View style={styles.stripDivider} />
            <View style={styles.summaryCell}>
              <Text style={styles.summaryVal}>{filteredTransactions.length}</Text>
            </View>
          </View>

          {/* Minimalist Feed Rows */}
          {filteredTransactions.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No sessions</Text>
            </View>
          ) : (
            <View style={styles.feedList}>
              {filteredTransactions.map((tx, index) => {
                const isCompleted = tx.status === 'Completed' || tx.meterStop !== undefined;
                const energy =
                  Number(tx.computedKwh) ||
                  Number(tx.energyDeliveredKwh) ||
                  (Number(tx.energyDeliveredWh) ? Number(tx.energyDeliveredWh) / 1000 : 0) ||
                  (tx.meterStop && tx.meterStart && Number(tx.meterStop) > Number(tx.meterStart)
                    ? (Number(tx.meterStop) - Number(tx.meterStart)) / 1000
                    : 0);
                const rate = tx.tariffRate && Number(tx.tariffRate) > 0 ? Number(tx.tariffRate) : 125;
                const cost = Number(tx.cost) > 0 ? Math.round(Number(tx.cost)) : Math.round(energy * rate);

                const hwStartMs = tx.startTime ? new Date(tx.startTime).getTime() : NaN;
                const hwStopMs = tx.stopTime ? new Date(tx.stopTime).getTime() : NaN;
                const hwDiffMs =
                  !isNaN(hwStartMs) && !isNaN(hwStopMs) && hwStopMs > hwStartMs ? hwStopMs - hwStartMs : 0;

                const startIso = tx.startTime || tx.createdAt;
                const srvStartMs = startIso ? new Date(startIso).getTime() : NaN;
                const srvStopRaw = isCompleted ? tx.lastTelemetryAt || tx.updatedAt : null;
                const srvStopMs = srvStopRaw ? new Date(srvStopRaw).getTime() : NaN;
                const srvDiffMs =
                  !isNaN(srvStartMs) && !isNaN(srvStopMs) && srvStopMs > srvStartMs ? srvStopMs - srvStartMs : 0;

                const effectiveDiffMs = hwDiffMs > 0 ? hwDiffMs : srvDiffMs;

                let stopDate: Date | null = !isNaN(srvStopMs)
                  ? new Date(srvStopMs)
                  : !isNaN(hwStopMs)
                  ? new Date(hwStopMs)
                  : null;
                let startDate: Date | null = !isNaN(srvStartMs)
                  ? new Date(srvStartMs)
                  : !isNaN(hwStartMs)
                  ? new Date(hwStartMs)
                  : null;

                if (stopDate && hwDiffMs >= 60000 && (isNaN(srvStartMs) || srvDiffMs < 60000)) {
                  startDate = new Date(stopDate.getTime() - hwDiffMs);
                } else if (startDate && hwDiffMs >= 60000 && isCompleted && (!stopDate || srvDiffMs > hwDiffMs + 600000)) {
                  stopDate = new Date(startDate.getTime() + hwDiffMs);
                }

                const timeStr = startDate
                  ? startDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                  : '';
                const dateShort = startDate
                  ? startDate.toLocaleDateString([], { month: 'short', day: 'numeric' })
                  : '';
                const mins =
                  effectiveDiffMs > 0 ? `${Math.max(1, Math.round(effectiveDiffMs / 60000))}m` : '';

                const startSoc =
                  typeof tx.socStart === 'number' && tx.socStart > 0 ? tx.socStart : null;
                const stopSoc =
                  typeof tx.socStop === 'number' && tx.socStop > 0
                    ? tx.socStop
                    : typeof tx.socCurrent === 'number' && tx.socCurrent > 0
                    ? tx.socCurrent
                    : null;

                const socText =
                  startSoc && stopSoc
                    ? `${startSoc}%→${stopSoc}%`
                    : stopSoc
                    ? `${stopSoc}%`
                    : '';

                const gunLabel = tx.connectorId === 2 ? 'Gun B' : 'Gun A';
                const txKey = String(tx.transactionId || tx.id || index);
                const isExpanded = expandedTxId === txKey;
                const isAttributionExpanded = attributionExpandedTxId === txKey;
                const isAbnormal = tx.reason === 'PowerLoss' || tx.reason === 'EmergencyStop';
                const dotColor = !isCompleted ? UI.blue : isAbnormal ? UI.amber : UI.green;

                const startTag = String(tx.idTag || '').trim();
                const isAppTag =
                  startTag === 'App' ||
                  startTag === 'MOBILE_APP' ||
                  startTag.startsWith('APP_');
                const startSource =
                  tx.startedBySource ||
                  (tx.userId || tx.userEmail || isAppTag
                    ? 'App'
                    : startTag
                    ? 'RFID'
                    : 'Charger');
                const startIdentity =
                  startSource === 'App'
                    ? [tx.userEmail, tx.userId].filter(Boolean).join(' · ') || startTag || 'App User'
                    : startTag || 'Local';
                const startedByDisplay = `${startSource} (${startIdentity})`;

                const stopReason = tx.reason || tx.stopReason || '';
                const stopSource =
                  tx.stoppedBySource ||
                  (stopReason === 'Remote' ? 'App' : stopReason ? 'Charger' : '');
                const stopIdentity =
                  stopSource === 'App'
                    ? [tx.stoppedByEmail, tx.stoppedByUserId].filter(Boolean).join(' · ') || 'App User'
                    : stopReason || 'EV / Charger';
                const stoppedByDisplay = !isCompleted
                  ? 'Charging in progress'
                  : stopSource
                  ? `${stopSource} (${stopIdentity})`
                  : 'Charger';

                const subParts = [
                  socText,
                  filterMode === 'today' ? timeStr : `${dateShort} ${timeStr}`.trim(),
                  mins,
                ].filter(Boolean);

                return (
                  <TouchableOpacity
                    key={txKey}
                    style={[
                      styles.txRow,
                      index < filteredTransactions.length - 1 && styles.rowDivider,
                    ]}
                    onPress={() => setExpandedTxId(isExpanded ? null : txKey)}
                    activeOpacity={0.65}
                  >
                    <View style={styles.txMainRow}>
                      <View style={styles.txLeft}>
                        <View style={styles.txTitleRow}>
                          <View style={[styles.dot, { backgroundColor: dotColor }]} />
                          <Text style={styles.txTitle}>{gunLabel}</Text>
                          <Text style={styles.txId}>#{txKey}</Text>
                        </View>
                        <Text style={styles.txSub}>{subParts.join(' · ')}</Text>
                      </View>

                      <View style={styles.txRight}>
                        <Text style={styles.txCost}>PKR {cost.toLocaleString()}</Text>
                        <Text style={styles.txEnergy}>{energy.toFixed(2)} kWh</Text>
                      </View>
                    </View>

                    {isExpanded && (
                      <View style={styles.detailBox}>
                        <View style={styles.detailRow}>
                          <Text style={styles.detailKey}>Meter</Text>
                          <Text style={styles.detailVal}>
                            {Number(tx.meterStart || 0).toLocaleString()} →{' '}
                            {tx.meterStop ? Number(tx.meterStop).toLocaleString() : '...'} Wh
                          </Text>
                        </View>
                        <View style={styles.detailRow}>
                          <Text style={styles.detailKey}>Rate</Text>
                          <Text style={styles.detailVal}>PKR {rate}/kWh</Text>
                        </View>
                        <View style={styles.detailRow}>
                          <Text style={styles.detailKey}>Tag</Text>
                          <Text style={styles.detailVal}>{tx.idTag || 'App'}</Text>
                        </View>
                        {tx.reason && (
                          <View style={styles.detailRow}>
                            <Text style={styles.detailKey}>Stop</Text>
                            <Text style={styles.detailVal}>{tx.reason}</Text>
                          </View>
                        )}
                        <TouchableOpacity
                          style={styles.expandAttrBtn}
                          onPress={() =>
                            setAttributionExpandedTxId(isAttributionExpanded ? null : txKey)
                          }
                          activeOpacity={0.7}
                        >
                          <Text style={styles.expandAttrBtnText}>
                            {isAttributionExpanded ? 'Hide Details ▴' : 'Expand Details ▾'}
                          </Text>
                        </TouchableOpacity>
                        {isAttributionExpanded && (
                          <View style={styles.attrBox}>
                            <View style={styles.detailRow}>
                              <Text style={styles.detailKey}>Started By</Text>
                              <Text style={[styles.detailVal, styles.detailValWrap]}>
                                {startedByDisplay}
                              </Text>
                            </View>
                            <View style={styles.detailRow}>
                              <Text style={styles.detailKey}>Stopped By</Text>
                              <Text style={[styles.detailVal, styles.detailValWrap]}>
                                {stoppedByDisplay}
                              </Text>
                            </View>
                            {(Number(tx.peakKwh || 0) > 0 || Number(tx.offPeakKwh || 0) > 0) && (
                              <>
                                <View style={styles.detailRow}>
                                  <Text style={styles.detailKey}>Off-Peak</Text>
                                  <Text style={styles.detailVal}>
                                    {Number(tx.offPeakKwh || 0).toFixed(2)} kWh @ PKR {Number(tx.offPeakRate || rate)}
                                  </Text>
                                </View>
                                <View style={styles.detailRow}>
                                  <Text style={styles.detailKey}>Peak</Text>
                                  <Text style={styles.detailVal}>
                                    {Number(tx.peakKwh || 0).toFixed(2)} kWh @ PKR {Number(tx.peakRate || rate)}
                                  </Text>
                                </View>
                              </>
                            )}
                          </View>
                        )}
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
        </PullScrollView>
      </View>
    </SwipeableTabScreen>
  );
}

function energyToCost(kwh: number, rate: number): number {
  return Number((kwh * rate).toFixed(2));
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'ios' ? 54 : 32,
    paddingBottom: 8,
    backgroundColor: 'transparent',
  },
  topTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -0.4,
  },
  pill: {
    ...GLASS_PILL,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  pillActive: {
    backgroundColor: UI.blue,
    borderColor: UI.blue,
  },
  pillText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  pillTextActive: {
    color: '#FFFFFF',
  },
  content: {
    padding: 16,
    paddingBottom: 108,
    gap: 14,
  },
  segmentedBar: {
    ...GLASS_SEGMENT_BAR,
  },
  segmentBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 7,
    borderRadius: 10,
  },
  segmentBtnActive: {
    ...GLASS_SEGMENT_ACTIVE,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.subtext,
  },
  segmentTextActive: {
    color: UI.text,
    fontWeight: '700',
  },
  calendarBox: {
    ...GLASS_CARD,
    padding: 12,
  },
  calHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  calMonth: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
  },
  calNavBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: UI.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calNavText: {
    fontSize: 18,
    fontWeight: '600',
    color: UI.text,
    lineHeight: 20,
  },
  weekRow: {
    flexDirection: 'row',
    marginBottom: 4,
  },
  weekLabel: {
    flex: 1,
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '600',
    color: UI.muted,
  },
  daysGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCell: {
    width: '14.28%',
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 19,
  },
  dayCellSelected: {
    backgroundColor: UI.blue,
  },
  dayNum: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.text,
  },
  dayNumSelected: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  calDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: UI.green,
    marginTop: 2,
  },
  summaryStrip: {
    ...GLASS_CARD,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 8,
  },
  summaryCell: {
    flex: 1,
    alignItems: 'center',
  },
  summaryVal: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  stripDivider: {
    width: UI.hairline,
    height: 16,
    backgroundColor: UI.border,
  },
  emptyBox: {
    paddingVertical: 48,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 14,
    fontWeight: '500',
    color: UI.muted,
  },
  feedList: {
    ...GLASS_CARD,
    paddingHorizontal: 14,
  },
  txRow: {
    paddingVertical: 13,
  },
  rowDivider: {
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.border,
  },
  txMainRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  txLeft: {
    flex: 1,
    gap: 3,
  },
  txTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  txTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  txId: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.muted,
  },
  txSub: {
    fontSize: 13,
    fontWeight: '400',
    color: UI.subtext,
    marginLeft: 13,
  },
  txRight: {
    alignItems: 'flex-end',
    gap: 2,
  },
  txCost: {
    fontSize: 15,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  txEnergy: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.subtext,
    fontVariant: ['tabular-nums'],
  },
  detailBox: {
    marginTop: 10,
    backgroundColor: 'rgba(15, 23, 42, 0.035)',
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  detailKey: {
    fontSize: 13,
    color: UI.subtext,
    fontWeight: '500',
  },
  detailVal: {
    fontSize: 13,
    color: UI.text,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  detailValWrap: {
    flex: 1,
    textAlign: 'right',
    marginLeft: 12,
  },
  expandAttrBtn: {
    marginTop: 4,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.05)',
    alignSelf: 'flex-start',
  },
  expandAttrBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: UI.blue,
  },
  attrBox: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(15, 23, 42, 0.1)',
    gap: 6,
  },
});
