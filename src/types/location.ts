export type TrackingSensitivity = 'balanced' | 'high' | 'battery_saver';

export type ConnectionState = 'live' | 'parked' | 'offline' | 'unconfigured';

/** OwnTracks battery status: 0=unknown, 1=unplugged, 2=charging, 3=full. */
export type OwnTracksBatteryStatus = 0 | 1 | 2 | 3;

/** OwnTracks trigger code: u=manual, r=reportLocation response, t=timer, p=ping, c=region, v=mode change. */
export type OwnTracksTrigger = 'u' | 'r' | 't' | 'p' | 'c' | 'v';

export interface OwnTracksLocationPayload {
  _type: 'location';
  lat: number;
  lon: number;
  tst: number;
  acc?: number;
  alt?: number;
  vel?: number;
  cog?: number;
  batt?: number;
  bs?: OwnTracksBatteryStatus;
  t?: OwnTracksTrigger;
  tid?: string;
  conn?: 'w' | 'm' | 'o';
}

export interface OwnTracksWaypoint {
  desc: string;
  lat: number;
  lon: number;
  rad: number;
  tst?: number;
  rid?: string;
}

export interface OwnTracksWaypointWire {
  _type: 'waypoint';
  desc: string;
  lat: number;
  lon: number;
  rad: number;
  tst: number;
  rid?: string;
}

export interface OwnTracksWaypointsPayload {
  _type: 'waypoints';
  waypoints: OwnTracksWaypointWire[];
}

export interface OwnTracksTransitionPayload {
  _type: 'transition';
  event: 'enter' | 'leave';
  desc: string;
  lat: number;
  lon: number;
  tst: number;
  wtst?: number;
  acc?: number;
  batt?: number;
  bs?: OwnTracksBatteryStatus;
  t?: OwnTracksTrigger;
  tid?: string;
  conn?: 'w' | 'm' | 'o';
}

export interface OwnTracksStatusPayload {
  _type: 'status';
  iOS?: {
    locationManagerAuthorizationStatus:
      | 'kCLAuthorizationStatusAuthorizedAlways'
      | 'kCLAuthorizationStatusAuthorizedWhenInUse'
      | 'kCLAuthorizationStatusDenied'
      | 'kCLAuthorizationStatusNotDetermined';
    locationServicesEnabled: boolean;
  };
  android?: {
    loc: number;
    permissionLocation: boolean;
    permissionBackgroundLocation: boolean;
    locationServicesEnabled: boolean;
    notificationPermission?: boolean;
  };
}

export type OwnTracksOutgoingPayload =
  | OwnTracksLocationPayload
  | OwnTracksTransitionPayload
  | OwnTracksStatusPayload
  | OwnTracksWaypointsPayload;

export interface OwnTracksRemoteConfiguration {
  _type?: 'configuration';
  monitoring?: number;
  locatorInterval?: number;
  moveModeLocatorInterval?: number;
  locatorDisplacement?: number;
}

export interface OwnTracksCommandMessage {
  _type: 'cmd';
  action: string;
  configuration?: OwnTracksRemoteConfiguration;
  waypoints?: {
    _type?: 'waypoints';
    waypoints?: Array<Record<string, unknown>>;
  };
}

export interface RemoteTrackingOverride {
  mode: 'move';
  locatorIntervalSec?: number;
  moveModeLocatorIntervalSec?: number;
  locatorDisplacementM?: number;
  updatedAt: number;
  expiresAt: number;
}

export interface OwnTracksEncryptedPayload {
  _type: 'encrypted';
  data: string;
}

export interface SecureAppConfig {
  webhookUrl: string;
  encryptionKey: string;
  username?: string;
  deviceId?: string;
  tid?: string;
}

export interface AppPreferences {
  haDashboardUrl: string;
  sensitivity: TrackingSensitivity;
  trackingEnabled: boolean;
}

export interface QueuedLocationRecord {
  id: number;
  tst: number;
  payloadJson: string;
  createdAt: number;
  attempts: number;
}
