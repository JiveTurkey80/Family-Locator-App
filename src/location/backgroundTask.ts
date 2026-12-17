import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import {
  buildAndEnqueueLocation,
  flushLocationQueue,
  registerServerCommandHandler,
  sendCurrentLocationNow,
} from '../network/uploader';
import {
  getLastMotionState,
  getLowSpeedSince,
  getRemoteTrackingOverride,
  loadPreferences,
  setLastMotionState,
  setLowSpeedSince,
  setRemoteTrackingOverride,
} from '../storage/preferences';
import type {
  OwnTracksCommandMessage,
  RemoteTrackingOverride,
  TrackingSensitivity,
} from '../types/location';

export const LOCATION_TASK_NAME = 'family-locator-background-location';

const MOVING_SPEED_THRESHOLD_MPS = 2.5; // ~5.6 mph
const STATIONARY_SPEED_THRESHOLD_MPS = 1.3; // ~2.9 mph (matches hub.py mph < 3)
const STATIONARY_DEBOUNCE_MS = 4 * 60 * 1000; // matches const.py STOP_MINUTES = 4
const REMOTE_MOVE_TTL_MS = 20 * 60 * 1000; // safety TTL above WATCH_DEFAULT_MINUTES (15m)
const REMOTE_MOVE_RENEW_THRESHOLD_MS = 10 * 60 * 1000;

const MODE_SIGNIFICANT = 1;
const MODE_MOVE = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function asPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function sameRemoteOverride(
  a: RemoteTrackingOverride | null,
  b: RemoteTrackingOverride | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.mode === b.mode &&
    a.locatorIntervalSec === b.locatorIntervalSec &&
    a.moveModeLocatorIntervalSec === b.moveModeLocatorIntervalSec &&
    a.locatorDisplacementM === b.locatorDisplacementM
  );
}

function getLocationOptions(
  sensitivity: TrackingSensitivity,
  mode: 'moving' | 'stationary',
  remoteOverride?: RemoteTrackingOverride | null
): Location.LocationTaskOptions {
  if (mode === 'moving') {
    if (remoteOverride?.mode === 'move') {
      const timeInterval =
        Platform.OS === 'android'
          ? clamp((remoteOverride.moveModeLocatorIntervalSec ?? 2) * 1000, 1_000, 60_000)
          : clamp((remoteOverride.locatorIntervalSec ?? 5) * 1000, 1_000, 60_000);
      const distanceInterval =
        Platform.OS === 'android'
          ? 0
          : clamp(remoteOverride.locatorDisplacementM ?? 15, 0, 500);

      return {
        accuracy: Location.Accuracy.BestForNavigation,
        timeInterval,
        distanceInterval,
        showsBackgroundLocationIndicator: true,
        pausesUpdatesAutomatically: false,
        activityType: Location.ActivityType.AutomotiveNavigation,
        foregroundService: {
          notificationTitle: 'Family Locator (Live)',
          notificationBody: 'Sending live encrypted location updates',
          notificationColor: '#16A34A',
          killServiceOnDestroy: false,
        },
      };
    }

    const timeInterval =
      sensitivity === 'high' ? 2_000 : sensitivity === 'balanced' ? 5_000 : 30_000;
    const distanceInterval =
      Platform.OS === 'android'
        ? sensitivity === 'battery_saver'
          ? 50
          : 0
        : sensitivity === 'high'
          ? 10
          : sensitivity === 'balanced'
            ? 15
            : 50;

    return {
      accuracy:
        sensitivity === 'battery_saver'
          ? Location.Accuracy.Balanced
          : Location.Accuracy.BestForNavigation,
      timeInterval,
      distanceInterval,
      showsBackgroundLocationIndicator: true,
      pausesUpdatesAutomatically: false,
      activityType: Location.ActivityType.AutomotiveNavigation,
      foregroundService: {
        notificationTitle: 'Family Locator (Active)',
        notificationBody: 'Sending encrypted location updates while moving',
        notificationColor: '#2563EB',
        killServiceOnDestroy: false,
      },
    };
  }

  const timeInterval =
    sensitivity === 'high' ? 60_000 : sensitivity === 'balanced' ? 120_000 : 300_000;

  return {
    accuracy: Location.Accuracy.Balanced,
    timeInterval,
    distanceInterval: 0,
    showsBackgroundLocationIndicator: true,
    pausesUpdatesAutomatically: false,
    activityType: Location.ActivityType.Other,
    foregroundService: {
      notificationTitle: 'Family Locator',
      notificationBody: 'Monitoring location in battery-saving mode',
      notificationColor: '#2563EB',
      killServiceOnDestroy: false,
    },
  };
}

interface LocationTaskPayload {
  locations: Location.LocationObject[];
}

export async function handleServerCommands(
  commands: OwnTracksCommandMessage[]
): Promise<void> {
  let latestSetConfig: OwnTracksCommandMessage | null = null;
  let shouldReportLocation = false;

  for (const cmd of commands) {
    if (cmd.action === 'setConfiguration' && cmd.configuration) {
      latestSetConfig = cmd;
    } else if (cmd.action === 'reportLocation') {
      shouldReportLocation = true;
    }
  }

  const prefs = await loadPreferences();

  if (latestSetConfig?.configuration) {
    const cfg = latestSetConfig.configuration;
    if (cfg.monitoring === MODE_MOVE) {
      if (prefs.trackingEnabled) {
        const now = Date.now();
        const nextOverride: RemoteTrackingOverride = {
          mode: 'move',
          locatorIntervalSec: asPositiveNumber(cfg.locatorInterval),
          moveModeLocatorIntervalSec: asPositiveNumber(cfg.moveModeLocatorInterval),
          locatorDisplacementM:
            typeof cfg.locatorDisplacement === 'number' &&
            Number.isFinite(cfg.locatorDisplacement) &&
            cfg.locatorDisplacement >= 0
              ? cfg.locatorDisplacement
              : undefined,
          updatedAt: now,
          expiresAt: now + REMOTE_MOVE_TTL_MS,
        };

        const [prevOverride, prevMode, active] = await Promise.all([
          getRemoteTrackingOverride(),
          getLastMotionState(),
          isBackgroundTrackingActive(),
        ]);

        await Promise.all([
          setRemoteTrackingOverride(nextOverride),
          setLastMotionState('moving'),
          setLowSpeedSince(null),
        ]);

        if (
          !active ||
          prevMode !== 'moving' ||
          !sameRemoteOverride(prevOverride, nextOverride)
        ) {
          await startBackgroundTracking(prefs.sensitivity, 'moving', nextOverride);
        }
      }
    } else if (cfg.monitoring === MODE_SIGNIFICANT) {
      const [prevOverride, prevMode] = await Promise.all([
        getRemoteTrackingOverride(),
        getLastMotionState(),
      ]);

      await Promise.all([
        setRemoteTrackingOverride(null),
        setLastMotionState('stationary'),
        setLowSpeedSince(null),
      ]);

      if (prefs.trackingEnabled && (prevOverride !== null || prevMode !== 'stationary')) {
        await startBackgroundTracking(prefs.sensitivity, 'stationary', null);
      }
    }
  }

  if (shouldReportLocation && prefs.trackingEnabled) {
    await sendCurrentLocationNow({ trigger: 'r', processCommands: false });
  }
}

registerServerCommandHandler(handleServerCommands);

TaskManager.defineTask<LocationTaskPayload>(
  LOCATION_TASK_NAME,
  async ({ data, error }) => {
    if (error || !data?.locations?.length) {
      return;
    }

    for (const loc of data.locations) {
      try {
        await buildAndEnqueueLocation(loc, 't');
      } catch {
        // Ignore if app is not yet configured
      }
    }

    await flushLocationQueue();

    const validSpeeds = data.locations
      .map((loc) => loc.coords.speed)
      .filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s >= 0);

    const maxSpeed = validSpeeds.length > 0 ? Math.max(...validSpeeds) : null;
    const now = Date.now();
    const [currentMode, remoteOverride, lowSpeedSince] = await Promise.all([
      getLastMotionState(),
      getRemoteTrackingOverride(),
      getLowSpeedSince(),
    ]);

    // Keep remote live mode alive during continuous drives instead of timing out mid-trip.
    if (
      remoteOverride?.mode === 'move' &&
      maxSpeed !== null &&
      maxSpeed >= STATIONARY_SPEED_THRESHOLD_MPS &&
      remoteOverride.expiresAt - now < REMOTE_MOVE_RENEW_THRESHOLD_MS
    ) {
      await setRemoteTrackingOverride({
        ...remoteOverride,
        updatedAt: now,
        expiresAt: now + REMOTE_MOVE_TTL_MS,
      });
    }

    if (maxSpeed === null) {
      return;
    }

    if (maxSpeed >= STATIONARY_SPEED_THRESHOLD_MPS && lowSpeedSince !== null) {
      await setLowSpeedSince(null);
    }

    if (currentMode === 'stationary' && maxSpeed >= MOVING_SPEED_THRESHOLD_MPS) {
      await Promise.all([setLastMotionState('moving'), setLowSpeedSince(null)]);
      const prefs = await loadPreferences();
      if (prefs.trackingEnabled) {
        await startBackgroundTracking(prefs.sensitivity, 'moving', remoteOverride);
      }
    } else if (currentMode === 'moving' && maxSpeed < STATIONARY_SPEED_THRESHOLD_MPS) {
      const since = lowSpeedSince ?? now;
      if (lowSpeedSince === null) {
        await setLowSpeedSince(now);
      }

      // Hold live mode while Home Assistant's remote MOVE override is active.
      if (remoteOverride?.mode === 'move') {
        return;
      }

      if (now - since >= STATIONARY_DEBOUNCE_MS) {
        await Promise.all([setLastMotionState('stationary'), setLowSpeedSince(null)]);
        const prefs = await loadPreferences();
        if (prefs.trackingEnabled) {
          await startBackgroundTracking(prefs.sensitivity, 'stationary', null);
        }
      }
    }
  }
);

export async function startBackgroundTracking(
  sensitivity?: TrackingSensitivity,
  forcedMode?: 'moving' | 'stationary',
  forcedRemoteOverride?: RemoteTrackingOverride | null
): Promise<boolean> {
  const fg = await Location.getForegroundPermissionsAsync();
  const bg = await Location.getBackgroundPermissionsAsync();

  if (fg.status !== 'granted' || bg.status !== 'granted') {
    return false;
  }

  const prefs = await loadPreferences();
  const activeSensitivity = sensitivity ?? prefs.sensitivity;
  const activeOverride =
    forcedRemoteOverride !== undefined
      ? forcedRemoteOverride
      : forcedMode === 'stationary'
        ? null
        : await getRemoteTrackingOverride();
  const mode =
    forcedMode ?? (activeOverride ? 'moving' : await getLastMotionState());

  await Location.startLocationUpdatesAsync(
    LOCATION_TASK_NAME,
    getLocationOptions(activeSensitivity, mode, activeOverride)
  );
  return true;
}

export async function stopBackgroundTracking(): Promise<void> {
  await Promise.all([setRemoteTrackingOverride(null), setLowSpeedSince(null)]);
  const isRegistered = await TaskManager.isTaskRegisteredAsync(LOCATION_TASK_NAME);
  if (isRegistered) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
  }
}

export async function isBackgroundTrackingActive(): Promise<boolean> {
  return Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
}
