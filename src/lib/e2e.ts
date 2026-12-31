import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { E2ePayload } from '../protocol/envelope';

/** Matches `web.zig` E2E_ALG; the server derives the same key from `payload.client_pub`. */
export const E2E_ALG = 'x25519-chacha20poly1305-v1';
const KEY_LABEL = new TextEncoder().encode('webchannel-e2e-v1');

export interface E2eClient {
  secretKey: Uint8Array;
  publicKey: string;
  key: Uint8Array | null;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function createE2eClient(): E2eClient {
  const secretKey = x25519.utils.randomSecretKey();
  return { secretKey, publicKey: toBase64Url(x25519.getPublicKey(secretKey)), key: null };
}

/** key = SHA-256("webchannel-e2e-v1" || X25519(client_secret, agent_public)). */
export function deriveE2eKey(client: E2eClient, agentPublicB64: string): Uint8Array {
  const shared = x25519.getSharedSecret(client.secretKey, fromBase64Url(agentPublicB64));
  const hasher = sha256.create();
  hasher.update(KEY_LABEL);
  hasher.update(shared);
  return hasher.digest();
}

export function encryptE2e(key: Uint8Array, plaintext: string): E2ePayload {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = chacha20poly1305(key, nonce).encrypt(new TextEncoder().encode(plaintext));
  return { alg: E2E_ALG, nonce: toBase64Url(nonce), ciphertext: toBase64Url(ciphertext) };
}

export function decryptE2e(key: Uint8Array, payload: E2ePayload): string {
  const plain = chacha20poly1305(key, fromBase64Url(payload.nonce)).decrypt(fromBase64Url(payload.ciphertext));
  return new TextDecoder().decode(plain);
}
