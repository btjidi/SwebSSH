import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { getDbInstance, runDb, getDb, allDb } from '../database/connection';
import { userRepository } from '../user/user.repository';
import { ensureDefaultSettingsExist } from '../settings/settings.repository';

declare module 'express-session' {
    interface SessionData {
        userId?: number;
        username?: string;
        rememberMe?: boolean;
    }
}

interface UserRow {
    id: number;
    username: string;
    hashed_password: string;
    encryption_kdf_salt?: string | null;
    encryption_kdf_iterations?: number | null;
    encryption_verifier?: string | null;
    encryption_version?: string | null;
    encryption_password_hint?: string | null;
    created_at: number;
    updated_at: number;
}

interface EncryptionContextResponse {
    salt: string | null;
    iterations: number | null;
    verifier: string | null;
    version: string | null;
    hint: string | null;
}

interface BackupPayload {
    exportedAt: number;
    version: string;
    tables: Record<string, any[]>;
}

const RESERVED_TABLES = new Set(['migrations']);
const REMEMBER_ME_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const quoteIdentifier = (identifier: string): string => {
    return `"${identifier.replace(/"/g, '""')}"`;
};

const getManagedTableNames = async (db: Awaited<ReturnType<typeof getDbInstance>>): Promise<string[]> => {
    const rows = await allDb<{ name: string }>(
        db,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    );

    return rows
        .map(row => row.name)
        .filter(name => !!name && !RESERVED_TABLES.has(name));
};

const replaceManagedData = async (
    db: Awaited<ReturnType<typeof getDbInstance>>,
    tableNames: string[],
    refill?: () => Promise<void>,
): Promise<void> => {
    // SQLite needs foreign_keys to be disabled before the transaction starts.
    await runDb(db, 'PRAGMA foreign_keys = OFF');
    await runDb(db, 'BEGIN TRANSACTION');
    try {
        for (const tableName of tableNames) {
            await runDb(db, `DELETE FROM ${quoteIdentifier(tableName)}`);
        }

        if (refill) {
            await refill();
        }

        await ensureDefaultSettingsExist(db);
        await runDb(db, 'COMMIT');
    } catch (error) {
        await runDb(db, 'ROLLBACK');
        throw error;
    } finally {
        await runDb(db, 'PRAGMA foreign_keys = ON');
    }
};

const verifyCurrentUserPassword = async (req: Request, currentPassword: string): Promise<UserRow | null> => {
    const userId = req.session.userId;
    if (!userId) {
        return null;
    }

    const user = await userRepository.findUserById(userId) as UserRow | null;
    if (!user) {
        return null;
    }

    const matched = await bcrypt.compare(currentPassword, user.hashed_password);
    if (!matched) {
        return null;
    }

    return user;
};

const regenerateSession = (req: Request): Promise<void> => {
    return new Promise((resolve, reject) => {
        req.session.regenerate((error) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });
};

const saveSession = (req: Request): Promise<void> => {
    return new Promise((resolve, reject) => {
        req.session.save((error) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });
};


const getEncryptionContext = (user: UserRow | null | undefined): EncryptionContextResponse => ({
    salt: user?.encryption_kdf_salt ?? null,
    iterations: user?.encryption_kdf_iterations ?? null,
    verifier: user?.encryption_verifier ?? null,
    version: user?.encryption_version ?? null,
    hint: user?.encryption_password_hint ?? null,
});

export const needsSetup = async (_req: Request, res: Response): Promise<void> => {
    try {
        const db = await getDbInstance();
        const row = await getDb<{ count: number }>(db, 'SELECT COUNT(*) as count FROM users');
        res.status(200).json({ needsSetup: !row || row.count === 0 });
    } catch (error: any) {
        res.status(500).json({ message: error.message || '检查初始化状态失败。' });
    }
};

export const getEncryptionHint = async (req: Request, res: Response): Promise<void> => {
    try {
        const username = typeof req.query.username === 'string' ? req.query.username.trim() : '';
        const db = await getDbInstance();
        const user = username
            ? await getDb<{ encryption_password_hint?: string | null }>(
                db,
                'SELECT encryption_password_hint FROM users WHERE username = ? LIMIT 1',
                [username]
            )
            : await getDb<{ encryption_password_hint?: string | null }>(
                db,
                'SELECT encryption_password_hint FROM users ORDER BY id ASC LIMIT 1'
            );

        res.status(200).json({ hint: user?.encryption_password_hint || null });
    } catch (error: any) {
        res.status(500).json({ message: error.message || '获取加密密码提醒失败。' });
    }
};

export const setupAdmin = async (req: Request, res: Response): Promise<void> => {
    const {
        username,
        password,
        confirmPassword,
        encryptionVerifier,
        encryptionKdfSalt,
        encryptionKdfIterations,
        encryptionVersion,
        encryptionPasswordHint,
    } = req.body;
    if (!username || !password || !confirmPassword || !encryptionVerifier || !encryptionKdfSalt || !encryptionKdfIterations || !encryptionVersion) {
        res.status(400).json({ message: '请填写完整的用户名和密码。' });
        return;
    }
    if (password !== confirmPassword) {
        res.status(400).json({ message: '两次输入的密码不一致。' });
        return;
    }

    try {
        const db = await getDbInstance();
        const existing = await getDb<{ count: number }>(db, 'SELECT COUNT(*) as count FROM users');
        if (existing && existing.count > 0) {
            res.status(409).json({ message: '系统已完成初始化。' });
            return;
        }

        const now = Math.floor(Date.now() / 1000);
        const hashedPassword = await bcrypt.hash(password, 10);
        const normalizedHint = typeof encryptionPasswordHint === 'string'
            ? encryptionPasswordHint.trim().slice(0, 120)
            : null;
        await runDb(
            db,
            'INSERT INTO users (username, hashed_password, encryption_kdf_salt, encryption_kdf_iterations, encryption_verifier, encryption_version, encryption_password_hint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [username.trim(), hashedPassword, String(encryptionKdfSalt), Number(encryptionKdfIterations), String(encryptionVerifier), String(encryptionVersion), normalizedHint || null, now, now]
        );

        res.status(201).json({ message: '初始化成功。' });
    } catch (error: any) {
        res.status(500).json({ message: error.message || '初始化失败。' });
    }
};

export const login = async (req: Request, res: Response): Promise<void> => {
    const { username, password, rememberMe } = req.body;

    if (!username || !password) {
        res.status(400).json({ message: '请输入用户名和密码。' });
        return;
    }

    try {
        const user = await userRepository.findUserByUsername(username.trim()) as UserRow | null;
        if (!user) {
            res.status(401).json({ message: '用户名或密码错误。' });
            return;
        }

        const passwordMatched = await bcrypt.compare(password, user.hashed_password);
        if (!passwordMatched) {
            res.status(401).json({ message: '用户名或密码错误。' });
            return;
        }

        await regenerateSession(req);
        req.session.userId = user.id;
        req.session.username = user.username;
        if (rememberMe) {
            req.session.cookie.maxAge = REMEMBER_ME_MAX_AGE_MS;
        } else {
            req.session.cookie.maxAge = undefined;
        }
        await saveSession(req);

        res.status(200).json({
            message: '登录成功。',
            user: {
                id: user.id,
                username: user.username,
            },
            encryption: getEncryptionContext(user)
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message || '登录失败。' });
    }
};

export const getAuthStatus = async (req: Request, res: Response): Promise<void> => {
    if (!req.session.userId || !req.session.username) {
        res.status(200).json({ isAuthenticated: false });
        return;
    }

    const user = await userRepository.findUserById(req.session.userId) as UserRow | null;

    res.status(200).json({
        isAuthenticated: true,
        user: {
            id: req.session.userId,
            username: req.session.username,
        },
        encryption: getEncryptionContext(user)
    });
};

export const changePassword = async (req: Request, res: Response): Promise<void> => {
    const userId = req.session.userId;
    const { currentPassword, newPassword } = req.body;

    if (!userId) {
        res.status(401).json({ message: '未授权。' });
        return;
    }
    if (!currentPassword || !newPassword) {
        res.status(400).json({ message: '请输入当前密码和新密码。' });
        return;
    }

    try {
        const user = await userRepository.findUserById(userId) as UserRow | null;
        if (!user) {
            res.status(404).json({ message: '用户不存在。' });
            return;
        }

        const passwordMatched = await bcrypt.compare(currentPassword, user.hashed_password);
        if (!passwordMatched) {
            res.status(401).json({ message: '当前密码错误。' });
            return;
        }

        const newHashedPassword = await bcrypt.hash(newPassword, 10);
        const now = Math.floor(Date.now() / 1000);
        const db = await getDbInstance();
        await runDb(db, 'UPDATE users SET hashed_password = ?, updated_at = ? WHERE id = ?', [newHashedPassword, now, userId]);

        res.status(200).json({ message: '密码修改成功。' });
    } catch (error: any) {
        res.status(500).json({ message: error.message || '密码修改失败。' });
    }
};

export const logout = async (req: Request, res: Response): Promise<void> => {
    req.session.destroy((error) => {
        if (error) {
            res.status(500).json({ message: '登出失败。' });
            return;
        }
        res.clearCookie('connect.sid');
        res.status(200).json({ message: '已登出。' });
    });
};

export const exportBackup = async (req: Request, res: Response): Promise<void> => {
    const { currentPassword } = req.body;
    if (!currentPassword) {
        res.status(400).json({ message: '请输入当前密码进行验证。' });
        return;
    }

    try {
        const verifiedUser = await verifyCurrentUserPassword(req, currentPassword);
        if (!verifiedUser) {
            res.status(401).json({ message: '密码验证失败。' });
            return;
        }

        const db = await getDbInstance();
        const tableNames = await getManagedTableNames(db);
        const tables: Record<string, any[]> = {};

        for (const tableName of tableNames) {
            const sql = `SELECT * FROM ${quoteIdentifier(tableName)}`;
            tables[tableName] = await allDb<any>(db, sql);
        }

        const payload: BackupPayload = {
            exportedAt: Math.floor(Date.now() / 1000),
            version: 'swebssh-backup-v1',
            tables,
        };

        const filename = `swebssh-backup-${Date.now()}.json`;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.status(200).send(JSON.stringify(payload));
    } catch (error: any) {
        res.status(500).json({ message: error.message || '导出备份失败。' });
    }
};

export const importBackup = async (req: Request, res: Response): Promise<void> => {
    const { currentPassword, backup } = req.body;
    if (!currentPassword) {
        res.status(400).json({ message: '请输入当前密码进行验证。' });
        return;
    }

    if (!backup) {
        res.status(400).json({ message: '请提供备份数据。' });
        return;
    }

    try {
        const verifiedUser = await verifyCurrentUserPassword(req, currentPassword);
        if (!verifiedUser) {
            res.status(401).json({ message: '密码验证失败。' });
            return;
        }

        const parsedBackup: BackupPayload = typeof backup === 'string' ? JSON.parse(backup) : backup;
        if (!parsedBackup || typeof parsedBackup !== 'object' || !parsedBackup.tables || typeof parsedBackup.tables !== 'object') {
            res.status(400).json({ message: '备份文件格式无效。' });
            return;
        }

        const db = await getDbInstance();
        const tableNames = await getManagedTableNames(db);

        await runDb(db, 'BEGIN TRANSACTION');
        try {
            await runDb(db, 'PRAGMA foreign_keys = OFF');

            for (const tableName of tableNames) {
                await runDb(db, `DELETE FROM ${quoteIdentifier(tableName)}`);
            }

            for (const tableName of tableNames) {
                const rows = Array.isArray(parsedBackup.tables[tableName]) ? parsedBackup.tables[tableName] : [];
                for (const row of rows) {
                    if (!row || typeof row !== 'object' || Array.isArray(row)) {
                        continue;
                    }

                    const columns = Object.keys(row);
                    if (!columns.length) {
                        await runDb(db, `INSERT INTO ${quoteIdentifier(tableName)} DEFAULT VALUES`);
                        continue;
                    }

                    const quotedColumns = columns.map(column => quoteIdentifier(column)).join(', ');
                    const placeholders = columns.map(() => '?').join(', ');
                    const values = columns.map(column => (row as Record<string, any>)[column]);
                    const insertSql = `INSERT INTO ${quoteIdentifier(tableName)} (${quotedColumns}) VALUES (${placeholders})`;
                    await runDb(db, insertSql, values);
                }
            }

            await ensureDefaultSettingsExist(db);
            await runDb(db, 'PRAGMA foreign_keys = ON');
            await runDb(db, 'COMMIT');
        } catch (transactionError) {
            await runDb(db, 'ROLLBACK');
            await runDb(db, 'PRAGMA foreign_keys = ON');
            throw transactionError;
        }

        const usersCount = await getDb<{ count: number }>(db, 'SELECT COUNT(*) as count FROM users');
        res.status(200).json({
            message: '备份导入成功。',
            requiresRelogin: true,
            needsSetup: !usersCount || usersCount.count === 0,
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message || '导入备份失败。' });
    }
};

export const resetAccountAndData = async (req: Request, res: Response): Promise<void> => {
    const { currentPassword } = req.body;
    if (!currentPassword) {
        res.status(400).json({ message: '请输入当前密码进行验证。' });
        return;
    }

    try {
        const verifiedUser = await verifyCurrentUserPassword(req, currentPassword);
        if (!verifiedUser) {
            res.status(401).json({ message: '密码验证失败。' });
            return;
        }

        const db = await getDbInstance();
        const tableNames = await getManagedTableNames(db);

        await runDb(db, 'BEGIN TRANSACTION');
        try {
            await runDb(db, 'PRAGMA foreign_keys = OFF');
            for (const tableName of tableNames) {
                await runDb(db, `DELETE FROM ${quoteIdentifier(tableName)}`);
            }
            await ensureDefaultSettingsExist(db);
            await runDb(db, 'PRAGMA foreign_keys = ON');
            await runDb(db, 'COMMIT');
        } catch (transactionError) {
            await runDb(db, 'ROLLBACK');
            await runDb(db, 'PRAGMA foreign_keys = ON');
            throw transactionError;
        }

        req.session.destroy((error) => {
            if (error) {
                res.status(500).json({ message: '重置成功但会话清理失败，请重新登录。' });
                return;
            }

            res.clearCookie('connect.sid');
            res.status(200).json({ message: '账号和数据已重置。', needsSetup: true, requiresRelogin: true });
        });
    } catch (error: any) {
        res.status(500).json({ message: error.message || '重置账号和数据失败。' });
    }
};
