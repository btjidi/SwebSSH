const VERSION = 'aes-gcm-256/pbkdf2-sha256-v1';
const DEFAULT_ITERATIONS = 210000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const VERIFIER_TEXT = 'swebssh-encryption-check';

export interface EncryptionPublicContext {
  salt: string;
  iterations: number;
  verifier: string;
  version: string;
  hint?: string | null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const getSubtleCrypto = (): SubtleCrypto => {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.subtle) {
    const secureHint = typeof window !== 'undefined' && !window.isSecureContext
      ? '当前访问不是安全上下文，请使用 HTTPS 访问系统。'
      : '当前浏览器不支持 Web Crypto API。';
    throw new Error(`浏览器加密能力不可用：${secureHint}`);
  }
  return cryptoApi.subtle;
};

const getCryptoApi = (): Crypto => {
  if (!globalThis.crypto) {
    throw new Error('浏览器加密能力不可用：当前浏览器不支持 Web Crypto API。');
  }
  return globalThis.crypto;
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  bytes.forEach(byte => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
};

const fromBase64 = (value: string): Uint8Array => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const deriveKeyMaterial = async (password: string): Promise<CryptoKey> => {
  return getSubtleCrypto().importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
};

export const deriveSessionKey = async (
  password: string,
  saltBase64: string,
  iterations: number,
): Promise<CryptoKey> => {
  const keyMaterial = await deriveKeyMaterial(password);
  return getSubtleCrypto().deriveKey(
    {
      name: 'PBKDF2',
      salt: fromBase64(saltBase64),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
};

export const encryptStringWithKey = async (value: string, key: CryptoKey): Promise<string> => {
  const iv = getCryptoApi().getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await getSubtleCrypto().encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(value),
  );
  const payload = new Uint8Array(iv.length + encrypted.byteLength);
  payload.set(iv, 0);
  payload.set(new Uint8Array(encrypted), iv.length);
  return toBase64(payload);
};

export const decryptStringWithKey = async (payloadBase64: string, key: CryptoKey): Promise<string> => {
  const payload = fromBase64(payloadBase64);
  const iv = payload.slice(0, IV_BYTES);
  const ciphertext = payload.slice(IV_BYTES);
  const decrypted = await getSubtleCrypto().decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext,
  );
  return decoder.decode(decrypted);
};

export const encryptJsonWithKey = async <T>(value: T, key: CryptoKey): Promise<string> => {
  return encryptStringWithKey(JSON.stringify(value), key);
};

export const decryptJsonWithKey = async <T>(payloadBase64: string, key: CryptoKey): Promise<T> => {
  const decrypted = await decryptStringWithKey(payloadBase64, key);
  return JSON.parse(decrypted) as T;
};

export const createEncryptionContext = async (password: string): Promise<{
  context: EncryptionPublicContext;
  key: CryptoKey;
}> => {
  const salt = getCryptoApi().getRandomValues(new Uint8Array(SALT_BYTES));
  const saltBase64 = toBase64(salt);
  const key = await deriveSessionKey(password, saltBase64, DEFAULT_ITERATIONS);
  const verifier = await encryptStringWithKey(VERIFIER_TEXT, key);

  return {
    context: {
      salt: saltBase64,
      iterations: DEFAULT_ITERATIONS,
      verifier,
      version: VERSION,
    },
    key,
  };
};

export const verifyEncryptionPassword = async (
  password: string,
  context: EncryptionPublicContext,
): Promise<CryptoKey> => {
  const key = await deriveSessionKey(password, context.salt, context.iterations);
  const plaintext = await decryptStringWithKey(context.verifier, key);
  if (plaintext !== VERIFIER_TEXT) {
    throw new Error('Invalid encryption password.');
  }
  return key;
};
