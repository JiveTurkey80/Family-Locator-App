import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { resolveSetupInput } from '../src/linking/parseSetupLink';
import { startBackgroundTracking } from '../src/location/backgroundTask';
import { requestAllLocationPermissions } from '../src/location/permissions';
import { sendDeviceStatusNow } from '../src/network/uploader';
import {
  loadPreferences,
  resetQueueBackoffState,
  resetServerReplyHealth,
  savePreferences,
  setWaypoints,
} from '../src/storage/preferences';
import { loadSecureConfig, saveSecureConfig } from '../src/storage/secureConfig';
import type { OwnTracksWaypoint } from '../src/types/location';

export default function SetupScreen() {
  const router = useRouter();
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [importText, setImportText] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [encryptionKey, setEncryptionKey] = useState('');
  const [haDashboardUrl, setHaDashboardUrl] = useState('');
  const [username, setUsername] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [tid, setTid] = useState('');
  const [waypoints, setParsedWaypoints] = useState<OwnTracksWaypoint[] | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const [config, prefs] = await Promise.all([
        loadSecureConfig(),
        loadPreferences(),
      ]);
      if (config) {
        setWebhookUrl(config.webhookUrl);
        setEncryptionKey(config.encryptionKey);
        setUsername(config.username ?? '');
        setDeviceId(config.deviceId ?? '');
        setTid(config.tid ?? '');
      }
      if (prefs.haDashboardUrl) {
        setHaDashboardUrl(prefs.haDashboardUrl);
      }
    })();
  }, []);

  const applyImportedString = async (raw: string) => {
    setParsing(true);
    try {
      const parsed = await resolveSetupInput(raw);
      if (!parsed) {
        Alert.alert(
          'Unrecognized Format',
          'Expected a Family Locator setup link (https://.../setup/#k=...), owntracks:///config?inline=... URI, familylocator:// link, or .otrc JSON.'
        );
        return;
      }

      setWebhookUrl(parsed.config.webhookUrl);
      setEncryptionKey(parsed.config.encryptionKey);
      if (parsed.config.username) setUsername(parsed.config.username);
      if (parsed.config.deviceId) setDeviceId(parsed.config.deviceId);
      if (parsed.config.tid) setTid(parsed.config.tid);
      if (parsed.haDashboardUrl) setHaDashboardUrl(parsed.haDashboardUrl);
      setParsedWaypoints(parsed.waypoints ?? null);

      const wpMsg = parsed.waypoints?.length
        ? ` Found ${parsed.waypoints.length} zone waypoint(s).`
        : '';
      Alert.alert(
        'Parsed Successfully',
        `Review the fields below and tap Save.${wpMsg}`
      );
    } finally {
      setParsing(false);
    }
  };

  const handleOpenScanner = async () => {
    if (!cameraPermission?.granted) {
      const res = await requestCameraPermission();
      if (!res.granted) {
        Alert.alert('Camera Permission Required', 'Enable camera access to scan QR codes.');
        return;
      }
    }
    setScannerOpen(true);
  };

  const handleSave = async () => {
    if (!webhookUrl.trim() || !encryptionKey.trim()) {
      Alert.alert('Missing Fields', 'Webhook URL and Encryption Key are required.');
      return;
    }

    setSaving(true);
    try {
      await saveSecureConfig({
        webhookUrl,
        encryptionKey,
        username: username || undefined,
        deviceId: deviceId || undefined,
        tid: tid || undefined,
      });

      await savePreferences({
        haDashboardUrl: haDashboardUrl.trim(),
        trackingEnabled: true,
      });

      if (waypoints !== null) {
        await setWaypoints(waypoints);
      }

      await Promise.all([resetServerReplyHealth(), resetQueueBackoffState()]);

      const perms = await requestAllLocationPermissions();
      void sendDeviceStatusNow();
      if (perms.foregroundGranted && perms.backgroundGranted) {
        await startBackgroundTracking();
      }

      router.replace('/(tabs)');
    } catch (err) {
      Alert.alert(
        'Save Failed',
        err instanceof Error ? err.message : 'Unable to save configuration.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.sectionTitle}>Import Setup Link or .otrc</Text>
      <Text style={styles.helper}>
        Paste a Family Locator setup link (https://…/setup/#k=…), an owntracks:///config?inline=… URI, or raw .otrc JSON.
      </Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={importText}
        onChangeText={setImportText}
        placeholder="https://.../setup/#k=... or owntracks:///config?inline=..."
        placeholderTextColor="#64748B"
        multiline
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View style={styles.row}>
        <Pressable
          style={[styles.secondaryBtn, styles.flexBtn, parsing && styles.disabledBtn]}
          onPress={() => void applyImportedString(importText)}
          disabled={parsing}
        >
          <Text style={styles.secondaryBtnText}>
            {parsing ? 'Resolving...' : 'Parse Input'}
          </Text>
        </Pressable>
        <Pressable
          style={[styles.secondaryBtn, styles.flexBtn]}
          onPress={handleOpenScanner}
        >
          <Text style={styles.secondaryBtnText}>Scan QR Code</Text>
        </Pressable>
      </View>

      <Text style={[styles.sectionTitle, styles.topGap]}>Manual Configuration</Text>

      <Text style={styles.label}>Webhook URL *</Text>
      <TextInput
        style={styles.input}
        value={webhookUrl}
        onChangeText={setWebhookUrl}
        placeholder="https://your-ha.example.com/api/webhook/..."
        placeholderTextColor="#64748B"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />

      <Text style={styles.label}>Encryption Key *</Text>
      <TextInput
        style={styles.input}
        value={encryptionKey}
        onChangeText={setEncryptionKey}
        placeholder="Shared libsodium secret key"
        placeholderTextColor="#64748B"
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
      />

      <Text style={styles.label}>Home Assistant Map Dashboard URL</Text>
      <TextInput
        style={styles.input}
        value={haDashboardUrl}
        onChangeText={setHaDashboardUrl}
        placeholder="https://your-ha.example.com/family-locator"
        placeholderTextColor="#64748B"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />

      <View style={styles.row}>
        <View style={styles.flexBtn}>
          <Text style={styles.label}>Username (X-Limit-U)</Text>
          <TextInput
            style={styles.input}
            value={username}
            onChangeText={setUsername}
            placeholder="alice"
            placeholderTextColor="#64748B"
            autoCapitalize="none"
          />
        </View>
        <View style={styles.flexBtn}>
          <Text style={styles.label}>Device ID (X-Limit-D)</Text>
          <TextInput
            style={styles.input}
            value={deviceId}
            onChangeText={setDeviceId}
            placeholder="phone"
            placeholderTextColor="#64748B"
            autoCapitalize="none"
          />
        </View>
      </View>

      <Text style={styles.label}>Tracker ID (2 chars, optional)</Text>
      <TextInput
        style={styles.input}
        value={tid}
        onChangeText={(val) => setTid(val.slice(0, 2))}
        placeholder="FL"
        placeholderTextColor="#64748B"
        autoCapitalize="characters"
        maxLength={2}
      />

      <Pressable
        style={[styles.primaryBtn, saving && styles.disabledBtn]}
        onPress={handleSave}
        disabled={saving}
      >
        <Text style={styles.primaryBtnText}>
          {saving ? 'Saving...' : 'Save & Start Tracking'}
        </Text>
      </Pressable>

      <Modal visible={scannerOpen} animationType="slide">
        <View style={styles.scannerContainer}>
          <CameraView
            style={StyleSheet.absoluteFillObject}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              setScannerOpen(false);
              setImportText(data);
              void applyImportedString(data);
            }}
          />
          <Pressable
            style={styles.closeScannerBtn}
            onPress={() => setScannerOpen(false)}
          >
            <Text style={styles.primaryBtnText}>Cancel</Text>
          </Pressable>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F172A' },
  content: { padding: 20, paddingBottom: 48 },
  sectionTitle: { color: '#F8FAFC', fontSize: 18, fontWeight: '700', marginBottom: 6 },
  helper: { color: '#94A3B8', fontSize: 13, marginBottom: 12 },
  topGap: { marginTop: 24 },
  label: { color: '#CBD5E1', fontSize: 13, fontWeight: '600', marginBottom: 6, marginTop: 10 },
  input: {
    backgroundColor: '#1E293B',
    color: '#F8FAFC',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    borderWidth: 1,
    borderColor: '#334155',
  },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  row: { flexDirection: 'row', gap: 10, marginTop: 10 },
  flexBtn: { flex: 1 },
  primaryBtn: {
    backgroundColor: '#2563EB',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 24,
  },
  disabledBtn: { opacity: 0.6 },
  primaryBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  secondaryBtn: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#3B82F6',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryBtnText: { color: '#60A5FA', fontSize: 14, fontWeight: '600' },
  scannerContainer: { flex: 1, backgroundColor: '#000', justifyContent: 'flex-end', padding: 24 },
  closeScannerBtn: {
    backgroundColor: '#EF4444',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
});
