import { requiredEnv } from './http.js';

export async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Constant-time comparison: both values are hashed first, so neither the
// content nor the length of the secret affects timing.
export async function safeEqual(a, b) {
  const left = await sha256(String(a || ''));
  const right = await sha256(String(b || ''));
  let result = 0;
  for (let i = 0; i < left.length; i++) result |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return result === 0 && String(b || '').length > 0;
}

export function randomApiKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return 'gdof_live_' + [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function encryptionKey(env) {
  requiredEnv(env, ['API_KEY_ENCRYPTION_SECRET']);
  const material = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.API_KEY_ENCRYPTION_SECRET));
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptApiKey(env, value) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
  const bytes = new Uint8Array(iv.length + encrypted.byteLength);
  bytes.set(iv, 0);
  bytes.set(new Uint8Array(encrypted), iv.length);
  return btoa(String.fromCharCode(...bytes));
}

export async function decryptApiKey(env, value) {
  const key = await encryptionKey(env);
  const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  return new TextDecoder().decode(plain);
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}
