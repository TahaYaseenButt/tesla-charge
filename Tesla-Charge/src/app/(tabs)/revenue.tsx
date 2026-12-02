import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  Platform,
} from 'react-native';
import { useAuth } from '@/config/auth';
import { useChargerLive } from '@/hooks/useChargerLive';
import {
  fetchTransactionsWithCacheStrategy,
  getLocalTransactions,
} from '@/services/storage';
import { SwipeableTabScreen } from '@/components/SwipeableTabScreen';
import { UI, useHeaderTopPadding } from '@/constants/theme';

type TimeFilter = 'today' | 'week' | 'month' | 'year' | 'all';

interface DaySummary {
  dateStr: string;
  dayLabel: string;
  revenue: number;
  kwh: number;
  sessions: number;
}

interface MonthSummary {
  monthKey: string;
  monthLabel: string;
  revenue: number;
  kwh: number;
  sessions: number;
}

export default function RevenueScreen() {
  const headerTop = useHeaderTopPadding();
  const { chargerId: configuredId, user } = useAuth();
  const CHARGER_ID = (configuredId || user?.stationId || user?.defaultChargerId || 'charger1')
    .trim()
    .toLowerCase();
  const { connector1, connector2 } = useChargerLive(CHARGER_ID);

  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('month');

  const today = new Date();
  const [selectedYear, setSelectedYear] = useState<number>(today.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number>(today.getMonth());

  const loadRevenueData = useCallback(
    async (forceRefresh: boolean = false) => {
      if (forceRefresh) setRefreshing(true);
      try {
        const res = await fetchTransactionsWithCacheStrategy(CHARGER_ID, forceRefresh, user?.uid);
        setTransactions(res.data);
      } catch (err) {
        console.warn('[Revenue] Load error:', err);
      } finally {
        setRefreshing(false);
      }
    },
    [CHARGER_ID, user?.uid]
  );

  useEffect(() => {
    let isMounted = true;

    getLocalTransactions(CHARGER_ID, user?.uid).then((cached) => {
      if (isMounted && cached && cached.length > 0) setTransactions(cached);
    });

    loadRevenueData(false);

    const interval = setInterval(() => {
      if (isMounted) loadRevenueData(false);
    }, 10000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [CHARGER_ID, user?.uid, loadRevenueData]);

  const combinedTransactions = useMemo(() => {
    const list = [...transactions];
    const existingIds = new Set(list.map((t) => String(t.id || t.transactionId)));

    const activeSessions: any[] = [];
    if (connector1?.activeTx && (connector1.activeTx.status === 'Charging' || connector1.activeTx.energyDeliveredKwh > 0)) {
      activeSessions.push({ ...connector1.activeTx, connectorId: 1 });
    }
    if (connector2?.activeTx && (connector2.activeTx.status === 'Charging' || connector2.activeTx.energyDeliveredKwh > 0)) {
      activeSessions.push({ ...connector2.activeTx, connectorId: 2 });
    }

    for (const act of activeSessions) {
      const id = String(act.transactionId || act.id || '');
      if (id && !existingIds.has(id)) {
        list.unshift({
          id,
          transactionId: id,
          chargePointId: CHARGER_ID,
          connectorId: act.connectorId || 1,
          status: act.status || 'Charging',
          startTime: act.startTime || act.createdAt || new Date().toISOString(),
          createdAt: act.createdAt || act.startTime || new Date().toISOString(),
          energyDeliveredKwh: act.energyDeliveredKwh || 0,
          energyDeliveredWh: act.energyDeliveredWh || 0,
          cost: act.cost || 0,
          tariffRate: act.tariffRate || 125,
        });
      }
    }
    return list;
  }, [transactions, connector1, connector2, CHARGER_ID]);

  const parsedTransactions = useMemo(() => {
    return combinedTransactions.map((tx) => {
      const energyKwh =
        Number(tx.energyDeliveredKwh) ||
        (Number(tx.energyDeliveredWh) ? Number(tx.energyDeliveredWh) / 1000 : 0) ||
        (tx.meterStop && tx.meterStart && Number(tx.meterStop) > Number(tx.meterStart)
          ? (Number(tx.meterStop) - Number(tx.meterStart)) / 1000
          : 0);
      const rate = Number(tx.tariffRate) > 0 ? Number(tx.tariffRate) : 125;
      const cost = Number(tx.cost) > 0 ? Number(tx.cost) : Math.round(energyKwh * rate);
      const connId = Number(tx.connectorId) || 1;

      const createdMs = tx.createdAt ? new Date(tx.createdAt).getTime() : 0;
      const startMs = tx.startTime ? new Date(tx.startTime).getTime() : 0;
      let validDate =
        !isNaN(createdMs) && createdMs > 0
          ? new Date(createdMs)
          : !isNaN(startMs) && startMs > 0
          ? new Date(startMs)
          : tx.updatedAt
          ? new Date(tx.updatedAt)
          : new Date();
      if (isNaN(validDate.getTime())) validDate = new Date();

      let dateKey: string;
      let monthKey: string;
      try {
        const parts = new Intl.DateTimeFormat('en-US', {
          timeZone: 'Asia/Karachi',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(validDate);
        const map: Record<string, string> = {};
        for (const p of parts) map[p.type] = p.value;
        dateKey = `${map.year}-${map.month}-${map.day}`;
        monthKey = `${map.year}-${map.month}`;
      } catch {
        const y = validDate.getFullYear();
        const m = String(validDate.getMonth() + 1).padStart(2, '0');
        const d = String(validDate.getDate()).padStart(2, '0');
        dateKey = `${y}-${m}-${d}`;
        monthKey = `${y}-${m}`;
      }

      return { ...tx, energyKwh, cost, connId, dateObj: validDate, dateKey, monthKey };
    });
  }, [combinedTransactions]);

  const todayKey = useMemo(() => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Karachi',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date());
      const map: Record<string, string> = {};
      for (const p of parts) map[p.type] = p.value;
      return `${map.year}-${map.month}-${map.day}`;
    } catch {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }
  }, []);

  const selectedMonthKey = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`;
  const selectedMonthLabel = useMemo(() => {
    const d = new Date(selectedYear, selectedMonth, 1);
    return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  }, [selectedYear, selectedMonth]);

  const filteredList = useMemo(() => {
    const now = new Date();
    if (timeFilter === 'today') return parsedTransactions.filter((tx) => tx.dateKey === todayKey);
    if (timeFilter === 'week') {
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      return parsedTransactions.filter((tx) => tx.dateObj >= sevenDaysAgo);
    }
    if (timeFilter === 'month') return parsedTransactions.filter((tx) => tx.monthKey === selectedMonthKey);
    if (timeFilter === 'year') return parsedTransactions.filter((tx) => tx.dateObj.getFullYear() === selectedYear);
    return parsedTransactions;
  }, [parsedTransactions, timeFilter, todayKey, selectedMonthKey, selectedYear]);

  const periodTotals = useMemo(() => {
    let rev = 0;
    let kwh = 0;
    let gunARev = 0;
    let gunBRev = 0;

    for (const tx of filteredList) {
      rev += tx.cost;
      kwh += tx.energyKwh;
      if (tx.connId === 2) gunBRev += tx.cost;
      else gunARev += tx.cost;
    }

    return {
      revenue: Math.round(rev),
      kwh: Number(kwh.toFixed(1)),
      count: filteredList.length,
      gunARevenue: Math.round(gunARev),
      gunBRevenue: Math.round(gunBRev),
    };
  }, [filteredList]);

  const dailyBreakdown = useMemo(() => {
    const map = new Map<string, DaySummary>();
    for (const tx of filteredList) {
      const key = tx.dateKey;
      if (!map.has(key)) {
        const dayLabel = tx.dateObj.toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        });
        map.set(key, { dateStr: key, dayLabel, revenue: tx.cost, kwh: tx.energyKwh, sessions: 1 });
      } else {
        const item = map.get(key)!;
        item.revenue += tx.cost;
        item.kwh += tx.energyKwh;
        item.sessions += 1;
      }
    }
    return Array.from(map.values()).sort((a, b) => (b.dateStr > a.dateStr ? 1 : -1));
  }, [filteredList]);

  const monthlyBreakdown = useMemo(() => {
    const map = new Map<string, MonthSummary>();
    for (const tx of filteredList) {
      const mKey = tx.monthKey;
      if (!map.has(mKey)) {
        const mObj = new Date(tx.dateObj.getFullYear(), tx.dateObj.getMonth(), 1);
        const monthLabel = mObj.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
        map.set(mKey, { monthKey: mKey, monthLabel, revenue: tx.cost, kwh: tx.energyKwh, sessions: 1 });
      } else {
        const item = map.get(mKey)!;
        item.revenue += tx.cost;
        item.kwh += tx.energyKwh;
        item.sessions += 1;
      }
    }
    return Array.from(map.values()).sort((a, b) => (b.monthKey > a.monthKey ? 1 : -1));
  }, [filteredList]);

  const prevMonth = () => {
    if (selectedMonth === 0) {
      setSelectedYear((y) => y - 1);
      setSelectedMonth(11);
    } else {
      setSelectedMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (selectedMonth === 11) {
      setSelectedYear((y) => y + 1);
      setSelectedMonth(0);
    } else {
      setSelectedMonth((m) => m + 1);
    }
  };

  return (
    <SwipeableTabScreen currentTab="revenue">
      <View style={styles.container}>
        {/* Unified Top Bar */}
        <View style={[styles.topBar, { paddingTop: headerTop }]}>
          <Text style={styles.topTitle}>Revenue</Text>
          <View style={styles.pill}>
            <Text style={styles.pillText}>{CHARGER_ID}</Text>
          </View>
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadRevenueData(true)}
              tintColor={UI.text}
            />
          }
        >
          {/* Segmented Time Filter */}
          <View style={styles.segmentedBar}>
            {(
              [
                ['today', 'Today'],
                ['week', '7D'],
                ['month', 'Month'],
                ['year', 'Year'],
                ['all', 'All'],
              ] as [TimeFilter, string][]
            ).map(([tab, label]) => {
              const isActive = timeFilter === tab;
              return (
                <TouchableOpacity
                  key={tab}
                  style={[styles.segmentBtn, isActive && styles.segmentBtnActive]}
                  onPress={() => setTimeFilter(tab)}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.segmentText, isActive && styles.segmentTextActive]}>
                    {label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {timeFilter === 'month' && (
            <View style={styles.monthNav}>
              <TouchableOpacity onPress={prevMonth} style={styles.navBtn}>
                <Text style={styles.navText}>‹</Text>
              </TouchableOpacity>
              <Text style={styles.monthTitle}>{selectedMonthLabel}</Text>
              <TouchableOpacity onPress={nextMonth} style={styles.navBtn}>
                <Text style={styles.navText}>›</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Minimalist Hero Number */}
          <View style={styles.heroSection}>
            <View style={styles.priceRow}>
              <Text style={styles.heroVal}>{periodTotals.revenue.toLocaleString()}</Text>
              <Text style={styles.heroUnit}>PKR</Text>
            </View>
            <Text style={styles.heroMeta}>
              {periodTotals.kwh.toLocaleString()} kWh · {periodTotals.count}
            </Text>
          </View>

          {/* Gun A / Gun B Split Strip */}
          <View style={styles.splitStrip}>
            <View style={styles.splitCell}>
              <Text style={styles.splitLabel}>Gun A</Text>
              <Text style={styles.splitVal}>PKR {periodTotals.gunARevenue.toLocaleString()}</Text>
            </View>
            <View style={styles.stripDivider} />
            <View style={styles.splitCell}>
              <Text style={styles.splitLabel}>Gun B</Text>
              <Text style={styles.splitVal}>PKR {periodTotals.gunBRevenue.toLocaleString()}</Text>
            </View>
          </View>

          {/* Flat Feed Breakdown */}
          {timeFilter === 'year' || timeFilter === 'all' ? (
            monthlyBreakdown.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>No data</Text>
              </View>
            ) : (
              <View style={styles.feedList}>
                {monthlyBreakdown.map((m, idx) => (
                  <View
                    key={m.monthKey}
                    style={[
                      styles.feedRow,
                      idx < monthlyBreakdown.length - 1 && styles.rowDivider,
                    ]}
                  >
                    <View>
                      <Text style={styles.rowTitle}>{m.monthLabel}</Text>
                      <Text style={styles.rowSub}>
                        {m.kwh.toFixed(1)} kWh · {m.sessions}
                      </Text>
                    </View>
                    <Text style={styles.rowAmount}>PKR {Math.round(m.revenue).toLocaleString()}</Text>
                  </View>
                ))}
              </View>
            )
          ) : dailyBreakdown.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No data</Text>
            </View>
          ) : (
            <View style={styles.feedList}>
              {dailyBreakdown.map((day, idx) => (
                <View
                  key={day.dateStr}
                  style={[
                    styles.feedRow,
                    idx < dailyBreakdown.length - 1 && styles.rowDivider,
                  ]}
                >
                  <View>
                    <Text style={styles.rowTitle}>{day.dayLabel}</Text>
                    <Text style={styles.rowSub}>
                      {day.kwh.toFixed(1)} kWh · {day.sessions}
                    </Text>
                  </View>
                  <Text style={styles.rowAmount}>PKR {Math.round(day.revenue).toLocaleString()}</Text>
                </View>
              ))}
            </View>
          )}
        </ScrollView>
      </View>
    </SwipeableTabScreen>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'ios' ? 54 : 32,
    paddingBottom: 12,
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.border,
  },
  topTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -0.4,
  },
  pill: {
    backgroundColor: UI.surface,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: UI.pill,
  },
  pillText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  content: {
    padding: 16,
    paddingBottom: 48,
    gap: 16,
  },
  segmentedBar: {
    flexDirection: 'row',
    backgroundColor: UI.surface,
    borderRadius: 10,
    padding: 3,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: 8,
  },
  segmentBtnActive: {
    backgroundColor: UI.bg,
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
  monthNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: UI.surface,
    borderRadius: 10,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  navBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: UI.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navText: {
    fontSize: 18,
    fontWeight: '600',
    color: UI.text,
    lineHeight: 20,
  },
  monthTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
  },
  heroSection: {
    alignItems: 'center',
    paddingVertical: 8,
    gap: 4,
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  heroVal: {
    fontSize: 44,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -1.4,
    fontVariant: ['tabular-nums'],
  },
  heroUnit: {
    fontSize: 16,
    fontWeight: '600',
    color: UI.subtext,
  },
  heroMeta: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.subtext,
  },
  splitStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: UI.surface,
    borderRadius: UI.radius,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  splitCell: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  splitLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: UI.subtext,
  },
  splitVal: {
    fontSize: 15,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  stripDivider: {
    width: UI.hairline,
    height: 24,
    backgroundColor: UI.border,
  },
  feedList: {
    borderTopWidth: UI.hairline,
    borderTopColor: UI.border,
  },
  feedRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 13,
  },
  rowDivider: {
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.border,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  rowSub: {
    fontSize: 13,
    fontWeight: '400',
    color: UI.subtext,
    marginTop: 2,
  },
  rowAmount: {
    fontSize: 15,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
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
});
