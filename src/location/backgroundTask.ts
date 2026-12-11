import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { buildAndEnqueueLocation, flushLocationQueue } from '../network/uploader';
import {
  getLastMotionState,
  loadPreferences,
  setLastMotionState,
} from '../storage/preferences';
import type { TrackingSensitivity } from '../types/location';

export const LOCATION_TASK_NAME = 'family-locator-background-location';

const MOVING_SPEED_THRESHOLD_MPS = 2.5; // ~9 km/h
const STATIONARY_SPEED_THRESHOLD_MPS = 0.8; // ~2.9 km/h

function getLocationOptions(
  sensitivity: TrackingSensitivity,
  mode: 'moving' | 'stationary'
): Location.LocationTaskOptions {
  if (mode === 'moving') {
    const timeInterval =
      sensitivity === 'high' ? 10_000 : sensitivity === 'balanced' ? 20_000 : 45_000;
    const distanceInterval =
      sensitivity === 'high' ? 15 : sensitivity === 'balanced' ? 30 : 75;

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
    sensitivity === 'high' ? 60_000 : sensitivity === 'balanced' ? 180_000 : 300_000;
  const distanceInterval =
    sensitivity === 'high' ? 50 : sensitivity === 'balanced' ? 100 : 200;

  return {
    accuracy: Location.Accuracy.Balanced,
    timeInterval,
    distanceInterval,
    deferredUpdatesInterval: timeInterval,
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

TaskManager.defineTask<LocationTaskPayload>(
  LOCATION_TASK_NAME,
  async ({ data, error }) => {
    if (error || !data?.locations?.length) {
      return;
    }

    for (const loc of data.locations) {
      try {
        await buildAndEnqueueLocation(loc);
      } catch {
        // Ignore if app is not yet configured
      }
    }

    await flushLocationQueue();

    const latest = data.locations[data.locations.length - 1];
    const speed = latest.coords.speed ?? 0;
    const currentMode = await getLastMotionState();

    if (currentMode === 'stationary' && speed >= MOVING_SPEED_THRESHOLD_MPS) {
      await setLastMotionState('moving');
      const prefs = await loadPreferences();
      if (prefs.trackingEnabled) {
        await startBackgroundTracking(prefs.sensitivity, 'moving');
      }
    } else if (
      currentMode === 'moving' &&
      speed >= 0 &&
      speed < STATIONARY_SPEED_THRESHOLD_MPS
    ) {
      await setLastMotionState('stationary');
      const prefs = await loadPreferences();
      if (prefs.trackingEnabled) {
        await startBackgroundTracking(prefs.sensitivity, 'stationary');
      }
    }
  }
);

export async function startBackgroundTracking(
  sensitivity?: TrackingSensitivity,
  forcedMode?: 'moving' | 'stationary'
): Promise<boolean> {
  const fg = await Location.getForegroundPermissionsAsync();
  const bg = await Location.getBackgroundPermissionsAsync();

  if (fg.status !== 'granted' || bg.status !== 'granted') {
    return false;
  }

  const prefs = await loadPreferences();
  const activeSensitivity = sensitivity ?? prefs.sensitivity;
  const mode = forcedMode ?? (await getLastMotionState());

  await Location.startLocationUpdatesAsync(
    LOCATION_TASK_NAME,
    getLocationOptions(activeSensitivity, mode)
  );
  return true;
}

export async function stopBackgroundTracking(): Promise<void> {
  const isRegistered = await TaskManager.isTaskRegisteredAsync(LOCATION_TASK_NAME);
  if (isRegistered) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
  }
}

export async function isBackgroundTrackingActive(): Promise<boolean> {
  return Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
}
