import * as Battery from 'expo-battery';
import * as Network from 'expo-network';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { isBackgroundTrackingActive } from '../../src/location/backgroundTask';
import {
  flushLocationQueue,
  sendCurrentLocationNow,
} from '../../src/network/uploader';
import {
  clearLocationQueue,
  getQueuedCount,
} from '../../src/storage/locationQueue';
import {
  getLastMotionState,
  getLastUploadTimestamp,
  getQueueBackoffState,
  getRemoteTrackingOverride,
  getServerReplyHealth,
  getWaypoints,
  loadPreferences,
  resetQueueBackoffState,
  type QueueBackoffState,
  type ServerReplyHealth,
} from '../../src/storage/preferences';
import { loadSecureConfig } from '../../src/storage/secureConfig';
import type {
  ConnectionState,
  RemoteTrackingOverride,
} from '../../src/types/location';

function getStateBadge(state: ConnectionState): { label: string; color: string } {
  switch (state) {
    case 'live':
      return { label: 'LIVE', color: '#16A34A' };
    case 'parked':
      return { label: 'PARKED', color: '#D97706' };
    case 'offline':
      return { label: 'OFFLINE', color: '#DC2626' };
    case 'unconfigured':
      return { label: 'UNCONFIGURED', color: '#64748B' };
  }
}

function getBatteryStateLabel(state: Battery.BatteryState): string {
  switch (state) {
    case Battery.BatteryState.CHARGING:
      return 'Charging';
    case Battery.BatteryState.FULL:
      return 'Full (plugged in)';
    case Battery.BatteryState.UNPLUGGED:
      return 'Unplugged';
    default:
      return 'reported in payload';
  }
}

export default function StatusScreen() {
  const [connectionState, setConnectionState] =
    useState<ConnectionState>('unconfigured');
  const [lastUploadTst, setLastUploadTst] = useState<number | null>(null);
  const [queuedCount, setQueuedCount] = useState<number>(0);
  const [batteryPct, setBatteryPct] = useState<number | null>(null);
  const [batteryState, setBatteryState] = useState<Battery.BatteryState>(
    Battery.BatteryState.UNKNOWN
  );
  const [motionState, setMotionState] = useState<'moving' | 'stationary'>(
    'stationary'
  );
  const [remoteOverride, setRemoteOverride] =
    useState<RemoteTrackingOverride | null>(null);
  const [trackingActive, setTrackingActive] = useState(false);
  const [waypointCount, setWaypointCount] = useState(0);
  const [replyHealth, setReplyHealth] = useState<ServerReplyHealth>({
    lastEncryptedReplyAt: null,
    consecutiveEmptyReplies: 0,
  });
  const [backoff, setBackoff] = useState<QueueBackoffState>({
    nextRetryAt: 0,
    consecutiveFailures: 0,
  });
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const refreshStatus = useCallback(async () => {
    const [
      config,
      net,
      queue,
      lastTst,
      batt,
      battState,
      motion,
      remote,
      prefs,
      taskRunning,
      waypoints,
      health,
      queueBackoff,
    ] = await Promise.all([
      loadSecureConfig(),
      Network.getNetworkStateAsync(),
      getQueuedCount(),
      getLastUploadTimestamp(),
      Battery.getBatteryLevelAsync().catch(() => -1),
      Battery.getBatteryStateAsync().catch(() => Battery.BatteryState.UNKNOWN),
      getLastMotionState(),
      getRemoteTrackingOverride(),
      loadPreferences(),
      isBackgroundTrackingActive(),
      getWaypoints(),
      getServerReplyHealth(),
      getQueueBackoffState(),
    ]);

    setQueuedCount(queue);
    setLastUploadTst(lastTst);
    setBatteryPct(batt >= 0 ? Math.round(batt * 100) : null);
    setBatteryState(battState);
    setMotionState(motion);
    setRemoteOverride(remote);
    setTrackingActive(taskRunning);
    setWaypointCount(waypoints.length);
    setReplyHealth(health);
    setBackoff(queueBackoff);

    if (!config) {
      setConnectionState('unconfigured');
    } else if (!net.isConnected || net.isInternetReachable === false) {
      setConnectionState('offline');
    } else if (!prefs.trackingEnabled || !taskRunning) {
      setConnectionState('parked');
    } else {
      setConnectionState('live');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshStatus();
    }, [refreshStatus])
  );

  const handleSendNow = async () => {
    setSending(true);
    try {
      const res = await sendCurrentLocationNow();
      await refreshStatus();
      if (res.ok) {
        Alert.alert('Location Sent', 'Encrypted location update uploaded.');
      } else {
        Alert.alert(
          'Queued Offline',
          res.error
            ? `${res.error}. Queued points: ${res.remaining}`
            : `Saved to offline queue (${res.remaining} pending).`
        );
      }
    } finally {
      setSending(false);
    }
  };

  const handleFlushQueue = async () => {
    setSending(true);
    try {
      const res = await flushLocationQueue({ ignoreBackoff: true });
      await refreshStatus();
      Alert.alert(
        'Queue Sync',
        `Uploaded ${res.sent} point(s). Remaining in queue: ${res.remaining}.`
      );
    } finally {
      setSending(false);
    }
  };

  const handleClearQueue = () => {
    Alert.alert(
      'Clear Offline Queue',
      `Discard all ${queuedCount} pending location point(s)? This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear Queue',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              await Promise.all([clearLocationQueue(), resetQueueBackoffState()]);
              await refreshStatus();
            })();
          },
        },
      ]
    );
  };

  const badge = getStateBadge(connectionState);
  const showUnverifiedWarning =
    connectionState !== 'unconfigured' &&
    ((replyHealth.lastEncryptedReplyAt === null &&
      replyHealth.consecutiveEmptyReplies >= 3) ||
      replyHealth.consecutiveEmptyReplies >= 15);
  const backoffRemainingSec =
    queuedCount > 0 && backoff.nextRetryAt > Date.now()
      ? Math.ceil((backoff.nextRetryAt - Date.now()) / 1000)
      : 0;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await refreshStatus();
            setRefreshing(false);
          }}
          tintColor="#2563EB"
        />
      }
    >
      <View style={styles.card}>
        <Text style={styles.cardLabel}>Connection State</Text>
        <View style={[styles.badge, { backgroundColor: badge.color }]}>
          <Text style={styles.badgeText}>{badge.label}</Text>
        </View>
        <Text style={styles.metaText}>
          Background Service: {trackingActive ? 'Running' : 'Stopped'} (
          {remoteOverride?.mode === 'move'
            ? 'Live — Remote'
            : motionState === 'moving'
              ? 'High-Frequency'
              : 'Battery-Saving'}
          )
        </Text>
        {waypointCount > 0 && (
          <Text style={styles.metaSubText}>
            Zone Geofences Active: {waypointCount}
          </Text>
        )}
      </View>

      {showUnverifiedWarning && (
        <View style={styles.warningCard}>
          <Text style={styles.warningTitle}>Check Webhook & Encryption Key</Text>
          <Text style={styles.warningBody}>
            The last {replyHealth.consecutiveEmptyReplies} uploads received empty
            replies from Home Assistant. If you have other family members set up,
            your setup link or encryption key may be outdated.
          </Text>
        </View>
      )}

      <View style={styles.grid}>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Offline Queue</Text>
          <Text style={styles.statValue}>{queuedCount}</Text>
          <Text style={styles.statHint}>
            {backoffRemainingSec > 0
              ? `retry in ${backoffRemainingSec >= 60 ? `${Math.ceil(backoffRemainingSec / 60)}m` : `${backoffRemainingSec}s`}`
              : 'points pending'}
          </Text>
        </View>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Battery Level</Text>
          <Text style={styles.statValue}>
            {batteryPct !== null ? `${batteryPct}%` : '--'}
          </Text>
          <Text style={styles.statHint}>{getBatteryStateLabel(batteryState)}</Text>
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>Last Successful Encrypted Upload</Text>
        <Text style={styles.timestampText}>
          {lastUploadTst
            ? new Date(lastUploadTst * 1000).toLocaleString()
            : 'No uploads recorded yet'}
        </Text>
      </View>

      <Pressable
        style={[styles.primaryBtn, sending && styles.disabledBtn]}
        onPress={handleSendNow}
        disabled={sending}
      >
        {sending ? (
          <ActivityIndicator color="#FFFFFF" />
        ) : (
          <Text style={styles.primaryBtnText}>Send Location Now</Text>
        )}
      </Pressable>

      {queuedCount > 0 && (
        <>
          <Pressable
            style={[styles.secondaryBtn, sending && styles.disabledBtn]}
            onPress={handleFlushQueue}
            disabled={sending}
          >
            <Text style={styles.secondaryBtnText}>
              Flush Offline Queue ({queuedCount})
            </Text>
          </Pressable>
          <Pressable
            style={[styles.dangerBtn, sending && styles.disabledBtn]}
            onPress={handleClearQueue}
            disabled={sending}
          >
            <Text style={styles.dangerBtnText}>Clear Offline Queue</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F172A' },
  content: { padding: 20, gap: 14 },
  card: {
    backgroundColor: '#1E293B',
    borderRadius: 14,
    padding: 18,
    borderWidth: 1,
    borderColor: '#334155',
  },
  cardLabel: { color: '#94A3B8', fontSize: 13, fontWeight: '600', marginBottom: 10 },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
  },
  badgeText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13, letterSpacing: 0.8 },
  metaText: { color: '#CBD5E1', fontSize: 13, marginTop: 10 },
  metaSubText: { color: '#94A3B8', fontSize: 12, marginTop: 4 },
  warningCard: {
    backgroundColor: '#451A03',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#D97706',
  },
  warningTitle: { color: '#FDE68A', fontSize: 14, fontWeight: '700', marginBottom: 4 },
  warningBody: { color: '#FEF3C7', fontSize: 13, lineHeight: 18 },
  grid: { flexDirection: 'row', gap: 12 },
  statBox: {
    flex: 1,
    backgroundColor: '#1E293B',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
  },
  statLabel: { color: '#94A3B8', fontSize: 13, fontWeight: '600' },
  statValue: { color: '#F8FAFC', fontSize: 28, fontWeight: '800', marginTop: 6 },
  statHint: { color: '#64748B', fontSize: 12, marginTop: 2 },
  timestampText: { color: '#F8FAFC', fontSize: 15, fontWeight: '600' },
  primaryBtn: {
    backgroundColor: '#2563EB',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 6,
  },
  secondaryBtn: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#3B82F6',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  dangerBtn: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#DC2626',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  disabledBtn: { opacity: 0.6 },
  primaryBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  secondaryBtnText: { color: '#60A5FA', fontSize: 14, fontWeight: '700' },
  dangerBtnText: { color: '#F87171', fontSize: 14, fontWeight: '700' },
});
