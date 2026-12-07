import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Platform,
  Modal,
  TouchableWithoutFeedback,
  Switch,
} from 'react-native';
import { router } from 'expo-router';
import * as Updates from 'expo-updates';
import { apiRequest } from '@/config/api';
import { useAuth } from '@/config/auth';
import { SwipeableTabScreen, PullScrollView } from '@/components/SwipeableTabScreen';
import {
  getNotificationsEnabled,
  setNotificationsEnabled,
} from '@/services/notifications';
import {
  isNfcSupported,
  isNfcEnabled,
  openNfcSettings,
  scanNfcTag,
  validateOcppTag,
  NfcValidationResult,
} from '@/services/nfc';
import { UI, GLASS_CARD, GLASS_PILL, useHeaderTopPadding, useBottomDockInset } from '@/constants/theme';
import { useChargerLive } from '@/hooks/useChargerLive';

interface RfidCardItem {
  idTag: string;
  formattedUid: string;
  label?: string;
  status: string;
}

export default function SettingsScreen() {
  const headerTop = useHeaderTopPadding();
  const bottomDockInset = useBottomDockInset();
  const {
    chargerId,
    chargerModel,
    tariffRate: currentTariff,
    saveTariffRate,
    user,
    logout,
  } = useAuth();

  const CHARGER_ID = (chargerId || '').trim().toLowerCase();
  const { isOnline, lastHeartbeat } = useChargerLive(CHARGER_ID);
  const [rateInput, setRateInput] = useState<string>(String(currentTariff || 125));
  const [peakEnabled, setPeakEnabled] = useState<boolean>(false);
  const [peakRateInput, setPeakRateInput] = useState<string>(String(currentTariff || 125));
  const [peakStartInput, setPeakStartInput] = useState<string>('18');
  const [peakEndInput, setPeakEndInput] = useState<string>('22');
  const [removalModalVisible, setRemovalModalVisible] = useState(false);
  const [removalEmail, setRemovalEmail] = useState<string>(user?.email || '');
  const [removalReason, setRemovalReason] = useState<string>('');
  const [removalSending, setRemovalSending] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [saved, setSaved] = useState<boolean>(false);

  useEffect(() => {
    if (currentTariff !== undefined && currentTariff !== null && currentTariff > 0) {
      setRateInput(String(currentTariff));
    }
  }, [currentTariff]);

  useEffect(() => {
    const cleanId = (chargerId || user?.stationId || user?.defaultChargerId || '').trim().toLowerCase();
    if (!cleanId) return;
    let active = true;
    apiRequest<any>(`/api/chargers/${encodeURIComponent(cleanId)}/live`)
      .then((res) => {
        if (!active || !res?.charger) return;
        const c = res.charger;
        setPeakEnabled(Boolean(c.peakTariffEnabled));
        setPeakRateInput(String(c.peakTariffRate || c.tariffRate || currentTariff || 125));
        setPeakStartInput(String(c.peakStartHour ?? 18));
        setPeakEndInput(String(c.peakEndHour ?? 22));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [chargerId, user?.stationId, user?.defaultChargerId]);

  const [rfidCards, setRfidCards] = useState<RfidCardItem[]>([]);
  const [loadingCards, setLoadingCards] = useState<boolean>(true);
  const [modalVisible, setModalVisible] = useState<boolean>(false);
  const [scanning, setScanning] = useState<boolean>(false);
  const [scannedCard, setScannedCard] = useState<NfcValidationResult | null>(null);
  const [cardLabel, setCardLabel] = useState<string>('');
  const [savingCard, setSavingCard] = useState<boolean>(false);
  const [manualMode, setManualMode] = useState<boolean>(false);
  const [manualId, setManualId] = useState<string>('');

  const appVersion = '1.0.13';
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);
  const [updateReady, setUpdateReady] = useState<boolean>(false);
  const [pushEnabled, setPushEnabled] = useState<boolean>(true);
  const [togglingPush, setTogglingPush] = useState<boolean>(false);

  useEffect(() => {
    getNotificationsEnabled().then(setPushEnabled).catch(() => {});
  }, []);

  const handleTogglePush = async (next: boolean) => {
    if (togglingPush) return;
    setPushEnabled(next);
    setTogglingPush(true);
    try {
      await setNotificationsEnabled(next, user?.uid, CHARGER_ID);
    } finally {
      setTogglingPush(false);
    }
  };

  const loadCards = useCallback(async () => {
    setLoadingCards(true);
    try {
      const res = await apiRequest(`/api/chargers/${CHARGER_ID}/rfid-tags`);
      if (res && res.tags) {
        const cards: RfidCardItem[] = res.tags.map((t: any) => {
          const tagId = t.tag_id || t.idTag;
          return {
            idTag: tagId,
            formattedUid: t.formatted_uid || (tagId.match(/.{1,2}/g)?.join(':') ?? tagId),
            label: t.user_email || 'Card',
            status: t.status || 'Accepted',
          };
        });
        setRfidCards(cards);
      }
    } catch {
    } finally {
      setLoadingCards(false);
    }
  }, [CHARGER_ID]);

  useEffect(() => {
    loadCards();
  }, [loadCards]);

  const handleOpenNfcModal = async () => {
    setScannedCard(null);
    setCardLabel('');
    setManualId('');
    setManualMode(false);
    setModalVisible(true);
    triggerNfcScan();
  };

  const handleCloseNfcModal = () => {
    setModalVisible(false);
    setScanning(false);
    setScannedCard(null);
  };

  const triggerNfcScan = async () => {
    const supported = await isNfcSupported();
    if (!supported) {
      setManualMode(true);
      return;
    }

    const enabled = await isNfcEnabled();
    if (!enabled) {
      Alert.alert('NFC Disabled', '', [
        { text: 'Manual', onPress: () => setManualMode(true) },
        { text: 'Settings', onPress: () => openNfcSettings() },
      ]);
      setManualMode(true);
      return;
    }

    setScanning(true);
    try {
      const tag = await scanNfcTag();
      if (tag && tag.id) {
        setScannedCard(validateOcppTag(tag.id, tag.techTypes));
      }
    } catch {
    } finally {
      setScanning(false);
    }
  };

  const handleManualValidate = () => {
    const trimmed = manualId.trim();
    if (!trimmed) return;
    setScannedCard(validateOcppTag(trimmed));
  };

  const handleSaveCardToServer = async () => {
    if (!scannedCard || !scannedCard.isValid) return;

    if (rfidCards.some((c) => c.idTag === scannedCard.idTag)) {
      Alert.alert('Exists', scannedCard.formattedUid);
      return;
    }

    setSavingCard(true);
    try {
      await apiRequest(`/api/chargers/${CHARGER_ID}/rfid-tags`, {
        method: 'POST',
        body: {
          tagId: scannedCard.idTag,
          userEmail: cardLabel.trim() || user?.email || 'Card',
        },
      });
      await loadCards();
      setModalVisible(false);
      setScannedCard(null);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed');
    } finally {
      setSavingCard(false);
    }
  };

  const handleDeleteCard = (tagId: string, label: string) => {
    Alert.alert('Remove', label, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiRequest(`/api/chargers/${CHARGER_ID}/rfid-tags/${tagId}`, {
              method: 'DELETE',
            });
            await loadCards();
          } catch (err: any) {
            Alert.alert('Error', err.message || 'Failed');
          }
        },
      },
    ]);
  };

  const handleCheckForUpdates = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      if (!Updates.isEnabled) {
        Alert.alert('Version', `v${appVersion}`);
        return;
      }
      const update = await Updates.checkForUpdateAsync();
      if (update.isAvailable) {
        await Updates.fetchUpdateAsync();
        setUpdateReady(true);
        Alert.alert('Update ready', '', [
          { text: 'Later', style: 'cancel' },
          { text: 'Restart', onPress: () => Updates.reloadAsync() },
        ]);
      } else {
        Alert.alert('Up to date', `v${appVersion}`, [
          { text: 'OK', style: 'cancel' },
          { text: 'Reload', onPress: () => Updates.reloadAsync() },
        ]);
      }
    } catch {
      Alert.alert('Error', 'Check failed');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleSave = async () => {
    const num = parseFloat(rateInput);
    if (isNaN(num) || num <= 0) return;

    setSaving(true);
    setSaved(false);
    await saveTariffRate(num, 'PKR');
    const cleanId = (chargerId || user?.stationId || user?.defaultChargerId || '').trim().toLowerCase();
    if (cleanId) {
      const pRate = Number(peakRateInput) > 0 ? Number(peakRateInput) : num;
      const pStart = Math.max(0, Math.min(23, Math.floor(Number(peakStartInput) || 18)));
      const pEnd = Math.max(0, Math.min(23, Math.floor(Number(peakEndInput) || 22)));
      try {
        await apiRequest(`/api/chargers/${encodeURIComponent(cleanId)}/tariff`, {
          method: 'POST',
          body: JSON.stringify({
            tariffRate: num,
            peakTariffEnabled: peakEnabled,
            peakTariffRate: pRate,
            peakStartHour: pStart,
            peakEndHour: pEnd,
            userId: user?.uid || null,
            userEmail: user?.email || null,
          }),
        });
      } catch {}
    }
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleLogout = async () => {
    await logout();
    router.replace('/login');
  };

  const handleDeleteAccount = () => {
    Alert.alert(
      'Delete Account',
      'This will delete your user account only. Charger data, sessions, and settings will not be deleted.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Account',
          style: 'destructive',
          onPress: async () => {
            setDeletingAccount(true);
            try {
              await apiRequest('/api/account/delete', {
                method: 'POST',
                body: JSON.stringify({ uid: user?.uid || null }),
              });
            } catch {}
            setDeletingAccount(false);
            await logout();
            router.replace('/login');
          },
        },
      ]
    );
  };

  const handleSubmitRemovalRequest = async () => {
    const cleanId = (chargerId || user?.stationId || user?.defaultChargerId || '').trim().toLowerCase();
    if (!cleanId) {
      Alert.alert('No Charger', 'Select a charger first.');
      return;
    }
    const emailTrimmed = removalEmail.trim();
    if (!emailTrimmed.includes('@')) {
      Alert.alert('Invalid Email', 'Enter a valid email address so the administrator can contact you.');
      return;
    }
    setRemovalSending(true);
    try {
      const res = await apiRequest<any>(
        `/api/chargers/${encodeURIComponent(cleanId)}/removal-request`,
        {
          method: 'POST',
          body: JSON.stringify({
            email: emailTrimmed,
            reason: removalReason.trim(),
            userId: user?.uid || null,
          }),
        }
      );
      setRemovalSending(false);
      if (res?.success) {
        setRemovalModalVisible(false);
        setRemovalReason('');
        Alert.alert(
          'Request Sent',
          `Your request to remove ${cleanId.toUpperCase()} has been sent to the administrator. You will be informed at ${emailTrimmed}.`
        );
      } else {
        Alert.alert('Error', res?.error || 'Could not submit request.');
      }
    } catch (err: any) {
      setRemovalSending(false);
      Alert.alert('Error', err?.message || 'Could not submit request.');
    }
  };

  const displayModel =
    chargerModel === '21kW' ||
    chargerModel?.toLowerCase().includes('21') ||
    chargerModel?.toLowerCase().includes('ac')
      ? '21 kW AC'
      : chargerModel === '30kW' || chargerModel === 'EVX_30KW'
      ? '30 kW'
      : chargerModel === '240kW' ||
        chargerModel === '220kW' ||
        chargerModel === 'EVX_240KW' ||
        chargerModel?.toLowerCase().includes('240') ||
        chargerModel?.toLowerCase().includes('220') ||
        chargerModel === 'DC_EVSE'
      ? '240 kW'
      : '60 kW';

  return (
    <SwipeableTabScreen
      currentTab="settings"
      onRefresh={loadCards}
    >
      <View style={styles.container}>
        {/* Unified Top Bar */}
        <View style={[styles.topBar, { paddingTop: headerTop }]}>
          <Text style={styles.topTitle}>Settings</Text>
          <View style={styles.pill}>
            <Text style={styles.pillText}>{CHARGER_ID}</Text>
          </View>
        </View>

        <PullScrollView
          contentContainerStyle={[styles.content, { paddingBottom: bottomDockInset }]}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Tariff Group */}
          <View style={styles.group}>
            <View style={styles.tariffRow}>
              <Text style={styles.rowLabel}>Tariff</Text>
              <View style={styles.tariffRight}>
                <Text style={styles.tariffUnit}>PKR</Text>
                <TextInput
                  style={styles.tariffInput}
                  keyboardType="decimal-pad"
                  value={rateInput}
                  onChangeText={(txt) => {
                    setRateInput(txt);
                    if (saved) setSaved(false);
                  }}
                  placeholder="125"
                  placeholderTextColor={UI.muted}
                />
                <TouchableOpacity
                  style={[styles.savePill, saved && { backgroundColor: UI.green }]}
                  onPress={handleSave}
                  disabled={saving}
                  activeOpacity={0.8}
                >
                  {saving ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <Text style={styles.savePillText}>{saved ? 'Saved' : 'Save'}</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>

            <View style={[styles.tariffRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(15,23,42,0.08)', paddingTop: 12, marginTop: 4 }]}>
              <Text style={styles.rowLabel}>Peak Hour Rate</Text>
              <TouchableOpacity
                onPress={() => {
                  setPeakEnabled(!peakEnabled);
                  if (saved) setSaved(false);
                }}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderRadius: 999,
                  backgroundColor: peakEnabled ? UI.amber : 'rgba(15,23,42,0.08)',
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: peakEnabled ? '#FFFFFF' : UI.subtext }}>
                  {peakEnabled ? 'Enabled' : 'Disabled'}
                </Text>
              </TouchableOpacity>
            </View>

            {peakEnabled && (
              <View style={{ gap: 10, paddingTop: 6 }}>
                <View style={styles.tariffRow}>
                  <Text style={[styles.rowLabel, { fontSize: 13, color: UI.subtext }]}>Peak Price (PKR/kWh)</Text>
                  <TextInput
                    style={styles.tariffInput}
                    keyboardType="decimal-pad"
                    value={peakRateInput}
                    onChangeText={(t) => {
                      setPeakRateInput(t);
                      if (saved) setSaved(false);
                    }}
                    placeholder={rateInput || '125'}
                    placeholderTextColor={UI.muted}
                  />
                </View>
                <View style={styles.tariffRow}>
                  <Text style={[styles.rowLabel, { fontSize: 13, color: UI.subtext }]}>Peak Hours (0–23)</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <TextInput
                      style={[styles.tariffInput, { width: 52, textAlign: 'center' }]}
                      keyboardType="numeric"
                      maxLength={2}
                      value={peakStartInput}
                      onChangeText={(t) => {
                        setPeakStartInput(t);
                        if (saved) setSaved(false);
                      }}
                      placeholder="18"
                    />
                    <Text style={{ fontSize: 13, color: UI.subtext, fontWeight: '600' }}>to</Text>
                    <TextInput
                      style={[styles.tariffInput, { width: 52, textAlign: 'center' }]}
                      keyboardType="numeric"
                      maxLength={2}
                      value={peakEndInput}
                      onChangeText={(t) => {
                        setPeakEndInput(t);
                        if (saved) setSaved(false);
                      }}
                      placeholder="22"
                    />
                  </View>
                </View>
              </View>
            )}
          </View>

          {/* Station Group */}
          <View style={styles.group}>
            <View style={[styles.row, styles.rowDivider]}>
              <Text style={styles.rowLabel}>Station</Text>
              <Text style={styles.rowValue}>{CHARGER_ID}</Text>
            </View>
            <View style={[styles.row, styles.rowDivider]}>
              <Text style={styles.rowLabel}>Charger Status</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: isOnline ? UI.green : UI.red }} />
                <Text numberOfLines={1} style={[styles.rowValue, { maxWidth: undefined, color: isOnline ? UI.green : UI.red }]}>
                  {isOnline ? 'Online' : 'Offline'}
                </Text>
              </View>
            </View>
            <View style={[styles.row, styles.rowDivider]}>
              <Text style={styles.rowLabel}>Server</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: lastHeartbeat || isOnline ? UI.green : UI.amber }} />
                <Text numberOfLines={1} style={[styles.rowValue, { maxWidth: undefined, color: lastHeartbeat || isOnline ? UI.green : UI.amber }]}>
                  {lastHeartbeat || isOnline ? 'Connected' : 'Checking...'}
                </Text>
              </View>
            </View>
            <View style={[styles.row, styles.rowDivider]}>
              <Text style={styles.rowLabel}>Model</Text>
              <Text style={styles.rowValue}>{displayModel}</Text>
            </View>
            <TouchableOpacity
              style={styles.row}
              onPress={() => router.push('/setup')}
              activeOpacity={0.6}
            >
              <Text style={styles.rowAction}>Switch station</Text>
              <Text style={styles.chevron}>›</Text>
            </TouchableOpacity>
          </View>

          {/* RFID Group */}
          <View style={styles.group}>
            <View style={[styles.row, (loadingCards || rfidCards.length > 0) && styles.rowDivider]}>
              <Text style={styles.rowLabel}>RFID ({rfidCards.length})</Text>
              <TouchableOpacity onPress={handleOpenNfcModal} activeOpacity={0.7}>
                <Text style={styles.rowAction}>+ Add</Text>
              </TouchableOpacity>
            </View>

            {loadingCards ? (
              <View style={styles.row}>
                <ActivityIndicator size="small" color={UI.subtext} />
              </View>
            ) : (
              rfidCards.map((card, idx) => (
                <View
                  key={card.idTag}
                  style={[styles.row, idx < rfidCards.length - 1 && styles.rowDivider]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowLabel}>{card.label || 'Card'}</Text>
                    <Text style={styles.uidText}>{card.formattedUid}</Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => handleDeleteCard(card.idTag, card.label || card.idTag)}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  >
                    <Text style={styles.removeText}>Remove</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}
          </View>

          {/* System Group */}
          <View style={styles.group}>
            <View style={[styles.row, styles.rowDivider]}>
              <Text style={styles.rowLabel}>Version</Text>
              <Text style={styles.rowValue}>{appVersion}</Text>
            </View>

            <TouchableOpacity
              style={[styles.row, styles.rowDivider]}
              onPress={updateReady ? () => Updates.reloadAsync() : handleCheckForUpdates}
              disabled={checkingUpdate}
              activeOpacity={0.6}
            >
              <Text style={styles.rowLabel}>{updateReady ? 'Install update' : 'Check update'}</Text>
              {checkingUpdate ? (
                <ActivityIndicator size="small" color={UI.subtext} />
              ) : (
                <Text style={styles.chevron}>›</Text>
              )}
            </TouchableOpacity>

            <View style={styles.row}>
              <Text style={styles.rowLabel}>Push notifications</Text>
              <Switch
                value={pushEnabled}
                onValueChange={handleTogglePush}
                disabled={togglingPush}
                trackColor={{ false: '#E5E5E5', true: UI.green }}
                thumbColor="#FFFFFF"
              />
            </View>
          </View>

          {/* Account Group */}
          <View style={styles.group}>
            <View style={[styles.row, styles.rowDivider]}>
              <Text style={styles.rowLabel}>Account</Text>
              <Text style={styles.rowValue} numberOfLines={1}>
                {user?.email || ''}
              </Text>
            </View>
            <TouchableOpacity style={[styles.row, styles.rowDivider]} onPress={handleLogout} activeOpacity={0.6}>
              <Text style={styles.logoutText}>Log out</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.row, styles.rowDivider]}
              onPress={() => {
                setRemovalEmail(user?.email || '');
                setRemovalModalVisible(true);
              }}
              activeOpacity={0.6}
            >
              <Text style={[styles.rowLabel, { color: UI.amber }]}>Request Charger Removal</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.row}
              onPress={handleDeleteAccount}
              disabled={deletingAccount}
              activeOpacity={0.6}
            >
              <Text style={styles.logoutText}>
                {deletingAccount ? 'Deleting Account...' : 'Delete Account'}
              </Text>
            </TouchableOpacity>
          </View>
        </PullScrollView>

        {/* Charger Removal Request Modal */}
        <Modal
          visible={removalModalVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setRemovalModalVisible(false)}
        >
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 16 }}>
            <View style={{ width: '90%', maxWidth: 380, backgroundColor: '#FFFFFF', borderRadius: 18, padding: 20, gap: 12 }}>
              <Text style={{ fontSize: 17, fontWeight: '700', color: UI.text, textAlign: 'left' }}>Request Charger Removal</Text>
              <Text style={{ fontSize: 13, color: UI.subtext }}>
                Send a request to the administrator to permanently delete this charger and its data. They will contact you at your email below.
              </Text>
              <TextInput
                style={[styles.tariffInput, { width: '100%', textAlign: 'left', paddingHorizontal: 12 }]}
                value={removalEmail}
                onChangeText={setRemovalEmail}
                placeholder="Your email address"
                keyboardType="email-address"
                autoCapitalize="none"
                placeholderTextColor={UI.muted}
              />
              <TextInput
                style={[styles.tariffInput, { width: '100%', height: 72, textAlign: 'left', paddingHorizontal: 12, paddingTop: 10 }]}
                value={removalReason}
                onChangeText={setRemovalReason}
                placeholder="Reason (optional)"
                multiline
                placeholderTextColor={UI.muted}
              />
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
                <TouchableOpacity
                  onPress={() => setRemovalModalVisible(false)}
                  style={{ paddingHorizontal: 14, paddingVertical: 10 }}
                >
                  <Text style={{ color: UI.subtext, fontWeight: '600' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSubmitRemovalRequest}
                  disabled={removalSending}
                  style={[styles.savePill, { backgroundColor: UI.red }]}
                >
                  <Text style={styles.savePillText}>
                    {removalSending ? 'Sending...' : 'Send Request'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* Minimalist NFC Bottom Sheet */}
        <Modal
          visible={modalVisible}
          transparent
          animationType="fade"
          onRequestClose={handleCloseNfcModal}
        >
          <TouchableWithoutFeedback onPress={handleCloseNfcModal}>
            <View style={styles.backdrop}>
              <TouchableWithoutFeedback>
                <View style={styles.sheet}>
                  <View style={styles.handle} />
                  <Text style={styles.sheetTitle}>RFID</Text>

                  {!scannedCard ? (
                    <View style={styles.sheetBody}>
                      <View style={styles.scanBox}>
                        {scanning && <ActivityIndicator size="small" color={UI.blue} />}
                        <Text style={styles.scanText}>
                          {scanning ? 'Tap card' : 'Ready'}
                        </Text>
                      </View>

                      {manualMode ? (
                        <View style={styles.manualRow}>
                          <TextInput
                            style={styles.sheetInput}
                            placeholder="UID"
                            placeholderTextColor={UI.muted}
                            value={manualId}
                            onChangeText={setManualId}
                            autoCapitalize="characters"
                          />
                          <TouchableOpacity
                            style={styles.sheetPrimaryBtn}
                            onPress={handleManualValidate}
                          >
                            <Text style={styles.sheetPrimaryText}>Next</Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <TouchableOpacity
                          style={styles.sheetSecondaryBtn}
                          onPress={() => setManualMode(true)}
                        >
                          <Text style={styles.sheetSecondaryText}>Enter UID</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  ) : scannedCard.isValid ? (
                    <View style={styles.sheetBody}>
                      <View style={styles.group}>
                        <View style={styles.row}>
                          <Text style={styles.rowLabel}>UID</Text>
                          <Text style={styles.rowValue}>{scannedCard.formattedUid}</Text>
                        </View>
                      </View>

                      <TextInput
                        style={styles.sheetInputFull}
                        placeholder="Label"
                        placeholderTextColor={UI.muted}
                        value={cardLabel}
                        onChangeText={setCardLabel}
                      />

                      <TouchableOpacity
                        style={styles.sheetPrimaryBtnFull}
                        onPress={handleSaveCardToServer}
                        disabled={savingCard}
                      >
                        {savingCard ? (
                          <ActivityIndicator color="#FFFFFF" size="small" />
                        ) : (
                          <Text style={styles.sheetPrimaryText}>Save</Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <View style={styles.sheetBody}>
                      <Text style={styles.errorText}>Invalid UID</Text>
                      <TouchableOpacity
                        style={styles.sheetSecondaryBtn}
                        onPress={triggerNfcScan}
                      >
                        <Text style={styles.sheetSecondaryText}>Retry</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              </TouchableWithoutFeedback>
            </View>
          </TouchableWithoutFeedback>
        </Modal>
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
    paddingBottom: 108,
    gap: 16,
  },
  group: {
    ...GLASS_CARD,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    minHeight: 48,
    paddingVertical: 10,
  },
  rowDivider: {
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.border,
  },
  rowLabel: {
    fontSize: 15,
    fontWeight: '500',
    color: UI.text,
  },
  rowValue: {
    fontSize: 15,
    fontWeight: '500',
    color: UI.subtext,
    maxWidth: '65%',
  },
  rowAction: {
    fontSize: 15,
    fontWeight: '600',
    color: UI.blue,
  },
  chevron: {
    fontSize: 18,
    color: UI.muted,
    fontWeight: '600',
  },
  tariffRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    height: 52,
  },
  tariffRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  tariffUnit: {
    fontSize: 14,
    fontWeight: '500',
    color: UI.subtext,
  },
  tariffInput: {
    backgroundColor: UI.surfaceStrong,
    borderWidth: 1,
    borderColor: UI.glassBorder,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 0,
    height: 38,
    minWidth: 72,
    textAlign: 'center',
    textAlignVertical: 'center',
    includeFontPadding: false,
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  savePill: {
    backgroundColor: UI.blue,
    paddingHorizontal: 14,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savePillText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  uidText: {
    fontSize: 12,
    color: UI.subtext,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    marginTop: 2,
  },
  removeText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.red,
  },
  logoutText: {
    fontSize: 15,
    fontWeight: '600',
    color: UI.red,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.28)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: 'rgba(255, 255, 255, 0.94)',
    borderTopWidth: 1,
    borderColor: UI.glassBorder,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 34,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#DBDBDB',
    alignSelf: 'center',
    marginBottom: 14,
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: UI.text,
    textAlign: 'center',
    marginBottom: 14,
  },
  sheetBody: {
    gap: 12,
  },
  scanBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: UI.surface,
    height: 56,
    borderRadius: UI.radius,
  },
  scanText: {
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  manualRow: {
    flexDirection: 'row',
    gap: 8,
  },
  sheetInput: {
    flex: 1,
    backgroundColor: UI.surface,
    borderRadius: 10,
    paddingHorizontal: 14,
    height: 44,
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  sheetInputFull: {
    backgroundColor: UI.surface,
    borderRadius: 10,
    paddingHorizontal: 14,
    height: 44,
    fontSize: 15,
    fontWeight: '500',
    color: UI.text,
  },
  sheetPrimaryBtn: {
    backgroundColor: UI.blue,
    paddingHorizontal: 18,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetPrimaryBtnFull: {
    backgroundColor: UI.blue,
    height: 46,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetPrimaryText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  sheetSecondaryBtn: {
    backgroundColor: UI.surface,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetSecondaryText: {
    color: UI.text,
    fontSize: 14,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 14,
    color: UI.red,
    fontWeight: '600',
    textAlign: 'center',
    paddingVertical: 8,
  },
});
