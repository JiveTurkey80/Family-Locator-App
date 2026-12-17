const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('@expo/config-plugins');

const MODULE_MARKER = 'val taskAlreadyRunning = mTaskManager.taskHasConsumerOfClass';
const CONSUMER_MARKER = 'if (!AppForegroundedSingleton.isForegrounded && mService == null)';

function patchFile(filePath, marker, target, replacement, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`[withBackgroundLocationUpdates] Missing file: ${filePath}`);
  }
  const src = fs.readFileSync(filePath, 'utf8');
  if (src.includes(marker)) {
    return false;
  }
  if (!src.includes(target)) {
    throw new Error(
      `[withBackgroundLocationUpdates] Could not locate expected snippet in ${label} (${filePath})`
    );
  }
  fs.writeFileSync(filePath, src.replace(target, replacement), 'utf8');
  return true;
}

/**
 * Allows expo-location on Android to update LocationRequest options and the
 * notification of an ALREADY-RUNNING foreground location service from the
 * background (e.g. switching between stationary 2m mode and 5s driving/live mode).
 */
module.exports = function withBackgroundLocationUpdates(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const root = modConfig.modRequest.projectRoot;
      const locBase = path.join(
        root,
        'node_modules',
        'expo-location',
        'android',
        'src',
        'main',
        'java',
        'expo',
        'modules',
        'location'
      );

      patchFile(
        path.join(locBase, 'LocationModule.kt'),
        MODULE_MARKER,
        `      if (!AppForegroundedSingleton.isForegrounded && options.foregroundService != null) {
        throw ForegroundServiceStartNotAllowedException()
      }`,
        `      val taskAlreadyRunning = mTaskManager.taskHasConsumerOfClass(taskName, LocationTaskConsumer::class.java)
      if (!AppForegroundedSingleton.isForegrounded && options.foregroundService != null && !taskAlreadyRunning) {
        throw ForegroundServiceStartNotAllowedException()
      }`,
        'LocationModule.kt'
      );

      patchFile(
        path.join(locBase, 'taskConsumers', 'LocationTaskConsumer.kt'),
        CONSUMER_MARKER,
        `    if (!AppForegroundedSingleton.isForegrounded) {
      Log.w(TAG, "Foreground location task cannot be started while the app is in the background!")
      return
    }`,
        `    if (!AppForegroundedSingleton.isForegrounded && mService == null) {
      Log.w(TAG, "Foreground location task cannot be started while the app is in the background!")
      return
    }`,
        'LocationTaskConsumer.kt'
      );

      patchFile(
        path.join(locBase, 'taskConsumers', 'LocationTaskConsumer.kt'),
        'Failed to update foreground notification',
        `      // Restart the service with new service options.
      mService?.startForeground(options.getArguments(FOREGROUND_SERVICE_KEY).toBundle())`,
        `      // Update the already-running foreground service notification.
      try {
        mService?.startForeground(options.getArguments(FOREGROUND_SERVICE_KEY).toBundle())
      } catch (e: Exception) {
        Log.w(TAG, "Failed to update foreground notification", e)
      }`,
        'LocationTaskConsumer.kt (startForeground guard)'
      );

      return modConfig;
    },
  ]);
};
