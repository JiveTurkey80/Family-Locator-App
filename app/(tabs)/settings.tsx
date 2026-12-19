import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  startBackgroundTracking,
  stopBackgroundTracking,
} from '../../src/location/backgroundTask';
import {
  getPermissionDiagnostics,
  openAppSystemSettings,
  requestAllLocationPermissions,
  type PermissionDiagnostics,
} from '../../src/location/permissions';
import {
  bumpMapCacheClearNonce,
  loadPreferences,
  savePreferences,
} from '../../src/storage/preferences';
import { loadSecureConfig, saveSecureConfig } from '../../src/storage/secureConfig';
import type { TrackingSensitivity } from '../../src/types/location';

const SENSITIVITY_OPTIONS: { value: TrackingSensitivity; label: string }[] = [
  { value: 'high', label: 'High' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'battery_saver', label: 'Battery Saver' },
];

export default function SettingsScreen() {
  const router = useRouter();
  const [haDashboardUrl, setHaDashboardUrl] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [hasEncryptionKey, setHasEncryptionKey] = useState(false);
  const [trackingEnabled, setTrackingEnabled] = useState(true);
  const [sensitivity, setSensitivity] = useState<TrackingSensitivity>('balanced');
  const [diagnostics, setDiagnostics] = useState<PermissionDiagnostics | null>(null);

  const loadAll = useCallback(async () => {
    const [config, prefs, diag] = await Promise.all([
      loadSecureConfig(),
      loadPreferences(),
      getPermissionDiagnostics(),
    ]);
    setWebhookUrl(config?.webhookUrl ?? '');
    setHasEncryptionKey(Boolean(config?.encryptionKey));
    setHaDashboardUrl(prefs.haDashboardUrl);
    setTrackingEnabled(prefs.trackingEnabled);
    setSensitivity(prefs.sensitivity);
    setDiagnostics(diag);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadAll();
    }, [loadAll])
  );

  const handleSaveUrls = async () => {
    await savePreferences({ haDashboardUrl });
    const existing = await loadSecureConfig();
    if (existing && webhookUrl.trim()) {
      await saveSecureConfig({ ...existing, webhookUrl: webhookUrl.trim() });
    }
    Alert.alert('Saved', 'Settings updated.');
  };

  const handleToggleTracking = async (enabled: boolean) => {
    setTrackingEnabled(enabled);
    await savePreferences({ trackingEnabled: enabled });
    if (enabled) {
      const started = await startBackgroundTracking(sensitivity);
      if (!started) {
        Alert.alert(
          'Permissions Required',
          'Grant Always / Background location access to enable tracking.'
        );
      }
    } else {
      await stopBackgroundTracking();
    }
  };

  const handleSensitivityChange = async (next: TrackingSensitivity) => {
    setSensitivity(next);
    await savePreferences({ sensitivity: next });
    if (trackingEnabled) {
      await startBackgroundTracking(next);
    }
  };

  const handleRequestPermissions = async () => {
    await requestAllLocationPermissions();
    setDiagnostics(await getPermissionDiagnostics());
  };

  const handleClearMapCache = async () => {
    await bumpMapCacheClearNonce();
    Alert.alert(
      'Map Cache Cleared',
      'Switch back to the Map tab to reload the latest Clan Radar map frontend.'
    );
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <Text style={styles.cardTitle}>Background Tracking</Text>
          <Switch value={trackingEnabled} onValueChange={handleToggleTracking} />
        </View>

        <Text style={styles.label}>Tracking Sensitivity</Text>
        <View style={styles.segmentRow}>
          {SENSITIVITY_OPTIONS.map((opt) => (
            <Pressable
              key={opt.value}
              style={[
                styles.segmentBtn,
                sensitivity === opt.value && styles.segmentBtnActive,
              ]}
              onPress={() => handleSensitivityChange(opt.value)}
            >
              <Text
                style={[
                  styles.segmentText,
                  sensitivity === opt.value && styles.segmentTextActive,
                ]}
              >
                {opt.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Endpoints & Encryption</Text>

        <Text style={styles.label}>Home Assistant Map URL</Text>
        <TextInput
          style={styles.input}
          value={haDashboardUrl}
          onChangeText={setHaDashboardUrl}
          placeholder="https://ha.example.com/clanradar"
          placeholderTextColor="#64748B"
          autoCapitalize="none"
          keyboardType="url"
        />

        <Text style={styles.label}>Webhook Endpoint</Text>
        <TextInput
          style={styles.input}
          value={webhookUrl}
          onChangeText={setWebhookUrl}
          placeholder="https://ha.example.com/api/webhook/..."
          placeholderTextColor="#64748B"
          autoCapitalize="none"
          keyboardType="url"
        />

        <View style={[styles.rowBetween, styles.keyStatusRow]}>
          <Text style={styles.label}>Encryption Key (SecureStore)</Text>
          <Text
            style={[
              styles.keyStatus,
              { color: hasEncryptionKey ? '#4ADE80' : '#F87171' },
            ]}
          >
            {hasEncryptionKey ? 'Configured' : 'Missing'}
          </Text>
        </View>

        <View style={styles.btnRow}>
          <Pressable style={[styles.primaryBtn, styles.flex1]} onPress={handleSaveUrls}>
            <Text style={styles.primaryBtnText}>Save URLs</Text>
          </Pressable>
          <Pressable
            style={[styles.secondaryBtn, styles.flex1]}
            onPress={() => router.push('/setup')}
          >
            <Text style={styles.secondaryBtnText}>Import / Update Key</Text>
          </Pressable>
        </View>

        <Pressable
          style={[styles.secondaryBtn, styles.fullWidthBtn]}
          onPress={handleClearMapCache}
        >
          <Text style={styles.secondaryBtnText}>Clear Map Cache</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Permission Diagnostics</Text>
        <Text style={styles.diagLine}>
          Foreground Location: {diagnostics?.foreground ?? '...'}
        </Text>
        <Text style={styles.diagLine}>
          Background (Always) Location: {diagnostics?.background ?? '...'}
        </Text>
        <Text style={styles.diagLine}>
          Notifications (Foreground Service): {diagnostics?.notifications ?? '...'}
        </Text>
        <Text style={styles.diagLine}>
          Location Services Enabled: {diagnostics?.servicesEnabled ? 'Yes' : 'No'}
        </Text>
        <Text style={styles.diagLine}>
          Precise Location: {diagnostics?.preciseLocation ? 'Yes' : 'No'}
        </Text>
        <Text style={styles.diagHint}>
          For reliable background updates, disable battery optimization (Android) or keep Background App Refresh enabled (iOS) in System Settings.
        </Text>

        <View style={styles.btnRow}>
          <Pressable
            style={[styles.secondaryBtn, styles.flex1]}
            onPress={handleRequestPermissions}
          >
            <Text style={styles.secondaryBtnText}>Request Permissions</Text>
          </Pressable>
          <Pressable
            style={[styles.secondaryBtn, styles.flex1]}
            onPress={openAppSystemSettings}
          >
            <Text style={styles.secondaryBtnText}>System Settings</Text>
          </Pressable>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F172A' },
  content: { padding: 20, gap: 16, paddingBottom: 40 },
  card: {
    backgroundColor: '#1E293B',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
  },
  cardTitle: { color: '#F8FAFC', fontSize: 16, fontWeight: '700', marginBottom: 8 },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  label: { color: '#CBD5E1', fontSize: 13, fontWeight: '600', marginTop: 10, marginBottom: 6 },
  input: {
    backgroundColor: '#0F172A',
    color: '#F8FAFC',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    borderWidth: 1,
    borderColor: '#334155',
  },
  segmentRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  segmentBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  segmentBtnActive: { backgroundColor: '#2563EB', borderColor: '#2563EB' },
  segmentText: { color: '#94A3B8', fontSize: 12, fontWeight: '600' },
  segmentTextActive: { color: '#FFFFFF' },
  keyStatusRow: { marginTop: 12 },
  keyStatus: { fontSize: 13, fontWeight: '700' },
  btnRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  fullWidthBtn: { marginTop: 10 },
  flex1: { flex: 1 },
  primaryBtn: {
    backgroundColor: '#2563EB',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  secondaryBtn: {
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: '#3B82F6',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryBtnText: { color: '#60A5FA', fontWeight: '700', fontSize: 13 },
  diagLine: { color: '#E2E8F0', fontSize: 13, marginTop: 4 },
  diagHint: { color: '#94A3B8', fontSize: 12, marginTop: 10, lineHeight: 17 },
});
