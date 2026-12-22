import * as Crypto from 'expo-crypto';
import nacl from 'tweetnacl';
import type {
  OwnTracksEncryptedPayload,
  OwnTracksLocationPayload,
  OwnTracksOutgoingPayload,
} from '../types/location';

const SECRETBOX_KEY_BYTES = nacl.secretbox.keyLength;
const SECRETBOX_NONCE_BYTES = nacl.secretbox.nonceLength;

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Encodes a Uint8Array into a standard Base64 string without Node/DOM polyfills.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let result = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;

    result += BASE64_CHARS[b0 >> 2];
    result += BASE64_CHARS[((b0 & 0x03) << 4) | (b1 >> 4)];
    result += i + 1 < len ? BASE64_CHARS[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    result += i + 2 < len ? BASE64_CHARS[b2 & 0x3f] : '=';
  }
  return result;
}

/**
 * Decodes a standard or URL-safe Base64 string into a Uint8Array.
 */
export function base64ToUint8Array(input: string): Uint8Array {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded =
    normalized.length % 4 === 0
      ? normalized
      : normalized + '='.repeat(4 - (normalized.length % 4));

  const clean = padded.replace(/=+$/, '');
  const outLength = Math.floor((clean.length * 3) / 4);
  const bytes = new Uint8Array(outLength);

  let buffer = 0;
  let bits = 0;
  let index = 0;

  for (let i = 0; i < clean.length; i++) {
    const val = BASE64_CHARS.indexOf(clean[i]);
    if (val === -1) {
      throw new Error('Invalid Base64 character in input');
    }
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = (buffer >> bits) & 0xff;
    }
  }

  return bytes;
}

/**
 * Normalizes a shared secret into a 32-byte key for XSalsa20-Poly1305:
 * Always uses the key's UTF-8 bytes truncated or zero-padded to 32 bytes,
 * matching OwnTracks and Family Locator's crypto.py exactly.
 */
export function normalizeSecretKey(rawKey: string): Uint8Array {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new Error('Encryption key is empty');
  }

  const utf8Bytes = new TextEncoder().encode(trimmed);
  const keyBytes = new Uint8Array(SECRETBOX_KEY_BYTES);
  keyBytes.set(utf8Bytes.slice(0, SECRETBOX_KEY_BYTES));
  return keyBytes;
}

/**
 * Encrypts an OwnTracks outgoing payload (location, transition, or status)
 * using XSalsa20-Poly1305 (NaCl / libsodium secretbox) with a random 24-byte
 * nonce prepended to the ciphertext, Base64-encoded.
 */
export async function encryptOwnTracksPayload(
  payload: OwnTracksOutgoingPayload,
  rawKey: string
): Promise<OwnTracksEncryptedPayload> {
  const keyBytes = normalizeSecretKey(rawKey);
  const nonce = Crypto.getRandomBytes(SECRETBOX_NONCE_BYTES);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = nacl.secretbox(plaintext, nonce, keyBytes);

  const combined = new Uint8Array(nonce.length + ciphertext.length);
  combined.set(nonce, 0);
  combined.set(ciphertext, nonce.length);

  return {
    _type: 'encrypted',
    data: uint8ArrayToBase64(combined),
  };
}

/**
 * Type guard for an OwnTracks encrypted envelope.
 */
export function isEncryptedPayload(
  value: unknown
): value is OwnTracksEncryptedPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)._type === 'encrypted' &&
    typeof (value as Record<string, unknown>).data === 'string'
  );
}

/**
 * Decrypts an OwnTracks encrypted envelope and parses its UTF-8 JSON body.
 */
export async function decryptOwnTracksJson<T = unknown>(
  encrypted: OwnTracksEncryptedPayload,
  rawKey: string
): Promise<T> {
  const keyBytes = normalizeSecretKey(rawKey);
  const combined = base64ToUint8Array(encrypted.data);
  if (combined.length <= SECRETBOX_NONCE_BYTES) {
    throw new Error('Encrypted payload is too short');
  }

  const nonce = combined.slice(0, SECRETBOX_NONCE_BYTES);
  const ciphertext = combined.slice(SECRETBOX_NONCE_BYTES);
  const plaintext = nacl.secretbox.open(ciphertext, nonce, keyBytes);
  if (!plaintext) {
    throw new Error('Failed to decrypt OwnTracks payload');
  }

  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
}

/**
 * Decrypts an OwnTracks encrypted location payload (useful for local verification/tests).
 */
export async function decryptOwnTracksPayload(
  encrypted: OwnTracksEncryptedPayload,
  rawKey: string
): Promise<OwnTracksLocationPayload> {
  return decryptOwnTracksJson<OwnTracksLocationPayload>(encrypted, rawKey);
}
