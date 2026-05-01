import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { allDb, getDbInstance, runDb } from '../database/connection';
import { ensureDefaultSettingsExist } from '../settings/settings.repository';
import { userRepository } from '../user/user.repository';

interface UserRow {
    id: number;
    username: string;
    hashed_password: string;
}

const quoteIdentifier = (identifier: string): string => {
    return `"${identifier.replace(/"/g, '""')}"`;
};

const getManagedTableNames = async (db: Awaited<ReturnType<typeof getDbInstance>>): Promise<string[]> => {
    const rows = await allDb<{ name: string }>(
        db,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'migrations' ORDER BY name"
    );

    return rows.map(row => row.name).filter(Boolean);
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
    return matched ? user : null;
};

const replaceManagedData = async (
    db: Awaited<ReturnType<typeof getDbInstance>>,
    tableNames: string[],
): Promise<void> => {
    await runDb(db, 'PRAGMA foreign_keys = OFF');
    await runDb(db, 'BEGIN TRANSACTION');
    try {
        for (const tableName of tableNames) {
            await runDb(db, `DELETE FROM ${quoteIdentifier(tableName)}`);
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

export const resetAccountAndDataV2 = async (req: Request, res: Response): Promise<void> => {
    const { currentPassword } = req.body;
    if (!currentPassword) {
        res.status(400).json({ message: '请输入当前登录密码进行验证。' });
        return;
    }

    try {
        const verifiedUser = await verifyCurrentUserPassword(req, currentPassword);
        if (!verifiedUser) {
            console.warn(`[Auth] Reset password verification failed. userId=${req.session.userId ?? 'unknown'}`);
            res.status(401).json({ message: '登录密码验证失败。这里需要输入登录密码，而不是连接加密密码。' });
            return;
        }

        const db = await getDbInstance();
        const tableNames = await getManagedTableNames(db);
        await replaceManagedData(db, tableNames);

        req.session.destroy((error) => {
            if (error) {
                console.error(`[Auth] Reset completed but session destroy failed. userId=${req.session.userId ?? 'unknown'}`, error);
                res.status(500).json({ message: '账号和数据已重置，但清理登录会话失败，请重新登录。' });
                return;
            }

            res.clearCookie('connect.sid');
            res.status(200).json({
                message: '账号和数据已重置。',
                needsSetup: true,
                requiresRelogin: true,
            });
        });
    } catch (error: any) {
        console.error(`[Auth] Reset account and data failed. userId=${req.session.userId ?? 'unknown'}`, error);
        res.status(500).json({ message: error.message || '重置账号和数据失败。' });
    }
};
