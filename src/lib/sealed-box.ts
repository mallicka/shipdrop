import nacl from 'tweetnacl';
import { blake2b } from 'blakejs';

const BOX_PUBLIC_KEY_BYTES = 32;
const BOX_NONCE_BYTES = 24;
const BOX_OVERHEAD_BYTES = 16;

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function sealNonce(
  ephemeralPublicKey: Uint8Array,
  recipientPublicKey: Uint8Array
): Uint8Array {
  return blake2b(
    concatBytes(ephemeralPublicKey, recipientPublicKey),
    undefined,
    BOX_NONCE_BYTES
  );
}

/**
 * Pure-JS libsodium `crypto_box_seal`:
 * output = ephemeralPublicKey (32 bytes) || box(plaintext).
 */
export function sealBox(
  plaintext: Uint8Array,
  recipientPublicKey: Uint8Array
): Uint8Array {
  const ephemeral = nacl.box.keyPair();
  const nonce = sealNonce(ephemeral.publicKey, recipientPublicKey);
  const boxed = nacl.box(
    plaintext,
    nonce,
    recipientPublicKey,
    ephemeral.secretKey
  );
  return concatBytes(ephemeral.publicKey, boxed);
}

export function openSealedBox(
  sealed: Uint8Array,
  recipientPublicKey: Uint8Array,
  recipientSecretKey: Uint8Array
): Uint8Array | null {
  if (
    sealed.length < BOX_PUBLIC_KEY_BYTES + BOX_OVERHEAD_BYTES ||
    recipientPublicKey.length !== BOX_PUBLIC_KEY_BYTES ||
    recipientSecretKey.length !== BOX_PUBLIC_KEY_BYTES
  ) {
    return null;
  }
  try {
    const ephemeralPublicKey = sealed.slice(0, BOX_PUBLIC_KEY_BYTES);
    const boxed = sealed.slice(BOX_PUBLIC_KEY_BYTES);
    const nonce = sealNonce(ephemeralPublicKey, recipientPublicKey);
    return nacl.box.open(boxed, nonce, ephemeralPublicKey, recipientSecretKey);
  } catch {
    return null;
  }
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function encryptGitHubSecret(
  plaintextValue: string,
  base64PublicKey: string
): string {
  const publicKey = base64ToBytes(base64PublicKey);
  if (publicKey.length !== BOX_PUBLIC_KEY_BYTES) {
    throw new Error('Invalid GitHub Actions public key');
  }
  const plaintext = new TextEncoder().encode(plaintextValue);
  const sealed = sealBox(plaintext, publicKey);
  return bytesToBase64(sealed);
}
