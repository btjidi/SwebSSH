import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import express = require('express');
import { Request, Response, RequestHandler } from 'express';
import http from 'http';
import crypto from 'crypto';
import session from 'express-session';
import sessionFileStore from 'session-file-store';
import { getDbInstance } from './database/connection';
import authRouter from './auth/auth.routes';
import connectionsRouter from './connections/connections.routes';
import sftpRouter from './sftp/sftp.routes';
import tagsRouter from './tags/tags.routes';
import { transfersRoutes } from './transfers/transfers.routes';
import { initializeWebSocket } from './websocket';
import './services/event.service';

const projectRootEnvPath = path.resolve(__dirname, '../../../.env');
const rootConfigResult = dotenv.config({ path: projectRootEnvPath });
if (rootConfigResult.error && (rootConfigResult.error as NodeJS.ErrnoException).code !== 'ENOENT') {
  console.warn(`[ENV Init Early] Could not load root .env from ${projectRootEnvPath}: ${rootConfigResult.error.message}`);
} else if (!rootConfigResult.error) {
  console.log(`[ENV Init Early] Loaded root .env: ${projectRootEnvPath}`);
}

const dataEnvPathGlobal = path.resolve(__dirname, '../data/.env');
const dataConfigResultGlobal = dotenv.config({ path: dataEnvPathGlobal });
if (dataConfigResultGlobal.error && (dataConfigResultGlobal.error as NodeJS.ErrnoException).code !== 'ENOENT') {
  console.warn(`[ENV Init Early] Could not load data .env from ${dataEnvPathGlobal}: ${dataConfigResultGlobal.error.message}`);
} else if (!dataConfigResultGlobal.error) {
  console.log(`[ENV Init Early] Loaded data .env: ${dataEnvPathGlobal}`);
}

process.on('unhandledRejection', (reason: any) => {
  console.error('Unhandled Promise rejection:', reason);
});

process.on('uncaughtException', (error: Error) => {
  console.error('Uncaught exception:', error);
});

const initializeEnvironment = async () => {
  const dataEnvPath = dataEnvPathGlobal;
  const isProduction = process.env.NODE_ENV === 'production';
  const dataDir = path.dirname(dataEnvPath);
  const dbPath = path.join(dataDir, 'swebssh.db');
  const canBootstrapSecrets = !fs.existsSync(dbPath);
  let keysGenerated = false;
  let keysToAppend = '';

  if (!process.env.ENCRYPTION_KEY && (!isProduction || canBootstrapSecrets)) {
    const newEncryptionKey = crypto.randomBytes(32).toString('hex');
    process.env.ENCRYPTION_KEY = newEncryptionKey;
    keysToAppend += `\nENCRYPTION_KEY=${newEncryptionKey}`;
    keysGenerated = true;
  }

  if (!process.env.SESSION_SECRET && (!isProduction || canBootstrapSecrets)) {
    const newSessionSecret = crypto.randomBytes(64).toString('hex');
    process.env.SESSION_SECRET = newSessionSecret;
    keysToAppend += `\nSESSION_SECRET=${newSessionSecret}`;
    keysGenerated = true;
  }

  if (!process.env.GUACD_HOST) {
    process.env.GUACD_HOST = 'localhost';
  }
  if (!process.env.GUACD_PORT) {
    process.env.GUACD_PORT = '4822';
  }

  if (keysGenerated) {
    try {
      let prefix = '';
      if (fs.existsSync(dataEnvPath)) {
        const content = fs.readFileSync(dataEnvPath, 'utf-8');
        if (content.trim().length > 0 && !content.endsWith('\n')) {
          prefix = '\n';
        }
      }
      fs.appendFileSync(dataEnvPath, prefix + keysToAppend.trim());
      console.warn(`[ENV Init] Generated secrets and appended to ${dataEnvPath}`);
    } catch (error) {
      console.error(`[ENV Init] Failed writing generated secrets to ${dataEnvPath}:`, error);
    }
  }

  if (isProduction) {
    if (!process.env.ENCRYPTION_KEY) {
      console.error('Missing ENCRYPTION_KEY in production for an existing data directory.');
      process.exit(1);
    }
    if (!process.env.SESSION_SECRET) {
      console.error('Missing SESSION_SECRET in production for an existing data directory.');
      process.exit(1);
    }
  }
};

const app = express();
const server = http.createServer(app);
const isProduction = process.env.NODE_ENV === 'production';
const shouldTrustProxy = process.env.TRUST_PROXY === 'true';
const useSecureSessionCookie = process.env.SESSION_COOKIE_SECURE === 'true';

app.set('trust proxy', shouldTrustProxy ? 1 : false);
app.use(express.json({ limit: '12mb' }));

declare module 'express-session' {
  interface SessionData {
    userId?: number;
    username?: string;
  }
}

const port = process.env.PORT || 3001;
const host = process.env.HOST || '0.0.0.0';

const resolveSessionStorePath = () => {
  if (process.env.SESSION_STORE_DIR) {
    return process.env.SESSION_STORE_DIR;
  }

  const isRunningInsideAppContainer = process.cwd().startsWith('/app') || __dirname.startsWith('/app');
  if (isRunningInsideAppContainer) {
    return path.join('/app/data', 'sessions');
  }
  return path.resolve(__dirname, '../data/sessions');
};

const initializeDatabase = async () => {
  try {
    const db = await getDbInstance();
    const userCount = await new Promise<number>((resolve, reject) => {
      db.get('SELECT COUNT(*) as count FROM users', (err: Error | null, row: { count: number }) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(row.count);
      });
    });
    console.log(`[Index] Users count: ${userCount}`);
  } catch (error) {
    console.error('[Index] Database init/check failed:', error);
    process.exit(1);
  }
};

const startServer = () => {
  const FileStore = sessionFileStore(session);
  const sessionsPath = resolveSessionStorePath();
  if (!fs.existsSync(sessionsPath)) {
    fs.mkdirSync(sessionsPath, { recursive: true });
  }

  const sessionMiddleware = session({
    store: new FileStore({
      path: sessionsPath,
      ttl: 31536000,
    }),
    secret: process.env.SESSION_SECRET as string,
    resave: false,
    saveUninitialized: false,
    proxy: shouldTrustProxy,
    cookie: {
      httpOnly: true,
      secure: useSecureSessionCookie,
      sameSite: 'lax',
    },
  });

  app.use(sessionMiddleware);

  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/connections', connectionsRouter);
  app.use('/api/v1/sftp', sftpRouter);
  app.use('/api/v1/tags', tagsRouter);
  app.use('/api/v1/transfers', transfersRoutes());

  app.get('/api/v1/status', (_req: Request, res: Response) => {
    res.json({ status: 'Backend service is running.' });
  });

  server.listen(Number(port), host, () => {
    console.log(`Backend listening on http://${host}:${port}`);
    initializeWebSocket(server, sessionMiddleware as RequestHandler);
  });
};

const main = async () => {
  await initializeEnvironment();
  await initializeDatabase();
  startServer();
};

main().catch(error => {
  console.error('Fatal startup error:', error);
  process.exit(1);
});
