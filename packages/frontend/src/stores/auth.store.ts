import { defineStore } from 'pinia';
import apiClient from '../utils/apiClient';
import router from '../router';
import { setLocale } from '../i18n';
import { useEncryptionStore } from './encryption.store';
import type { EncryptionPublicContext } from '../utils/clientCrypto';

interface UserInfo {
  id: number;
  username: string;
  language?: 'en' | 'zh';
}

interface LoginPayload {
  username: string;
  password: string;
  encryptionPassword: string;
  rememberMe?: boolean;
}

interface AuthState {
  isAuthenticated: boolean;
  user: UserInfo | null;
  isLoading: boolean;
  error: string | null;
  needsSetup: boolean;
  lastLoginAt: number;
}

interface AuthResponse {
  isAuthenticated?: boolean;
  message?: string;
  user?: UserInfo;
  encryption?: EncryptionPublicContext | null;
}

export const useAuthStore = defineStore('auth', {
  state: (): AuthState => ({
    isAuthenticated: false,
    user: null,
    isLoading: false,
    error: null,
    needsSetup: false,
    lastLoginAt: 0,
  }),
  getters: {
    loggedInUser: state => state.user?.username,
  },
  actions: {
    clearError() {
      this.error = null;
    },

    setError(errorMessage: string) {
      this.error = errorMessage;
    },

    async login(payload: LoginPayload) {
      const encryptionStore = useEncryptionStore();
      this.isLoading = true;
      this.error = null;

      try {
        const response = await apiClient.post<AuthResponse>('/auth/login', {
          username: payload.username,
          password: payload.password,
          rememberMe: payload.rememberMe,
        });

        if (!response.data.user) {
          throw new Error('Invalid login response.');
        }

        encryptionStore.setContext(response.data.encryption ?? null);
        if (response.data.encryption?.salt && response.data.encryption?.verifier) {
          await encryptionStore.unlock(payload.encryptionPassword, response.data.encryption);
        } else {
          encryptionStore.clearSession();
        }

        this.isAuthenticated = true;
        this.user = response.data.user;
        this.lastLoginAt = Date.now();
        if (this.user?.language) {
          setLocale(this.user.language);
        }

        await router.push({ name: 'Workspace' });
        return { success: true };
      } catch (err: any) {
        try {
          await apiClient.post('/auth/logout');
        } catch {
          // Ignore logout cleanup failures after a partial login.
        }
        encryptionStore.clearSession();
        this.isAuthenticated = false;
        this.user = null;
        this.lastLoginAt = 0;
        this.error = err.response?.data?.message || err.message || 'Login failed.';
        return { success: false, error: this.error };
      } finally {
        this.isLoading = false;
      }
    },

    async logout() {
      const encryptionStore = useEncryptionStore();
      this.isLoading = true;
      this.error = null;

      try {
        await apiClient.post('/auth/logout');
        this.isAuthenticated = false;
        this.user = null;
        this.lastLoginAt = 0;
        encryptionStore.clearSession();
        await router.push({ name: 'Login' });
      } catch (err: any) {
        this.error = err.response?.data?.message || err.message || 'Logout failed.';
      } finally {
        this.isLoading = false;
      }
    },

    async checkAuthStatus() {
      const encryptionStore = useEncryptionStore();
      this.isLoading = true;

      try {
        const response = await apiClient.get<AuthResponse>('/auth/status');
        if (response.data.isAuthenticated && response.data.user) {
          this.isAuthenticated = true;
          this.user = response.data.user;
          encryptionStore.setContext(response.data.encryption ?? null);
          if (this.user?.language) {
            setLocale(this.user.language);
          }
        } else {
          this.isAuthenticated = false;
          this.user = null;
          this.lastLoginAt = 0;
          encryptionStore.clearSession();
        }
      } catch {
        this.isAuthenticated = false;
        this.user = null;
        this.lastLoginAt = 0;
        encryptionStore.clearSession();
      } finally {
        this.isLoading = false;
      }
    },

    async changePassword(currentPassword: string, newPassword: string) {
      if (!this.isAuthenticated) {
        throw new Error('User is not authenticated.');
      }

      this.isLoading = true;
      this.error = null;

      try {
        await apiClient.put('/auth/password', {
          currentPassword,
          newPassword,
        });
        return true;
      } catch (err: any) {
        this.error = err.response?.data?.message || err.message || 'Password change failed.';
        throw new Error(this.error ?? 'Password change failed.');
      } finally {
        this.isLoading = false;
      }
    },

    async checkSetupStatus() {
      try {
        const response = await apiClient.get<{ needsSetup: boolean }>('/auth/needs-setup');
        this.needsSetup = response.data.needsSetup;
        return this.needsSetup;
      } catch {
        this.needsSetup = false;
        return false;
      }
    },
  },
});
