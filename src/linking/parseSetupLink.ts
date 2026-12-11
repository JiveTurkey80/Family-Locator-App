import { base64ToUint8Array } from '../crypto/owntracksCrypto';
import type { SecureAppConfig } from '../types/location';

export interface ParsedSetupResult {
  config: SecureAppConfig;
  haDashboardUrl?: string;
}

interface OwnTracksConfigJson {
  _type?: string;
  url?: string;
  encryptionKey?: string;
  username?: string;
  deviceId?: string;
  tid?: string;
  haUrl?: string;
  dashboardUrl?: string;
}

function decodeBase64Utf8(b64: string): string {
  const bytes = base64ToUint8Array(b64);
  return new TextDecoder().decode(bytes);
}

function deriveHaDashboardUrl(webhookUrl: string): string | undefined {
  try {
    const parsed = new URL(webhookUrl);
    return `${parsed.origin}/family-locator`;
  } catch {
    return undefined;
  }
}

function parseOtrcObject(obj: OwnTracksConfigJson): ParsedSetupResult | null {
  const webhookUrl = obj.url?.trim();
  const encryptionKey = obj.encryptionKey?.trim();
  if (!webhookUrl || !encryptionKey) {
    return null;
  }

  return {
    config: {
      webhookUrl,
      encryptionKey,
      username: obj.username?.trim() || undefined,
      deviceId: obj.deviceId?.trim() || undefined,
      tid: obj.tid?.trim().slice(0, 2) || undefined,
    },
    haDashboardUrl:
      obj.dashboardUrl?.trim() ||
      obj.haUrl?.trim() ||
      deriveHaDashboardUrl(webhookUrl),
  };
}

function parseQueryAndFragment(raw: string): Record<string, string> {
  const params: Record<string, string> = {};
  const cleaned = raw.replace(/^[?#]/, '');
  if (!cleaned) return params;

  for (const part of cleaned.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      params._raw = decodeURIComponent(part);
    } else {
      const k = decodeURIComponent(part.slice(0, eqIdx));
      const v = decodeURIComponent(part.slice(eqIdx + 1));
      params[k] = v;
    }
  }
  return params;
}

/**
 * Parses:
 * 1. Raw `.otrc` JSON string (`{ "_type": "configuration", "url": "...", "encryptionKey": "..." }`)
 * 2. OwnTracks inline link (`owntracks:///config?inline=<base64-json>`)
 * 3. `familylocator://` or `https://` setup URLs with `#` fragment key & query params
 */
export function parseSetupInput(input: string): ParsedSetupResult | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // 1. Raw .otrc JSON
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed) as OwnTracksConfigJson;
      return parseOtrcObject(json);
    } catch {
      return null;
    }
  }

  // 2. URL formats (owntracks://, familylocator://, https://)
  try {
    const hashIdx = trimmed.indexOf('#');
    const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const fragmentRaw = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';

    const queryIdx = beforeHash.indexOf('?');
    const queryRaw = queryIdx >= 0 ? beforeHash.slice(queryIdx + 1) : '';

    const queryParams = parseQueryAndFragment(queryRaw);
    const fragmentParams = parseQueryAndFragment(fragmentRaw);

    // 2a. OwnTracks inline config: owntracks:///config?inline=<base64>
    if (queryParams.inline) {
      const decodedJson = decodeBase64Utf8(queryParams.inline);
      const parsed = JSON.parse(decodedJson) as OwnTracksConfigJson;
      const result = parseOtrcObject(parsed);
      if (result) {
        if (!result.config.encryptionKey && (fragmentParams.key || fragmentParams._raw)) {
          result.config.encryptionKey = fragmentParams.key || fragmentParams._raw;
        }
        return result;
      }
    }

    // 2b. familylocator:// or https:// setup link with #fragment key
    const webhookUrl =
      queryParams.url ||
      queryParams.webhook ||
      fragmentParams.url ||
      fragmentParams.webhook;

    const encryptionKey =
      fragmentParams.key ||
      fragmentParams.k ||
      fragmentParams._raw ||
      queryParams.key ||
      queryParams.encryptionKey;

    if (webhookUrl && encryptionKey) {
      return {
        config: {
          webhookUrl: webhookUrl.trim(),
          encryptionKey: encryptionKey.trim(),
          username: (queryParams.username || queryParams.u)?.trim() || undefined,
          deviceId: (queryParams.deviceId || queryParams.d)?.trim() || undefined,
          tid: queryParams.tid?.trim().slice(0, 2) || undefined,
        },
        haDashboardUrl:
          (queryParams.ha || queryParams.dashboard)?.trim() ||
          deriveHaDashboardUrl(webhookUrl),
      };
    }
  } catch {
    return null;
  }

  return null;
}
