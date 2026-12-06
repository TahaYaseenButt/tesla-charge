import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
} from 'react-native';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useAuth } from '@/config/auth';
import { UI, GLASS_CARD, GLASS_PILL, useHeaderTopPadding } from '@/constants/theme';
import { AmbientGlassBackdrop } from '@/components/ui/GlassSurface';

export const AVAILABLE_MODELS = [
  {
    id: '21kW',
    name: 'EVX 21kW AC Charger',
    guns: 1,
    gunsLabel: '1 Gun · AC',
    image: require('@/assets/images/models/charger_21kw.png'),
  },
  {
    id: '30kW',
    name: 'EVX 30kW DC Fast Charger',
    guns: 1,
    gunsLabel: '1 Gun · DC',
    image: require('@/assets/images/models/charger_30kw.png'),
  },
  {
    id: '60kW',
    name: 'EVX 60kW DC Fast Charger',
    guns: 2,
    gunsLabel: '2 Guns · DC',
    image: require('@/assets/images/models/charger_60kw.png'),
  },
  {
    id: '240kW',
    name: 'EVX 240kW DC Fast Charger',
    guns: 2,
    gunsLabel: '2 Guns · DC',
    image: require('@/assets/images/models/charger_240kw.png'),
  },
];

export default function SetupScreen() {
  const headerTop = useHeaderTopPadding();
  const {
    chargerId: initialId,
    chargerModel: initialModel,
    saveSetup,
    isConfigured,
  } = useAuth();

  const [step, setStep] = useState<1 | 2>(1);

  const [selectedModel, setSelectedModel] = useState<string>(
    initialModel === '21kW' ||
      initialModel?.toLowerCase().includes('21') ||
      initialModel?.toLowerCase().includes('ac')
      ? '21kW'
      : initialModel === '30kW' || initialModel === 'EVX_30KW'
      ? '30kW'
      : initialModel === '240kW' ||
        initialModel === '220kW' ||
        initialModel === 'EVX_240KW' ||
        initialModel?.toLowerCase().includes('240') ||
        initialModel?.toLowerCase().includes('220') ||
        initialModel === 'DC_EVSE'
      ? '240kW'
      : '60kW'
  );

  const [chargerId, setChargerId] = useState<string>(
    initialId && initialId !== 'charger1' ? initialId : ''
  );
  const [saving, setSaving] = useState<boolean>(false);

  const handleCompleteSetup = async () => {
    const finalId = chargerId.trim().toLowerCase();
    if (!finalId) {
      Alert.alert('Required', 'Station ID');
      return;
    }

    setSaving(true);
    await saveSetup(selectedModel, finalId, null);
    setSaving(false);
    router.replace('/(tabs)');
  };

  return (
    <View style={styles.container}>
      <AmbientGlassBackdrop />
      <View style={[styles.topBar, { paddingTop: headerTop }]}>
        <Text style={styles.topTitle}>{step === 1 ? 'Model' : 'Station ID'}</Text>
        <View style={styles.topRight}>
          <View style={styles.pill}>
            <Text style={styles.pillText}>{step} / 2</Text>
          </View>
          {isConfigured && (
            <TouchableOpacity onPress={() => router.replace('/(tabs)')} style={styles.pill}>
              <Text style={styles.pillText}>Close</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {step === 1 ? (
          <View style={styles.stepSection}>
            <View style={styles.listGroup}>
              {AVAILABLE_MODELS.map((m, idx) => {
                const isSelected = selectedModel === m.id;
                return (
                  <TouchableOpacity
                    key={m.id}
                    style={[
                      styles.modelRow,
                      idx < AVAILABLE_MODELS.length - 1 && styles.rowDivider,
                    ]}
                    onPress={() => setSelectedModel(m.id)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.modelImgWrap}>
                      <Image
                        source={m.image}
                        style={styles.modelImg}
                        contentFit="contain"
                        allowDownscaling={false}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.modelTitle}>{m.name}</Text>
                      <Text style={styles.modelSub}>{m.gunsLabel}</Text>
                    </View>
                    <View style={[styles.radio, isSelected && styles.radioActive]}>
                      {isSelected && <View style={styles.radioInner} />}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={() => setStep(2)}
              activeOpacity={0.8}
            >
              <Text style={styles.primaryBtnText}>Next</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.stepSection}>
            <TouchableOpacity
              onPress={() => setStep(1)}
              style={styles.selectedModelBar}
              activeOpacity={0.7}
            >
              <Text style={styles.selectedModelLabel}>Model</Text>
              <Text style={styles.selectedModelValue}>{selectedModel}</Text>
            </TouchableOpacity>

            <TextInput
              style={styles.input}
              placeholder="Station ID"
              placeholderTextColor={UI.muted}
              autoCapitalize="none"
              autoCorrect={false}
              value={chargerId}
              onChangeText={setChargerId}
              autoFocus
            />

            <View style={styles.actionsRow}>
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => setStep(1)}
                activeOpacity={0.7}
              >
                <Text style={styles.secondaryBtnText}>Back</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 2 }]}
                onPress={handleCompleteSetup}
                disabled={saving}
                activeOpacity={0.8}
              >
                {saving ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <Text style={styles.primaryBtnText}>Done</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: Platform.OS === 'ios' ? 54 : 32,
    paddingBottom: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.56)',
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.glassBorder,
  },
  topTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: UI.text,
    letterSpacing: -0.4,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
  },
  stepSection: {
    gap: 16,
  },
  listGroup: {
    ...GLASS_CARD,
    overflow: 'hidden',
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    gap: 14,
  },
  rowDivider: {
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.border,
  },
  modelImgWrap: {
    width: 68,
    height: 76,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modelImg: {
    width: '100%',
    height: '100%',
  },
  modelTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: UI.text,
  },
  modelSub: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.subtext,
    marginTop: 2,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: '#C7C7CC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioActive: {
    borderColor: UI.blue,
    backgroundColor: UI.blue,
  },
  radioInner: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: UI.bg,
  },
  selectedModelBar: {
    ...GLASS_CARD,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    height: 48,
    borderRadius: 14,
  },
  selectedModelLabel: {
    fontSize: 14,
    fontWeight: '500',
    color: UI.subtext,
  },
  selectedModelValue: {
    fontSize: 14,
    fontWeight: '700',
    color: UI.blue,
  },
  input: {
    ...GLASS_CARD,
    borderRadius: 14,
    paddingHorizontal: 16,
    height: 48,
    fontSize: 15,
    fontWeight: '600',
    color: UI.text,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryBtn: {
    ...GLASS_CARD,
    flex: 1,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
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
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
});
