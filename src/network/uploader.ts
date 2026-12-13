import NetInfo from '@react-native-community/netinfo';
import * as Battery from 'expo-battery';
import * as Location from 'expo-location';
import * as Network from 'expo-network';
import { encryptOwnTracksPayload } from '../crypto/owntracksCrypto';
import {
  deleteQueuedLocation,
  enqueueEncryptedLocation,
  getQueuedCount,
  getQueuedLocations,
  incrementQueuedAttempts,
} from '../storage/locationQueue';
import { setLastUploadTimestamp } from '../storage/preferences';
import { loadSecureConfig } from '../storage/secureConfig';
import type { OwnTracksLocationPayload } from '../types/location';

let isFlushing = false;

async function getBatteryPercentage(): Promise<number | undefined> {
  try {
    const level = await Battery.getBatteryLevelAsync();
    if (level < 0) return undefined;
    return Math.round(level * 100);
  } catch {
    return undefined;
  }
}

async function getConnectionCode(): Promise<'w' | 'm' | 'o'> {
  try {
    const state = await Network.getNetworkStateAsync();
    if (state.type === Network.NetworkStateType.WIFI) return 'w';
    if (state.type === Network.NetworkStateType.CELLULAR) return 'm';
    return 'o';
  } catch {
    return 'o';
  }
}

export async function buildAndEnqueueLocation(
  location: Location.LocationObject
): Promise<number> {
  const config = await loadSecureConfig();
  if (!config) {
    throw new Error('App is not configured with webhook URL and encryption key.');
  }

  const [batt, conn] = await Promise.all([
    getBatteryPercentage(),
    getConnectionCode(),
  ]);

  const tst = Math.floor(location.timestamp / 1000);
  const payload: OwnTracksLocationPayload = {
    _type: 'location',
    lat: location.coords.latitude,
    lon: location.coords.longitude,
    tst,
    conn,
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
    ...(config.tid && { tid: config.tid }),
  };

  const encrypted = await encryptOwnTracksPayload(payload, config.encryptionKey);
  return enqueueEncryptedLocation(tst, encrypted);
}

export async function flushLocationQueue(): Promise<{
  sent: number;
  remaining: number;
}> {
  if (isFlushing) {
    return { sent: 0, remaining: await getQueuedCount() };
  }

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
    };
    if (config.username) headers['X-Limit-U'] = config.username;
    if (config.deviceId) headers['X-Limit-D'] = config.deviceId;

    while (true) {
      const batch = await getQueuedLocations(25);
      if (batch.length === 0) break;

      let batchFailed = false;
      for (const item of batch) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15_000);
        try {
          const response = await fetch(config.webhookUrl, {
            method: 'POST',
            headers,
            body: item.payloadJson,
            signal: controller.signal,
          });

          if (!response.ok) {
            await incrementQueuedAttempts(item.id);
            batchFailed = true;
            break;
          }

          await deleteQueuedLocation(item.id);
          await setLastUploadTimestamp(item.tst);
          sent += 1;
        } catch {
          await incrementQueuedAttempts(item.id);
          batchFailed = true;
          break;
        } finally {
          clearTimeout(timeoutId);
        }
      }

      if (batchFailed) break;
    }

    return { sent, remaining: await getQueuedCount() };
  } finally {
    isFlushing = false;
  }
}

export async function sendCurrentLocationNow(): Promise<{
  ok: boolean;
  sent: number;
  remaining: number;
  error?: string;
}> {
  try {
    const location = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    });
    await buildAndEnqueueLocation(location);
    const result = await flushLocationQueue();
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
