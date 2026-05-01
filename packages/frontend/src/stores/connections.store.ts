import { defineStore } from 'pinia';
import apiClient from '../utils/apiClient';
import { useEncryptionStore } from './encryption.store';

export interface ConnectionSecretPayload {
  host: string;
  port: number;
  username: string;
  auth_method: 'password' | 'key';
  password?: string;
  private_key?: string;
  passphrase?: string;
  ssh_key_id?: number | null;
  proxy_id?: number | null;
  proxy_type?: 'proxy' | 'jump' | null;
  notes?: string | null;
  jump_chain?: number[] | null;
}

export interface ConnectionInfo extends ConnectionSecretPayload {
  id: number;
  name: string;
  type: 'SSH';
  encrypted_payload?: string | null;
  encryption_version?: string | null;
  tag_ids?: number[];
  created_at: number;
  updated_at: number;
  last_connected_at: number | null;
}

interface ConnectionRecordResponse {
  id: number;
  name: string;
  type: 'SSH';
  encrypted_payload?: string | null;
  encryption_version?: string | null;
  tag_ids?: number[];
  created_at: number;
  updated_at: number;
  last_connected_at: number | null;
}

interface ConnectionsState {
  connections: ConnectionInfo[];
  isLoading: boolean;
  error: string | null;
}

const DEFAULT_SECRET_PAYLOAD: ConnectionSecretPayload = {
  host: '',
  port: 22,
  username: 'root',
  auth_method: 'password',
  password: '',
  private_key: '',
  passphrase: '',
  ssh_key_id: null,
  proxy_id: null,
  proxy_type: null,
  notes: null,
  jump_chain: null,
};

const normalizeConnectionErrorMessage = (err: any, fallback: string): string => {
  const rawMessage = err?.response?.data?.message || err?.message || fallback;
  if (String(rawMessage).includes('Encryption key is not unlocked')) {
    return '请先输入连接加密密码并解锁。';
  }
  return rawMessage;
};

export const useConnectionsStore = defineStore('connections', {
  state: (): ConnectionsState => ({
    connections: [],
    isLoading: false,
    error: null,
  }),
  actions: {
    async mapRecord(record: ConnectionRecordResponse): Promise<ConnectionInfo> {
      const encryptionStore = useEncryptionStore();
      const secretPayload = record.encrypted_payload
        ? await encryptionStore.decryptPayload<ConnectionSecretPayload>(record.encrypted_payload)
        : DEFAULT_SECRET_PAYLOAD;

      return {
        ...DEFAULT_SECRET_PAYLOAD,
        ...secretPayload,
        id: record.id,
        name: record.name,
        type: record.type,
        encrypted_payload: record.encrypted_payload ?? null,
        encryption_version: record.encryption_version ?? null,
        tag_ids: record.tag_ids ?? [],
        created_at: record.created_at,
        updated_at: record.updated_at,
        last_connected_at: record.last_connected_at,
      };
    },

    async fetchConnections() {
      const encryptionStore = useEncryptionStore();
      this.error = null;
      this.isLoading = true;

      try {
        if (!encryptionStore.isUnlocked) {
          this.connections = [];
          return;
        }

        const response = await apiClient.get<ConnectionRecordResponse[]>('/connections');
        const mapped = await Promise.all(response.data.map(record => this.mapRecord(record)));
        this.connections = mapped;
      } catch (err: any) {
        this.connections = [];
        this.error = err.response?.data?.message || err.message || 'Failed to fetch connections.';
      } finally {
        this.isLoading = false;
      }
    },

    async addConnection(newConnectionData: {
      name: string;
      type: 'SSH';
      tag_ids?: number[];
    } & ConnectionSecretPayload) {
      const encryptionStore = useEncryptionStore();
      this.isLoading = true;
      this.error = null;

      try {
        const encryptedPayload = await encryptionStore.encryptPayload<ConnectionSecretPayload>({
          host: newConnectionData.host,
          port: newConnectionData.port,
          username: newConnectionData.username,
          auth_method: newConnectionData.auth_method,
          password: newConnectionData.password,
          private_key: newConnectionData.private_key,
          passphrase: newConnectionData.passphrase,
          ssh_key_id: newConnectionData.ssh_key_id ?? null,
          proxy_id: newConnectionData.proxy_id ?? null,
          proxy_type: newConnectionData.proxy_type ?? null,
          notes: newConnectionData.notes ?? null,
          jump_chain: newConnectionData.jump_chain ?? null,
        });

        await apiClient.post('/connections', {
          name: newConnectionData.name,
          type: newConnectionData.type,
          tag_ids: newConnectionData.tag_ids ?? [],
          encrypted_payload: encryptedPayload,
          encryption_version: 'aes-gcm-256/pbkdf2-sha256-v1',
          proxy_id: newConnectionData.proxy_id ?? null,
          proxy_type: newConnectionData.proxy_type ?? null,
          jump_chain: newConnectionData.jump_chain ?? null,
        });

        await this.fetchConnections();
        return true;
      } catch (err: any) {
        this.error = normalizeConnectionErrorMessage(err, 'Failed to add connection.');
        return false;
      } finally {
        this.isLoading = false;
      }
    },

    async updateConnection(
      connectionId: number,
      updatedData: Partial<Omit<ConnectionInfo, 'id' | 'created_at' | 'updated_at' | 'last_connected_at'>>,
    ) {
      const encryptionStore = useEncryptionStore();
      this.isLoading = true;
      this.error = null;

      try {
        const current = this.connections.find(conn => conn.id === connectionId);
        if (!current) {
          throw new Error('Connection not found.');
        }

        const mergedSecretPayload: ConnectionSecretPayload = {
          host: updatedData.host ?? current.host,
          port: updatedData.port ?? current.port,
          username: updatedData.username ?? current.username,
          auth_method: updatedData.auth_method ?? current.auth_method,
          password: updatedData.password ?? current.password,
          private_key: updatedData.private_key ?? current.private_key,
          passphrase: updatedData.passphrase ?? current.passphrase,
          ssh_key_id: updatedData.ssh_key_id ?? current.ssh_key_id ?? null,
          proxy_id: updatedData.proxy_id ?? current.proxy_id ?? null,
          proxy_type: updatedData.proxy_type ?? current.proxy_type ?? null,
          notes: updatedData.notes ?? current.notes ?? null,
          jump_chain: updatedData.jump_chain ?? current.jump_chain ?? null,
        };

        const encryptedPayload = await encryptionStore.encryptPayload(mergedSecretPayload);

        await apiClient.put(`/connections/${connectionId}`, {
          name: updatedData.name ?? current.name,
          type: updatedData.type ?? current.type,
          tag_ids: updatedData.tag_ids ?? current.tag_ids ?? [],
          encrypted_payload: encryptedPayload,
          encryption_version: 'aes-gcm-256/pbkdf2-sha256-v1',
          proxy_id: mergedSecretPayload.proxy_id,
          proxy_type: mergedSecretPayload.proxy_type,
          jump_chain: mergedSecretPayload.jump_chain,
        });

        await this.fetchConnections();
        return true;
      } catch (err: any) {
        this.error = normalizeConnectionErrorMessage(err, 'Failed to update connection.');
        return false;
      } finally {
        this.isLoading = false;
      }
    },

    async deleteConnection(connectionId: number) {
      this.isLoading = true;
      this.error = null;
      try {
        await apiClient.delete(`/connections/${connectionId}`);
        this.connections = this.connections.filter(conn => conn.id !== connectionId);
        return true;
      } catch (err: any) {
        this.error = err.response?.data?.message || err.message || 'Failed to delete connection.';
        return false;
      } finally {
        this.isLoading = false;
      }
    },

    async testConnection(connectionId: number): Promise<{ success: boolean; message?: string; latency?: number }> {
      try {
        const connection = this.connections.find(conn => conn.id === connectionId);
        if (!connection) {
          throw new Error('Connection not found.');
        }

        const response = await apiClient.post<{ success: boolean; message: string; latency?: number }>(`/connections/${connectionId}/test`, {
          connection,
        });
        return response.data;
      } catch (err: any) {
        return {
          success: false,
          message: err.response?.data?.message || err.message || 'Connection test failed.',
        };
      }
    },

    async cloneConnection() {
      this.error = 'Cloning encrypted connections is not supported yet.';
      return false;
    },

    async addTagToConnectionsAction(connectionIds: number[], tagId: number): Promise<boolean> {
      if (!connectionIds.length) {
        return true;
      }

      this.isLoading = true;
      this.error = null;
      try {
        await apiClient.post('/connections/add-tag', {
          connection_ids: connectionIds,
          tag_id: tagId,
        });
        await this.fetchConnections();
        return true;
      } catch (err: any) {
        this.error = err.response?.data?.message || err.message || 'Failed to add tag to connections.';
        return false;
      } finally {
        this.isLoading = false;
      }
    },

    async updateConnectionTags(connectionId: number, tagIds: number[]): Promise<boolean> {
      const current = this.connections.find(conn => conn.id === connectionId);
      if (!current) {
        this.error = 'Connection not found.';
        return false;
      }

      return this.updateConnection(connectionId, { tag_ids: tagIds, name: current.name });
    },
  },
});
