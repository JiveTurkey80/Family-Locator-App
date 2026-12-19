import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Family Locator',
  slug: 'family-locator-app',
  version: '1.3.0',
  orientation: 'portrait',
  scheme: ['familylocator', 'clanradar', 'owntracks'],
  userInterfaceStyle: 'automatic',
  newArchEnabled: false,
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'com.familylocator.app',
    infoPlist: {
      NSLocationAlwaysAndWhenInUseUsageDescription:
        'Family Locator needs continuous background location access to send encrypted location updates to your Home Assistant server even when the app is closed.',
      NSLocationWhenInUseUsageDescription:
        'Family Locator needs location access to show your position and send encrypted updates to Home Assistant.',
      NSCameraUsageDescription:
        'Family Locator uses the camera to scan QR setup codes from Home Assistant.',
      UIBackgroundModes: ['location', 'fetch'],
    },
  },
  android: {
    package: 'com.familylocator.app',
    permissions: [
      'ACCESS_COARSE_LOCATION',
      'ACCESS_FINE_LOCATION',
      'ACCESS_BACKGROUND_LOCATION',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_LOCATION',
      'POST_NOTIFICATIONS',
      'RECEIVE_BOOT_COMPLETED',
      'CAMERA',
      'INTERNET',
      'ACCESS_NETWORK_STATE',
      'WAKE_LOCK',
    ],
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: false,
        data: [
          { scheme: 'familylocator' },
          { scheme: 'clanradar' },
          { scheme: 'owntracks', host: 'config' },
          { scheme: 'owntracks', pathPrefix: '/config' },
        ],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    'expo-sqlite',
    'react-native-libsodium',
    './plugins/withBackgroundLocationUpdates',
    [
      'expo-location',
      {
        locationAlwaysAndWhenInUsePermission:
          'Allow Family Locator to access your location in the background to send encrypted updates to Home Assistant.',
        locationAlwaysPermission:
          'Allow Family Locator to access your location at all times for reliable background tracking.',
        locationWhenInUsePermission:
          'Allow Family Locator to access your location while using the app.',
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      },
    ],
    [
      'expo-camera',
      {
        cameraPermission: 'Allow Family Locator to access your camera to scan setup QR codes.',
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
  owner: 'bean80',
  extra: {
    eas: {
      projectId: '41a32598-9160-45c1-981c-7ff87d389b35',
    },
  },
});
