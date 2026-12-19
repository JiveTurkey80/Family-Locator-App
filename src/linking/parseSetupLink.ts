import { base64ToUint8Array } from '../crypto/owntracksCrypto';
import type { OwnTracksWaypoint, SecureAppConfig } from '../types/location';

export interface ParsedSetupResult {
  config: SecureAppConfig;
  haDashboardUrl?: string;
  waypoints?: OwnTracksWaypoint[];
}

interface RawWaypoint {
  _type?: string;
  desc?: unknown;
  lat?: unknown;
  lon?: unknown;
  rad?: unknown;
  tst?: unknown;
  rid?: unknown;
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
  waypoints?: RawWaypoint[];
}

function decodeBase64Utf8(b64: string): string {
  const bytes = base64ToUint8Array(b64);
  return new TextDecoder().decode(bytes);
}

function isHostedRelayHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'clanradar.net' ||
    host.endsWith('.clanradar.net') ||
    host === 'trailvyu.com' ||
    host.endsWith('.trailvyu.com')
  );
}

function deriveHaDashboardUrl(webhookUrl: string): string | undefined {
  try {
    const parsed = new URL(webhookUrl);
    if (isHostedRelayHost(parsed.hostname)) {
      return undefined;
    }
    return `${parsed.origin}/clanradar`;
  } catch {
    return undefined;
  }
}

function parseWaypoints(raw: unknown): OwnTracksWaypoint[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: OwnTracksWaypoint[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const wp = item as RawWaypoint;
    const desc = typeof wp.desc === 'string' ? wp.desc.trim() : '';
    const lat = typeof wp.lat === 'number' ? wp.lat : Number(wp.lat);
    const lon = typeof wp.lon === 'number' ? wp.lon : Number(wp.lon);
    const rad = typeof wp.rad === 'number' ? wp.rad : Number(wp.rad);
    const tst =
      wp.tst !== undefined && Number.isFinite(Number(wp.tst))
        ? Math.floor(Number(wp.tst))
        : undefined;
    const rid =
      typeof wp.rid === 'string' && wp.rid.trim().length > 0
        ? wp.rid.trim()
        : undefined;

    // Skip +follow (managed dynamically on iOS) and invalid coordinates/radii.
    if (
      !desc ||
      desc === '+follow' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !Number.isFinite(rad) ||
      rad <= 0
    ) {
      continue;
    }

    out.push({
      desc,
      lat,
      lon,
      rad: Math.max(50, Math.round(rad)),
      ...(tst !== undefined && { tst }),
      ...(rid !== undefined && { rid }),
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseOtrcObject(
  obj: OwnTracksConfigJson,
  fallbackKey?: string
): ParsedSetupResult | null {
  const webhookUrl = obj.url?.trim();
  const encryptionKey = obj.encryptionKey?.trim() || fallbackKey?.trim();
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
    waypoints: parseWaypoints(obj.waypoints),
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

function extractFragmentKey(fragmentParams: Record<string, string>): string | undefined {
  return (
    fragmentParams.k ||
    fragmentParams.key ||
    fragmentParams.encryptionKey ||
    fragmentParams._raw
  )?.trim() || undefined;
}

/**
 * Synchronously parses:
 * 1. Raw `.otrc` JSON string (`{ "_type": "configuration", "url": "...", "encryptionKey": "..." }`)
 * 2. OwnTracks inline link (`owntracks:///config?inline=<base64-json>[#k=<key>]`)
 * 3. `familylocator://` or `https://` setup URLs with `?url=` & `#` fragment key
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
    const fragmentKey = extractFragmentKey(fragmentParams);

    // 2a. OwnTracks inline config: owntracks:///config?inline=<base64>[#k=<key>]
    if (queryParams.inline) {
      const decodedJson = decodeBase64Utf8(queryParams.inline);
      const parsed = JSON.parse(decodedJson) as OwnTracksConfigJson;
      const result = parseOtrcObject(parsed, fragmentKey);
      if (result) {
        return result;
      }
    }

    // 2b. familylocator:// or https:// setup link with explicit url/webhook & key
    const webhookUrl =
      queryParams.url ||
      queryParams.webhook ||
      fragmentParams.url ||
      fragmentParams.webhook;

    const encryptionKey =
      fragmentKey ||
      queryParams.key ||
      queryParams.k ||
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

function extractConfigFromSetupHtml(
  htmlText: string,
  fragmentKey?: string
): ParsedSetupResult | null {
  // 1. Prefer the embedded JS object emitted by Clan Radar's page.py:
  //    var c={...};if(!k)return;
  const scriptMatch = htmlText.match(/var\s+c\s*=\s*(\{[\s\S]*?\})\s*;\s*if\s*\(\s*!k\s*\)/);
  if (scriptMatch?.[1]) {
    try {
      const jsonStr = scriptMatch[1].replace(/<\\\//g, '</');
      const parsed = JSON.parse(jsonStr) as OwnTracksConfigJson;
      const result = parseOtrcObject(parsed, fragmentKey);
      if (result) return result;
    } catch {
      // Fall through to inline link extraction
    }
  }

  // 2. Fallback: extract owntracks:///config?inline=... from the connect button href
  const inlineMatch = htmlText.match(/owntracks:\/\/\/config\?inline=([^"'\s<>]+)/i);
  if (inlineMatch?.[1]) {
    const inlineVal = inlineMatch[1].replace(/&amp;/g, '&');
    const synthetic = fragmentKey
      ? `owntracks:///config?inline=${inlineVal}#k=${encodeURIComponent(fragmentKey)}`
      : `owntracks:///config?inline=${inlineVal}`;
    const result = parseSetupInput(synthetic);
    if (result) return result;
  }

  return null;
}

/**
 * Resolves any setup input, including fetching a Clan Radar / Family Locator
 * HTTPS setup webpage (`https://.../setup/#k=<key>`). The `#k=` fragment is
 * stripped before fetching so the encryption key never leaves the device.
 */
export async function resolveSetupInput(
  input: string
): Promise<ParsedSetupResult | null> {
  const direct = parseSetupInput(input);
  if (direct) return direct;

  const trimmed = input.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  try {
    const hashIdx = trimmed.indexOf('#');
    const fetchUrl = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const fragmentRaw = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
    const fragmentParams = parseQueryAndFragment(fragmentRaw);
    const fragmentKey = extractFragmentKey(fragmentParams);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12_000);
    let bodyText = '';
    let contentType = '';
    try {
      const response = await fetch(fetchUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json, text/html;q=0.9, */*;q=0.8',
        },
        signal: controller.signal,
      });
      if (!response.ok) return null;
      contentType = response.headers.get('content-type') ?? '';
      bodyText = await response.text();
    } finally {
      clearTimeout(timeoutId);
    }

    const trimmedBody = bodyText.trim();
    if (contentType.includes('application/json') || trimmedBody.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmedBody) as OwnTracksConfigJson;
        const result = parseOtrcObject(parsed, fragmentKey);
        if (result) return result;
      } catch {
        // Fall through to HTML parsing
      }
    }

    return extractConfigFromSetupHtml(bodyText, fragmentKey);
  } catch {
    return null;
  }
}
