import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  AppPreferences,
  RemoteTrackingOverride,
  TrackingSensitivity,
} from '../types/location';

const KEY_HA_DASHBOARD_URL = 'fl_ha_dashboard_url';
const KEY_SENSITIVITY = 'fl_tracking_sensitivity';
const KEY_TRACKING_ENABLED = 'fl_tracking_enabled';
const KEY_LAST_UPLOAD_TST = 'fl_last_upload_tst';
const KEY_LAST_MOTION_STATE = 'fl_last_motion_state';
const KEY_LOW_SPEED_SINCE = 'fl_low_speed_since';
const KEY_REMOTE_OVERRIDE = 'fl_remote_override';

const DEFAULT_PREFERENCES: AppPreferences = {
  haDashboardUrl: '',
  sensitivity: 'balanced',
  trackingEnabled: true,
};

export async function loadPreferences(): Promise<AppPreferences> {
  const [haDashboardUrl, sensitivity, trackingEnabled] = await Promise.all([
    AsyncStorage.getItem(KEY_HA_DASHBOARD_URL),
    AsyncStorage.getItem(KEY_SENSITIVITY),
    AsyncStorage.getItem(KEY_TRACKING_ENABLED),
  ]);

  return {
    haDashboardUrl: haDashboardUrl ?? DEFAULT_PREFERENCES.haDashboardUrl,
    sensitivity: (sensitivity as TrackingSensitivity) || DEFAULT_PREFERENCES.sensitivity,
    trackingEnabled:
      trackingEnabled !== null
        ? trackingEnabled === 'true'
        : DEFAULT_PREFERENCES.trackingEnabled,
  };
}

export async function savePreferences(
  partial: Partial<AppPreferences>
): Promise<AppPreferences> {
  const current = await loadPreferences();
  const next: AppPreferences = { ...current, ...partial };

  await Promise.all([
    AsyncStorage.setItem(KEY_HA_DASHBOARD_URL, next.haDashboardUrl.trim()),
    AsyncStorage.setItem(KEY_SENSITIVITY, next.sensitivity),
    AsyncStorage.setItem(KEY_TRACKING_ENABLED, String(next.trackingEnabled)),
  ]);

  return next;
}

export async function setLastUploadTimestamp(epochSeconds: number): Promise<void> {
  await AsyncStorage.setItem(KEY_LAST_UPLOAD_TST, String(epochSeconds));
}

export async function getLastUploadTimestamp(): Promise<number | null> {
  const val = await AsyncStorage.getItem(KEY_LAST_UPLOAD_TST);
  if (!val) return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function setLastMotionState(state: 'moving' | 'stationary'): Promise<void> {
  await AsyncStorage.setItem(KEY_LAST_MOTION_STATE, state);
}

export async function getLastMotionState(): Promise<'moving' | 'stationary'> {
  const val = await AsyncStorage.getItem(KEY_LAST_MOTION_STATE);
  return val === 'moving' ? 'moving' : 'stationary';
}

export async function getLowSpeedSince(): Promise<number | null> {
  const val = await AsyncStorage.getItem(KEY_LOW_SPEED_SINCE);
  if (!val) return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function setLowSpeedSince(epochMs: number | null): Promise<void> {
  if (epochMs === null) {
    await AsyncStorage.removeItem(KEY_LOW_SPEED_SINCE);
  } else {
    await AsyncStorage.setItem(KEY_LOW_SPEED_SINCE, String(epochMs));
  }
}

export async function getRemoteTrackingOverride(): Promise<RemoteTrackingOverride | null> {
  const raw = await AsyncStorage.getItem(KEY_REMOTE_OVERRIDE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RemoteTrackingOverride;
    if (
      parsed.mode !== 'move' ||
      typeof parsed.expiresAt !== 'number' ||
      Date.now() > parsed.expiresAt
    ) {
      await AsyncStorage.removeItem(KEY_REMOTE_OVERRIDE);
      return null;
    }
    return parsed;
  } catch {
    await AsyncStorage.removeItem(KEY_REMOTE_OVERRIDE);
    return null;
  }
}

export async function setRemoteTrackingOverride(
  override: RemoteTrackingOverride | null
): Promise<void> {
  if (override === null) {
    await AsyncStorage.removeItem(KEY_REMOTE_OVERRIDE);
  } else {
    await AsyncStorage.setItem(KEY_REMOTE_OVERRIDE, JSON.stringify(override));
  }
}
