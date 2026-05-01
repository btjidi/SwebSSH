import axios from 'axios';
import { useAuthStore } from '../stores/auth.store';

const FRESH_LOGIN_GRACE_MS = 5000;

const apiClient = axios.create({
  baseURL: '/api/v1',
  timeout: 10000,
  withCredentials: true,
});

apiClient.interceptors.request.use(
  (config) => config,
  (error) => {
    console.error('Request error:', error);
    return Promise.reject(error);
  },
);

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    console.error('Response error:', error.response || error.message);

    if (error.response) {
      const { status } = error.response;
      const authStore = useAuthStore();
      const config = error.config as (typeof error.config & { __retriedAfterFreshLogin?: boolean }) | undefined;

      switch (status) {
        case 401: {
          if (authStore.isAuthenticated) {
            const justLoggedIn =
              authStore.lastLoginAt > 0 &&
              (Date.now() - authStore.lastLoginAt) < FRESH_LOGIN_GRACE_MS;

            if (justLoggedIn && config && !config.__retriedAfterFreshLogin) {
              config.__retriedAfterFreshLogin = true;
              await new Promise(resolve => window.setTimeout(resolve, 300));
              return apiClient.request(config);
            }

            console.warn('Unauthorized access detected. Logging out.');
            void authStore.logout();
            return Promise.reject(new Error('Unauthorized, logging out.'));
          }

          console.log('Unauthorized access to protected route.');
          break;
        }
        case 403:
          console.error('Forbidden access.');
          break;
        case 404:
          console.error('Resource not found.');
          break;
        case 500:
          console.error('Internal server error.');
          break;
        default:
          console.error(`Unhandled error status: ${status}`);
      }
    } else if (error.request) {
      console.error('Network error or no response received:', error.request);
    } else {
      console.error('Error setting up request:', error.message);
    }

    return Promise.reject(error);
  },
);

export default apiClient;
