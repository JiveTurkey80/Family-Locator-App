import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewNavigation } from 'react-native-webview';
import {
  getMapCacheClearNonce,
  loadPreferences,
} from '../../src/storage/preferences';

interface WebViewHandle {
  clearCache?: (includeDiskFiles: boolean) => void;
  reload: () => void;
  goBack: () => void;
}

export default function MapScreen() {
  const router = useRouter();
  const webViewRef = useRef<WebViewHandle | null>(null);
  const [dashboardUrl, setDashboardUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [canGoBack, setCanGoBack] = useState(false);
  const lastCacheNonceRef = useRef<number>(0);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        const [prefs, cacheNonce] = await Promise.all([
          loadPreferences(),
          getMapCacheClearNonce(),
        ]);
        setDashboardUrl(prefs.haDashboardUrl);
        setLoading(false);

        if (cacheNonce > 0 && cacheNonce !== lastCacheNonceRef.current) {
          const hadPrevious = lastCacheNonceRef.current !== 0;
          lastCacheNonceRef.current = cacheNonce;
          if (hadPrevious || webViewRef.current) {
            webViewRef.current?.clearCache?.(true);
            webViewRef.current?.reload();
          }
        }
      })();
    }, [])
  );

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return undefined;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (canGoBack && webViewRef.current) {
          webViewRef.current.goBack();
          return true;
        }
        return false;
      });
      return () => sub.remove();
    }, [canGoBack])
  );

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#2563EB" />
      </View>
    );
  }

  if (!dashboardUrl) {
    return (
      <SafeAreaView style={styles.centered}>
        <Ionicons name="map-outline" size={56} color="#64748B" />
        <Text style={styles.emptyTitle}>No Map Dashboard URL Configured</Text>
        <Text style={styles.emptySub}>
          Add your Home Assistant Family Locator dashboard URL in Setup or Settings to view the live family map.
        </Text>
        <Pressable style={styles.btn} onPress={() => router.push('/setup')}>
          <Text style={styles.btnText}>Open Setup</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <WebView
        ref={webViewRef as never}
        source={{ uri: dashboardUrl }}
        style={styles.webview}
        sharedCookiesEnabled={true}
        thirdPartyCookiesEnabled={true}
        domStorageEnabled={true}
        javaScriptEnabled={true}
        allowsInlineMediaPlayback={true}
        onNavigationStateChange={(navState: WebViewNavigation) =>
          setCanGoBack(navState.canGoBack)
        }
        startInLoadingState={true}
        renderLoading={() => (
          <View style={[StyleSheet.absoluteFill, styles.webviewLoader]}>
            <ActivityIndicator size="large" color="#2563EB" />
          </View>
        )}
      />
      <Pressable
        style={styles.reloadFab}
        onPress={() => webViewRef.current?.reload()}
        accessibilityLabel="Reload Map"
      >
        <Ionicons name="refresh" size={20} color="#F8FAFC" />
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F172A' },
  webview: { flex: 1, backgroundColor: '#0F172A' },
  webviewLoader: {
    backgroundColor: '#0F172A',
    justifyContent: 'center',
    alignItems: 'center',
  },
  centered: {
    flex: 1,
    backgroundColor: '#0F172A',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 28,
  },
  emptyTitle: {
    color: '#F8FAFC',
    fontSize: 18,
    fontWeight: '700',
    marginTop: 16,
    textAlign: 'center',
  },
  emptySub: {
    color: '#94A3B8',
    fontSize: 14,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 20,
  },
  btn: {
    backgroundColor: '#2563EB',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 10,
  },
  btnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  reloadFab: {
    position: 'absolute',
    left: 16,
    bottom: 16,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    borderWidth: 1,
    borderColor: '#334155',
    justifyContent: 'center',
    alignItems: 'center',
  },
});
