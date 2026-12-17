import NetInfo from '@react-native-community/netinfo';
import * as Battery from 'expo-battery';
import Constants from 'expo-constants';
import * as Location from 'expo-location';
import * as Network from 'expo-network';
import { Platform } from 'react-native';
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
} from '../storage/locationQueue';
import { setLastUploadTimestamp } from '../storage/preferences';
import { loadSecureConfig } from '../storage/secureConfig';
import type {
  OwnTracksBatteryStatus,
  OwnTracksCommandMessage,
  OwnTracksLocationPayload,
  OwnTracksTrigger,
} from '../types/location';

export type ServerCommandHandler = (
  commands: OwnTracksCommandMessage[]
) => Promise<void> | void;

let isFlushing = false;
let serverCommandHandler: ServerCommandHandler | null = null;

export function registerServerCommandHandler(
  handler: ServerCommandHandler | null
): void {
  serverCommandHandler = handler;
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

async function extractEncryptedCommands(
  rawText: string,
  encryptionKey: string
): Promise<OwnTracksCommandMessage[]> {
  if (!rawText.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(rawText);
    // Only act on commands authenticated inside an encrypted secretbox envelope.
    if (!isEncryptedPayload(parsed)) return [];
    const inner = await decryptOwnTracksJson<unknown>(parsed, encryptionKey);
    const items = Array.isArray(inner) ? inner : [inner];
    return items.filter(isCommandMessage);
  } catch {
    return [];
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

export interface FlushQueueOptions {
  processCommands?: boolean;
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
  const collectedCommands: OwnTracksCommandMessage[] = [];
  isFlushing = true;
  let sent = 0;

  try {
    const config = await loadSecureConfig();
    if (!config) {
      return { sent: 0, remaining: await getQueuedCount() };
    }

    const net = await Network.getNetworkStateAsync();
    if (net.isConnected === false) {
      return { sent: 0, remaining: await getQueuedCount() };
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
          break;
        }

        if (processCommands) {
          rawReply = await response.text().catch(() => '');
        }
      } catch {
        await incrementQueuedAttemptsBatch(ids);
        break;
      } finally {
        clearTimeout(timeoutId);
      }

      await deleteQueuedLocations(ids);
      await setLastUploadTimestamp(batch[batch.length - 1].tst);
      sent += batch.length;

      if (processCommands && rawReply) {
        const cmds = await extractEncryptedCommands(rawReply, config.encryptionKey);
        if (cmds.length > 0) {
          collectedCommands.push(...cmds);
        }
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
      void flushLocationQueue();
    }
  });
}
