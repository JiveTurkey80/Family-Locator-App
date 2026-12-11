export type TrackingSensitivity = 'balanced' | 'high' | 'battery_saver';

export type ConnectionState = 'live' | 'parked' | 'offline' | 'unconfigured';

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
  tid?: string;
  conn?: 'w' | 'm' | 'o';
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
