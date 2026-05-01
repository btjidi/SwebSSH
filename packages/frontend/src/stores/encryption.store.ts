import { defineStore } from 'pinia';
import {
  createEncryptionContext,
  decryptJsonWithKey,
  encryptJsonWithKey,
  type EncryptionPublicContext,
  verifyEncryptionPassword,
} from '../utils/clientCrypto';

let sessionKey: CryptoKey | null = null;
const MAX_UNLOCK_ATTEMPTS = 5;
const UNLOCK_COOLDOWN_MS = 5 * 60 * 1000;

export const useEncryptionStore = defineStore('encryption', {
  state: () => ({
    context: null as EncryptionPublicContext | null,
    isUnlocked: false,
    error: null as string | null,
    unlockAttempts: 0,
    unlockLockedUntil: 0,
  }),
  getters: {
    hasEncryptionContext: state => Boolean(state.context?.salt && state.context?.verifier),
  },
  actions: {
    setContext(context: EncryptionPublicContext | null | undefined) {
      this.context = context && context.salt && context.verifier ? context : null;
      if (!this.context) {
        sessionKey = null;
        this.isUnlocked = false;
      }
    },

    clearSession() {
      sessionKey = null;
      this.isUnlocked = false;
      this.error = null;
      this.unlockAttempts = 0;
      this.unlockLockedUntil = 0;
    },

    async createSetupPayload(password: string): Promise<EncryptionPublicContext> {
      const { context } = await createEncryptionContext(password);
      return context;
    },

    async unlock(password: string, contextOverride?: EncryptionPublicContext | null) {
      const context = contextOverride ?? this.context;
      if (!context) {
        throw new Error('Missing encryption context.');
      }

      const now = Date.now();
      if (this.unlockLockedUntil > now) {
        const seconds = Math.ceil((this.unlockLockedUntil - now) / 1000);
        throw new Error(`尝试次数过多，请 ${seconds} 秒后再试。`);
      }

      this.error = null;
      try {
        sessionKey = await verifyEncryptionPassword(password, context);
        this.context = context;
        this.isUnlocked = true;
        this.unlockAttempts = 0;
        this.unlockLockedUntil = 0;
      } catch (error: any) {
        sessionKey = null;
        this.isUnlocked = false;
        this.unlockAttempts += 1;
        if (this.unlockAttempts >= MAX_UNLOCK_ATTEMPTS) {
          this.unlockAttempts = 0;
          this.unlockLockedUntil = Date.now() + UNLOCK_COOLDOWN_MS;
          this.error = `尝试次数过多，请 ${Math.ceil(UNLOCK_COOLDOWN_MS / 1000)} 秒后再试。`;
          throw new Error(this.error);
        }

        this.error = error?.message || 'Failed to unlock encryption key.';
        throw error;
      }
    },

    async encryptPayload<T>(payload: T): Promise<string> {
      if (!sessionKey) {
        throw new Error('Encryption key is not unlocked.');
      }
      return encryptJsonWithKey(payload, sessionKey);
    },

    async decryptPayload<T>(encryptedPayload: string): Promise<T> {
      if (!sessionKey) {
        throw new Error('Encryption key is not unlocked.');
      }
      return decryptJsonWithKey<T>(encryptedPayload, sessionKey);
    },
  },
});
