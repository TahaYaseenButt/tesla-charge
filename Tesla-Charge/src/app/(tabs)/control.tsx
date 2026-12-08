import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Alert,
  Platform,
} from 'react-native';
import { useAuth } from '@/config/auth';
import { useChargerLive } from '@/hooks/useChargerLive';
import {
  startChargingSession,
  stopChargingSession,
  unlockConnector,
  setAcPowerLimit,
  setDcPowerLimit,
  updateActiveSessionLimit,
  scheduleChargingSession,
  cancelScheduledCharging,
  LimitMode,
  ChargingLimit,
} from '@/services/control';
import { apiRequest } from '@/config/api';
import { SwipeableTabScreen, PullScrollView } from '@/components/SwipeableTabScreen';
import { GlassSurface } from '@/components/ui/GlassSurface';
import {
  UI,
  GLASS_CARD,
  GLASS_PILL,
  GLASS_SEGMENT_BAR,
  GLASS_SEGMENT_ACTIVE,
  useHeaderTopPadding,
  useBottomDockInset,
} from '@/constants/theme';

const STATUS_DOTS: Record<string, { color: string; label: string }> = {
  Charging: { color: UI.green, label: 'Charging' },
  Preparing: { color: UI.amber, label: 'Plugged' },
  SuspendedEV: { color: UI.subtext, label: 'Paused' },
  SuspendedEVSE: { color: UI.subtext, label: 'Paused' },
  Finishing: { color: UI.blue, label: 'Done' },
  Available: { color: UI.green, label: 'Ready' },
  Unavailable: { color: UI.muted, label: 'Offline' },
  Faulted: { color: UI.red, label: 'Fault' },
};

const PRESETS: Record<LimitMode, number[]> = {
  full: [100],
  time: [30, 45, 60, 120],
  energy: [10, 20, 35, 50],
  price: [500, 1000, 2000, 3500],
  soc: [80, 85, 90, 100],
};

const AC_SINGLE_PHASE_PRESETS = [
  { kwLabel: '1.4 kW', amps: 6 },
  { kwLabel: '2 kW', amps: 9 },
  { kwLabel: '4 kW', amps: 17 },
  { kwLabel: '6 kW', amps: 26 },
  { kwLabel: '7 kW', amps: 32 },
];

const AC_THREE_PHASE_PRESETS = [
  { kwLabel: '4 kW', amps: 6 },
  { kwLabel: '7 kW', amps: 10 },
  { kwLabel: '11 kW', amps: 16 },
  { kwLabel: '17 kW', amps: 24 },
  { kwLabel: '21 kW', amps: 32 },
];

const DC_30KW_PRESETS = [10, 15, 20, 25, 30];
const DC_60KW_PRESETS = [15, 30, 45, 60];
const DC_240KW_PRESETS = [30, 60, 120, 180, 240];

export default function ControlScreen() {
  const headerTop = useHeaderTopPadding();
  const bottomDockInset = useBottomDockInset();
  const { chargerId, chargerModel, tariffRate, user } = useAuth();
  const currency = 'PKR';
  const CHARGER_ID = (chargerId || '').trim().toLowerCase();
  const is21kW =
    chargerModel?.toLowerCase().includes('21') ||
    chargerModel?.toLowerCase().includes('ac');
  const is30kWOnly = !is21kW && chargerModel?.toLowerCase().includes('30');
  const is240kW = !is21kW && (chargerModel?.toLowerCase().includes('240') || chargerModel?.toLowerCase().includes('220'));
  const is30kW =
    chargerModel?.toLowerCase().includes('30') ||
    is21kW;

  const {
    connector1,
    connector2,
    isGunAConnected,
    isGunBConnected,
    tariffRate: liveStationTariffRate,
    hardwareModel,
    powerLimits,
  } = useChargerLive(CHARGER_ID);

  const [selectedGun, setSelectedGun] = useState<1 | 2>(() => {
    if (connector2.status === 'Charging') return 2;
    if (connector1.status === 'Charging') return 1;
    return isGunBConnected && !isGunAConnected ? 2 : 1;
  });

  useEffect(() => {
    if (connector2.status === 'Charging' && connector1.status !== 'Charging') {
      setSelectedGun(2);
    } else if (connector1.status === 'Charging' && connector2.status !== 'Charging') {
      setSelectedGun(1);
    }
  }, [connector1.status, connector2.status]);

  const activeGunId: 1 | 2 = is30kW ? 1 : selectedGun;
  const currentConnector = activeGunId === 1 ? connector1 : connector2;
  const isCharging = currentConnector.status === 'Charging';

  const [limitMode, setLimitMode] = useState<LimitMode>('full');
  const [targetValue, setTargetValue] = useState<number>(100);
  const [customInput, setCustomInput] = useState<string>('');
  const [isCustom, setIsCustom] = useState<boolean>(false);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [limitSaving, setLimitSaving] = useState<boolean>(false);
  const [unlockLoading, setUnlockLoading] = useState<boolean>(false);
  const [isScheduleMode, setIsScheduleMode] = useState(false);
  const [schedStartHour, setSchedStartHour] = useState('20');
  const [schedStartMin, setSchedStartMin] = useState('00');
  const [useStopClock, setUseStopClock] = useState(false);
  const [schedStopHour, setSchedStopHour] = useState('02');
  const [schedStopMin, setSchedStopMin] = useState('00');
  const [schedSaving, setSchedSaving] = useState(false);
  const [pendingSchedules, setPendingSchedules] = useState<Record<string, any>>({});
  const syncedActiveTxRef = useRef<string | null>(null);

  useEffect(() => {
    if (!CHARGER_ID) return;
    let active = true;
    const loadSched = async () => {
      try {
        const res = await apiRequest<any>(`/api/chargers/${encodeURIComponent(CHARGER_ID)}/schedule`);
        if (active && res?.success) setPendingSchedules(res.schedules || {});
      } catch {}
    };
    loadSched();
    const t = setInterval(loadSched, 10000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [CHARGER_ID]);
  const [powerLoading, setPowerLoading] = useState<boolean>(false);
  const [selectedAcAmps, setSelectedAcAmps] = useState<number>(32);
  const [isCustomAcAmps, setIsCustomAcAmps] = useState<boolean>(false);
  const [customAcAmpsInput, setCustomAcAmpsInput] = useState<string>('');
  const [selectedDcKwByGun, setSelectedDcKwByGun] = useState<Record<number, number>>({});
  const [isCustomDcPower, setIsCustomDcPower] = useState<boolean>(false);
  const [customDcKwInput, setCustomDcKwInput] = useState<string>('');
  const [liveAccumulated, setLiveAccumulated] = useState<number>(0);

  useEffect(() => {
    const gLimit = powerLimits?.[String(activeGunId)];
    if (!gLimit) return;
    if (is21kW && gLimit.limitAmps) {
      setSelectedAcAmps(Number(gLimit.limitAmps));
    } else if (!is21kW && gLimit.limitKw) {
      setSelectedDcKwByGun((prev) => ({ ...prev, [activeGunId]: Number(gLimit.limitKw) }));
    }
  }, [powerLimits, activeGunId, is21kW]);

  useEffect(() => {
    const tx = currentConnector.activeTx;
    const txId = tx?.transactionId ? String(tx.transactionId) : null;
    if (!isCharging || !txId) {
      syncedActiveTxRef.current = null;
      return;
    }
    if (syncedActiveTxRef.current === `${activeGunId}:${txId}`) return;
    syncedActiveTxRef.current = `${activeGunId}:${txId}`;
    const mode = (tx?.limitMode as LimitMode) || 'full';
    setLimitMode(mode);
    if (mode !== 'full' && tx?.limitValue) {
      const numVal = Number(tx.limitValue);
      setTargetValue(numVal);
      setCustomInput(String(numVal));
      setIsCustom(!PRESETS[mode]?.includes(numVal));
    } else {
      setIsCustom(false);
    }
  }, [isCharging, activeGunId, currentConnector.activeTx]);

  const resolveScheduleWindow = () => {
    const now = new Date();
    const sH = Math.max(0, Math.min(23, parseInt(schedStartHour || '0', 10) || 0));
    const sM = Math.max(0, Math.min(59, parseInt(schedStartMin || '0', 10) || 0));
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), sH, sM, 0, 0);
    if (start.getTime() <= now.getTime()) {
      start.setDate(start.getDate() + 1);
    }

    let stop: Date | null = null;
    if (useStopClock) {
      const eH = Math.max(0, Math.min(23, parseInt(schedStopHour || '0', 10) || 0));
      const eM = Math.max(0, Math.min(59, parseInt(schedStopMin || '0', 10) || 0));
      stop = new Date(start.getFullYear(), start.getMonth(), start.getDate(), eH, eM, 0, 0);
      if (stop.getTime() <= start.getTime()) {
        stop.setDate(stop.getDate() + 1);
      }
    }
    return { start, stop };
  };

  const formatSchedDateTime = (d: Date) =>
    d.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

  const handleScheduleCharging = async () => {
    if (!CHARGER_ID) {
      Alert.alert('No Charger', 'Select a charger first.');
      return;
    }
    const { start, stop } = resolveScheduleWindow();
    const effectiveMode: LimitMode = is21kW && limitMode === 'soc' ? 'full' : limitMode;
    const finalVal =
      useStopClock || effectiveMode === 'full'
        ? null
        : isCustom
        ? Number(customInput)
        : targetValue;

    if (!useStopClock && effectiveMode !== 'full' && (!finalVal || finalVal <= 0)) {
      Alert.alert('Invalid Limit', 'Enter a valid stop condition value.');
      return;
    }

    setSchedSaving(true);
    const res = await scheduleChargingSession(CHARGER_ID, activeGunId, {
      startAtIso: start.toISOString(),
      stopAtIso: stop ? stop.toISOString() : null,
      limitMode: useStopClock ? 'time' : effectiveMode,
      limitValue: finalVal,
      userId: user?.uid || null,
      userEmail: user?.email || null,
    });
    setSchedSaving(false);

    if (res.success) {
      if (res.schedule) {
        setPendingSchedules((prev) => ({ ...prev, [String(activeGunId)]: res.schedule }));
      }
      Alert.alert(
        'Charging Scheduled',
        `Starts: ${formatSchedDateTime(start)}${stop ? `\nStops: ${formatSchedDateTime(stop)}` : ''}`
      );
      setIsScheduleMode(false);
    } else {
      Alert.alert('Schedule Failed', res.error || 'Could not schedule charging.');
    }
  };

  const handleCancelSchedule = async () => {
    if (!CHARGER_ID) return;
    setSchedSaving(true);
    const res = await cancelScheduledCharging(CHARGER_ID, activeGunId);
    setSchedSaving(false);
    if (res.success) {
      setPendingSchedules((prev) => {
        const next = { ...prev };
        delete next[String(activeGunId)];
        return next;
      });
    } else {
      Alert.alert('Cancel Failed', res.error || 'Could not cancel schedule.');
    }
  };

  const handleApplyActiveLimit = async () => {
    const finalVal = isCustom ? Number(customInput) : targetValue;
    if (limitMode !== 'full' && (!finalVal || finalVal <= 0)) {
      Alert.alert('Invalid Value', 'Enter a valid target limit.');
      return;
    }
    if (limitMode === 'soc' && (finalVal < 10 || finalVal > 100)) {
      Alert.alert('Invalid SoC', 'Target SoC must be between 10% and 100%.');
      return;
    }
    setLimitSaving(true);
    const res = await updateActiveSessionLimit(
      CHARGER_ID,
      activeGunId,
      limitMode,
      limitMode === 'full' ? null : finalVal
    );
    setLimitSaving(false);
    if (res.success) {
      const label =
        limitMode === 'full'
          ? 'Full (No limit)'
          : limitMode === 'soc'
          ? `${Math.round(finalVal)}% SoC`
          : limitMode === 'price'
          ? `${finalVal} ${currency}`
          : limitMode === 'energy'
          ? `${finalVal} total kWh`
          : `${finalVal} min`;
      Alert.alert('Stop Condition Updated', `Charger will stop at ${label}.`);
    } else {
      Alert.alert('Update Failed', res.error || 'Could not update stop condition.');
    }
  };

  const handleSelectPreset = (val: number) => {
    setIsCustom(false);
    setTargetValue(val);
    setCustomInput(String(val));
  };

  const handleChangeMode = (mode: LimitMode) => {
    setLimitMode(mode);
    setIsCustom(false);
    const defaultVal = PRESETS[mode][0];
    setTargetValue(defaultVal);
    setCustomInput(String(defaultVal));
  };

  const tel = currentConnector.telemetry || {};
  const isAcSinglePhase =
    is21kW &&
    String(hardwareModel || '').toLowerCase().includes('single') &&
    Number(tel.voltageL2 || 0) < 50 &&
    Number(tel.voltageL3 || 0) < 50;
  const acPowerPresets = isAcSinglePhase ? AC_SINGLE_PHASE_PRESETS : AC_THREE_PHASE_PRESETS;

  const formatAcDualPower = (amps: number) => {
    const kw1p = Number(((amps * 230) / 1000).toFixed(1));
    const kw3p = Number(((amps * 230 * 3) / 1000).toFixed(1));
    return isAcSinglePhase
      ? `1-Phase Car: ≈ ${kw1p} kW`
      : `1-Phase Car: ≈ ${kw1p} kW  |  3-Phase Car: ≈ ${kw3p} kW`;
  };

  const handleSelectAcPower = async (_kwLabel: string, amps: number) => {
    setIsCustomAcAmps(false);
    setSelectedAcAmps(amps);
    setPowerLoading(true);
    const res = await setAcPowerLimit(CHARGER_ID, activeGunId, amps, user);
    setPowerLoading(false);
    if (res.success) {
      if (Platform.OS !== 'web') {
        Alert.alert('Power Limit Saved', `Set to ${amps} A (${formatAcDualPower(amps)}) for all sessions.`);
      }
    } else {
      Alert.alert('Power Limit Failed', res.error || 'Charger rejected power limit.');
    }
  };

  const handleApplyCustomAcAmps = async () => {
    const amps = Math.round(Number(customAcAmpsInput));
    if (!Number.isFinite(amps) || amps < 6 || amps > 32) {
      Alert.alert('Invalid Current', 'Enter a valid current between 6 A and 32 A.');
      return;
    }
    await handleSelectAcPower(`${amps} A`, amps);
  };

  const dcPowerPresets = is30kWOnly ? DC_30KW_PRESETS : is240kW ? DC_240KW_PRESETS : DC_60KW_PRESETS;
  const defaultDcKw = dcPowerPresets[dcPowerPresets.length - 1];
  const activeDcKw = selectedDcKwByGun[activeGunId] ?? defaultDcKw;

  const handleSelectDcPower = async (kw: number, fromCustom = false) => {
    if (!fromCustom) setIsCustomDcPower(false);
    setSelectedDcKwByGun((prev) => ({ ...prev, [activeGunId]: kw }));
    setPowerLoading(true);
    const res = await setDcPowerLimit(CHARGER_ID, activeGunId, kw, user);
    setPowerLoading(false);
    if (res.success) {
      if (fromCustom) setIsCustomDcPower(false);
      if (Platform.OS !== 'web') {
        const gunLabel = is30kW ? '' : ` (Gun ${activeGunId === 1 ? 'A' : 'B'})`;
        Alert.alert('Power Limit Saved', `Set to ${kw} kW${gunLabel} for all sessions.`);
      }
    } else {
      Alert.alert('Power Limit Failed', res.error || 'Charger rejected power limit.');
    }
  };

  const handleApplyCustomDcPower = async () => {
    const val = Number(customDcKwInput);
    if (!Number.isFinite(val) || val < 5 || val > defaultDcKw) {
      Alert.alert('Invalid Power', `Enter a value between 5 and ${defaultDcKw} kW.`);
      return;
    }
    await handleSelectDcPower(Math.round(val), true);
  };

  const livePower = Number(tel.powerKw || 0);
  const liveVoltage = tel.voltage
    ? Math.round(Number(tel.voltage))
    : tel.voltageL1
    ? Math.round(Number(tel.voltageL1))
    : 0;
  const liveCurrent = Number(tel.currentL1 || 0);

  const effectiveTariffRate =
    Number(currentConnector.activeTx?.tariffRate) > 0
      ? Number(currentConnector.activeTx.tariffRate)
      : liveStationTariffRate && liveStationTariffRate > 0
      ? liveStationTariffRate
      : tariffRate && tariffRate > 0
      ? tariffRate
      : 125;

  const deliveredFromTx =
    Number(currentConnector.activeTx?.energyDeliveredKwh) ||
    (currentConnector.activeTx?.energyDeliveredWh
      ? Number((currentConnector.activeTx.energyDeliveredWh / 1000).toFixed(2))
      : 0);
  const mStart =
    currentConnector.activeTx?.meterStart !== undefined &&
    currentConnector.activeTx?.meterStart !== null &&
    Number(currentConnector.activeTx.meterStart) > 0
      ? Number(currentConnector.activeTx.meterStart)
      : null;
  const currentEnergyWh = tel.energyWh || (tel.energyKwh ? Math.round(Number(tel.energyKwh) * 1000) : null);
  const computedFromMeter =
    mStart !== null && currentEnergyWh !== null && currentEnergyWh >= mStart
      ? Math.max(0, (currentEnergyWh - mStart) / 1000)
      : 0;
  const baseEnergy = Math.max(deliveredFromTx, computedFromMeter);
  const sessionEnergyKwh = Number((baseEnergy + liveAccumulated).toFixed(2));

  const serverCost = Number(currentConnector.activeTx?.cost) || 0;
  const calculatedCost = Math.round(sessionEnergyKwh * effectiveTariffRate);
  const liveCost = Math.max(serverCost, calculatedCost).toLocaleString();
  const liveEnergy = sessionEnergyKwh;

  useEffect(() => {
    if (!isCharging || livePower <= 0) {
      setLiveAccumulated(0);
      return;
    }
    const timer = setInterval(() => {
      setLiveAccumulated((prev) => prev + livePower / 3600);
    }, 1000);
    return () => clearInterval(timer);
  }, [isCharging, livePower]);

  useEffect(() => {
    setLiveAccumulated(0);
  }, [tel.energyWh, tel.energyKwh]);

  const currentSoc = is21kW
    ? null
    : typeof tel.soc === 'number' && tel.soc > 0
    ? tel.soc
    : typeof currentConnector.activeTx?.soc === 'number' && currentConnector.activeTx.soc > 0
    ? currentConnector.activeTx.soc
    : typeof currentConnector.activeTx?.socCurrent === 'number' && currentConnector.activeTx.socCurrent > 0
    ? currentConnector.activeTx.socCurrent
    : null;

  useEffect(() => {
    if (is21kW && limitMode === 'soc') {
      setLimitMode('full');
      setIsCustom(false);
    }
  }, [is21kW, limitMode]);

  let targetKwh: number | null = null;
  if (limitMode === 'energy') {
    targetKwh = isCustom ? Number(customInput) || 20 : targetValue;
  } else if (limitMode === 'price') {
    const budget = isCustom ? Number(customInput) || 1000 : targetValue;
    targetKwh = effectiveTariffRate > 0 ? Number((budget / effectiveTariffRate).toFixed(1)) : 20;
  } else if (limitMode === 'time') {
    const mins = isCustom ? Number(customInput) || 60 : targetValue;
    targetKwh = Number(((11 * mins) / 60).toFixed(1));
  }

  const progressPercent =
    targetKwh && targetKwh > 0
      ? Math.min(100, Math.round((Number(liveEnergy) / targetKwh) * 100))
      : null;

  const autoStopSentRef = useRef<boolean>(false);
  const activeTxId = currentConnector.activeTx?.transactionId;

  useEffect(() => {
    autoStopSentRef.current = false;
  }, [activeTxId, isCharging]);

  useEffect(() => {
    if (!isCharging || !currentConnector.activeTx || autoStopSentRef.current) return;

    const rawCost = sessionEnergyKwh * effectiveTariffRate;
    const tx = currentConnector.activeTx;
    const targetPriceVal = tx.targetPrice || (tx.limitMode === 'price' ? tx.limitValue : null);
    const targetKwhVal = tx.targetKwh || (tx.limitMode === 'energy' ? tx.limitValue : null);

    if (
      (targetPriceVal && targetPriceVal > 0 && rawCost >= targetPriceVal) ||
      (targetKwhVal && targetKwhVal > 0 && sessionEnergyKwh >= targetKwhVal)
    ) {
      autoStopSentRef.current = true;
      stopChargingSession(CHARGER_ID, activeGunId, currentConnector.activeTx, user).then((res) => {
        if (res.success && Platform.OS !== 'web') {
          Alert.alert('Completed', 'Limit reached');
        }
      });
    }
  }, [isCharging, sessionEnergyKwh, effectiveTariffRate, currentConnector.activeTx, activeGunId, user, CHARGER_ID]);

  const handleStartCharging = async () => {
    if (currentConnector.status === 'Available') {
      Alert.alert('Plug in cable', `Gun ${activeGunId === 1 ? 'A' : 'B'}`);
      return;
    }

    setActionLoading(true);
    const limit: ChargingLimit = {
      mode: limitMode,
      targetValue: isCustom ? Number(customInput) || targetValue : targetValue,
      targetKwh,
    };

    const res = await startChargingSession(CHARGER_ID, activeGunId, limit, effectiveTariffRate, user);
    setActionLoading(false);

    if (!res.success) {
      Alert.alert('Error', res.error || 'Failed');
    }
  };

  const handleStopCharging = async () => {
    setActionLoading(true);
    const res = await stopChargingSession(CHARGER_ID, activeGunId, currentConnector.activeTx, user);
    setActionLoading(false);

    if (!res.success) {
      Alert.alert('Error', res.error || 'Failed');
    }
  };

  const handleUnlockGun = async () => {
    if (isCharging) {
      Alert.alert('Stop first', '', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Stop & Unlock',
          style: 'destructive',
          onPress: async () => {
            setActionLoading(true);
            const stopRes = await stopChargingSession(CHARGER_ID, activeGunId, currentConnector.activeTx, user);
            setActionLoading(false);
            if (stopRes.success) {
              setUnlockLoading(true);
              const unlockRes = await unlockConnector(CHARGER_ID, activeGunId, user);
              setUnlockLoading(false);
              if (!unlockRes.success) {
                Alert.alert('Error', unlockRes.error || 'Failed');
              }
            }
          },
        },
      ]);
      return;
    }

    setUnlockLoading(true);
    const res = await unlockConnector(CHARGER_ID, activeGunId, user);
    setUnlockLoading(false);

    if (res.success) {
      if (Platform.OS !== 'web') {
        Alert.alert('Unlocked', `Gun ${activeGunId === 1 ? 'A' : 'B'}`);
      }
    } else {
      Alert.alert('Error', res.error || 'Failed');
    }
  };

  const statusInfo = STATUS_DOTS[currentConnector.status] || STATUS_DOTS.Available;

  return (
    <SwipeableTabScreen
      currentTab="control"
      onRefresh={() =>
        apiRequest(`/api/status?chargerId=${encodeURIComponent(CHARGER_ID)}`).catch(() => {})
      }
    >
      <View style={styles.container}>
        {/* Unified Top Bar */}
        <View style={[styles.topBar, { paddingTop: headerTop }]}>
          <Text style={styles.topTitle}>Control</Text>
          <View style={styles.pill}>
            <Text style={styles.pillText}>
              {currency} {effectiveTariffRate}/kWh
            </Text>
          </View>
        </View>

        <PullScrollView
          contentContainerStyle={[styles.content, { paddingBottom: bottomDockInset }]}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Segmented Gun Switcher */}
          {!is30kW && (
            <View style={styles.segmentedBar}>
              {([1, 2] as const).map((g) => {
                const conn = g === 1 ? connector1 : connector2;
                const dot = (STATUS_DOTS[conn.status] || STATUS_DOTS.Available).color;
                const isActive = activeGunId === g;
                return (
                  <TouchableOpacity
                    key={g}
                    style={[styles.segmentBtn, isActive && styles.segmentBtnActive]}
                    onPress={() => setSelectedGun(g)}
                    activeOpacity={0.7}
                  >
                    <View style={[styles.dot, { backgroundColor: dot }]} />
                    <Text style={[styles.segmentText, isActive && styles.segmentTextActive]}>
                      Gun {g === 1 ? 'A' : 'B'}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {/* Minimalist Hero Metric */}
          <View style={styles.heroSection}>
            <View style={styles.statusPill}>
              <View style={[styles.dot, { backgroundColor: statusInfo.color }]} />
              <Text style={styles.statusPillText}>{statusInfo.label}</Text>
            </View>

            <View style={styles.priceRow}>
              <Text style={styles.priceValue}>{liveCost}</Text>
              <Text style={styles.priceCurr}>{currency}</Text>
            </View>

            {currentSoc !== null && (
              <View style={styles.socWrap}>
                <View style={styles.socRow}>
                  <Text style={styles.socLabel}>Battery</Text>
                  <Text style={styles.socVal}>{currentSoc}%</Text>
                </View>
                <View style={styles.trackBar}>
                  <View
                    style={[
                      styles.trackFill,
                      { width: `${Math.min(100, Math.max(0, currentSoc))}%`, backgroundColor: UI.green },
                    ]}
                  />
                </View>
              </View>
            )}

            <View style={styles.metricsStrip}>
              <View style={styles.metricCell}>
                <Text style={styles.metricVal}>{livePower.toFixed(1)}</Text>
                <Text style={styles.metricUnit}>kW</Text>
              </View>
              <View style={styles.stripDivider} />
              <View style={styles.metricCell}>
                <Text style={styles.metricVal}>{Number(liveEnergy).toFixed(2)}</Text>
                <Text style={styles.metricUnit}>kWh</Text>
              </View>
              <View style={styles.stripDivider} />
              <View style={styles.metricCell}>
                <Text style={styles.metricVal}>{liveCurrent.toFixed(1)}</Text>
                <Text style={styles.metricUnit}>A</Text>
              </View>
              <View style={styles.stripDivider} />
              <View style={styles.metricCell}>
                <Text style={styles.metricVal}>{liveVoltage}</Text>
                <Text style={styles.metricUnit}>V</Text>
              </View>
            </View>

            {isCharging && progressPercent !== null && (
              <View style={styles.trackBar}>
                <View
                  style={[
                    styles.trackFill,
                    { width: `${progressPercent}%`, backgroundColor: UI.blue },
                  ]}
                />
              </View>
            )}
          </View>

          <View style={styles.divider} />

          {/* Dynamic Per-Gun Power Control (AC 1-Phase/3-Phase & DC 30/60/240 kW) */}
          <GlassSurface style={styles.acPowerCard}>
            <View style={styles.acPowerHeader}>
              <Text style={styles.acPowerTitle}>Set Power</Text>
              <View style={styles.acPhasePill}>
                <Text style={styles.acPhasePillText}>
                  {is21kW
                    ? isAcSinglePhase
                      ? '1-Phase'
                      : '3-Phase'
                    : is30kW
                    ? 'DC'
                    : `Gun ${activeGunId === 1 ? 'A' : 'B'}`}
                </Text>
              </View>
            </View>
            <View style={styles.powerChipsRow}>
              {is21kW
                ? (
                  <>
                    {acPowerPresets.map((preset) => {
                      const isSelected = !isCustomAcAmps && selectedAcAmps === preset.amps;
                      return (
                        <TouchableOpacity
                          key={`${isAcSinglePhase ? '1p' : '3p'}-${preset.amps}`}
                          style={[styles.powerChip, isSelected && styles.chipActive, powerLoading && { opacity: 0.6 }]}
                          onPress={() => handleSelectAcPower(`${preset.amps} A`, preset.amps)}
                          disabled={powerLoading}
                          activeOpacity={0.7}
                        >
                          <Text style={[styles.chipText, isSelected && styles.chipTextActive]}>
                            {preset.amps} A
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                    <TouchableOpacity
                      style={[
                        styles.powerChip,
                        (isCustomAcAmps || !acPowerPresets.some((p) => p.amps === selectedAcAmps)) && styles.chipActive,
                        powerLoading && { opacity: 0.6 },
                      ]}
                      onPress={() => {
                        setIsCustomAcAmps((prev) => !prev);
                        setCustomAcAmpsInput(String(selectedAcAmps));
                      }}
                      disabled={powerLoading}
                      activeOpacity={0.7}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          (isCustomAcAmps || !acPowerPresets.some((p) => p.amps === selectedAcAmps)) && styles.chipTextActive,
                        ]}
                      >
                        {!acPowerPresets.some((p) => p.amps === selectedAcAmps) ? `${selectedAcAmps} A` : 'Custom'}
                      </Text>
                    </TouchableOpacity>
                  </>
                )
                : (
                  <>
                    {dcPowerPresets.map((kw) => {
                      const isSelected = !isCustomDcPower && activeDcKw === kw;
                      return (
                        <TouchableOpacity
                          key={`dc-${activeGunId}-${kw}`}
                          style={[styles.powerChip, isSelected && styles.chipActive, powerLoading && { opacity: 0.6 }]}
                          onPress={() => handleSelectDcPower(kw)}
                          disabled={powerLoading}
                          activeOpacity={0.7}
                        >
                          <Text style={[styles.chipText, isSelected && styles.chipTextActive]}>
                            {kw} kW
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                    <TouchableOpacity
                      style={[
                        styles.powerChip,
                        (isCustomDcPower || !dcPowerPresets.includes(activeDcKw)) && styles.chipActive,
                        powerLoading && { opacity: 0.6 },
                      ]}
                      onPress={() => {
                        setIsCustomDcPower((prev) => !prev);
                        setCustomDcKwInput(String(activeDcKw));
                      }}
                      disabled={powerLoading}
                      activeOpacity={0.7}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          (isCustomDcPower || !dcPowerPresets.includes(activeDcKw)) && styles.chipTextActive,
                        ]}
                      >
                        {!dcPowerPresets.includes(activeDcKw) ? `${activeDcKw} kW` : 'Custom'}
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
            </View>
            {is21kW && isCustomAcAmps && (
              <View style={styles.customPowerRow}>
                <TextInput
                  style={styles.customPowerInput}
                  keyboardType="numeric"
                  placeholder="6–32 A"
                  placeholderTextColor={UI.muted}
                  value={customAcAmpsInput}
                  onChangeText={setCustomAcAmpsInput}
                  autoFocus
                />
                <TouchableOpacity
                  style={[styles.customPowerBtn, powerLoading && { opacity: 0.6 }]}
                  onPress={handleApplyCustomAcAmps}
                  disabled={powerLoading}
                  activeOpacity={0.8}
                >
                  <Text style={styles.customPowerBtnText}>Set</Text>
                </TouchableOpacity>
              </View>
            )}
            {is21kW && (() => {
              const previewAmps = isCustomAcAmps && Number(customAcAmpsInput) >= 6 && Number(customAcAmpsInput) <= 32
                ? Math.round(Number(customAcAmpsInput))
                : selectedAcAmps;
              return (
                <Text style={[styles.acPowerHint, { marginTop: 8, color: UI.text }]}>
                  {previewAmps} A  •  {formatAcDualPower(previewAmps)}
                </Text>
              );
            })()}
            {!is21kW && isCustomDcPower && (
              <View style={styles.customPowerRow}>
                <TextInput
                  style={styles.customPowerInput}
                  keyboardType="numeric"
                  placeholder={`5–${defaultDcKw} kW`}
                  placeholderTextColor={UI.muted}
                  value={customDcKwInput}
                  onChangeText={setCustomDcKwInput}
                  autoFocus
                />
                <TouchableOpacity
                  style={[styles.customPowerBtn, powerLoading && { opacity: 0.6 }]}
                  onPress={handleApplyCustomDcPower}
                  disabled={powerLoading}
                  activeOpacity={0.8}
                >
                  <Text style={styles.customPowerBtnText}>Set</Text>
                </TouchableOpacity>
              </View>
            )}
            {powerLoading && (
              <View style={styles.acPowerLoadingRow}>
                <ActivityIndicator size="small" color={UI.text} />
                <Text style={styles.acPowerHint}>Applying limit...</Text>
              </View>
            )}
          </GlassSurface>

          {/* Stop Condition Selector (Available Before AND During Charging) */}
          <View style={styles.controlsGroup}>
            <View style={styles.segmentedBar}>
              {(['full', 'time', 'energy', 'price', ...(is21kW ? [] : ['soc'])] as LimitMode[]).map((mode) => {
                const labels: Record<LimitMode, string> = {
                  full: 'Full',
                  time: 'Time',
                  energy: 'kWh',
                  price: currency,
                  soc: 'SoC %',
                };
                const active = limitMode === mode;
                return (
                  <TouchableOpacity
                    key={mode}
                    style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                    onPress={() => handleChangeMode(mode)}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                      {labels[mode]}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {limitMode !== 'full' && (
              <View style={styles.presetsWrap}>
                <View style={styles.chipsRow}>
                  {PRESETS[limitMode].map((val) => {
                    const isSelected = !isCustom && targetValue === val;
                    const label =
                      limitMode === 'time'
                        ? `${val}m`
                        : limitMode === 'soc'
                        ? `${val}%`
                        : `${val}`;
                    return (
                      <TouchableOpacity
                        key={val}
                        style={[styles.chip, isSelected && styles.chipActive]}
                        onPress={() => handleSelectPreset(val)}
                        activeOpacity={0.7}
                      >
                        <Text style={[styles.chipText, isSelected && styles.chipTextActive]}>
                          {label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}

                  <TouchableOpacity
                    style={[styles.chip, isCustom && styles.chipActive]}
                    onPress={() => setIsCustom(true)}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.chipText, isCustom && styles.chipTextActive]}>
                      Custom
                    </Text>
                  </TouchableOpacity>
                </View>

                {isCustom && (
                  <TextInput
                    style={styles.customInput}
                    keyboardType="numeric"
                    placeholder={limitMode === 'soc' ? '10–100 %' : limitMode === 'energy' ? 'Total session kWh' : '0'}
                    placeholderTextColor={UI.muted}
                    value={customInput}
                    onChangeText={setCustomInput}
                    autoFocus
                  />
                )}
              </View>
            )}

            {!isCharging ? (
              <>
                {pendingSchedules?.[String(activeGunId)]?.status === 'pending' && (
                  <View style={styles.schedBanner}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={styles.schedBannerTitle}>
                        Scheduled · Gun {activeGunId === 2 ? 'B' : 'A'}
                      </Text>
                      <Text style={styles.schedBannerSub}>
                        Starts:{' '}
                        {formatSchedDateTime(
                          new Date(pendingSchedules[String(activeGunId)].startAtIso)
                        )}
                      </Text>
                      {pendingSchedules[String(activeGunId)].stopAtIso && (
                        <Text style={styles.schedBannerSub}>
                          Stops:{' '}
                          {formatSchedDateTime(
                            new Date(pendingSchedules[String(activeGunId)].stopAtIso)
                          )}
                        </Text>
                      )}
                    </View>
                    <TouchableOpacity
                      style={styles.schedCancelBtn}
                      onPress={handleCancelSchedule}
                      disabled={schedSaving}
                    >
                      <Text style={styles.schedCancelText}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                )}

                <View style={styles.segmentedBar}>
                  <TouchableOpacity
                    style={[styles.segmentBtn, !isScheduleMode && styles.segmentBtnActive]}
                    onPress={() => setIsScheduleMode(false)}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.segmentText, !isScheduleMode && styles.segmentTextActive]}>
                      Start Now
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.segmentBtn, isScheduleMode && styles.segmentBtnActive]}
                    onPress={() => setIsScheduleMode(true)}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.segmentText, isScheduleMode && styles.segmentTextActive]}>
                      Schedule
                    </Text>
                  </TouchableOpacity>
                </View>

                {isScheduleMode && (() => {
                  const { start, stop } = resolveScheduleWindow();
                  return (
                    <View style={styles.schedBox}>
                      <View style={styles.schedRow}>
                        <Text style={styles.schedLabel}>Start Time (24h)</Text>
                        <View style={styles.timeInputGroup}>
                          <TextInput
                            style={styles.timeInput}
                            keyboardType="numeric"
                            maxLength={2}
                            value={schedStartHour}
                            onChangeText={setSchedStartHour}
                            placeholder="20"
                          />
                          <Text style={styles.timeColon}>:</Text>
                          <TextInput
                            style={styles.timeInput}
                            keyboardType="numeric"
                            maxLength={2}
                            value={schedStartMin}
                            onChangeText={setSchedStartMin}
                            placeholder="00"
                          />
                        </View>
                      </View>

                      <View style={styles.schedRow}>
                        <TouchableOpacity
                          style={styles.stopClockToggle}
                          onPress={() => setUseStopClock(!useStopClock)}
                          activeOpacity={0.7}
                        >
                          <View
                            style={[
                              styles.checkbox,
                              useStopClock && styles.checkboxChecked,
                            ]}
                          />
                          <Text style={styles.schedLabel}>Stop at Clock Time</Text>
                        </TouchableOpacity>
                        {useStopClock && (
                          <View style={styles.timeInputGroup}>
                            <TextInput
                              style={styles.timeInput}
                              keyboardType="numeric"
                              maxLength={2}
                              value={schedStopHour}
                              onChangeText={setSchedStopHour}
                              placeholder="02"
                            />
                            <Text style={styles.timeColon}>:</Text>
                            <TextInput
                              style={styles.timeInput}
                              keyboardType="numeric"
                              maxLength={2}
                              value={schedStopMin}
                              onChangeText={setSchedStopMin}
                              placeholder="00"
                            />
                          </View>
                        )}
                      </View>

                      <Text style={styles.schedPreview}>
                        Starts {formatSchedDateTime(start)}
                        {stop ? `  →  Stops ${formatSchedDateTime(stop)}` : ''}
                      </Text>
                    </View>
                  );
                })()}

                <TouchableOpacity
                  style={[styles.primaryBtn, (actionLoading || schedSaving) && { opacity: 0.7 }]}
                  onPress={isScheduleMode ? handleScheduleCharging : handleStartCharging}
                  disabled={actionLoading || unlockLoading || schedSaving}
                  activeOpacity={0.8}
                >
                  {actionLoading || schedSaving ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {isScheduleMode ? 'Schedule Charging' : 'Start'}
                    </Text>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.secondaryBtn, unlockLoading && { opacity: 0.7 }]}
                  onPress={handleUnlockGun}
                  disabled={actionLoading || unlockLoading}
                  activeOpacity={0.7}
                >
                  {unlockLoading ? (
                    <ActivityIndicator color={UI.text} size="small" />
                  ) : (
                    <Text style={styles.secondaryBtnText}>Unlock</Text>
                  )}
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TouchableOpacity
                  style={[styles.primaryBtn, limitSaving && { opacity: 0.7 }]}
                  onPress={handleApplyActiveLimit}
                  disabled={limitSaving || actionLoading}
                  activeOpacity={0.8}
                >
                  {limitSaving ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Apply Stop Limit</Text>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.stopBtn, actionLoading && { opacity: 0.7 }]}
                  onPress={handleStopCharging}
                  disabled={actionLoading || unlockLoading}
                  activeOpacity={0.8}
                >
                  {actionLoading ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Stop</Text>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.secondaryBtn, unlockLoading && { opacity: 0.7 }]}
                  onPress={handleUnlockGun}
                  disabled={actionLoading || unlockLoading}
                  activeOpacity={0.7}
                >
                  {unlockLoading ? (
                    <ActivityIndicator color={UI.text} size="small" />
                  ) : (
                    <Text style={styles.secondaryBtnText}>Unlock</Text>
                  )}
                </TouchableOpacity>
              </>
            )}
          </View>
        </PullScrollView>
      </View>
    </SwipeableTabScreen>
  );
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
  pillText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  content: {
    padding: 16,
    paddingBottom: 112,
    gap: 16,
  },
  segmentedBar: {
    ...GLASS_SEGMENT_BAR,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 10,
    gap: 6,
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
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  heroSection: {
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  statusPill: {
    ...GLASS_PILL,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  statusPillText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  priceValue: {
    fontSize: 48,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -1.5,
    fontVariant: ['tabular-nums'],
  },
  priceCurr: {
    fontSize: 16,
    fontWeight: '600',
    color: UI.subtext,
  },
  socWrap: {
    width: '100%',
    gap: 6,
  },
  socRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  socLabel: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.subtext,
  },
  socVal: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  trackBar: {
    width: '100%',
    height: 4,
    backgroundColor: UI.surface,
    borderRadius: 2,
    overflow: 'hidden',
  },
  trackFill: {
    height: '100%',
    borderRadius: 2,
  },
  metricsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    backgroundColor: UI.surface,
    borderRadius: UI.radius,
    paddingVertical: 12,
    paddingHorizontal: 8,
  },
  metricCell: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    gap: 3,
  },
  metricVal: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  metricUnit: {
    fontSize: 11,
    fontWeight: '500',
    color: UI.subtext,
  },
  stripDivider: {
    width: UI.hairline,
    height: 16,
    backgroundColor: UI.border,
  },
  divider: {
    height: UI.hairline,
    backgroundColor: UI.border,
  },
  controlsGroup: {
    gap: 12,
  },
  presetsWrap: {
    gap: 10,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    ...GLASS_PILL,
    flexGrow: 1,
    minWidth: '18%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  powerChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  powerChip: {
    ...GLASS_PILL,
    flexBasis: '30%',
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  chipActive: {
    backgroundColor: UI.blue,
    borderColor: UI.blue,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  chipTextActive: {
    color: '#FFFFFF',
  },
  customInput: {
    ...GLASS_CARD,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 46,
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  primaryBtn: {
    backgroundColor: UI.blue,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtn: {
    backgroundColor: UI.red,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryBtn: {
    ...GLASS_CARD,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: UI.text,
    fontSize: 15,
    fontWeight: '600',
  },
  acPowerCard: {
    ...GLASS_CARD,
    padding: 14,
    gap: 10,
  },
  acPowerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  acPowerTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
  },
  acPhasePill: {
    backgroundColor: UI.surface,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: UI.pill,
  },
  acPhasePillText: {
    fontSize: 12,
    fontWeight: '600',
    color: UI.subtext,
  },
  acPowerLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  acPowerHint: {
    fontSize: 12,
    color: UI.subtext,
    fontWeight: '500',
  },
  customPowerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  customPowerInput: {
    flex: 1,
    backgroundColor: UI.surfaceStrong,
    borderWidth: 1,
    borderColor: UI.glassBorder,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 42,
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  customPowerBtn: {
    backgroundColor: UI.blue,
    borderRadius: 12,
    paddingHorizontal: 18,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  customPowerBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  schedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
    gap: 10,
  },
  schedBannerTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: UI.green,
  },
  schedBannerSub: {
    fontSize: 12,
    color: UI.text,
    fontWeight: '500',
  },
  schedCancelBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
  },
  schedCancelText: {
    fontSize: 12,
    fontWeight: '700',
    color: UI.red,
  },
  schedBox: {
    backgroundColor: 'rgba(15, 23, 42, 0.035)',
    borderRadius: 12,
    padding: 12,
    gap: 10,
    marginBottom: 10,
  },
  schedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  schedLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  timeInputGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  timeInput: {
    width: 44,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.12)',
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '700',
    color: UI.text,
  },
  timeColon: {
    fontSize: 16,
    fontWeight: '700',
    color: UI.subtext,
  },
  stopClockToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: UI.subtext,
    backgroundColor: '#FFFFFF',
  },
  checkboxChecked: {
    backgroundColor: UI.blue,
    borderColor: UI.blue,
  },
  schedPreview: {
    fontSize: 12,
    fontWeight: '600',
    color: UI.blue,
  },
});
