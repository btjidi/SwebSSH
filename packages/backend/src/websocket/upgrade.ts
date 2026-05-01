import http from 'http';
import url from 'url';
import { Request, RequestHandler } from 'express';
import { WebSocketServer } from 'ws';
import { AuthenticatedWebSocket } from './types';

export function initializeUpgradeHandler(
    server: http.Server,
    wss: WebSocketServer,
    sessionParser: RequestHandler
): void {
    server.on('upgrade', (request: Request, socket, head) => {
        console.log('[WebSocket Upgrade] Received upgrade request.');

        const parsedUrl = url.parse(request.url || '', true);
        const pathname = parsedUrl.pathname;

        let ipAddress: string | undefined;
        const xForwardedFor = request.headers['x-forwarded-for'];
        const xRealIp = request.headers['x-real-ip'];

        if (xForwardedFor) {
            const ips = Array.isArray(xForwardedFor) ? xForwardedFor[0] : xForwardedFor.split(',')[0];
            ipAddress = ips?.trim();
        } else if (xRealIp) {
            ipAddress = Array.isArray(xRealIp) ? xRealIp[0] : xRealIp.trim();
        } else {
            ipAddress = request.socket.remoteAddress || request.ip;
        }

        ipAddress = ipAddress || 'unknown';
        console.log(`[WebSocket Upgrade] Determined IP Address: ${ipAddress}`);
        console.log(`WebSocket upgrade request path: ${pathname}`);

        // @ts-ignore Express-session typing mismatch on raw upgrade request
        sessionParser(request, {} as any, () => {
            if (!request.session || !request.session.userId) {
                console.log(`WebSocket authentication failed (Path: ${pathname})`);
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
                return;
            }

            console.log(`WebSocket authentication succeeded (Path: ${pathname})`);
            wss.handleUpgrade(request, socket, head, (ws) => {
                const extWs = ws as AuthenticatedWebSocket;
                extWs.userId = request.session.userId;
                extWs.username = request.session.username;
                (request as any).clientIpAddress = ipAddress;
                wss.emit('connection', extWs, request);
            });
        });
    });
    console.log('WebSocket upgrade handler initialized.');
}
