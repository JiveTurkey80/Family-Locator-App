import * as Location from 'expo-location';
import { Linking, Platform } from 'react-native';

export interface PermissionDiagnostics {
  foreground: Location.PermissionStatus;
  background: Location.PermissionStatus;
  servicesEnabled: boolean;
  preciseLocation: boolean;
  platform: string;
}

export async function getPermissionDiagnostics(): Promise<PermissionDiagnostics> {
  const [fg, bg, servicesEnabled] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.getBackgroundPermissionsAsync(),
    Location.hasServicesEnabledAsync(),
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
    servicesEnabled,
    preciseLocation,
    platform: Platform.OS,
  };
}

export async function requestAllLocationPermissions(): Promise<{
  foregroundGranted: boolean;
  backgroundGranted: boolean;
}> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') {
    return { foregroundGranted: false, backgroundGranted: false };
  }

  const bg = await Location.requestBackgroundPermissionsAsync();
  return {
    foregroundGranted: true,
    backgroundGranted: bg.status === 'granted',
  };
}

export function openAppSystemSettings(): void {
  void Linking.openSettings();
}
