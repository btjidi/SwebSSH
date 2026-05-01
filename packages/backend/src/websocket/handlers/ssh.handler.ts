import { Request } from 'express';
import dns from 'dns';
import net from 'net';
import { v4 as uuidv4 } from 'uuid';
import WebSocket from 'ws';
import { AuthenticatedWebSocket, ClientState } from '../types';
import { clientStates, sftpService, statusMonitorService } from '../state';
import * as SshService from '../../services/ssh.service';
import { cleanupClientConnection } from '../utils';
import { temporaryLogStorageService } from '../../ssh-suspend/temporary-log-storage.service';

const normalizeConnectionHost = (value: string | null | undefined): string => {
    if (!value) {
        return '';
    }
    const normalized = value.trim();
    if (normalized.startsWith('[') && normalized.endsWith(']')) {
        return normalized.slice(1, -1).trim();
    }
    return normalized;
};

const resolveTargetIp = async (host: string): Promise<string | null> => {
    const normalizedHost = normalizeConnectionHost(host);
    if (!normalizedHost) {
        return null;
    }

    if (net.isIP(normalizedHost)) {
        return normalizedHost;
    }

    try {
        const ipv4 = await dns.promises.lookup(normalizedHost, { family: 4 });
        return ipv4.address;
    } catch {
        try {
            const any = await dns.promises.lookup(normalizedHost);
            return any.address;
        } catch (lookupError) {
            console.warn(`[SSH Handler] Failed to resolve host ${normalizedHost}:`, lookupError);
            return null;
        }
    }
};

const buildRuntimeConnectionDetails = (connectionId: number, connection: any): SshService.DecryptedConnectionDetails => ({
    id: connectionId,
    name: connection?.name || `Connection-${connectionId}`,
    host: normalizeConnectionHost(connection?.host),
    port: Number(connection?.port || 22),
    username: connection?.username || 'root',
    auth_method: connection?.auth_method === 'key' ? 'key' : 'password',
    password: connection?.password,
    privateKey: connection?.private_key,
    passphrase: connection?.passphrase,
    jump_chain: undefined,
    connection_proxy_setting: connection?.proxy_type === 'jump' ? 'jump' : null,
});

const hasUsableRuntimeConnection = (connection: any): boolean => {
    if (!connection || typeof connection !== 'object') {
        return false;
    }

    const host = normalizeConnectionHost(connection.host);
    const username = typeof connection.username === 'string' ? connection.username.trim() : '';

    return Boolean(host && host !== '__encrypted__' && username && username !== '__encrypted__');
};

export async function handleSshConnect(
    ws: AuthenticatedWebSocket,
    request: Request,
    payload: any
): Promise<void> {
    const sessionId = ws.sessionId;
    const existingState = sessionId ? clientStates.get(sessionId) : undefined;

    if (sessionId && existingState) {
        console.warn(`WebSocket: user ${ws.username} already has active SSH session ${sessionId}.`);
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ssh:error', payload: '已存在活动的 SSH 连接。' }));
        }
        return;
    }

    const dbConnectionId = payload?.connectionId;
    if (!dbConnectionId) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ssh:error', payload: '缺少 connectionId。' }));
        }
        return;
    }

    const dbConnectionIdAsNumber = parseInt(String(dbConnectionId), 10);
    if (isNaN(dbConnectionIdAsNumber)) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ssh:error', payload: '无效的连接 ID。' }));
        }
        return;
    }

    console.log(`WebSocket: user ${ws.username} requested SSH connection ${dbConnectionIdAsNumber}.`);
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ssh:status', payload: '正在处理连接请求...' }));
    }

    const clientIp = (request as any).clientIpAddress || 'unknown';
    let connInfo: SshService.DecryptedConnectionDetails;
    let resolvedTargetIp: string | null = null;

    try {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ssh:status', payload: '正在获取连接信息...' }));
        }

        connInfo = hasUsableRuntimeConnection(payload?.connection)
            ? buildRuntimeConnectionDetails(dbConnectionIdAsNumber, payload.connection)
            : await SshService.getConnectionDetails(dbConnectionIdAsNumber);

        resolvedTargetIp = await resolveTargetIp(connInfo.host);

        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ssh:status', payload: `正在连接到 ${connInfo.host}...` }));
        }
        const sshClient = await SshService.establishSshConnection(connInfo);

        const newSessionId = uuidv4();
        ws.sessionId = newSessionId;

        const newState: ClientState = {
            ws,
            sshClient,
            dbConnectionId: dbConnectionIdAsNumber,
            connectionName: connInfo.name,
            resolvedTargetIp,
            ipAddress: clientIp,
            isShellReady: false,
        };
        clientStates.set(newSessionId, newState);

        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ssh:status', payload: 'SSH 连接成功，正在打开 Shell...' }));
        }

        try {
            const defaultCols = payload?.cols || 80;
            const defaultRows = payload?.rows || 24;
            sshClient.shell({ term: payload?.term || 'xterm-256color', cols: defaultCols, rows: defaultRows }, (err, stream) => {
                if (err) {
                    console.error(`SSH: shell open failed for session ${newSessionId}:`, err);
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: 'ssh:error', payload: `打开 Shell 失败: ${err.message}` }));
                    }
                    cleanupClientConnection(newSessionId);
                    return;
                }

                newState.sshShellStream = stream;
                newState.isShellReady = true;

                stream.on('data', (data: Buffer) => {
                    if (ws.readyState === WebSocket.OPEN) {
                        const utf8Data = data.toString('utf8');
                        ws.send(JSON.stringify({ type: 'ssh:output', payload: Buffer.from(utf8Data, 'utf8').toString('base64'), encoding: 'base64' }));
                    }

                    const currentState = clientStates.get(newSessionId);
                    if (currentState?.isMarkedForSuspend && currentState.suspendLogPath) {
                        temporaryLogStorageService.writeToLog(currentState.suspendLogPath, data.toString('utf-8')).catch(logError => {
                            console.error(`[SSH Handler] Failed to write suspend log for session ${newSessionId}:`, logError);
                        });
                    }
                });

                stream.stderr.on('data', (data: Buffer) => {
                    if (ws.readyState === WebSocket.OPEN) {
                        const utf8ErrData = data.toString('utf8');
                        ws.send(JSON.stringify({ type: 'ssh:output', payload: Buffer.from(utf8ErrData, 'utf8').toString('base64'), encoding: 'base64' }));
                    }

                    const currentState = clientStates.get(newSessionId);
                    if (currentState?.isMarkedForSuspend && currentState.suspendLogPath) {
                        temporaryLogStorageService.writeToLog(currentState.suspendLogPath, `[STDERR] ${data.toString('utf-8')}`).catch(logError => {
                            console.error(`[SSH Handler] Failed to write suspend stderr log for session ${newSessionId}:`, logError);
                        });
                    }
                });

                stream.on('close', () => {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: 'ssh:disconnected', payload: 'Shell 通道已关闭。' }));
                    }
                    cleanupClientConnection(newSessionId);
                });

                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({
                        type: 'ssh:connected',
                        payload: {
                            connectionId: dbConnectionIdAsNumber,
                            sessionId: newSessionId,
                            resolvedHostIp: resolvedTargetIp,
                        },
                    }));
                }

                void sftpService.initializeSftpSession(newSessionId).catch(sftpInitError => {
                    console.error(`WebSocket: SFTP init failed for session ${newSessionId}:`, sftpInitError);
                });

                statusMonitorService.startStatusPolling(newSessionId);
            });
        } catch (shellError: any) {
            console.error(`SSH: unexpected shell error for session ${newSessionId}:`, shellError);
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ssh:error', payload: `打开 Shell 时发生意外错误: ${shellError.message}` }));
            }
            cleanupClientConnection(newSessionId);
        }

        sshClient.on('close', () => {
            cleanupClientConnection(newSessionId);
        });

        sshClient.on('error', (err: Error) => {
            console.error(`SSH client error for session ${newSessionId}:`, err);
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ssh:error', payload: `SSH 连接错误: ${err.message}` }));
            }
            cleanupClientConnection(newSessionId);
        });
    } catch (connectError: any) {
        console.error(`WebSocket: SSH connect failed for connection ${dbConnectionIdAsNumber}:`, connectError);
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ssh:error', payload: `连接失败: ${connectError.message}` }));
        }
        ws.close(1011, `SSH Connection Failed: ${connectError.message}`);
    }
}

export function handleSshInput(ws: AuthenticatedWebSocket, payload: any): void {
    const sessionId = ws.sessionId;
    const state = sessionId ? clientStates.get(sessionId) : undefined;

    if (!state || !state.sshShellStream) {
        return;
    }

    const data = payload?.data;
    if (typeof data === 'string' && state.isShellReady) {
        state.sshShellStream.write(data);
    }
}

export function handleSshResize(ws: AuthenticatedWebSocket, payload: any): void {
    const sessionId = ws.sessionId;
    const state = sessionId ? clientStates.get(sessionId) : undefined;

    if (!state || !state.sshClient) {
        return;
    }

    const { cols, rows } = payload || {};
    if (typeof cols !== 'number' || typeof rows !== 'number' || cols <= 0 || rows <= 0) {
        return;
    }

    if (state.isShellReady && state.sshShellStream) {
        state.sshShellStream.setWindow(rows, cols, 0, 0);
    }
}

export function handleSshResumeSuccess(sessionId: string): void {
    const state = clientStates.get(sessionId);
    if (state && state.sshClient) {
        statusMonitorService.startStatusPolling(sessionId);
    } else {
        console.error(`[SSH Handler ${sessionId}] Cannot resume polling: missing session state or client.`);
    }
}
