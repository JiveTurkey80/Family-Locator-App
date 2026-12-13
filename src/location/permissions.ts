import * as Location from 'expo-location';
import { Linking, PermissionsAndroid, Platform } from 'react-native';

export interface PermissionDiagnostics {
  foreground: Location.PermissionStatus;
  background: Location.PermissionStatus;
  notifications: 'granted' | 'denied' | 'not_applicable';
  servicesEnabled: boolean;
  preciseLocation: boolean;
  platform: string;
}

async function checkNotificationPermission(): Promise<
  'granted' | 'denied' | 'not_applicable'
> {
  if (Platform.OS !== 'android' || Platform.Version < 33) {
    return 'not_applicable';
  }
  const granted = await PermissionsAndroid.check(
    PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
  );
  return granted ? 'granted' : 'denied';
}

export async function getPermissionDiagnostics(): Promise<PermissionDiagnostics> {
  const [fg, bg, servicesEnabled, notifications] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.getBackgroundPermissionsAsync(),
    Location.hasServicesEnabledAsync(),
    checkNotificationPermission(),
  ]);

  const preciseLocation =
    Platform.OS === 'ios'
      ? (fg as Location.LocationPermissionResponse & { ios?: { scope?: string } })
          .ios?.scope === 'whenInUse' ||
        (fg as Location.LocationPermissionResponse & { ios?: { scope?: string } })
          .ios?.scope === 'always' ||
        fg.granted
      : fg.granted;

  return {
    foreground: fg.status,
    background: bg.status,
    notifications,
    servicesEnabled,
    preciseLocation,
    platform: Platform.OS,
  };
}

export async function requestAllLocationPermissions(): Promise<{
  foregroundGranted: boolean;
  backgroundGranted: boolean;
  notificationsGranted: boolean;
}> {
  let notificationsGranted = true;
  if (Platform.OS === 'android' && Platform.Version >= 33) {
    const notifResult = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
    );
    notificationsGranted = notifResult === PermissionsAndroid.RESULTS.GRANTED;
  }

  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') {
    return {
      foregroundGranted: false,
      backgroundGranted: false,
      notificationsGranted,
    };
  }

  const bg = await Location.requestBackgroundPermissionsAsync();
  return {
    foregroundGranted: true,
    backgroundGranted: bg.status === 'granted',
    notificationsGranted,
  };
}

export function openAppSystemSettings(): void {
  void Linking.openSettings();
}
