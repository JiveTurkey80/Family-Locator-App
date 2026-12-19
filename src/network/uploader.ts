import NetInfo from '@react-native-community/netinfo';
import * as Battery from 'expo-battery';
import Constants from 'expo-constants';
import * as Location from 'expo-location';
import * as Network from 'expo-network';
import { PermissionsAndroid, Platform } from 'react-native';
import {
  decryptOwnTracksJson,
  encryptOwnTracksPayload,
  isEncryptedPayload,
} from '../crypto/owntracksCrypto';
import {
  deleteQueuedLocations,
  enqueueEncryptedLocation,
  getQueuedCount,
  getQueuedLocations,
  incrementQueuedAttemptsBatch,
  pruneLocationQueue,
} from '../storage/locationQueue';
import {
  getQueueBackoffState,
  getWaypoints,
  recordEmptyServerReply,
  recordEncryptedServerReply,
  resetQueueBackoffState,
  setLastUploadTimestamp,
  setQueueBackoffState,
  setWaypoints,
} from '../storage/preferences';
import { loadSecureConfig } from '../storage/secureConfig';
import type {
  OwnTracksBatteryStatus,
  OwnTracksCommandMessage,
  OwnTracksLocationPayload,
  OwnTracksStatusPayload,
  OwnTracksTransitionPayload,
  OwnTracksTrigger,
  OwnTracksWaypoint,
  OwnTracksWaypointsPayload,
  OwnTracksWaypointWire,
} from '../types/location';

export type ServerCommandHandler = (
  commands: OwnTracksCommandMessage[]
) => Promise<void> | void;

const BACKOFF_BASE_MS = 30_000; // 30s -> 60s -> 120s -> 240s -> 480s -> 900s cap
const BACKOFF_MAX_MS = 15 * 60 * 1000; // 15 minutes

let isFlushing = false;
let serverCommandHandler: ServerCommandHandler | null = null;

export function registerServerCommandHandler(
  handler: ServerCommandHandler | null
): void {
  serverCommandHandler = handler;
}

function computeBackoffMs(consecutiveFailures: number): number {
  const exp = Math.min(Math.max(consecutiveFailures - 1, 0), 6);
  return Math.min(BACKOFF_BASE_MS * Math.pow(2, exp), BACKOFF_MAX_MS);
}

function buildUserAgent(): string {
  const version = Constants.expoConfig?.version ?? '1.0.0';
  const platform =
    Platform.OS === 'ios'
      ? 'iOS'
      : Platform.OS === 'android'
        ? 'Android'
        : Platform.OS;
  return `FamilyLocatorApp/${version} (${platform})`;
}

async function getBatteryPercentage(): Promise<number | undefined> {
  try {
    const level = await Battery.getBatteryLevelAsync();
    if (level < 0) return undefined;
    return Math.round(level * 100);
  } catch {
    return undefined;
  }
}

async function getBatteryStatus(): Promise<OwnTracksBatteryStatus | undefined> {
  try {
    const state = await Battery.getBatteryStateAsync();
    switch (state) {
      case Battery.BatteryState.UNPLUGGED:
        return 1;
      case Battery.BatteryState.CHARGING:
        return 2;
      case Battery.BatteryState.FULL:
        return 3;
      case Battery.BatteryState.UNKNOWN:
        return 0;
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

async function getConnectionCode(): Promise<'w' | 'm' | 'o' | undefined> {
  try {
    const state = await Network.getNetworkStateAsync();
    if (state.isConnected === false) return 'o';
    if (state.type === Network.NetworkStateType.WIFI) return 'w';
    if (state.type === Network.NetworkStateType.CELLULAR) return 'm';
    // Omit conn for VPN/other/unknown so Family Locator does not treat it as offline.
    return undefined;
  } catch {
    return undefined;
  }
}

function isCommandMessage(value: unknown): value is OwnTracksCommandMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)._type === 'cmd' &&
    typeof (value as Record<string, unknown>).action === 'string'
  );
}

interface ParsedReplyResult {
  decryptedValidEnvelope: boolean;
  commands: OwnTracksCommandMessage[];
}

async function parseEncryptedServerReply(
  rawText: string,
  encryptionKey: string
): Promise<ParsedReplyResult> {
  if (!rawText.trim()) {
    return { decryptedValidEnvelope: false, commands: [] };
  }
  try {
    const parsed: unknown = JSON.parse(rawText);
    // Only act on commands authenticated inside an encrypted secretbox envelope.
    if (!isEncryptedPayload(parsed)) {
      return { decryptedValidEnvelope: false, commands: [] };
    }
    const inner = await decryptOwnTracksJson<unknown>(parsed, encryptionKey);
    const items = Array.isArray(inner) ? inner : [inner];
    return {
      decryptedValidEnvelope: true,
      commands: items.filter(isCommandMessage),
    };
  } catch {
    return { decryptedValidEnvelope: false, commands: [] };
  }
}

export async function buildAndEnqueueLocation(
  location: Location.LocationObject,
  trigger?: OwnTracksTrigger
): Promise<number> {
  const config = await loadSecureConfig();
  if (!config) {
    throw new Error('App is not configured with webhook URL and encryption key.');
  }

  const [batt, bs, conn] = await Promise.all([
    getBatteryPercentage(),
    getBatteryStatus(),
    getConnectionCode(),
  ]);

  const tst = Math.floor(location.timestamp / 1000);
  const payload: OwnTracksLocationPayload = {
    _type: 'location',
    lat: location.coords.latitude,
    lon: location.coords.longitude,
    tst,
    ...(conn !== undefined && { conn }),
    ...(location.coords.accuracy != null && {
      acc: Math.round(location.coords.accuracy),
    }),
    ...(location.coords.altitude != null && {
      alt: Math.round(location.coords.altitude),
    }),
    ...(location.coords.speed != null &&
      location.coords.speed >= 0 && {
        vel: Math.round(location.coords.speed * 3.6),
      }),
    ...(location.coords.heading != null &&
      location.coords.heading >= 0 && {
        cog: Math.round(location.coords.heading),
      }),
    ...(batt !== undefined && { batt }),
    ...(bs !== undefined && { bs }),
    ...(trigger !== undefined && { t: trigger }),
    ...(config.tid && { tid: config.tid }),
  };

  const encrypted = await encryptOwnTracksPayload(payload, config.encryptionKey);
  return enqueueEncryptedLocation(tst, encrypted);
}

export async function buildAndEnqueueTransition(
  event: 'enter' | 'leave',
  waypoint: OwnTracksWaypoint,
  location?: Location.LocationObject | null
): Promise<number> {
  const config = await loadSecureConfig();
  if (!config) {
    throw new Error('App is not configured with webhook URL and encryption key.');
  }

  const [batt, bs, conn] = await Promise.all([
    getBatteryPercentage(),
    getBatteryStatus(),
    getConnectionCode(),
  ]);

  const tst = location
    ? Math.floor(location.timestamp / 1000)
    : Math.floor(Date.now() / 1000);

  const payload: OwnTracksTransitionPayload = {
    _type: 'transition',
    event,
    desc: waypoint.desc,
    lat: location ? location.coords.latitude : waypoint.lat,
    lon: location ? location.coords.longitude : waypoint.lon,
    tst,
    t: 'c',
    ...(waypoint.tst !== undefined && { wtst: waypoint.tst }),
    ...(location?.coords.accuracy != null && {
      acc: Math.round(location.coords.accuracy),
    }),
    ...(conn !== undefined && { conn }),
    ...(batt !== undefined && { batt }),
    ...(bs !== undefined && { bs }),
    ...(config.tid && { tid: config.tid }),
  };

  const encrypted = await encryptOwnTracksPayload(payload, config.encryptionKey);
  return enqueueEncryptedLocation(tst, encrypted);
}

/**
 * Sends an encrypted `_type: "status"` payload reporting location permission and
 * location-services status so Family Locator can surface "Location off" and
 * permission diagnostics. Best-effort when online.
 */
export async function sendDeviceStatusNow(): Promise<boolean> {
  try {
    const config = await loadSecureConfig();
    if (!config) return false;

    const net = await Network.getNetworkStateAsync();
    if (net.isConnected === false) return false;

    const [fg, bg, servicesEnabled] = await Promise.all([
      Location.getForegroundPermissionsAsync(),
      Location.getBackgroundPermissionsAsync(),
      Location.hasServicesEnabledAsync().catch(() => true),
    ]);

    const payload: OwnTracksStatusPayload = { _type: 'status' };
    if (Platform.OS === 'ios') {
      let authStatus: NonNullable<
        OwnTracksStatusPayload['iOS']
      >['locationManagerAuthorizationStatus'] =
        'kCLAuthorizationStatusNotDetermined';
      if (bg.status === 'granted') {
        authStatus = 'kCLAuthorizationStatusAuthorizedAlways';
      } else if (fg.status === 'granted') {
        authStatus = 'kCLAuthorizationStatusAuthorizedWhenInUse';
      } else if (fg.status === 'denied') {
        authStatus = 'kCLAuthorizationStatusDenied';
      }
      payload.iOS = {
        locationManagerAuthorizationStatus: authStatus,
        locationServicesEnabled: servicesEnabled,
      };
    } else {
      const fgGranted = fg.status === 'granted';
      const bgGranted = bg.status === 'granted';
      let notificationPermission: boolean | undefined;
      if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
        notificationPermission = await PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
        ).catch(() => undefined);
      }
      payload.android = {
        loc: !servicesEnabled ? 0 : bgGranted ? 2 : fgGranted ? 1 : 0,
        permissionLocation: fgGranted,
        permissionBackgroundLocation: bgGranted,
        locationServicesEnabled: servicesEnabled,
        ...(notificationPermission !== undefined && { notificationPermission }),
      };
    }

    const encrypted = await encryptOwnTracksPayload(payload, config.encryptionKey);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': buildUserAgent(),
    };
    if (config.username) headers['X-Limit-U'] = config.username;
    if (config.deviceId) headers['X-Limit-D'] = config.deviceId;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(config.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(encrypted),
        signal: controller.signal,
      });
      return response.ok;
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    return false;
  }
}

function generateWaypointRid(used: Set<string>): string {
  for (let i = 0; i < 32; i++) {
    const rid = Math.floor(Math.random() * 0xffffff)
      .toString(16)
      .padStart(6, '0');
    if (!used.has(rid)) {
      used.add(rid);
      return rid;
    }
  }
  return Date.now().toString(16).slice(-6);
}

/**
 * Replies to Clan Radar's `cmd: "waypoints"` inventory request with an encrypted
 * `_type: "waypoints"` payload, and immediately processes any `setWaypoints`
 * command returned in the encrypted HTTP response.
 */
export async function sendWaypointsInventoryNow(): Promise<boolean> {
  try {
    const config = await loadSecureConfig();
    if (!config) return false;

    const net = await Network.getNetworkStateAsync();
    if (net.isConnected === false) return false;

    const stored = await getWaypoints();
    const usedRids = new Set<string>(
      stored.map((wp) => wp.rid).filter((r): r is string => Boolean(r))
    );
    const usedTsts = new Set<number>(
      stored
        .map((wp) => wp.tst)
        .filter((t): t is number => typeof t === 'number' && Number.isFinite(t))
    );

    let mutated = false;
    let fallbackTst = Math.floor(Date.now() / 1000);
    const normalized: OwnTracksWaypoint[] = stored.map((wp) => {
      let tst = wp.tst;
      if (tst === undefined || !Number.isFinite(tst)) {
        while (usedTsts.has(fallbackTst)) fallbackTst += 1;
        tst = fallbackTst;
        usedTsts.add(tst);
        mutated = true;
      } else {
        tst = Math.floor(tst);
      }

      let rid = wp.rid;
      if (Platform.OS === 'ios' && !rid) {
        rid = generateWaypointRid(usedRids);
        mutated = true;
      }

      return {
        ...wp,
        tst,
        ...(rid ? { rid } : {}),
      };
    });

    if (mutated) {
      await setWaypoints(normalized);
    }

    const wireWaypoints: OwnTracksWaypointWire[] = normalized.map((wp) => ({
      _type: 'waypoint',
      desc: wp.desc,
      lat: wp.lat,
      lon: wp.lon,
      rad: wp.rad,
      tst: wp.tst ?? Math.floor(Date.now() / 1000),
      ...(Platform.OS === 'ios' && wp.rid ? { rid: wp.rid } : {}),
    }));

    const payload: OwnTracksWaypointsPayload = {
      _type: 'waypoints',
      waypoints: wireWaypoints,
    };

    const encrypted = await encryptOwnTracksPayload(payload, config.encryptionKey);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': buildUserAgent(),
    };
    if (config.username) headers['X-Limit-U'] = config.username;
    if (config.deviceId) headers['X-Limit-D'] = config.deviceId;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    let rawReply = '';
    try {
      const response = await fetch(config.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(encrypted),
        signal: controller.signal,
      });
      if (!response.ok) return false;
      rawReply = await response.text().catch(() => '');
    } finally {
      clearTimeout(timeoutId);
    }

    const reply = await parseEncryptedServerReply(rawReply, config.encryptionKey);
    if (reply.decryptedValidEnvelope) {
      await recordEncryptedServerReply();
    }
    const followUp = reply.commands.filter((cmd) => cmd.action !== 'waypoints');
    if (followUp.length > 0 && serverCommandHandler) {
      try {
        await serverCommandHandler(followUp);
      } catch {
        // Never break upload flow if a follow-up command fails
      }
    }
    return true;
  } catch {
    return false;
  }
}

export interface FlushQueueOptions {
  processCommands?: boolean;
  ignoreBackoff?: boolean;
}

export async function flushLocationQueue(
  options?: FlushQueueOptions
): Promise<{
  sent: number;
  remaining: number;
}> {
  if (isFlushing) {
    return { sent: 0, remaining: await getQueuedCount() };
  }

  const processCommands = options?.processCommands ?? true;
  const ignoreBackoff = options?.ignoreBackoff ?? false;
  const collectedCommands: OwnTracksCommandMessage[] = [];
  isFlushing = true;
  let sent = 0;

  try {
    await pruneLocationQueue();

    const config = await loadSecureConfig();
    if (!config) {
      return { sent: 0, remaining: await getQueuedCount() };
    }

    const net = await Network.getNetworkStateAsync();
    if (net.isConnected === false) {
      return { sent: 0, remaining: await getQueuedCount() };
    }

    if (!ignoreBackoff) {
      const backoff = await getQueueBackoffState();
      if (backoff.nextRetryAt > Date.now()) {
        return { sent: 0, remaining: await getQueuedCount() };
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': buildUserAgent(),
    };
    if (config.username) headers['X-Limit-U'] = config.username;
    if (config.deviceId) headers['X-Limit-D'] = config.deviceId;

    while (true) {
      const batch = await getQueuedLocations(25);
      if (batch.length === 0) break;

      const ids = batch.map((item) => item.id);
      const body =
        batch.length === 1
          ? batch[0].payloadJson
          : `[${batch.map((item) => item.payloadJson).join(',')}]`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15_000);
      let rawReply = '';
      try {
        const response = await fetch(config.webhookUrl, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });

        if (!response.ok) {
          await incrementQueuedAttemptsBatch(ids);
          const prev = await getQueueBackoffState();
          const failures = prev.consecutiveFailures + 1;
          await setQueueBackoffState({
            consecutiveFailures: failures,
            nextRetryAt: Date.now() + computeBackoffMs(failures),
          });
          break;
        }

        rawReply = await response.text().catch(() => '');
      } catch {
        await incrementQueuedAttemptsBatch(ids);
        const prev = await getQueueBackoffState();
        const failures = prev.consecutiveFailures + 1;
        await setQueueBackoffState({
          consecutiveFailures: failures,
          nextRetryAt: Date.now() + computeBackoffMs(failures),
        });
        break;
      } finally {
        clearTimeout(timeoutId);
      }

      await deleteQueuedLocations(ids);
      await Promise.all([
        setLastUploadTimestamp(batch[batch.length - 1].tst),
        resetQueueBackoffState(),
      ]);
      sent += batch.length;

      const reply = await parseEncryptedServerReply(rawReply, config.encryptionKey);
      if (reply.decryptedValidEnvelope) {
        await recordEncryptedServerReply();
        if (processCommands && reply.commands.length > 0) {
          collectedCommands.push(...reply.commands);
        }
      } else {
        await recordEmptyServerReply();
      }
    }
  } finally {
    isFlushing = false;
  }

  // Run server commands after releasing isFlushing so reportLocation can flush immediately.
  if (processCommands && collectedCommands.length > 0 && serverCommandHandler) {
    try {
      await serverCommandHandler(collectedCommands);
    } catch {
      // Never fail a completed flush due to a command-handler error.
    }
  }

  return { sent, remaining: await getQueuedCount() };
}

export interface SendLocationNowOptions {
  trigger?: OwnTracksTrigger;
  processCommands?: boolean;
}

export async function sendCurrentLocationNow(
  options?: SendLocationNowOptions
): Promise<{
  ok: boolean;
  sent: number;
  remaining: number;
  error?: string;
}> {
  try {
    const location = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    });
    await buildAndEnqueueLocation(location, options?.trigger ?? 'u');
    const result = await flushLocationQueue({
      processCommands: options?.processCommands ?? true,
      ignoreBackoff: true,
    });
    return { ok: result.sent > 0 || result.remaining === 0, ...result };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to send location';
    return {
      ok: false,
      sent: 0,
      remaining: await getQueuedCount(),
      error: message,
    };
  }
}

export function startConnectivityFlushListener(): () => void {
  return NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) {
      void flushLocationQueue({ ignoreBackoff: true });
    }
  });
}
