import React from 'react';
import {
  StyleSheet,
  View,
  Text,
  Modal,
  TouchableOpacity,
  TouchableWithoutFeedback,
} from 'react-native';
import { useSimulator, SimulatorScenario } from '@/config/simulator';
import { UI } from '@/constants/theme';

interface ScenarioOption {
  key: SimulatorScenario;
  title: string;
  dotColor: string;
}

const OPTIONS: ScenarioOption[] = [
  { key: 'live', title: 'Live', dotColor: UI.green },
  { key: 'both_charging', title: 'Dual Charging', dotColor: UI.blue },
  { key: 'both_plugged', title: 'Dual Plugged', dotColor: UI.blue },
  { key: 'single_charging', title: 'Single Charging', dotColor: UI.green },
  { key: 'single_preparing', title: 'Plugged', dotColor: UI.amber },
  { key: 'standby', title: 'Idle', dotColor: UI.muted },
];

export function SimulatorButton({ onOpen }: { onOpen: () => void }) {
  const { isSimulating } = useSimulator();

  return (
    <TouchableOpacity
      style={[styles.triggerBtn, isSimulating && styles.triggerBtnActive]}
      onPress={onOpen}
      activeOpacity={0.7}
    >
      <View style={[styles.dot, { backgroundColor: isSimulating ? UI.blue : UI.muted }]} />
      <Text style={[styles.triggerText, isSimulating && styles.triggerTextActive]}>
        {isSimulating ? 'Preview' : 'Test'}
      </Text>
    </TouchableOpacity>
  );
}

export function SimulatorModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const { scenario, setScenario } = useSimulator();

  const handleSelect = (sc: SimulatorScenario) => {
    setScenario(sc);
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.backdrop}>
          <TouchableWithoutFeedback>
            <View style={styles.sheet}>
              <View style={styles.handle} />
              <Text style={styles.sheetTitle}>Preview</Text>

              <View style={styles.optionsList}>
                {OPTIONS.map((opt, idx) => {
                  const isSelected = scenario === opt.key;
                  return (
                    <TouchableOpacity
                      key={opt.key}
                      style={[
                        styles.optionRow,
                        idx < OPTIONS.length - 1 && styles.optionDivider,
                      ]}
                      onPress={() => handleSelect(opt.key)}
                      activeOpacity={0.6}
                    >
                      <View style={styles.optionLeft}>
                        <View style={[styles.dot, { backgroundColor: opt.dotColor }]} />
                        <Text style={[styles.optionTitle, isSelected && styles.optionTitleSelected]}>
                          {opt.title}
                        </Text>
                      </View>
                      <View style={[styles.radio, isSelected && styles.radioActive]}>
                        {isSelected && <View style={styles.radioInner} />}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
}

const styles = StyleSheet.create({
  triggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: UI.pill,
    backgroundColor: UI.surface,
  },
  triggerBtnActive: {
    backgroundColor: 'rgba(0, 149, 246, 0.12)',
  },
  triggerText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.text,
  },
  triggerTextActive: {
    color: UI.blue,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: UI.bg,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 16,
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
    marginBottom: 12,
  },
  optionsList: {
    backgroundColor: UI.surface,
    borderRadius: UI.radius,
    overflow: 'hidden',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  optionDivider: {
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.border,
  },
  optionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  optionTitle: {
    fontSize: 15,
    fontWeight: '500',
    color: UI.text,
  },
  optionTitleSelected: {
    fontWeight: '700',
  },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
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
});
