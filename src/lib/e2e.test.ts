// @vitest-environment node
// Interop test: the browser client (noble) against Node's OpenSSL primitives using the
// exact derivation web.zig uses (X25519 → SHA-256("webchannel-e2e-v1" || shared) →
// ChaCha20-Poly1305 with a 12-byte nonce and base64url payloads).
import { describe, expect, it } from 'vitest';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { createE2eClient, decryptE2e, deriveE2eKey, encryptE2e } from './e2e';

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

function b64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text: string): Buffer {
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function rawPubFromPrivate(privateKey: ReturnType<typeof createPrivateKey>): Buffer {
  const der = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return der.subarray(der.length - 32);
}

function serverKeyFor(clientPubRaw: Buffer) {
  const { privateKey } = generateKeyPairSync('x25519');
  const imported = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, clientPubRaw]),
    format: 'der',
    type: 'spki',
  });
  const shared = diffieHellman({ privateKey, publicKey: imported });
  const key = createHash('sha256').update('webchannel-e2e-v1').update(shared).digest();
  return { agentPub: rawPubFromPrivate(privateKey), key };
}

function nodeEncrypt(key: Buffer, plaintext: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { alg: 'x25519-chacha20poly1305-v1', nonce: b64url(nonce), ciphertext: b64url(ciphertext) };
}

function nodeDecrypt(key: Buffer, payload: { nonce: string; ciphertext: string }): string {
  const data = unb64url(payload.ciphertext);
  const decipher = createDecipheriv('chacha20-poly1305', key, unb64url(payload.nonce), { authTagLength: 16 });
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8');
}

describe('E2E handshake parity with web.zig', () => {
  it('derives the same key as the server from client_pub + agent_pub', () => {
    const client = createE2eClient();
    const server = serverKeyFor(unb64url(client.publicKey));
    const clientKey = Buffer.from(deriveE2eKey(client, b64url(server.agentPub)));
    expect(clientKey.equals(server.key)).toBe(true);
  });

  it('encrypts a user_message payload the server can decrypt', () => {
    const client = createE2eClient();
    const server = serverKeyFor(unb64url(client.publicKey));
    const key = deriveE2eKey(client, b64url(server.agentPub));
    const payload = encryptE2e(key, JSON.stringify({ content: 'hello over e2e' }));
    expect(payload.alg).toBe('x25519-chacha20poly1305-v1');
    expect(JSON.parse(nodeDecrypt(server.key, payload))).toEqual({ content: 'hello over e2e' });
  });

  it('decrypts an assistant payload the server encrypted', () => {
    const client = createE2eClient();
    const server = serverKeyFor(unb64url(client.publicKey));
    const key = deriveE2eKey(client, b64url(server.agentPub));
    const payload = nodeEncrypt(server.key, JSON.stringify({ content: 'answer from momo' }));
    expect(JSON.parse(decryptE2e(key, payload))).toEqual({ content: 'answer from momo' });
  });

  it('fails closed on a tampered ciphertext', () => {
    const client = createE2eClient();
    const server = serverKeyFor(unb64url(client.publicKey));
    const key = deriveE2eKey(client, b64url(server.agentPub));
    const payload = nodeEncrypt(server.key, 'secret');
    const mangled = { ...payload, ciphertext: payload.ciphertext.slice(0, -2) + (payload.ciphertext.endsWith('AA') ? 'BB' : 'AA') };
    expect(() => decryptE2e(key, mangled)).toThrow();
  });

  it('does not produce the same key for a different peer', () => {
    const client = createE2eClient();
    const otherPub = b64url(rawPubFromPrivate(generateKeyPairSync('x25519').privateKey));
    const server = serverKeyFor(unb64url(client.publicKey));
    const key = Buffer.from(deriveE2eKey(client, b64url(server.agentPub)));
    const otherKey = Buffer.from(deriveE2eKey(client, otherPub));
    expect(key.equals(otherKey)).toBe(false);
  });
});
