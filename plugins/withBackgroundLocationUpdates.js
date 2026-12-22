const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('@expo/config-plugins');

const MODULE_MARKER = 'val taskAlreadyRunning = mTaskManager.taskHasConsumerOfClass';
const CONSUMER_BG_MARKER = 'if (!isForegrounded && mService == null)';
const DIRECT_DISPATCH_MARKER = 'private fun dispatchLocationData(';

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
 * Patches expo-location on Android to:
 * 1. Allow updating LocationRequest options and the notification of an
 *    already-running foreground location service from the background
 *    (e.g. switching between stationary mode and 2s live/driving mode).
 * 2. Dispatch location updates directly to mTask.execute(...) when the
 *    foreground service (mService) is bound, bypassing Android's JobScheduler
 *    so 2-second live updates are never cancelled or throttled before firing
 *    (required for Clan Radar's <= 6s crash detection window).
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

      const consumerPath = path.join(locBase, 'taskConsumers', 'LocationTaskConsumer.kt');

      patchFile(
        consumerPath,
        CONSUMER_BG_MARKER,
        `    if (!isForegrounded) {
      Log.w(TAG, "Foreground location task cannot be started while the app is in the background!")
      return
    }`,
        `    if (!isForegrounded && mService == null) {
      Log.w(TAG, "Foreground location task cannot be started while the app is in the background!")
      return
    }`,
        'LocationTaskConsumer.kt (background foreground-service update)'
      );

      patchFile(
        consumerPath,
        DIRECT_DISPATCH_MARKER,
        `    if (data.isNotEmpty()) {
      mLastReportedLocation = lastReported
      taskManagerUtils.scheduleJob(context, mTask, data)
    }`,
        `    if (data.isNotEmpty()) {
      mLastReportedLocation = lastReported
      dispatchLocationData(context, data)
    }`,
        'LocationTaskConsumer.kt (immediate direct dispatch)'
      );

      patchFile(
        consumerPath,
        'dispatchLocationData(context, data)\n    }\n  }\n\n  private fun shouldReportDeferredLocations()',
        `      // Schedule new job.
      taskManagerUtils.scheduleJob(context, mTask, data)
    }
  }

  private fun shouldReportDeferredLocations()`,
        `      // Dispatch directly when foreground service is active to avoid JobScheduler throttling.
      dispatchLocationData(context, data)
    }
  }

  private fun dispatchLocationData(context: Context, data: List<PersistableBundle>) {
    if (mService != null) {
      val locationBundles = ArrayList<Bundle>()
      for (persistableLocationBundle in data) {
        val locationBundle = Bundle()
        val coordsBundle = Bundle()
        coordsBundle.putAll(persistableLocationBundle.getPersistableBundle("coords"))
        locationBundle.putAll(persistableLocationBundle)
        locationBundle.putBundle("coords", coordsBundle)
        locationBundles.add(locationBundle)
      }
      executeTaskWithLocationBundles(locationBundles) { }
    } else {
      taskManagerUtils.scheduleJob(context, mTask, data)
    }
  }

  private fun shouldReportDeferredLocations()`,
        'LocationTaskConsumer.kt (deferred direct dispatch)'
      );

      return modConfig;
    },
  ]);
};
