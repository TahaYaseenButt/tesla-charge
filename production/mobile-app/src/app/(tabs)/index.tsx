import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Platform,
  TouchableOpacity,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { Redirect, router } from 'expo-router';
import { subscribeToLiveStatus } from '@/config/api';
import { useAuth } from '@/config/auth';
import {
  getLocalChargerData,
  saveLocalChargerData,
  getLocalConnectorData,
  saveLocalConnectorData,
  saveLocalActiveTx,
  getLocalTransactions,
  mergeLocalTransaction,
} from '@/services/storage';
import { DashboardSkeleton } from '@/components/skeleton';
import { useSimulator } from '@/config/simulator';
import { SwipeableTabScreen } from '@/components/SwipeableTabScreen';
import { AnimatedMetricValue } from '@/components/motion/MotionGraphics';
import { UI, GLASS_CARD, GLASS_PILL, BottomTabInset, useHeaderTopPadding, useBottomDockInset } from '@/constants/theme';
import { GlassSurface } from '@/components/ui/GlassSurface';
import { LiquidSocBar } from '@/components/ChargingMotion';

const STATE_IMAGES = {
  idle: require('@/assets/images/states/state_idle.png'),
  left: require('@/assets/images/states/state_left.png'),
  right: require('@/assets/images/states/state_right.png'),
  both: require('@/assets/images/states/state_both.png'),
};

const STATE_IMAGES_21KW = {
  idle: require('@/assets/images/states/state_21kw_idle.png'),
  connected: require('@/assets/images/states/state_21kw_connected.png'),
};

const STATE_IMAGES_30KW = {
  idle: require('@/assets/images/states/state_30kw_idle.png'),
  connected: require('@/assets/images/states/state_30kw_connected.png'),
};

const STATE_IMAGES_240KW = {
  idle: require('@/assets/images/states/state_240kw_idle.png'),
  left: require('@/assets/images/states/state_240kw_left.png'),
  right: require('@/assets/images/states/state_240kw_right.png'),
  both: require('@/assets/images/states/state_240kw_both.png'),
};

type CarState = 'idle' | 'left' | 'right' | 'both';

const STATUS_CONFIG: Record<string, { color: string; label: string }> = {
  Charging: { color: UI.green, label: 'Charging' },
  Preparing: { color: UI.amber, label: 'Plugged' },
  SuspendedEV: { color: UI.subtext, label: 'Paused' },
  SuspendedEVSE: { color: UI.subtext, label: 'Paused' },
  Finishing: { color: UI.blue, label: 'Done' },
  Available: { color: UI.green, label: 'Ready' },
  Reserved: { color: UI.amber, label: 'Reserved' },
  Unavailable: { color: UI.muted, label: 'Offline' },
  Faulted: { color: UI.red, label: 'Fault' },
};

export const getStatusConfig = (status?: string) => {
  if (!status) return STATUS_CONFIG.Available;
  return STATUS_CONFIG[status] || { color: UI.subtext, label: String(status) };
};

export default function HomeScreen() {
  const headerTop = useHeaderTopPadding();
  const bottomDockInset = useBottomDockInset();
  const {
    chargerId: configuredId,
    chargerModel,
    isAuthenticated,
    isConfigured,
    isLoading: authLoading,
    user,
    tariffRate,
  } = useAuth();

  const CHARGER_ID = configuredId || '';

  const [chargerData, setChargerData] = useState<any>(null);
  const [connector1Data, setConnector1Data] = useState<any>(null);
  const [connector2Data, setConnector2Data] = useState<any>(null);
  const [activeTxData, setActiveTxData] = useState<any>(null);
  const [activeTx1Data, setActiveTx1Data] = useState<any>(null);
  const [activeTx2Data, setActiveTx2Data] = useState<any>(null);
  const [lastCompletedTx, setLastCompletedTx] = useState<any>(null);
  const [isIdentifying, setIsIdentifying] = useState(true);
  const [isServerReachable, setIsServerReachable] = useState<boolean | null>(null);
  const [isWebSocketConnected, setIsWebSocketConnected] = useState<boolean>(true);
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);
  const [liveAccumulatedA, setLiveAccumulatedA] = useState<number>(0);
  const [liveAccumulatedB, setLiveAccumulatedB] = useState<number>(0);

  const { isSimulating, gunA: simGunA, gunB: simGunB } = useSimulator();

  const prevStatus1Ref = useRef<string | null>(null);
  const prevStatus2Ref = useRef<string | null>(null);
  const prevActiveTxIdRef = useRef<string | null>(null);
  const isFirstSyncDoneRef = useRef<boolean>(false);
  const lastNotifiedProgressRef = useRef<{ [txId: string]: number }>({});
  const { width: winW, height: winH } = useWindowDimensions();
  const isLandscape = winW > winH;
  const mountTimeRef = useRef(Date.now());
  const initialResolvedRef = useRef(false);

  const resolveIdentification = useCallback(() => {
    if (initialResolvedRef.current) return;
    initialResolvedRef.current = true;
    const elapsed = Date.now() - mountTimeRef.current;
    const remaining = Math.max(0, 900 - elapsed);
    setTimeout(() => {
      setIsIdentifying(false);
    }, remaining);
  }, []);

  const consecutiveFailuresRef = useRef(0);

  useEffect(() => {
    const safetyTimer = setTimeout(() => {
      if (!initialResolvedRef.current) {
        setIsServerReachable((prev) => (prev === null ? false : prev));
        resolveIdentification();
      }
    }, 4500);
    return () => clearTimeout(safetyTimer);
  }, [resolveIdentification]);

  useEffect(() => {
    setChargerData(null);
    setConnector1Data(null);
    setConnector2Data(null);
    setActiveTxData(null);
    setActiveTx1Data(null);
    setActiveTx2Data(null);
    setLastCompletedTx(null);
    setIsWebSocketConnected(false);
    prevStatus1Ref.current = null;
    prevStatus2Ref.current = null;
    prevActiveTxIdRef.current = null;
    isFirstSyncDoneRef.current = false;

    if (!CHARGER_ID || !isAuthenticated) return;
    let isMounted = true;

    getLocalChargerData(CHARGER_ID).then((local) => {
      if (isMounted && local) setChargerData((prev: any) => prev || local);
    });
    getLocalConnectorData(CHARGER_ID, '1').then((d) => {
      if (isMounted && d) setConnector1Data((prev: any) => prev || d);
    });
    getLocalConnectorData(CHARGER_ID, '2').then((d) => {
      if (isMounted && d) setConnector2Data((prev: any) => prev || d);
    });
    getLocalTransactions(CHARGER_ID, user?.uid).then((list) => {
      if (isMounted && list && list.length > 0) {
        const valid = list.find((tx: any) => {
          const id = String(tx.transactionId || tx.id || '').trim();
          if (id === '275384' || id === '72089') return false;
          return Number(tx.energyDeliveredKwh) > 0 || Number(tx.energyDeliveredWh) > 0;
        });
        if (valid) setLastCompletedTx((prev: any) => prev || valid);
      }
    });

    const unsubscribe = subscribeToLiveStatus(
      CHARGER_ID,
      (data) => {
        if (!isMounted || !data) return;
        consecutiveFailuresRef.current = 0;
        setIsServerReachable(true);

        const live = data.live || {};
        const charger = data.charger || live.charger;
        if (charger) {
          setChargerData(charger);
          saveLocalChargerData(CHARGER_ID, charger);
        }

        if (typeof data.isConnected === 'boolean') {
          setIsWebSocketConnected(data.isConnected);
        } else if (charger?.status) {
          setIsWebSocketConnected(charger.status === 'Online');
        }

        const rawConnectors = data.connectors || live.connectors;
        const connectorsList = Array.isArray(rawConnectors)
          ? rawConnectors
          : Object.values(rawConnectors || {});
        const c1 = connectorsList.find((c: any) => Number(c.connectorId) === 1);
        const c2 = connectorsList.find((c: any) => Number(c.connectorId) === 2);

        if (c1) {
          setConnector1Data(c1);
          saveLocalConnectorData(CHARGER_ID, '1', c1);
          setActiveTx1Data(c1.activeTx && c1.status === 'Charging' ? c1.activeTx : null);
          prevStatus1Ref.current = c1.status;
        }

        if (c2) {
          setConnector2Data(c2);
          saveLocalConnectorData(CHARGER_ID, '2', c2);
          setActiveTx2Data(c2.activeTx && c2.status === 'Charging' ? c2.activeTx : null);
          prevStatus2Ref.current = c2.status;
        }

        const active =
          (c1?.status === 'Charging' && c1?.activeTx ? { ...c1.activeTx, connectorId: 1 } : null) ||
          (c2?.status === 'Charging' && c2?.activeTx ? { ...c2.activeTx, connectorId: 2 } : null) ||
          data.activeTransaction ||
          live.activeTransaction ||
          null;
        if (active && (c1?.status === 'Charging' || c2?.status === 'Charging') && (active.status === 'Charging' || Number(active.currentPowerKw || 0) > 0)) {
          setActiveTxData(active);
          saveLocalActiveTx(CHARGER_ID, active);
          const txIdStr = String(active.transactionId || active.transaction_id || active.id || '');
          const deliveredKwh = Number(active.energyDeliveredKwh || (active.energyDeliveredWh ? active.energyDeliveredWh / 1000 : 0)) || 0;
          if (!isFirstSyncDoneRef.current || (txIdStr && txIdStr !== prevActiveTxIdRef.current)) {
            isFirstSyncDoneRef.current = true;
            prevActiveTxIdRef.current = txIdStr;
            lastNotifiedProgressRef.current[txIdStr] = Math.floor(deliveredKwh / 10) * 10;
          }
        } else {
          isFirstSyncDoneRef.current = true;
          if (prevActiveTxIdRef.current) {
            delete lastNotifiedProgressRef.current[prevActiveTxIdRef.current];
            prevActiveTxIdRef.current = null;
          }
          setActiveTxData(null);
          saveLocalActiveTx(CHARGER_ID, null);
        }

        const completed = data.lastCompletedTx || live.lastCompletedTx;
        if (completed) {
          const doneId = String(completed.transaction_id || completed.transactionId || completed.id || '');
          if (doneId !== '275384' && doneId !== '72089') {
            const formatted: any = {
              id: doneId,
              transactionId: doneId,
              connectorId: completed.connector_id || completed.connectorId || 1,
              energyDeliveredKwh: completed.energy_kwh ?? completed.energyDeliveredKwh ?? 0,
              cost: completed.cost ?? 0,
              startTime: completed.start_time || completed.startTime,
              stopTime: completed.stop_time || completed.stopTime,
              status: completed.status || 'Completed',
              idTag: completed.id_tag || completed.idTag || '',
              socStart: typeof completed.socStart === 'number' ? completed.socStart : null,
              socStop: typeof completed.socStop === 'number' ? completed.socStop : null,
              socGained: typeof completed.socGained === 'number' ? completed.socGained : null,
            };
            if (completed.createdAt) formatted.createdAt = completed.createdAt;
            if (completed.updatedAt) formatted.updatedAt = completed.updatedAt;
            setLastCompletedTx(formatted);
            mergeLocalTransaction(CHARGER_ID, formatted, user?.uid);
          }
        }

        resolveIdentification();
      },
      () => {
        if (!isMounted) return;
        consecutiveFailuresRef.current += 1;
        if (consecutiveFailuresRef.current >= 6) {
          setIsServerReachable(false);
        }
        resolveIdentification();
      }
    );

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [CHARGER_ID, isAuthenticated, user?.uid, resolveIdentification, refreshTrigger]);

  const is21kW =
    chargerModel?.toLowerCase().includes('21') ||
    chargerModel?.toLowerCase().includes('ac') ||
    chargerData?.model?.toLowerCase().includes('21') ||
    chargerData?.model?.toLowerCase().includes('ac');

  const is30kW =
    !is21kW &&
    (chargerModel?.toLowerCase().includes('30') ||
      chargerData?.model?.toLowerCase().includes('30'));

  const isSingleGun = is21kW || is30kW;

  const CONNECTED_STATUS_LIST = ['Charging', 'Preparing', 'SuspendedEV', 'SuspendedEVSE', 'Finishing'];
  const rawStatus1 = isSimulating ? simGunA.status : connector1Data?.status || 'Available';
  const rawStatus2 = isSimulating ? simGunB.status : connector2Data?.status || 'Available';

  const isGunAPlugged = CONNECTED_STATUS_LIST.includes(rawStatus1);
  const isGunBPlugged = !isSingleGun && CONNECTED_STATUS_LIST.includes(rawStatus2);

  const offlineSinceRef = useRef<number | null>(null);
  const isChargerExplicitlyOffline =
    isWebSocketConnected === false ||
    String(chargerData?.status || '').toLowerCase() === 'offline';

  if (isChargerExplicitlyOffline) {
    if (!offlineSinceRef.current) offlineSinceRef.current = Date.now();
  } else {
    offlineSinceRef.current = null;
  }

  const isPowerLossTimeout =
    Boolean(isChargerExplicitlyOffline && offlineSinceRef.current && Date.now() - offlineSinceRef.current >= 180000);

  const isDataStreamInterrupted =
    !isSimulating && isChargerExplicitlyOffline && !isPowerLossTimeout;

  const isChargerStatusAlive = () => {
    const s = String(chargerData?.status || '').toLowerCase();
    return ['online', 'available', 'charging', 'preparing', 'suspendedev', 'suspendedevse'].includes(s);
  };

  const isAnyGunActivelyCharging =
    !isPowerLossTimeout &&
    (connector1Data?.status === 'Charging' || connector2Data?.status === 'Charging');

  const isOnline =
    isSimulating ||
    isAnyGunActivelyCharging ||
    (isServerReachable !== false &&
      !isChargerExplicitlyOffline &&
      (isWebSocketConnected === true || isChargerStatusAlive() || Boolean(chargerData?.isOnline)));

  const status1 = isOnline ? rawStatus1 : 'Unavailable';
  const status2 = isOnline && !isSingleGun ? rawStatus2 : 'Unavailable';

  const isGunAConnected = isOnline && isGunAPlugged;
  const isGunBConnected = isOnline && isGunBPlugged;
  const bothConnected = isOnline && !isSingleGun && isGunAConnected && isGunBConnected;

  const is240kW =
    !isSingleGun &&
    (chargerModel?.toLowerCase().includes('240') ||
      chargerModel?.toLowerCase().includes('220') ||
      chargerModel === 'DC_EVSE' ||
      chargerData?.model?.toLowerCase().includes('240') ||
      chargerData?.model?.toLowerCase().includes('220') ||
      chargerData?.model === 'DC_EVSE');

  let heroImageSource: any;
  if (!isOnline) {
    heroImageSource = is21kW
      ? STATE_IMAGES_21KW.idle
      : is30kW
      ? STATE_IMAGES_30KW.idle
      : is240kW
      ? STATE_IMAGES_240KW.idle
      : STATE_IMAGES.idle;
  } else if (is21kW) {
    heroImageSource = isGunAConnected ? STATE_IMAGES_21KW.connected : STATE_IMAGES_21KW.idle;
  } else if (is30kW) {
    heroImageSource = isGunAConnected ? STATE_IMAGES_30KW.connected : STATE_IMAGES_30KW.idle;
  } else {
    let carState: CarState = 'idle';
    if (bothConnected) carState = 'both';
    else if (isGunAConnected) carState = 'left';
    else if (isGunBConnected) carState = 'right';
    const imgSet = is240kW ? STATE_IMAGES_240KW : STATE_IMAGES;
    heroImageSource = imgSet[carState];
  }
  const safeHeroImage =
    heroImageSource ||
    (is21kW ? STATE_IMAGES_21KW.idle : is30kW ? STATE_IMAGES_30KW.idle : STATE_IMAGES.idle);

  const baseThemeA = getStatusConfig(status1);
  const baseThemeB = getStatusConfig(status2);
  const themeA =
    isDataStreamInterrupted && status1 === 'Charging'
      ? { color: UI.amber, label: 'Syncing' }
      : baseThemeA;
  const themeB =
    isDataStreamInterrupted && status2 === 'Charging'
      ? { color: UI.amber, label: 'Syncing' }
      : baseThemeB;

  const tel1 = connector1Data?.telemetry;
  const powerA = isSimulating ? simGunA.powerKw : Number(tel1?.powerKw || 0);
  const voltageA = isSimulating
    ? simGunA.voltage
    : tel1?.voltage
    ? Math.round(Number(tel1.voltage))
    : tel1?.voltageL1
    ? Math.round(Number(tel1.voltageL1))
    : 0;
  const currentA = isSimulating ? simGunA.current : Number(tel1?.currentL1 || 0);

  const isTxForGunA = (tx: any) => tx && Number(tx.connectorId || tx.connector_id) === 1;
  const isTxForGunB = (tx: any) => tx && Number(tx.connectorId || tx.connector_id) === 2;

  const txA =
    status1 === 'Charging'
      ? activeTx1Data || connector1Data?.activeTx || (isTxForGunA(activeTxData) ? activeTxData : null)
      : null;
  const serverCostA = Number(txA?.cost) || (isTxForGunA(activeTxData) ? Number(activeTxData?.cost) : 0) || 0;
  const serverEnergyA =
    Number(txA?.energyDeliveredKwh) ||
    (txA?.energyDeliveredWh ? Number((txA.energyDeliveredWh / 1000).toFixed(2)) : 0) ||
    (isTxForGunA(activeTxData)
      ? Number(activeTxData?.energyDeliveredKwh) || Number(activeTxData?.energyDeliveredWh) / 1000 || 0
      : 0);
  const mStartA =
    txA?.meterStart !== undefined && txA?.meterStart !== null && Number(txA.meterStart) > 0
      ? Number(txA.meterStart)
      : null;
  const currentEnergyWhA = tel1?.energyWh || (tel1?.energyKwh ? Math.round(Number(tel1.energyKwh) * 1000) : null);
  const computedA =
    mStartA !== null && currentEnergyWhA !== null && currentEnergyWhA >= mStartA
      ? Math.max(0, (currentEnergyWhA - mStartA) / 1000)
      : 0;
  const baseEnergyA = Math.max(serverEnergyA, computedA);
  const sessionEnergyA = isSimulating ? simGunA.energyKwh : baseEnergyA + liveAccumulatedA;
  const energyA = isOnline ? (isSimulating ? simGunA.energyKwh.toFixed(2) : sessionEnergyA.toFixed(2)) : '0.00';

  const tel2 = isOnline ? connector2Data?.telemetry : null;
  const powerB = isOnline && !isSingleGun ? (isSimulating ? simGunB.powerKw : Number(tel2?.powerKw || 0)) : 0;
  const voltageB =
    isOnline && !isSingleGun
      ? isSimulating
        ? simGunB.voltage
        : tel2?.voltage
        ? Math.round(Number(tel2.voltage))
        : tel2?.voltageL1
        ? Math.round(Number(tel2.voltageL1))
        : 0
      : 0;
  const currentB = isOnline && !isSingleGun ? (isSimulating ? simGunB.current : Number(tel2?.currentL1 || 0)) : 0;

  const txB =
    status2 === 'Charging'
      ? activeTx2Data || connector2Data?.activeTx || (isTxForGunB(activeTxData) ? activeTxData : null)
      : null;
  const serverCostB = Number(txB?.cost) || (isTxForGunB(activeTxData) ? Number(activeTxData?.cost) : 0) || 0;
  const serverEnergyB =
    Number(txB?.energyDeliveredKwh) ||
    (txB?.energyDeliveredWh ? Number((txB.energyDeliveredWh / 1000).toFixed(2)) : 0) ||
    (isTxForGunB(activeTxData)
      ? Number(activeTxData?.energyDeliveredKwh) || Number(activeTxData?.energyDeliveredWh) / 1000 || 0
      : 0);
  const mStartB =
    txB?.meterStart !== undefined && txB?.meterStart !== null && Number(txB.meterStart) > 0
      ? Number(txB.meterStart)
      : null;
  const currentEnergyWhB = tel2?.energyWh || (tel2?.energyKwh ? Math.round(Number(tel2.energyKwh) * 1000) : null);
  const computedB =
    mStartB !== null && currentEnergyWhB !== null && currentEnergyWhB >= mStartB
      ? Math.max(0, (currentEnergyWhB - mStartB) / 1000)
      : 0;
  const baseEnergyB = Math.max(serverEnergyB, computedB);
  const sessionEnergyB = isSimulating ? simGunB.energyKwh : baseEnergyB + liveAccumulatedB;
  const energyB = isOnline ? (isSimulating ? simGunB.energyKwh.toFixed(2) : sessionEnergyB.toFixed(2)) : '0.00';

  const totalPower = isSingleGun ? Number(powerA).toFixed(1) : (powerA + powerB).toFixed(1);

  const rateA =
    Number(txA?.tariffRate) > 0
      ? Number(txA.tariffRate)
      : chargerData?.tariffRate && Number(chargerData.tariffRate) > 0
      ? Number(chargerData.tariffRate)
      : tariffRate && tariffRate > 0
      ? tariffRate
      : 125;

  const rateB =
    Number(txB?.tariffRate) > 0
      ? Number(txB.tariffRate)
      : chargerData?.tariffRate && Number(chargerData.tariffRate) > 0
      ? Number(chargerData.tariffRate)
      : tariffRate && tariffRate > 0
      ? tariffRate
      : 125;

  const curr = 'PKR';
  const costA = isSimulating
    ? Math.round(simGunA.cost).toString()
    : Math.max(serverCostA, Math.round(sessionEnergyA * rateA)).toString();
  const costB = isSimulating
    ? Math.round(simGunB.cost).toString()
    : Math.max(serverCostB, Math.round(sessionEnergyB * rateB)).toString();

  const totalCost = isSimulating
    ? Math.round(simGunA.cost + simGunB.cost).toLocaleString()
    : Math.round(Number(costA) + (isSingleGun ? 0 : Number(costB))).toLocaleString();

  const lastSessionKwh =
    Number(lastCompletedTx?.energyDeliveredKwh) ||
    (Number(lastCompletedTx?.energyDeliveredWh) ? Number(lastCompletedTx.energyDeliveredWh) / 1000 : 0);
  const lastSessionRate =
    Number(lastCompletedTx?.tariffRate) ||
    (chargerData?.tariffRate && Number(chargerData.tariffRate) > 0 ? Number(chargerData.tariffRate) : 125);
  const lastSessionCost =
    Number(lastCompletedTx?.cost) > 0
      ? Math.round(Number(lastCompletedTx.cost))
      : Math.round(lastSessionKwh * lastSessionRate);

  const lastDiffMs =
    lastCompletedTx?.startTime && lastCompletedTx?.stopTime
      ? new Date(lastCompletedTx.stopTime).getTime() - new Date(lastCompletedTx.startTime).getTime()
      : 0;
  const lastDurationMin = lastDiffMs > 0 ? Math.max(1, Math.round(lastDiffMs / 60000)) : null;

  useEffect(() => {
    const isChargingA = isOnline && isGunAConnected && status1 === 'Charging' && powerA > 0;
    const isChargingB = isOnline && !isSingleGun && isGunBConnected && status2 === 'Charging' && powerB > 0;

    if (!isChargingA && !isChargingB) {
      setLiveAccumulatedA(0);
      setLiveAccumulatedB(0);
      return;
    }

    const timer = setInterval(() => {
      if (isChargingA) setLiveAccumulatedA((prev) => prev + powerA / 3600);
      if (isChargingB) setLiveAccumulatedB((prev) => prev + powerB / 3600);
    }, 1000);

    return () => clearInterval(timer);
  }, [isOnline, isGunAConnected, isGunBConnected, status1, status2, powerA, powerB, isSingleGun]);

  useEffect(() => {
    setLiveAccumulatedA(0);
  }, [tel1?.energyWh, tel1?.energyKwh]);

  useEffect(() => {
    setLiveAccumulatedB(0);
  }, [tel2?.energyWh, tel2?.energyKwh]);

  useEffect(() => {
    if (!isPowerLossTimeout) return;
    const candidate = activeTxData || activeTx1Data || activeTx2Data;
    if (candidate && (candidate.transactionId || candidate.id)) {
      const doneId = String(candidate.transactionId || candidate.id).trim();
      const kwh =
        Number(candidate.energyDeliveredKwh) ||
        (Number(candidate.energyDeliveredWh) ? Number(candidate.energyDeliveredWh) / 1000 : 0);
      if (doneId && kwh > 0) {
        const stopIso = candidate.lastTelemetryAt || candidate.updatedAt || new Date().toISOString();
        const socStartVal = typeof candidate.socStart === 'number' && candidate.socStart > 0 ? candidate.socStart : null;
        const socStopVal =
          typeof candidate.socCurrent === 'number' && candidate.socCurrent > 0
            ? candidate.socCurrent
            : typeof candidate.soc === 'number' && candidate.soc > 0
            ? candidate.soc
            : null;
        const finalized: any = {
          ...candidate,
          id: doneId,
          transactionId: candidate.transactionId || doneId,
          status: 'Completed',
          reason: 'PowerLoss',
          energyDeliveredKwh: kwh,
          cost: Number(candidate.cost) || Math.round(kwh * 125),
          socStart: socStartVal,
          socStop: socStopVal,
          socGained:
            socStartVal && socStopVal && socStopVal >= socStartVal
              ? Number((socStopVal - socStartVal).toFixed(1))
              : null,
          stopTime: candidate.stopTime || stopIso,
          updatedAt: stopIso,
        };
        setLastCompletedTx(finalized);
        mergeLocalTransaction(CHARGER_ID, finalized, user?.uid);
      }
      setActiveTxData(null);
      setActiveTx1Data(null);
      setActiveTx2Data(null);
      saveLocalActiveTx(CHARGER_ID, null);
    }
  }, [isPowerLossTimeout, activeTxData, activeTx1Data, activeTx2Data, CHARGER_ID, user?.uid]);

  const rawSocA = isSimulating
    ? simGunA.soc
    : Number(tel1?.soc) > 0
    ? Number(tel1.soc)
    : Number(txA?.socCurrent) > 0
    ? Number(txA.socCurrent)
    : Number(txA?.soc) > 0
    ? Number(txA.soc)
    : isTxForGunA(activeTxData) && Number(activeTxData?.socCurrent) > 0
    ? Number(activeTxData.socCurrent)
    : isTxForGunA(activeTxData) && Number(activeTxData?.soc) > 0
    ? Number(activeTxData.soc)
    : null;
  const activeSocA = typeof rawSocA === 'number' && rawSocA > 0 && rawSocA <= 100 ? Math.round(rawSocA) : null;

  const rawSocB = isSimulating
    ? simGunB.soc
    : Number(tel2?.soc) > 0
    ? Number(tel2.soc)
    : Number(txB?.socCurrent) > 0
    ? Number(txB.socCurrent)
    : Number(txB?.soc) > 0
    ? Number(txB.soc)
    : isTxForGunB(activeTxData) && Number(activeTxData?.socCurrent) > 0
    ? Number(activeTxData.socCurrent)
    : isTxForGunB(activeTxData) && Number(activeTxData?.soc) > 0
    ? Number(activeTxData.soc)
    : null;
  const activeSocB = typeof rawSocB === 'number' && rawSocB > 0 && rawSocB <= 100 ? Math.round(rawSocB) : null;

  const isCarAAttached =
    isOnline &&
    (isGunAConnected || Number(powerA) > 0 || status1 === 'Charging' || status1 === 'Preparing' || Boolean(txA));
  const isCarBAttached =
    isOnline &&
    !isSingleGun &&
    (isGunBConnected || Number(powerB) > 0 || status2 === 'Charging' || status2 === 'Preparing' || Boolean(txB));

  const bothCarsAttached = isOnline && isCarAAttached && isCarBAttached;
  const onlyCarAAttached = isOnline && isCarAAttached && !isCarBAttached;
  const onlyCarBAttached = isOnline && isCarBAttached && !isCarAAttached;

  const hasSocA = !is21kW && typeof activeSocA === 'number' && activeSocA > 0;
  const hasSocB = !is21kW && typeof activeSocB === 'number' && activeSocB > 0;

  if (authLoading) return <DashboardSkeleton isSingleGun={isSingleGun} />;
  if (!isAuthenticated) return <Redirect href="/login" />;
  if (!isConfigured || !CHARGER_ID) return <Redirect href="/setup" />;
  if (isIdentifying) return <DashboardSkeleton isSingleGun={isSingleGun} />;

  const renderSingleGunPanel = (
    gunTitle: string,
    theme: { color: string; label: string },
    cost: string,
    hasSoc: boolean,
    soc: number | null,
    power: number,
    energy: string,
    current: number,
    voltage: number
  ) => (
    <View style={styles.singlePanel}>
      <View style={styles.statusPill}>
        <View style={[styles.dot, { backgroundColor: theme.color }]} />
        <Text style={styles.statusPillText}>
          {gunTitle} · {theme.label}
        </Text>
      </View>

      <View style={styles.duoRow}>
        <View style={styles.duoCol}>
          <View style={styles.valRow}>
            <AnimatedMetricValue style={styles.heroVal} value={Number(cost).toLocaleString()} />
            <Text style={styles.heroUnit}>{curr}</Text>
          </View>
        </View>

        {!is21kW && (
          <>
            <View style={styles.duoDivider} />

            <View style={styles.duoCol}>
              <View style={styles.valRow}>
                <Text style={styles.heroVal}>{hasSoc ? soc : '--'}</Text>
                <Text style={styles.heroUnit}>%</Text>
              </View>
            </View>
          </>
        )}
      </View>

      {hasSoc && (
        <LiquidSocBar soc={soc || 0} isCharging={theme.label === 'Charging'} height={5} />
      )}

      <View style={styles.metricsStrip}>
        <View style={styles.metricCell}>
          <Text style={styles.metricVal}>{Number(power).toFixed(1)}</Text>
          <Text style={styles.metricUnit}>kW</Text>
        </View>
        <View style={styles.stripDivider} />
        <View style={styles.metricCell}>
          <Text style={styles.metricVal}>{energy}</Text>
          <Text style={styles.metricUnit}>kWh</Text>
        </View>
        <View style={styles.stripDivider} />
        <View style={styles.metricCell}>
          <Text style={styles.metricVal}>{Number(current).toFixed(1)}</Text>
          <Text style={styles.metricUnit}>A</Text>
        </View>
        <View style={styles.stripDivider} />
        <View style={styles.metricCell}>
          <Text style={styles.metricVal}>{voltage}</Text>
          <Text style={styles.metricUnit}>V</Text>
        </View>
      </View>
    </View>
  );

  const ratedPowerLabel = is21kW ? '21 kW AC' : is30kW ? '30 kW' : is240kW ? '240 kW' : '60 kW';
  const liveHeadlineStatus = !isOnline
    ? { color: UI.red, label: 'Offline' }
    : bothCarsAttached || onlyCarAAttached || onlyCarBAttached
    ? { color: UI.green, label: 'Active' }
    : { color: UI.green, label: 'Ready' };

  return (
    <SwipeableTabScreen
      currentTab="index"
      onRefresh={() => {
        setRefreshTrigger((prev) => prev + 1);
      }}
    >
      <View style={styles.container}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[styles.body, { flexGrow: 1, paddingTop: headerTop, paddingBottom: bottomDockInset }]}
          showsVerticalScrollIndicator={false}
        >
          {/* Unified Hero Stage: Inline Glass Pill + Charger Image + Gun Pills */}
          <View style={styles.heroChargerContainer}>
            <GlassSurface intensity="clear" style={styles.heroSpecsRow}>
              <View style={styles.specStatusRow}>
                <View
                  style={[
                    styles.dot,
                    {
                      backgroundColor:
                        isServerReachable === false
                          ? UI.amber
                          : isOnline
                          ? UI.green
                          : UI.red,
                    },
                  ]}
                />
                <Text style={styles.heroSpecText}>{CHARGER_ID}</Text>
              </View>
              <View style={styles.heroSpecDot} />
              <Text style={styles.heroSpecText}>{ratedPowerLabel}</Text>
              <View style={styles.heroSpecDot} />
              <Text style={styles.heroSpecText}>
                {Math.round(Number(chargerData?.tariffRate || tariffRate || 125))} {curr}/kWh
              </Text>
              {!isOnline && (
                <>
                  <View style={styles.heroSpecDot} />
                  <Text style={[styles.heroSpecText, { color: isServerReachable === false ? UI.amber : UI.red }]}>
                    {isServerReachable === false ? 'Server Offline' : 'Offline'}
                  </Text>
                </>
              )}
            </GlassSurface>

            <Image
              source={safeHeroImage}
              style={[
                styles.heroChargerImage,
                isLandscape && { maxHeight: Math.min(220, winH * 0.4) },
                !isOnline && { opacity: 0.65 },
              ]}
              contentFit="contain"
              allowDownscaling={false}
              transition={120}
            />

            {!bothCarsAttached && !onlyCarAAttached && !onlyCarBAttached && (
              <View style={styles.heroGunsRow}>
                <GlassSurface interactive intensity="clear" style={styles.heroGunPill}>
                  <TouchableOpacity
                    style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%' }}
                    onPress={() => isOnline && router.push('/(tabs)/control')}
                    activeOpacity={0.75}
                  >
                    <View style={[styles.dot, { backgroundColor: isOnline ? themeA.color : UI.muted }]} />
                    <Text style={styles.gunCardName}>Gun A</Text>
                    <Text style={styles.heroGunSub}>
                      {isOnline ? `${themeA.label} · ${Number(powerA).toFixed(1)} kW` : 'Offline'}
                    </Text>
                  </TouchableOpacity>
                </GlassSurface>
                {!isSingleGun && (
                  <GlassSurface interactive intensity="clear" style={styles.heroGunPill}>
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%' }}
                      onPress={() => isOnline && router.push('/(tabs)/control')}
                      activeOpacity={0.75}
                    >
                      <View style={[styles.dot, { backgroundColor: isOnline ? themeB.color : UI.muted }]} />
                      <Text style={styles.gunCardName}>Gun B</Text>
                      <Text style={styles.heroGunSub}>
                        {isOnline ? `${themeB.label} · ${Number(powerB).toFixed(1)} kW` : 'Offline'}
                      </Text>
                    </TouchableOpacity>
                  </GlassSurface>
                )}
              </View>
            )}
          </View>

          <View style={styles.bottomDashboard}>
            {!isOnline ? (
              <GlassSurface style={styles.standbyUnifiedCard}>
                {lastSessionCost > 0 && (
                  <TouchableOpacity
                    style={styles.standbySessionRow}
                    onPress={() => router.push('/(tabs)/history')}
                    activeOpacity={0.7}
                  >
                    <View>
                      <Text style={styles.lastSessionLabel}>Last session</Text>
                      <Text style={styles.lastSessionMeta}>
                        {lastSessionKwh.toFixed(1)} kWh{lastDurationMin ? ` · ${lastDurationMin}m` : ''}
                      </Text>
                    </View>
                    <View style={styles.valRow}>
                      <Text style={styles.lastSessionVal}>{Number(lastSessionCost).toLocaleString()}</Text>
                      <Text style={styles.lastSessionCurr}>{curr}</Text>
                    </View>
                  </TouchableOpacity>
                )}
                {lastSessionCost > 0 && <View style={styles.cardHairline} />}
                <View style={styles.quickActionsRow}>
                  <TouchableOpacity
                    onPress={() => {
                      consecutiveFailuresRef.current = 0;
                      setIsServerReachable(null);
                      setIsWebSocketConnected(true);
                      setRefreshTrigger((prev) => prev + 1);
                    }}
                    style={styles.quickPrimaryBtn}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.quickPrimaryText}>Retry</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => router.push('/(tabs)/history')}
                    style={styles.quickSecondaryBtn}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.quickSecondaryText}>History</Text>
                  </TouchableOpacity>
                </View>
              </GlassSurface>
            ) : bothCarsAttached ? (
              <View style={styles.dualPanel}>
                <View style={styles.dualColumns}>
                  {/* Gun A */}
                  <View style={styles.dualCol}>
                    <View style={styles.statusPillSmall}>
                      <View style={[styles.dot, { backgroundColor: themeA.color }]} />
                      <Text style={styles.statusPillSmallText} numberOfLines={1}>
                        Gun A · {themeA.label}
                      </Text>
                    </View>

                    <View style={styles.dualHeroRow}>
                      <View style={styles.valRow}>
                        <AnimatedMetricValue style={styles.dualHeroVal} value={Number(costA).toLocaleString()} />
                        <Text style={styles.dualHeroUnit}>{curr}</Text>
                      </View>
                      <Text style={styles.dualHeroVal}>{hasSocA ? `${activeSocA}%` : '--'}</Text>
                    </View>

                    {hasSocA && (
                      <View style={styles.dualTrack}>
                        <View
                          style={[
                            styles.trackFill,
                            { width: `${Math.min(100, Math.max(0, activeSocA || 0))}%`, backgroundColor: UI.green },
                          ]}
                        />
                      </View>
                    )}

                    <View style={styles.dualStrip}>
                      <Text style={styles.dualStripText}>
                        {Number(powerA).toFixed(1)} kW · {energyA} kWh
                      </Text>
                      <Text style={styles.dualStripSub}>
                        {Number(currentA).toFixed(0)} A · {voltageA} V
                      </Text>
                    </View>
                  </View>

                  <View style={styles.dualVerticalDivider} />

                  {/* Gun B */}
                  <View style={styles.dualCol}>
                    <View style={styles.statusPillSmall}>
                      <View style={[styles.dot, { backgroundColor: themeB.color }]} />
                      <Text style={styles.statusPillSmallText} numberOfLines={1}>
                        Gun B · {themeB.label}
                      </Text>
                    </View>

                    <View style={styles.dualHeroRow}>
                      <View style={styles.valRow}>
                        <AnimatedMetricValue style={styles.dualHeroVal} value={Number(costB).toLocaleString()} />
                        <Text style={styles.dualHeroUnit}>{curr}</Text>
                      </View>
                      <Text style={styles.dualHeroVal}>{hasSocB ? `${activeSocB}%` : '--'}</Text>
                    </View>

                    {hasSocB && (
                      <View style={styles.dualTrack}>
                        <View
                          style={[
                            styles.trackFill,
                            { width: `${Math.min(100, Math.max(0, activeSocB || 0))}%`, backgroundColor: UI.green },
                          ]}
                        />
                      </View>
                    )}

                    <View style={styles.dualStrip}>
                      <Text style={styles.dualStripText}>
                        {Number(powerB).toFixed(1)} kW · {energyB} kWh
                      </Text>
                      <Text style={styles.dualStripSub}>
                        {Number(currentB).toFixed(0)} A · {voltageB} V
                      </Text>
                    </View>
                  </View>
                </View>

                <Text style={styles.metaText}>
                  {totalPower} kW · {totalCost} {curr}
                </Text>
              </View>
            ) : onlyCarBAttached ? (
              renderSingleGunPanel('Gun B', themeB, costB, hasSocB, activeSocB, powerB, energyB, currentB, voltageB)
            ) : onlyCarAAttached ? (
              renderSingleGunPanel('Gun A', themeA, costA, hasSocA, activeSocA, powerA, energyA, currentA, voltageA)
            ) : (
              <GlassSurface style={styles.standbyUnifiedCard}>
                {lastSessionCost > 0 && (
                  <TouchableOpacity
                    style={styles.standbySessionRow}
                    onPress={() => router.push('/(tabs)/history')}
                    activeOpacity={0.75}
                  >
                    <View>
                      <Text style={styles.lastSessionLabel}>Last session</Text>
                      <Text style={styles.lastSessionMeta}>
                        {lastSessionKwh.toFixed(1)} kWh{lastDurationMin ? ` · ${lastDurationMin}m` : ''}
                      </Text>
                    </View>
                    <View style={styles.valRow}>
                      <Text style={styles.lastSessionVal}>{Number(lastSessionCost).toLocaleString()}</Text>
                      <Text style={styles.lastSessionCurr}>{curr}</Text>
                    </View>
                  </TouchableOpacity>
                )}
                {lastSessionCost > 0 && <View style={styles.cardHairline} />}
                <View style={styles.quickActionsRow}>
                  <TouchableOpacity
                    style={styles.quickPrimaryBtn}
                    onPress={() => router.push('/(tabs)/control')}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.quickPrimaryText}>Start / Control</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.quickSecondaryBtn}
                    onPress={() => router.push('/(tabs)/history')}
                    activeOpacity={0.75}
                  >
                    <Text style={styles.quickSecondaryText}>History</Text>
                  </TouchableOpacity>
                </View>
              </GlassSurface>
            )}
          </View>
        </ScrollView>
      </View>
    </SwipeableTabScreen>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    zIndex: 10,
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
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerLogo: {
    width: 24,
    height: 24,
  },
  topTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -0.4,
  },
  body: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: BottomTabInset,
    gap: 12,
  },
  liveDotPill: {
    ...GLASS_PILL,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  liveDotText: {
    fontSize: 11,
    fontWeight: '600',
    color: UI.text,
  },
  specsStrip: {
    ...GLASS_CARD,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 22,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  specCell: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  specLabel: {
    fontSize: 11,
    fontWeight: '500',
    color: UI.subtext,
  },
  specVal: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  specStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  heroChargerContainer: {
    flex: 1,
    zIndex: 2,
    minHeight: 240,
    marginHorizontal: -16,
    backgroundColor: 'transparent',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  heroSpecsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.92)',
  },
  heroSpecText: {
    fontSize: 12,
    fontWeight: '600',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  heroSpecDot: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: UI.muted,
  },
  heroGunsRow: {
    flexDirection: 'row',
    width: '100%',
    paddingHorizontal: 16,
    gap: 8,
  },
  heroGunPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.92)',
  },
  heroGunSub: {
    fontSize: 12,
    fontWeight: '500',
    color: UI.subtext,
    fontVariant: ['tabular-nums'],
  },
  standbyUnifiedCard: {
    ...GLASS_CARD,
    backgroundColor: 'rgba(255, 255, 255, 0.80)',
    borderRadius: 22,
    padding: 14,
    gap: 12,
  },
  standbySessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  cardHairline: {
    height: UI.hairline,
    backgroundColor: UI.border,
  },
  heroChargerImage: {
    width: '100%',
    flex: 1,
    minHeight: 200,
    maxHeight: 360,
  },
  standbyWrap: {
    width: '100%',
    gap: 10,
  },
  gunsGrid: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
  },
  gunCard: {
    ...GLASS_CARD,
    flex: 1,
    borderRadius: 16,
    padding: 13,
    gap: 4,
  },
  gunCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  gunCardName: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.text,
  },
  gunCardSub: {
    fontSize: 12,
    fontWeight: '600',
    color: UI.subtext,
    fontVariant: ['tabular-nums'],
  },
  lastSessionCard: {
    ...GLASS_CARD,
    width: '100%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  lastSessionLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: UI.subtext,
  },
  lastSessionMeta: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  lastSessionVal: {
    fontSize: 22,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
  lastSessionCurr: {
    fontSize: 12,
    fontWeight: '600',
    color: UI.subtext,
  },
  quickActionsRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
  },
  quickPrimaryBtn: {
    flex: 2,
    height: 46,
    borderRadius: 14,
    backgroundColor: UI.blue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickPrimaryText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  quickSecondaryBtn: {
    ...GLASS_CARD,
    flex: 1,
    height: 46,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickSecondaryText: {
    fontSize: 14,
    fontWeight: '600',
    color: UI.text,
  },
  bottomDashboard: {
    width: '100%',
    alignItems: 'center',
  },
  standbyPanel: {
    width: '100%',
    alignItems: 'center',
    gap: 6,
    paddingBottom: 4,
  },
  pillsRow: {
    flexDirection: 'row',
    gap: 8,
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
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  standbyHero: {
    fontSize: 42,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -1.2,
    fontVariant: ['tabular-nums'],
  },
  metaText: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.subtext,
    marginTop: 2,
  },
  retryBtn: {
    marginTop: 6,
    backgroundColor: UI.surface,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: UI.pill,
  },
  retryBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  singlePanel: {
    width: '100%',
    alignItems: 'center',
    gap: 8,
  },
  duoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    width: '100%',
    paddingVertical: 4,
  },
  duoCol: {
    flex: 1,
    alignItems: 'center',
  },
  duoDivider: {
    width: UI.hairline,
    height: 36,
    backgroundColor: UI.border,
  },
  valRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  heroVal: {
    fontSize: 36,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -1,
    fontVariant: ['tabular-nums'],
  },
  heroUnit: {
    fontSize: 14,
    fontWeight: '600',
    color: UI.subtext,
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
    ...GLASS_CARD,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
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
  dualPanel: {
    width: '100%',
    alignItems: 'center',
    gap: 8,
  },
  dualColumns: {
    flexDirection: 'row',
    width: '100%',
    alignItems: 'stretch',
  },
  dualCol: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 4,
  },
  dualVerticalDivider: {
    width: UI.hairline,
    backgroundColor: UI.border,
    marginHorizontal: 4,
  },
  statusPillSmall: {
    ...GLASS_PILL,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  statusPillSmallText: {
    fontSize: 12,
    fontWeight: '600',
    color: UI.text,
  },
  dualHeroRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-around',
    width: '100%',
  },
  dualHeroVal: {
    fontSize: 22,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
  dualHeroUnit: {
    fontSize: 11,
    fontWeight: '600',
    color: UI.subtext,
  },
  dualTrack: {
    width: '92%',
    height: 3,
    backgroundColor: UI.surface,
    borderRadius: 2,
    overflow: 'hidden',
  },
  dualStrip: {
    ...GLASS_CARD,
    width: '100%',
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
    gap: 2,
  },
  dualStripText: {
    fontSize: 12,
    fontWeight: '700',
    color: UI.text,
    fontVariant: ['tabular-nums'],
  },
  dualStripSub: {
    fontSize: 11,
    fontWeight: '500',
    color: UI.subtext,
    fontVariant: ['tabular-nums'],
  },
});
