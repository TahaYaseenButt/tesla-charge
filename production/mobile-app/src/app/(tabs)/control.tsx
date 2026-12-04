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
  LimitMode,
  ChargingLimit,
} from '@/services/control';
import { apiRequest } from '@/config/api';
import { SwipeableTabScreen, PullScrollView } from '@/components/SwipeableTabScreen';
import { UI, useHeaderTopPadding } from '@/constants/theme';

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
};

export default function ControlScreen() {
  const headerTop = useHeaderTopPadding();
  const { chargerId, chargerModel, tariffRate, user } = useAuth();
  const currency = 'PKR';
  const CHARGER_ID = (chargerId || '').trim().toLowerCase();
  const is30kW = chargerModel?.toLowerCase().includes('30');

  const {
    connector1,
    connector2,
    isGunAConnected,
    isGunBConnected,
    tariffRate: liveStationTariffRate,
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
  const [unlockLoading, setUnlockLoading] = useState<boolean>(false);
  const [liveAccumulated, setLiveAccumulated] = useState<number>(0);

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

  const currentSoc =
    typeof tel.soc === 'number' && tel.soc > 0
      ? tel.soc
      : typeof currentConnector.activeTx?.soc === 'number' && currentConnector.activeTx.soc > 0
      ? currentConnector.activeTx.soc
      : typeof currentConnector.activeTx?.socCurrent === 'number' && currentConnector.activeTx.socCurrent > 0
      ? currentConnector.activeTx.socCurrent
      : null;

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
          contentContainerStyle={styles.content}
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

          {/* Action Controls */}
          {!isCharging ? (
            <View style={styles.controlsGroup}>
              <View style={styles.segmentedBar}>
                {(['full', 'time', 'energy', 'price'] as LimitMode[]).map((mode) => {
                  const labels: Record<LimitMode, string> = {
                    full: 'Full',
                    time: 'Time',
                    energy: 'kWh',
                    price: currency,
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
                          : limitMode === 'energy'
                          ? `${val}`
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
                      placeholder="0"
                      placeholderTextColor={UI.muted}
                      value={customInput}
                      onChangeText={setCustomInput}
                      autoFocus
                    />
                  )}
                </View>
              )}

              <TouchableOpacity
                style={[styles.primaryBtn, actionLoading && { opacity: 0.7 }]}
                onPress={handleStartCharging}
                disabled={actionLoading || unlockLoading}
                activeOpacity={0.8}
              >
                {actionLoading ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <Text style={styles.primaryBtnText}>Start</Text>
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
            </View>
          ) : (
            <View style={styles.controlsGroup}>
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
            </View>
          )}
        </PullScrollView>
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
    paddingBottom: 40,
    gap: 18,
  },
  segmentedBar: {
    flexDirection: 'row',
    backgroundColor: UI.surface,
    borderRadius: 10,
    padding: 3,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 8,
    gap: 6,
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
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  heroSection: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 6,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: UI.surface,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: UI.pill,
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
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: UI.pill,
    backgroundColor: UI.surface,
  },
  chipActive: {
    backgroundColor: UI.text,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  chipTextActive: {
    color: UI.bg,
  },
  customInput: {
    backgroundColor: UI.surface,
    borderRadius: 10,
    paddingHorizontal: 14,
    height: 44,
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  primaryBtn: {
    backgroundColor: UI.blue,
    height: 46,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtn: {
    backgroundColor: UI.red,
    height: 46,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryBtn: {
    backgroundColor: UI.surface,
    height: 46,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: UI.text,
    fontSize: 15,
    fontWeight: '600',
  },
});
