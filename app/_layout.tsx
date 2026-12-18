import '../src/location/backgroundTask';

import * as ExpoLinking from 'expo-linking';
import { Stack, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';
import { Alert } from 'react-native';
import { resolveSetupInput } from '../src/linking/parseSetupLink';
import { startBackgroundTracking } from '../src/location/backgroundTask';
import {
  sendDeviceStatusNow,
  startConnectivityFlushListener,
} from '../src/network/uploader';
import {
  loadPreferences,
  resetQueueBackoffState,
  resetServerReplyHealth,
  savePreferences,
  setWaypoints,
} from '../src/storage/preferences';
import { loadSecureConfig, saveSecureConfig } from '../src/storage/secureConfig';

export default function RootLayout() {
  const router = useRouter();

  useEffect(() => {
    const stopNetListener = startConnectivityFlushListener();

    async function handleIncomingUrl(url: string | null) {
      if (!url) return;
      const parsed = await resolveSetupInput(url);
      if (!parsed) return;

      await saveSecureConfig(parsed.config);
      if (parsed.haDashboardUrl) {
        await savePreferences({ haDashboardUrl: parsed.haDashboardUrl });
      }
      if (parsed.waypoints) {
        await setWaypoints(parsed.waypoints);
      }
      await Promise.all([resetServerReplyHealth(), resetQueueBackoffState()]);

      const prefs = await loadPreferences();
      void sendDeviceStatusNow();
      if (prefs.trackingEnabled) {
        await startBackgroundTracking(prefs.sensitivity);
      }

      Alert.alert(
        'Setup Imported',
        'Webhook URL and encryption key were saved securely.',
        [{ text: 'OK', onPress: () => router.replace('/(tabs)') }]
      );
    }

    void ExpoLinking.getInitialURL().then(handleIncomingUrl);
    const subscription = ExpoLinking.addEventListener('url', (event) => {
      void handleIncomingUrl(event.url);
    });

    void (async () => {
      const config = await loadSecureConfig();
      if (!config) {
        router.replace('/setup');
      } else {
        void sendDeviceStatusNow();
        const prefs = await loadPreferences();
        if (prefs.trackingEnabled) {
          await startBackgroundTracking(prefs.sensitivity);
        }
      }
    })();

    return () => {
      stopNetListener();
      subscription.remove();
    };
  }, [router]);

  return (
    <>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen
          name="setup"
          options={{
            headerShown: true,
            title: 'Family Locator Setup',
            presentation: 'modal',
            headerStyle: { backgroundColor: '#0F172A' },
            headerTintColor: '#F8FAFC',
          }}
        />
      </Stack>
    </>
  );
}
