import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import {
  buildAndEnqueueLocation,
  buildAndEnqueueTransition,
  flushLocationQueue,
  registerServerCommandHandler,
  sendCurrentLocationNow,
  sendDeviceStatusNow,
  sendWaypointsInventoryNow,
} from '../network/uploader';
import {
  getLastMotionState,
  getLowSpeedSince,
  getRemoteTrackingOverride,
  getWaypoints,
  loadPreferences,
  setLastMotionState,
  setLowSpeedSince,
  setRemoteTrackingOverride,
  setWaypoints,
} from '../storage/preferences';
import type {
  OwnTracksCommandMessage,
  OwnTracksWaypoint,
  RemoteTrackingOverride,
  TrackingSensitivity,
} from '../types/location';

export const LOCATION_TASK_NAME = 'family-locator-background-location';
export const GEOFENCE_TASK_NAME = 'family-locator-ios-follow-geofence';

const FOLLOW_REGION_ID = '+follow';
const WAYPOINT_PREFIX = 'wp:';
const FOLLOW_REGION_RADIUS_M = 100; // ~100 m is the smallest radius iOS honours reliably
const FOLLOW_RECENTER_MIN_M = 75;
const MAX_IOS_WAYPOINTS = 19; // iOS caps monitored regions at 20 (1 reserved for +follow)
const MAX_ANDROID_WAYPOINTS = 99; // Android caps monitored geofences at 100

const MOVING_SPEED_THRESHOLD_MPS = 2.5; // ~5.6 mph
const STATIONARY_SPEED_THRESHOLD_MPS = 1.3; // ~2.9 mph (matches hub.py mph < 3)
const STATIONARY_DEBOUNCE_MS = 4 * 60 * 1000; // matches const.py STOP_MINUTES = 4
const REMOTE_MOVE_TTL_MS = 20 * 60 * 1000; // safety TTL above WATCH_DEFAULT_MINUTES (15m)
const REMOTE_MOVE_RENEW_THRESHOLD_MS = 10 * 60 * 1000;

const MODE_SIGNIFICANT = 1;
const MODE_MOVE = 2;

let lastGeofenceCenter: { latitude: number; longitude: number } | null = null;

function distanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(a));
}

function waypointRegionId(wp: OwnTracksWaypoint, index: number): string {
  return `${WAYPOINT_PREFIX}${index}:${wp.desc}`;
}

export async function syncGeofences(
  followCenter?: { latitude: number; longitude: number } | null,
  force = false
): Promise<void> {
  try {
    const [prefs, bg, waypoints] = await Promise.all([
      loadPreferences(),
      Location.getBackgroundPermissionsAsync(),
      getWaypoints(),
    ]);
    if (!prefs.trackingEnabled || bg.status !== 'granted') return;

    const alreadyActive = await Location.hasStartedGeofencingAsync(GEOFENCE_TASK_NAME);
    const maxWp = Platform.OS === 'ios' ? MAX_IOS_WAYPOINTS : MAX_ANDROID_WAYPOINTS;
    const regions: Location.LocationRegion[] = waypoints
      .slice(0, maxWp)
      .map((wp, idx) => ({
        identifier: waypointRegionId(wp, idx),
        latitude: wp.lat,
        longitude: wp.lon,
        radius: Math.max(50, wp.rad),
        notifyOnEnter: true,
        notifyOnExit: true,
      }));

    if (Platform.OS === 'ios') {
      const center = followCenter ?? lastGeofenceCenter;
      if (center) {
        if (
          !force &&
          alreadyActive &&
          lastGeofenceCenter &&
          distanceMeters(
            lastGeofenceCenter.latitude,
            lastGeofenceCenter.longitude,
            center.latitude,
            center.longitude
          ) < FOLLOW_RECENTER_MIN_M
        ) {
          return;
        }
        regions.push({
          identifier: FOLLOW_REGION_ID,
          latitude: center.latitude,
          longitude: center.longitude,
          radius: FOLLOW_REGION_RADIUS_M,
          notifyOnEnter: false,
          notifyOnExit: true,
        });
        lastGeofenceCenter = {
          latitude: center.latitude,
          longitude: center.longitude,
        };
      }
    }

    if (regions.length === 0) {
      if (alreadyActive) {
        await Location.stopGeofencingAsync(GEOFENCE_TASK_NAME);
      }
      return;
    }

    await Location.startGeofencingAsync(GEOFENCE_TASK_NAME, regions);
  } catch {
    // Best-effort geofence helper; never block normal location updates.
  }
}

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
      // With direct foreground-service dispatch on Android (bypassing JobScheduler),
      // we can honor 2s live intervals so consecutive fixes stay well inside
      // Clan Radar's <= 6s crash detection window.
      const timeInterval =
        Platform.OS === 'android'
          ? clamp((remoteOverride.moveModeLocatorIntervalSec ?? 2) * 1000, 2_000, 60_000)
          : clamp((remoteOverride.locatorIntervalSec ?? 2) * 1000, 1_000, 60_000);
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
      sensitivity === 'high' ? 2_000 : sensitivity === 'balanced' ? 3_000 : 30_000;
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

  // Stationary / parked mode:
  // On iOS, expo-location ignores timeInterval, so distanceInterval: 0 would keep
  // GPS active continuously. Use a coarse distance filter + low accuracy and let
  // the +follow (100m) and saved-place geofences wake us immediately on departure.
  const isIos = Platform.OS === 'ios';
  const timeInterval =
    sensitivity === 'high' ? 60_000 : sensitivity === 'balanced' ? 120_000 : 300_000;
  const stationaryDistanceInterval = isIos
    ? sensitivity === 'high'
      ? 250
      : sensitivity === 'balanced'
        ? 500
        : 1_000
    : 0;
  const stationaryAccuracy = isIos
    ? sensitivity === 'battery_saver'
      ? Location.Accuracy.Lowest
      : Location.Accuracy.Low
    : Location.Accuracy.Balanced;

  return {
    accuracy: stationaryAccuracy,
    timeInterval,
    distanceInterval: stationaryDistanceInterval,
    showsBackgroundLocationIndicator: true,
    pausesUpdatesAutomatically: isIos,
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

interface GeofenceTaskPayload {
  eventType: Location.LocationGeofencingEventType;
  region: Location.LocationRegion;
}

function isFollowRegionName(desc: string): boolean {
  return desc.startsWith('+') && desc.endsWith('follow');
}

/**
 * Applies Clan Radar `setWaypoints` updates (adds, edits, and out-of-range
 * coordinate deletions) and immediately re-registers OS geofences.
 */
async function applyRemoteWaypoints(
  rawList: Array<Record<string, unknown>>
): Promise<void> {
  if (!Array.isArray(rawList) || rawList.length === 0) return;

  const existing = await getWaypoints();
  const next = [...existing];
  let changed = false;

  for (const item of rawList) {
    if (typeof item !== 'object' || item === null) continue;
    const desc = typeof item.desc === 'string' ? item.desc.trim() : '';
    if (!desc || isFollowRegionName(desc)) continue;

    const lat = typeof item.lat === 'number' ? item.lat : Number(item.lat);
    const lon = typeof item.lon === 'number' ? item.lon : Number(item.lon);
    const rad = typeof item.rad === 'number' ? item.rad : Number(item.rad);
    const tst =
      item.tst !== undefined && Number.isFinite(Number(item.tst))
        ? Math.floor(Number(item.tst))
        : undefined;
    const rid =
      typeof item.rid === 'string' && item.rid.trim().length > 0
        ? item.rid.trim()
        : undefined;

    const matchIdx = next.findIndex((wp) => {
      if (rid && wp.rid && wp.rid === rid) return true;
      if (tst !== undefined && wp.tst !== undefined && wp.tst === tst) return true;
      return false;
    });

    const isDeletion =
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180 ||
      !Number.isFinite(rad) ||
      rad <= 0;

    if (isDeletion) {
      if (matchIdx >= 0) {
        next.splice(matchIdx, 1);
        changed = true;
      }
      continue;
    }

    const updated: OwnTracksWaypoint = {
      desc,
      lat,
      lon,
      rad: Math.max(50, Math.round(rad)),
      ...(tst !== undefined && { tst }),
      ...(rid !== undefined
        ? { rid }
        : matchIdx >= 0 && next[matchIdx].rid
          ? { rid: next[matchIdx].rid }
          : {}),
    };

    if (matchIdx >= 0) {
      next[matchIdx] = updated;
    } else {
      next.push(updated);
    }
    changed = true;
  }

  if (changed) {
    await setWaypoints(next);
    await syncGeofences(undefined, true);
  }
}

export async function handleServerCommands(
  commands: OwnTracksCommandMessage[]
): Promise<void> {
  let latestSetConfig: OwnTracksCommandMessage | null = null;
  let shouldReportLocation = false;
  let shouldReportStatus = false;
  let shouldReportWaypoints = false;
  const incomingWaypointBatches: Array<Array<Record<string, unknown>>> = [];

  for (const cmd of commands) {
    if (cmd.action === 'setConfiguration' && cmd.configuration) {
      latestSetConfig = cmd;
    } else if (cmd.action === 'reportLocation') {
      shouldReportLocation = true;
    } else if (cmd.action === 'status' || cmd.action === 'reportStatus') {
      shouldReportStatus = true;
    } else if (cmd.action === 'waypoints') {
      shouldReportWaypoints = true;
    } else if (
      cmd.action === 'setWaypoints' &&
      Array.isArray(cmd.waypoints?.waypoints)
    ) {
      incomingWaypointBatches.push(cmd.waypoints.waypoints);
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

  for (const batch of incomingWaypointBatches) {
    await applyRemoteWaypoints(batch);
  }

  if (shouldReportWaypoints) {
    await sendWaypointsInventoryNow();
  }

  if (shouldReportLocation && prefs.trackingEnabled) {
    await sendCurrentLocationNow({ trigger: 'r', processCommands: false });
  }

  if (shouldReportStatus) {
    await sendDeviceStatusNow();
  }
}

registerServerCommandHandler(handleServerCommands);

TaskManager.defineTask<GeofenceTaskPayload>(
  GEOFENCE_TASK_NAME,
  async ({ data, error }) => {
    try {
      if (error || !data?.region) {
        return;
      }

      const prefs = await loadPreferences();
      if (!prefs.trackingEnabled) {
        return;
      }

      const regionId = data.region.identifier ?? '';

      // 1. iOS +follow wake-up geofence
      if (regionId === FOLLOW_REGION_ID) {
        if (
          Platform.OS !== 'ios' ||
          data.eventType !== Location.LocationGeofencingEventType.Exit
        ) {
          return;
        }

        let loc: Location.LocationObject | null = null;
        try {
          loc = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          });
        } catch {
          loc = await Location.getLastKnownPositionAsync().catch(() => null);
        }

        if (loc) {
          try {
            await buildAndEnqueueLocation(loc, 'c');
            await flushLocationQueue();
          } catch {
            // Ignore if app is not yet configured
          }
          await syncGeofences(
            { latitude: loc.coords.latitude, longitude: loc.coords.longitude },
            true
          );
        }

        const active = await isBackgroundTrackingActive();
        if (!active) {
          await startBackgroundTracking(prefs.sensitivity);
        }
        return;
      }

      // 2. Server waypoint enter/leave transition (Android & iOS)
      if (
        data.eventType !== Location.LocationGeofencingEventType.Enter &&
        data.eventType !== Location.LocationGeofencingEventType.Exit
      ) {
        return;
      }

      const event: 'enter' | 'leave' =
        data.eventType === Location.LocationGeofencingEventType.Enter
          ? 'enter'
          : 'leave';

      const waypoints = await getWaypoints();
      const matched =
        waypoints.find((wp, idx) => waypointRegionId(wp, idx) === regionId) ??
        ({
          desc: regionId.replace(/^wp:\d+:/, '') || 'Zone',
          lat: data.region.latitude,
          lon: data.region.longitude,
          rad: data.region.radius,
        } satisfies OwnTracksWaypoint);

      let loc: Location.LocationObject | null = null;
      try {
        loc = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
      } catch {
        loc = await Location.getLastKnownPositionAsync().catch(() => null);
      }

      try {
        await buildAndEnqueueTransition(event, matched, loc);
        // Leaving a waypoint prompts Clan Radar to return a live-mode command immediately.
        await flushLocationQueue({ ignoreBackoff: true });
      } catch {
        // Ignore if app is not yet configured
      }

      if (event === 'leave') {
        const active = await isBackgroundTrackingActive();
        if (!active) {
          await startBackgroundTracking(prefs.sensitivity);
        }
      }
    } catch {
      // Never leave a background task promise rejected.
    }
  }
);

TaskManager.defineTask<LocationTaskPayload>(
  LOCATION_TASK_NAME,
  async ({ data, error }) => {
    try {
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

      const latestLoc = data.locations[data.locations.length - 1];
      if (Platform.OS === 'ios') {
        await syncGeofences({
          latitude: latestLoc.coords.latitude,
          longitude: latestLoc.coords.longitude,
        });
      }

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
    } catch {
      // Never leave a background task promise rejected.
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

  if (Platform.OS === 'ios') {
    const lastKnown = await Location.getLastKnownPositionAsync().catch(() => null);
    await syncGeofences(
      lastKnown
        ? {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
          }
        : null,
      true
    );
  } else {
    await syncGeofences(null, true);
  }

  return true;
}

export async function stopBackgroundTracking(): Promise<void> {
  await Promise.all([setRemoteTrackingOverride(null), setLowSpeedSince(null)]);
  const isRegistered = await TaskManager.isTaskRegisteredAsync(LOCATION_TASK_NAME);
  if (isRegistered) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
  }
  lastGeofenceCenter = null;
  const isGeofencing = await TaskManager.isTaskRegisteredAsync(GEOFENCE_TASK_NAME);
  if (isGeofencing) {
    await Location.stopGeofencingAsync(GEOFENCE_TASK_NAME);
  }
}

export async function isBackgroundTrackingActive(): Promise<boolean> {
  return Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
}
