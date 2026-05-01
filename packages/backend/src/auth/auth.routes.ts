import { Router } from 'express';
import {
  login,
  changePassword,
  getAuthStatus,
  getEncryptionHint,
  needsSetup,
  setupAdmin,
  logout,
  exportBackup,
  importBackup,
} from './auth.controller';
import { isAuthenticated } from './auth.middleware';
import { createIpRateLimit } from './rate-limit.middleware';
import { resetAccountAndDataV2 } from './reset-data.controller';

const router = Router();
const loginRateLimit = createIpRateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  message: '登录尝试过于频繁，请稍后再试。',
  keyPrefix: 'auth:login',
});
const setupRateLimit = createIpRateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: '初始化尝试过于频繁，请稍后再试。',
  keyPrefix: 'auth:setup',
});
const sensitiveActionRateLimit = createIpRateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  message: '请求过于频繁，请稍后再试。',
  keyPrefix: 'auth:sensitive',
});

// --- Setup Routes (Public) ---
// GET /api/v1/auth/needs-setup - 检查是否需要初始设置 (公开访问)
router.get('/needs-setup', needsSetup);

// GET /api/v1/auth/encryption-hint - 获取连接加密密码提醒 (公开访问，不返回任何密钥材料)
router.get('/encryption-hint', getEncryptionHint);

// POST /api/v1/auth/setup - 执行初始管理员设置 (公开访问，控制器内部检查)
router.post('/setup', setupRateLimit, setupAdmin);

// POST /api/v1/auth/login - 用户登录接口
router.post('/login', loginRateLimit, login);

// PUT /api/v1/auth/password - 修改密码接口 (需要认证)
router.put('/password', isAuthenticated, changePassword);

// GET /api/v1/auth/status - 获取当前认证状态 (需要认证)
router.get('/status', isAuthenticated, getAuthStatus);

// POST /api/v1/auth/data/export - 导出备份 (需要认证 + 当前密码验证)
router.post('/data/export', isAuthenticated, sensitiveActionRateLimit, exportBackup);

// POST /api/v1/auth/data/import - 导入备份 (需要认证 + 当前密码验证)
router.post('/data/import', isAuthenticated, sensitiveActionRateLimit, importBackup);

// POST /api/v1/auth/data/reset - 重置账号和数据 (需要认证 + 当前密码验证)
router.post('/data/reset', isAuthenticated, sensitiveActionRateLimit, resetAccountAndDataV2);

// POST /api/v1/auth/logout - 用户登出接口 (公开访问)
router.post('/logout', logout);


export default router;
