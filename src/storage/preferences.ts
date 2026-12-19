import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  AppPreferences,
  OwnTracksWaypoint,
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
const KEY_WAYPOINTS = 'fl_waypoints';
const KEY_LAST_ENCRYPTED_REPLY_AT = 'fl_last_encrypted_reply_at';
const KEY_CONSECUTIVE_EMPTY_REPLIES = 'fl_consecutive_empty_replies';
const KEY_QUEUE_NEXT_RETRY_AT = 'fl_queue_next_retry_at';
const KEY_QUEUE_BACKOFF_FAILURES = 'fl_queue_backoff_failures';
const KEY_MAP_CACHE_CLEAR_NONCE = 'fl_map_cache_clear_nonce';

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

export async function getWaypoints(): Promise<OwnTracksWaypoint[]> {
  const raw = await AsyncStorage.getItem(KEY_WAYPOINTS);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (wp): wp is OwnTracksWaypoint =>
        typeof wp === 'object' &&
        wp !== null &&
        typeof wp.desc === 'string' &&
        typeof wp.lat === 'number' &&
        typeof wp.lon === 'number' &&
        typeof wp.rad === 'number'
    );
  } catch {
    return [];
  }
}

export async function setWaypoints(waypoints: OwnTracksWaypoint[]): Promise<void> {
  await AsyncStorage.setItem(KEY_WAYPOINTS, JSON.stringify(waypoints));
}

export interface ServerReplyHealth {
  lastEncryptedReplyAt: number | null;
  consecutiveEmptyReplies: number;
}

export async function getServerReplyHealth(): Promise<ServerReplyHealth> {
  const [lastStr, emptyStr] = await Promise.all([
    AsyncStorage.getItem(KEY_LAST_ENCRYPTED_REPLY_AT),
    AsyncStorage.getItem(KEY_CONSECUTIVE_EMPTY_REPLIES),
  ]);
  const last = lastStr ? Number(lastStr) : null;
  const empty = emptyStr ? Number(emptyStr) : 0;
  return {
    lastEncryptedReplyAt: last !== null && Number.isFinite(last) ? last : null,
    consecutiveEmptyReplies: Number.isFinite(empty) && empty > 0 ? empty : 0,
  };
}

export async function recordEncryptedServerReply(): Promise<void> {
  await Promise.all([
    AsyncStorage.setItem(KEY_LAST_ENCRYPTED_REPLY_AT, String(Date.now())),
    AsyncStorage.setItem(KEY_CONSECUTIVE_EMPTY_REPLIES, '0'),
  ]);
}

export async function recordEmptyServerReply(): Promise<void> {
  const current = await getServerReplyHealth();
  await AsyncStorage.setItem(
    KEY_CONSECUTIVE_EMPTY_REPLIES,
    String(current.consecutiveEmptyReplies + 1)
  );
}

export async function resetServerReplyHealth(): Promise<void> {
  await Promise.all([
    AsyncStorage.removeItem(KEY_LAST_ENCRYPTED_REPLY_AT),
    AsyncStorage.removeItem(KEY_CONSECUTIVE_EMPTY_REPLIES),
  ]);
}

export interface QueueBackoffState {
  nextRetryAt: number;
  consecutiveFailures: number;
}

export async function getQueueBackoffState(): Promise<QueueBackoffState> {
  const [nextStr, failStr] = await Promise.all([
    AsyncStorage.getItem(KEY_QUEUE_NEXT_RETRY_AT),
    AsyncStorage.getItem(KEY_QUEUE_BACKOFF_FAILURES),
  ]);
  const nextRetryAt = nextStr ? Number(nextStr) : 0;
  const consecutiveFailures = failStr ? Number(failStr) : 0;
  return {
    nextRetryAt: Number.isFinite(nextRetryAt) ? nextRetryAt : 0,
    consecutiveFailures:
      Number.isFinite(consecutiveFailures) && consecutiveFailures > 0
        ? consecutiveFailures
        : 0,
  };
}

export async function setQueueBackoffState(
  state: QueueBackoffState
): Promise<void> {
  await Promise.all([
    AsyncStorage.setItem(KEY_QUEUE_NEXT_RETRY_AT, String(state.nextRetryAt)),
    AsyncStorage.setItem(
      KEY_QUEUE_BACKOFF_FAILURES,
      String(state.consecutiveFailures)
    ),
  ]);
}

export async function resetQueueBackoffState(): Promise<void> {
  await Promise.all([
    AsyncStorage.removeItem(KEY_QUEUE_NEXT_RETRY_AT),
    AsyncStorage.removeItem(KEY_QUEUE_BACKOFF_FAILURES),
  ]);
}

export async function getMapCacheClearNonce(): Promise<number> {
  const val = await AsyncStorage.getItem(KEY_MAP_CACHE_CLEAR_NONCE);
  if (!val) return 0;
  const parsed = Number(val);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export async function bumpMapCacheClearNonce(): Promise<number> {
  const next = Date.now();
  await AsyncStorage.setItem(KEY_MAP_CACHE_CLEAR_NONCE, String(next));
  return next;
}
