import * as SecureStore from 'expo-secure-store';
import type { SecureAppConfig } from '../types/location';

const KEY_WEBHOOK_URL = 'fl_webhook_url';
const KEY_ENCRYPTION_KEY = 'fl_encryption_key';
const KEY_USERNAME = 'fl_username';
const KEY_DEVICE_ID = 'fl_device_id';
const KEY_TID = 'fl_tid';

const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export async function saveSecureConfig(config: SecureAppConfig): Promise<void> {
  await SecureStore.setItemAsync(KEY_WEBHOOK_URL, config.webhookUrl.trim(), STORE_OPTIONS);
  await SecureStore.setItemAsync(
    KEY_ENCRYPTION_KEY,
    config.encryptionKey.trim(),
    STORE_OPTIONS
  );

  if (config.username?.trim()) {
    await SecureStore.setItemAsync(KEY_USERNAME, config.username.trim(), STORE_OPTIONS);
  } else {
    await SecureStore.deleteItemAsync(KEY_USERNAME);
  }

  if (config.deviceId?.trim()) {
    await SecureStore.setItemAsync(KEY_DEVICE_ID, config.deviceId.trim(), STORE_OPTIONS);
  } else {
    await SecureStore.deleteItemAsync(KEY_DEVICE_ID);
  }

  if (config.tid?.trim()) {
    await SecureStore.setItemAsync(KEY_TID, config.tid.trim().slice(0, 2), STORE_OPTIONS);
  } else {
    await SecureStore.deleteItemAsync(KEY_TID);
  }
}

export async function loadSecureConfig(): Promise<SecureAppConfig | null> {
  const [webhookUrl, encryptionKey, username, deviceId, tid] = await Promise.all([
    SecureStore.getItemAsync(KEY_WEBHOOK_URL),
    SecureStore.getItemAsync(KEY_ENCRYPTION_KEY),
    SecureStore.getItemAsync(KEY_USERNAME),
    SecureStore.getItemAsync(KEY_DEVICE_ID),
    SecureStore.getItemAsync(KEY_TID),
  ]);

  if (!webhookUrl || !encryptionKey) {
    return null;
  }

  return {
    webhookUrl,
    encryptionKey,
    username: username ?? undefined,
    deviceId: deviceId ?? undefined,
    tid: tid ?? undefined,
  };
}

export async function clearSecureConfig(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(KEY_WEBHOOK_URL),
    SecureStore.deleteItemAsync(KEY_ENCRYPTION_KEY),
    SecureStore.deleteItemAsync(KEY_USERNAME),
    SecureStore.deleteItemAsync(KEY_DEVICE_ID),
    SecureStore.deleteItemAsync(KEY_TID),
  ]);
}
