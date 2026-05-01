<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRouter } from 'vue-router';
import type { Terminal as XtermTerminal } from 'xterm';
import { useI18n } from 'vue-i18n';
import { useConnectionsStore, type ConnectionInfo } from '../stores/connections.store';
import { useSessionStore } from '../stores/session.store';
import { useAuthStore } from '../stores/auth.store';
import { useEncryptionStore } from '../stores/encryption.store';
import { useSettingsStore } from '../stores/settings.store';
import type { SessionTabInfoWithStatus, SshTerminalInstance } from '../stores/session/types';
import type { WebSocketDependencies } from '../composables/useSftpActions';
import { useUiNotificationsStore } from '../stores/uiNotifications.store';
import { useWorkspaceEventSubscriber, useWorkspaceEventOff } from '../composables/workspaceEvents';
import { isIpLiteral, normalizeConnectionHost } from '../utils/network';
import apiClient from '../utils/apiClient';
import StatusMonitor from '../components/StatusMonitor.vue';
import Terminal from '../components/Terminal.vue';
import FileManager from '../components/FileManager.vue';
import CommandInputBar from '../components/CommandInputBar.vue';
import VirtualKeyboard from '../components/VirtualKeyboard.vue';

const LAST_CONNECTED_SSH_KEY = 'swebssh:last-connected-ssh-connection-id';

const router = useRouter();
const { locale } = useI18n();
const connectionsStore = useConnectionsStore();
const sessionStore = useSessionStore();
const authStore = useAuthStore();
const encryptionStore = useEncryptionStore();
const settingsStore = useSettingsStore();
const uiNotificationsStore = useUiNotificationsStore();

const { connections, isLoading: isLoadingConnections } = storeToRefs(connectionsStore);
const { sessions, sessionTabsWithStatus, activeSessionId, activeSession } = storeToRefs(sessionStore);

const subscribeToWorkspaceEvents = useWorkspaceEventSubscriber();
const unsubscribeFromWorkspaceEvents = useWorkspaceEventOff();

const showServerPicker = ref(false);
const activeServerPickerPlacement = ref<'tabbar' | 'footer' | null>(null);
const serverPickerFooterRef = ref<HTMLElement | null>(null);
const serverPickerTabbarRef = ref<HTMLElement | null>(null);
const connectionPanelRef = ref<HTMLElement | null>(null);
const settingsPanelRef = ref<HTMLElement | null>(null);
const isVirtualKeyboardVisible = ref(false);
const hasAttemptedAutoConnect = ref(false);
const toolbarUploadInputRef = ref<HTMLInputElement | null>(null);
const keyUploadInputRef = ref<HTMLInputElement | null>(null);
const backupImportInputRef = ref<HTMLInputElement | null>(null);
const fileManagerComponentRefs = new Map<string, any>();
const activeFileManagerComponentRef = ref<any | null>(null);
const terminalStageRef = ref<HTMLElement | null>(null);
const virtualKeyboardWrapperRef = ref<HTMLElement | null>(null);
const showConnectionPanel = ref(false);
const showSettingsPanel = ref(false);
const editingConnectionId = ref<number | null>(null);
const connectionForm = ref({
  name: '',
  host: '',
  port: 22,
  username: 'root',
  auth_method: 'password' as 'password' | 'key',
  password: '',
  private_key: '',
});
const connectionFormLoading = ref(false);
const connectionFormMessage = ref('');
const connectionFormSuccess = ref(false);
const passwordForm = ref({
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
});
const passwordFormLoading = ref(false);
const passwordFormMessage = ref('');
const passwordFormSuccess = ref(false);
const dataSecurityPassword = ref('');
const dataActionLoading = ref(false);
const dataActionMessage = ref('');
const dataActionSuccess = ref(false);
const unlockPassword = ref('');
const unlockError = ref('');
const isStatusPanelCollapsed = ref(false);
const isFilesPanelCollapsed = ref(false);
type MobileInlineView = 'terminal' | 'status' | 'files';
const mobileInlineView = ref<MobileInlineView>('terminal');
const COMPACT_LAYOUT_BREAKPOINT = 1200;
const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : COMPACT_LAYOUT_BREAKPOINT + 1);
const isCompactLayout = computed(() => viewportWidth.value <= COMPACT_LAYOUT_BREAKPOINT);
const visualViewportHeight = ref<number | null>(null);
const visualViewportOffsetTop = ref(0);
const viewportBottomInset = ref(0);
const keyboardOpen = ref(false);
const baseViewportHeight = ref<number | null>(null);
const virtualKeyboardHeight = ref(0);
const virtualKeyboardTopOverride = ref<number | null>(null);
const virtualKeyboardPinnedToKeyboard = ref(true);
const isDraggingVirtualKeyboard = ref(false);
const dragStartPointerY = ref(0);
const dragStartKeyboardTop = ref(0);

const sshConnections = computed(() => {
  return [...connections.value]
    .filter(connection => connection.type === 'SSH')
    .sort((left, right) => {
      const lastLeft = left.last_connected_at ?? 0;
      const lastRight = right.last_connected_at ?? 0;
      if (lastRight !== lastLeft) {
        return lastRight - lastLeft;
      }
      return (left.name || left.host).localeCompare(right.name || right.host);
    });
});

const activeConnection = computed(() => {
  const currentSession = activeSession.value;
  if (!currentSession) return null;
  return connections.value.find(connection => connection.id === Number(currentSession.connectionId)) ?? null;
});

const activeSessionStatus = computed(() => {
  return sessionTabsWithStatus.value.find(tab => tab.sessionId === activeSessionId.value)?.status ?? 'disconnected';
});

const activeConnectionIp = computed(() => {
  const session = activeSession.value;
  const resolvedTargetIp = session?.resolvedTargetIp ?? null;
  const statusIp = session?.statusMonitorManager?.serverStatus?.value?.serverIp;
  const configuredHost = activeConnection.value?.host || null;
  if (isIpLiteral(configuredHost)) {
    return configuredHost;
  }
  return resolvedTargetIp || statusIp || configuredHost;
});

const activeConnectionSummaryHost = computed(() => {
  return activeConnectionIp.value || activeConnection.value?.host || null;
});

const fileManagerEntries = computed(() => {
  return sessionTabsWithStatus.value
    .map(tab => {
      const session = sessions.value.get(tab.sessionId);
      if (!session) return null;
      const wsDeps: WebSocketDependencies = {
        sendMessage: session.wsManager.sendMessage,
        onMessage: session.wsManager.onMessage,
        isConnected: session.wsManager.isConnected,
        isSftpReady: session.wsManager.isSftpReady,
      };

      return {
        sessionId: tab.sessionId,
        instanceId: `workspace-file-manager-${tab.sessionId}`,
        dbConnectionId: session.connectionId,
        wsDeps,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
});

const activeFileManagerEntry = computed(() => {
  return fileManagerEntries.value.find(entry => entry.sessionId === activeSessionId.value) ?? null;
});

const hasActiveWorkspaceSession = computed(() => sessionTabsWithStatus.value.length > 0);
const isEncryptionLocked = computed(() => authStore.isAuthenticated && encryptionStore.hasEncryptionContext && !encryptionStore.isUnlocked);
const hasOpenPickerPanel = computed(() => {
  return showServerPicker.value || showConnectionPanel.value || showSettingsPanel.value;
});

const keyboardInset = computed(() => {
  if (!isCompactLayout.value || !keyboardOpen.value || !baseViewportHeight.value || !visualViewportHeight.value) {
    return 0;
  }

  return Math.max(0, baseViewportHeight.value - visualViewportHeight.value);
});

const FLOATING_KEYBOARD_EDGE_GAP = 8;
const FLOATING_KEYBOARD_KEYBOARD_GAP = 2;

const getVirtualKeyboardBounds = () => {
  const viewportTop = visualViewportOffsetTop.value;
  const viewportHeight = visualViewportHeight.value ?? window.innerHeight;
  const minTop = Math.max(FLOATING_KEYBOARD_EDGE_GAP, Math.round(viewportTop + FLOATING_KEYBOARD_EDGE_GAP));
  const maxTop = Math.max(
    minTop,
    Math.round(viewportTop + viewportHeight - virtualKeyboardHeight.value - FLOATING_KEYBOARD_KEYBOARD_GAP),
  );
  return { minTop, maxTop };
};

const virtualKeyboardStyle = computed(() => {
  if (!isCompactLayout.value || !isVirtualKeyboardVisible.value) {
    return undefined;
  }

  const { minTop, maxTop } = getVirtualKeyboardBounds();
  const defaultTop = maxTop;
  const resolvedTop = virtualKeyboardPinnedToKeyboard.value || virtualKeyboardTopOverride.value === null
    ? defaultTop
    : Math.min(maxTop, Math.max(minTop, virtualKeyboardTopOverride.value));

  return {
    top: `${resolvedTop}px`,
  };
});

const setFileManagerRef = (sessionId: string, instance: any | null) => {
  if (instance) {
    fileManagerComponentRefs.set(sessionId, instance);
    if (sessionId === activeSessionId.value) {
      activeFileManagerComponentRef.value = instance;
    }
  } else {
    fileManagerComponentRefs.delete(sessionId);
    if (sessionId === activeSessionId.value) {
      activeFileManagerComponentRef.value = null;
    }
  }
};

const getActiveFileManagerRef = () => {
  return activeFileManagerComponentRef.value;
};

const triggerActiveFileUpload = () => {
  toolbarUploadInputRef.value?.click();
};

const triggerActiveNewFolder = () => {
  getActiveFileManagerRef()?.handleNewFolderContextMenuClick?.();
};

const triggerActiveNewFile = () => {
  getActiveFileManagerRef()?.handleNewFileContextMenuClick?.();
};

const handleToolbarFileUpload = (event: Event) => {
  const input = event.target as HTMLInputElement;
  if (!input.files?.length) {
    return;
  }

  getActiveFileManagerRef()?.uploadFiles?.(Array.from(input.files));
  input.value = '';
};

const getWsUrl = () => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/`;
};

const reconnectSession = (sessionId: string) => {
  const session = sessions.value.get(sessionId);
  if (!session) {
    return;
  }

  sessionStore.activateSession(sessionId);
  session.wsManager.markReconnectInProgress?.();
  session.wsManager.disconnect();
  window.setTimeout(() => {
    session.wsManager.connect(getWsUrl());
  }, 60);
};

const getAutoConnectCandidate = () => {
  const storedId = typeof window !== 'undefined'
    ? Number(window.localStorage.getItem(LAST_CONNECTED_SSH_KEY) ?? '')
    : NaN;

  if (Number.isFinite(storedId)) {
    const storedConnection = sshConnections.value.find(connection => connection.id === storedId);
    if (storedConnection) {
      return storedConnection;
    }
  }

  return sshConnections.value[0] ?? null;
};

const attemptAutoConnect = () => {
  if (hasAttemptedAutoConnect.value || sessionTabsWithStatus.value.length > 0) {
    return;
  }

  hasAttemptedAutoConnect.value = true;
  const { connectionIds: persistedConnectionIds, activeConnectionId, manualCloseAll } = sessionStore.getPersistedOpenConnections();

  if (manualCloseAll && persistedConnectionIds.length === 0) {
    return;
  }

  if (persistedConnectionIds.length > 0) {
    persistedConnectionIds.forEach(connectionId => {
      const connection = sshConnections.value.find(item => String(item.id) === String(connectionId));
      if (connection) {
        sessionStore.openNewSession(connection.id);
      }
    });

    if (activeConnectionId) {
      const targetSession = Array.from(sessions.value.values()).find(session => session.connectionId === String(activeConnectionId));
      if (targetSession) {
        sessionStore.activateSession(targetSession.sessionId);
      }
    }
    return;
  }

  const connection = getAutoConnectCandidate();

  if (!connection) {
    return;
  }

  const result = sessionStore.handleConnectRequest(connection);
  if (result && result.opened === false && result.message) {
    uiNotificationsStore.showError(result.message);
  }
};

const closeServerPicker = () => {
  showServerPicker.value = false;
  activeServerPickerPlacement.value = null;
};

const resetConnectionFormFeedback = () => {
  connectionFormMessage.value = '';
  connectionFormSuccess.value = false;
};

const resetConnectionForm = () => {
  editingConnectionId.value = null;
  connectionForm.value = {
    name: '',
    host: '',
    port: 22,
    username: 'root',
    auth_method: 'password',
    password: '',
    private_key: '',
  };
  resetConnectionFormFeedback();
};

const resetPasswordFormFeedback = () => {
  passwordFormMessage.value = '';
  passwordFormSuccess.value = false;
};

const closeConnectionPanel = () => {
  showConnectionPanel.value = false;
  resetConnectionForm();
};

const closeSettingsPanel = () => {
  showSettingsPanel.value = false;
  resetPasswordFormFeedback();
  dataActionMessage.value = '';
  dataActionSuccess.value = false;
};

const toggleServerPicker = (placement: 'tabbar' | 'footer') => {
  closeConnectionPanel();
  closeSettingsPanel();
  if (showServerPicker.value && activeServerPickerPlacement.value === placement) {
    closeServerPicker();
    return;
  }

  activeServerPickerPlacement.value = placement;
  showServerPicker.value = true;
};

const toggleConnectionPanel = async () => {
  if (isEncryptionLocked.value) {
    connectionFormSuccess.value = false;
    connectionFormMessage.value = '请先输入连接加密密码并解锁。';
    return;
  }
  closeServerPicker();
  closeSettingsPanel();
  showConnectionPanel.value = !showConnectionPanel.value;
  resetConnectionFormFeedback();
};

const toggleSettingsPanel = () => {
  closeServerPicker();
  closeConnectionPanel();
  showSettingsPanel.value = !showSettingsPanel.value;
  resetPasswordFormFeedback();
};

const handleDocumentClick = (event: MouseEvent) => {
  if (!showServerPicker.value) {
    if (showConnectionPanel.value && connectionPanelRef.value && !connectionPanelRef.value.contains(event.target as Node)) {
      closeConnectionPanel();
    }
    if (showSettingsPanel.value && settingsPanelRef.value && !settingsPanelRef.value.contains(event.target as Node)) {
      closeSettingsPanel();
    }
    return;
  }

  const activePickerRef = activeServerPickerPlacement.value === 'tabbar'
    ? serverPickerTabbarRef.value
    : serverPickerFooterRef.value;

  if (!activePickerRef) {
    closeServerPicker();
    return;
  }

  if (!activePickerRef.contains(event.target as Node)) {
    closeServerPicker();
  }

  if (showConnectionPanel.value && connectionPanelRef.value && !connectionPanelRef.value.contains(event.target as Node)) {
    closeConnectionPanel();
  }
  if (showSettingsPanel.value && settingsPanelRef.value && !settingsPanelRef.value.contains(event.target as Node)) {
    closeSettingsPanel();
  }
};

const unlockWorkspaceEncryption = async () => {
  unlockError.value = '';
  try {
    await encryptionStore.unlock(unlockPassword.value);
    unlockPassword.value = '';
    await connectionsStore.fetchConnections();
    attemptAutoConnect();
  } catch (error: any) {
    unlockError.value = error?.message || '解锁失败，请检查加密密码。';
  }
};

const connectToServer = (connection: ConnectionInfo) => {
  closeServerPicker();
  const result = sessionStore.handleConnectRequest(connection);
  if (result && result.opened === false && result.message) {
    uiNotificationsStore.showError(result.message);
  }
};

const copyActiveConnectionIp = async () => {
  if (!activeConnectionIp.value) {
    return;
  }

  try {
    await navigator.clipboard.writeText(activeConnectionIp.value);
    uiNotificationsStore.showSuccess('IP 已复制');
  } catch (error) {
    console.error('[WorkspaceView] 复制 IP 失败:', error);
    uiNotificationsStore.showError('复制 IP 失败');
  }
};

const toggleLanguage = async () => {
  const nextLocale = locale.value === 'zh-CN' ? 'en-US' : 'zh-CN';
  locale.value = nextLocale;
  await settingsStore.updateMultipleSettings({ language: nextLocale });
};

const submitConnectionForm = async () => {
  resetConnectionFormFeedback();
  if (!encryptionStore.isUnlocked) {
    connectionFormMessage.value = '请先输入连接加密密码并解锁。';
    return;
  }

  if (!connectionForm.value.host.trim() || !connectionForm.value.username.trim()) {
    connectionFormMessage.value = '请填写 IP/域名 和 用户。';
    return;
  }

  if (connectionForm.value.port < 1 || connectionForm.value.port > 65535) {
    connectionFormMessage.value = '端口必须在 1 到 65535 之间。';
    return;
  }

  if (!editingConnectionId.value && connectionForm.value.auth_method === 'password' && !connectionForm.value.password) {
    connectionFormMessage.value = '请输入密码。';
    return;
  }

  if (!editingConnectionId.value && connectionForm.value.auth_method === 'key' && !connectionForm.value.private_key.trim()) {
    connectionFormMessage.value = '请上传或粘贴 SSH 密钥。';
    return;
  }

  connectionFormLoading.value = true;
  try {
    const normalizedHost = normalizeConnectionHost(connectionForm.value.host);
    const payload = {
      name: connectionForm.value.name.trim() || `${connectionForm.value.username.trim()}@${normalizedHost}`,
      type: 'SSH' as const,
      host: normalizedHost,
      port: connectionForm.value.port,
      username: connectionForm.value.username.trim(),
      auth_method: connectionForm.value.auth_method,
      password: connectionForm.value.auth_method === 'password' && connectionForm.value.password ? connectionForm.value.password : undefined,
      private_key: connectionForm.value.auth_method === 'key' && connectionForm.value.private_key.trim() ? connectionForm.value.private_key : undefined,
    };

    const success = editingConnectionId.value
      ? await connectionsStore.updateConnection(editingConnectionId.value, payload)
      : await connectionsStore.addConnection(payload);

    if (!success) {
      throw new Error(connectionsStore.error || '保存连接失败。');
    }

    const wasEditing = editingConnectionId.value !== null;
    connectionFormSuccess.value = true;
    connectionFormMessage.value = wasEditing ? '连接已更新。' : '连接已保存。';
    window.setTimeout(() => {
      closeConnectionPanel();
    }, 420);
  } catch (error: any) {
    connectionFormSuccess.value = false;
    connectionFormMessage.value = error.message || '保存连接失败。';
  } finally {
    connectionFormLoading.value = false;
  }
};

const startEditConnection = (connection: ConnectionInfo) => {
  if (isEncryptionLocked.value) {
    connectionFormSuccess.value = false;
    connectionFormMessage.value = '请先输入连接加密密码并解锁。';
    return;
  }
  closeServerPicker();
  editingConnectionId.value = connection.id;
  connectionForm.value = {
    name: connection.name || '',
    host: normalizeConnectionHost(connection.host),
    port: connection.port,
    username: connection.username || 'root',
    auth_method: connection.auth_method || 'password',
    password: '',
    private_key: '',
  };
  resetConnectionFormFeedback();
  showConnectionPanel.value = true;
};

const deleteManagedConnection = async (connection: ConnectionInfo) => {
  const success = await connectionsStore.deleteConnection(connection.id);
  if (!success) {
    connectionFormSuccess.value = false;
    connectionFormMessage.value = connectionsStore.error || '删除连接失败。';
    return;
  }

  if (editingConnectionId.value === connection.id) {
    resetConnectionForm();
  }
  connectionFormSuccess.value = true;
  connectionFormMessage.value = '连接已删除。';
};

const triggerKeyUpload = () => {
  keyUploadInputRef.value?.click();
};

const handleKeyUpload = async (event: Event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) {
    return;
  }

  try {
    connectionForm.value.private_key = await file.text();
    connectionFormMessage.value = `已载入密钥：${file.name}`;
    connectionFormSuccess.value = true;
  } catch (error: any) {
    connectionFormMessage.value = error.message || '读取密钥文件失败。';
    connectionFormSuccess.value = false;
  } finally {
    input.value = '';
  }
};

const submitPasswordForm = async () => {
  resetPasswordFormFeedback();

  if (!passwordForm.value.currentPassword || !passwordForm.value.newPassword) {
    passwordFormMessage.value = '请完整填写当前密码和新密码。';
    return;
  }

  if (passwordForm.value.newPassword !== passwordForm.value.confirmPassword) {
    passwordFormMessage.value = '两次输入的新密码不一致。';
    return;
  }

  passwordFormLoading.value = true;
  try {
    await authStore.changePassword(passwordForm.value.currentPassword, passwordForm.value.newPassword);
    passwordFormSuccess.value = true;
    passwordFormMessage.value = '密码已更新。';
    passwordForm.value = {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    };
    window.setTimeout(() => {
      closeSettingsPanel();
    }, 420);
  } catch (error: any) {
    passwordFormSuccess.value = false;
    passwordFormMessage.value = error.message || '修改密码失败。';
  } finally {
    passwordFormLoading.value = false;
  }
};

const resetDataActionFeedback = () => {
  dataActionMessage.value = '';
  dataActionSuccess.value = false;
};

const ensureDataSecurityPassword = () => {
  if (!dataSecurityPassword.value.trim()) {
    dataActionSuccess.value = false;
    dataActionMessage.value = '请先输入当前密码进行验证。';
    return null;
  }
  return dataSecurityPassword.value;
};

const triggerBackupImport = () => {
  resetDataActionFeedback();
  const password = ensureDataSecurityPassword();
  if (!password) {
    return;
  }
  backupImportInputRef.value?.click();
};

const exportBackupData = async () => {
  resetDataActionFeedback();
  const password = ensureDataSecurityPassword();
  if (!password) {
    return;
  }

  dataActionLoading.value = true;
  try {
    const response = await apiClient.post('/auth/data/export', {
      currentPassword: password,
    }, {
      responseType: 'blob',
    });

    const blob = new Blob([response.data], { type: 'application/json' });
    const objectUrl = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;

    const contentDisposition = response.headers?.['content-disposition'] as string | undefined;
    const fileNameMatch = contentDisposition?.match(/filename="?([^";]+)"?/i);
    const fileName = fileNameMatch?.[1] || `swebssh-backup-${Date.now()}.json`;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.URL.revokeObjectURL(objectUrl);

    dataActionSuccess.value = true;
    dataActionMessage.value = '备份导出成功。';
    uiNotificationsStore.showSuccess('备份文件已导出。');
  } catch (error: any) {
    dataActionSuccess.value = false;
    dataActionMessage.value = error.response?.data?.message || '备份导出失败。';
    uiNotificationsStore.showError(dataActionMessage.value);
  } finally {
    dataActionLoading.value = false;
  }
};

const handleBackupImportFile = async (event: Event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) {
    return;
  }

  resetDataActionFeedback();
  const password = ensureDataSecurityPassword();
  if (!password) {
    input.value = '';
    return;
  }

  dataActionLoading.value = true;
  try {
    const fileContent = await file.text();
    const parsedBackup = JSON.parse(fileContent);
    const response = await apiClient.post('/auth/data/import', {
      currentPassword: password,
      backup: parsedBackup,
    });

    dataActionSuccess.value = true;
    dataActionMessage.value = response.data?.message || '备份导入成功。';
    uiNotificationsStore.showSuccess('备份导入成功，即将重新登录。');
    await authStore.logout();
  } catch (error: any) {
    dataActionSuccess.value = false;
    dataActionMessage.value = error.response?.data?.message || error.message || '备份导入失败。';
    uiNotificationsStore.showError(dataActionMessage.value);
  } finally {
    dataActionLoading.value = false;
    input.value = '';
  }
};

const resetAccountAndData = async () => {
  resetDataActionFeedback();
  const password = ensureDataSecurityPassword();
  if (!password) {
    return;
  }

  const confirmed = window.confirm('此操作会清空账号与业务数据，并退出登录。是否继续？');
  if (!confirmed) {
    return;
  }

  dataActionLoading.value = true;
  try {
    const response = await apiClient.post('/auth/data/reset', {
      currentPassword: password,
    });
    const needsSetup = response.data?.needsSetup !== false;

    dataActionSuccess.value = true;
    dataActionMessage.value = response.data?.message || '账号和数据已重置。';
    uiNotificationsStore.showSuccess('账号和数据已重置，即将重新登录。');
    authStore.isAuthenticated = false;
    authStore.user = null;
    authStore.needsSetup = needsSetup;
    encryptionStore.clearSession();
    await router.push({ name: needsSetup ? 'Setup' : 'Login' });
  } catch (error: any) {
    dataActionSuccess.value = false;
    dataActionMessage.value = error.response?.data?.message || '重置账号和数据失败。';
    uiNotificationsStore.showError(dataActionMessage.value);
  } finally {
    dataActionLoading.value = false;
  }
};

const handleGlobalKeyDown = (event: KeyboardEvent) => {
  if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();

    const tabs = sessionTabsWithStatus.value;
    const currentId = activeSessionId.value;

    if (!tabs.length || !currentId) {
      return;
    }

    const currentIndex = tabs.findIndex(tab => tab.sessionId === currentId);
    if (currentIndex === -1) {
      return;
    }

    const nextIndex = event.key === 'ArrowDown'
      ? (currentIndex + 1) % tabs.length
      : (currentIndex - 1 + tabs.length) % tabs.length;

    const nextSessionId = tabs[nextIndex]?.sessionId;
    if (nextSessionId) {
      sessionStore.activateSession(nextSessionId);
    }
  }
};

const handleSendCommand = (command: string, targetSessionId?: string) => {
  const sessionToCommand = targetSessionId
    ? sessions.value.get(targetSessionId) ?? null
    : activeSession.value;

  if (!sessionToCommand) {
    return;
  }

  const terminalManager = sessionToCommand.terminalManager as SshTerminalInstance | undefined;
  if (!terminalManager) {
    return;
  }

  if (terminalManager.isSshConnected && !terminalManager.isSshConnected.value && command.trim() === '') {
    const connectionInfo = connections.value.find(connection => connection.id === Number(sessionToCommand.connectionId));
    if (connectionInfo) {
      const result = sessionStore.handleConnectRequest(connectionInfo);
      if (result && result.opened === false && result.message) {
        uiNotificationsStore.showError(result.message);
      }
    }
    return;
  }

  if (typeof terminalManager.sendData === 'function') {
    const commandToSend = command.trim();
    const dataToSend = command === '\x03' ? command : `${command}\r`;
    terminalManager.sendData(dataToSend);

  }
};

const handleSendCommandEvent = (payload: { command: string; sessionId?: string }) => {
  handleSendCommand(payload.command, payload.sessionId);
};

const handleTerminalInput = (payload: { sessionId: string; data: string }) => {
  const session = sessions.value.get(payload.sessionId);
  const manager = session?.terminalManager as SshTerminalInstance | undefined;
  if (!session || !manager) {
    return;
  }

  if (payload.data === '\r' && manager.isSshConnected && !manager.isSshConnected.value) {
    const connectionInfo = connections.value.find(connection => connection.id === Number(session.connectionId));
    if (connectionInfo) {
      const result = sessionStore.handleConnectRequest(connectionInfo);
      if (result && result.opened === false && result.message) {
        uiNotificationsStore.showError(result.message);
      }
    }
    return;
  }

  manager.handleTerminalData(payload.data);
};

const handleTerminalResize = (payload: { sessionId: string; dims: { cols: number; rows: number } }) => {
  sessions.value.get(payload.sessionId)?.terminalManager.handleTerminalResize(payload.dims);
};

const handleTerminalReady = (payload: { sessionId: string; terminal: XtermTerminal; searchAddon: any | null }) => {
  sessions.value.get(payload.sessionId)?.terminalManager.handleTerminalReady(payload);
};

const handleClearTerminal = () => {
  const terminalManager = activeSession.value?.terminalManager as SshTerminalInstance | undefined;
  if (terminalManager?.terminalInstance?.value && typeof terminalManager.terminalInstance.value.clear === 'function') {
    terminalManager.terminalInstance.value.clear();
  }
};

const handleScrollToBottomRequest = (payload: { sessionId: string }) => {
  const terminalManager = sessions.value.get(payload.sessionId)?.terminalManager as SshTerminalInstance | undefined;
  terminalManager?.terminalInstance?.value?.scrollToBottom();
};

const handleVirtualKeyPress = (keySequence: string) => {
  const terminalManager = activeSession.value?.terminalManager as SshTerminalInstance | undefined;
  if (terminalManager && typeof terminalManager.sendData === 'function') {
    terminalManager.sendData(keySequence);
  }
};

const collapseVirtualKeyboard = () => {
  isVirtualKeyboardVisible.value = false;
  virtualKeyboardTopOverride.value = null;
  virtualKeyboardPinnedToKeyboard.value = true;

  const activeElement = document.activeElement as HTMLElement | null;
  if (activeElement && (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA' || activeElement.isContentEditable)) {
    activeElement.blur();
  }
};

const refreshActiveServerStatus = () => {
  const statusMonitorManager = activeSession.value?.statusMonitorManager;
  statusMonitorManager?.requestImmediateRefresh?.();
};

const toggleVirtualKeyboard = () => {
  if (isCompactLayout.value && keyboardOpen.value) {
    return;
  }
  isVirtualKeyboardVisible.value = !isVirtualKeyboardVisible.value;
};

const activateMobileInlineView = (view: MobileInlineView) => {
  if (!isCompactLayout.value) {
    return;
  }

  mobileInlineView.value = view;
  closeServerPicker();
  closeConnectionPanel();
  closeSettingsPanel();
};

const handleWorkspaceNavClick = () => {
  if (isCompactLayout.value) {
    activateMobileInlineView('terminal');
    return;
  }

  router.push({ name: 'Workspace' });
};

const collapseMobilePanelsIfNeeded = () => {
  if (!isCompactLayout.value) {
    isStatusPanelCollapsed.value = false;
    isFilesPanelCollapsed.value = false;
    return;
  }

  if (!hasActiveWorkspaceSession.value) {
    isStatusPanelCollapsed.value = false;
    isFilesPanelCollapsed.value = false;
    return;
  }

  isStatusPanelCollapsed.value = mobileInlineView.value !== 'status';
  isFilesPanelCollapsed.value = mobileInlineView.value !== 'files';
};

const toggleStatusPanelCollapsed = () => {
  if (!isCompactLayout.value) return;
  isStatusPanelCollapsed.value = !isStatusPanelCollapsed.value;
};

const toggleFilesPanelCollapsed = () => {
  if (!isCompactLayout.value) return;
  isFilesPanelCollapsed.value = !isFilesPanelCollapsed.value;
};

const syncViewportWidth = () => {
  viewportWidth.value = window.innerWidth;
};

const syncVisualViewport = () => {
  if (!isCompactLayout.value) {
    visualViewportHeight.value = null;
    visualViewportOffsetTop.value = 0;
    viewportBottomInset.value = 0;
    keyboardOpen.value = false;
    return;
  }

  const height = window.visualViewport
    ? Math.round(window.visualViewport.height)
    : window.innerHeight;

  if (!baseViewportHeight.value || height > baseViewportHeight.value) {
    baseViewportHeight.value = height;
  }

  if (window.visualViewport) {
    visualViewportHeight.value = height;
    visualViewportOffsetTop.value = Math.round(window.visualViewport.offsetTop);
    const inset = window.innerHeight - (height + visualViewportOffsetTop.value);
    viewportBottomInset.value = Math.max(0, Math.round(inset));
  } else {
    visualViewportHeight.value = height;
    visualViewportOffsetTop.value = 0;
    viewportBottomInset.value = 0;
  }

  keyboardOpen.value = !!baseViewportHeight.value && height < baseViewportHeight.value - 120;
};

const syncVirtualKeyboardMetrics = () => {
  if (!isCompactLayout.value || !isVirtualKeyboardVisible.value) {
    virtualKeyboardHeight.value = 0;
    return;
  }

  nextTick(() => {
    requestAnimationFrame(() => {
      const element = virtualKeyboardWrapperRef.value;
      virtualKeyboardHeight.value = element ? Math.round(element.offsetHeight) : 0;
      if (keyboardOpen.value && virtualKeyboardTopOverride.value !== null) {
        const { minTop, maxTop } = getVirtualKeyboardBounds();
        virtualKeyboardTopOverride.value = Math.min(maxTop, Math.max(minTop, virtualKeyboardTopOverride.value));
      }
    });
  });
};

const handleVirtualKeyboardDragMove = (event: PointerEvent) => {
  if (!isDraggingVirtualKeyboard.value) {
    return;
  }

  const { minTop, maxTop } = getVirtualKeyboardBounds();
  const nextTop = dragStartKeyboardTop.value + (event.clientY - dragStartPointerY.value);
  virtualKeyboardTopOverride.value = Math.min(maxTop, Math.max(minTop, Math.round(nextTop)));
};

const stopVirtualKeyboardDrag = () => {
  isDraggingVirtualKeyboard.value = false;
  if (virtualKeyboardTopOverride.value !== null) {
    const { maxTop } = getVirtualKeyboardBounds();
    if (Math.abs(virtualKeyboardTopOverride.value - maxTop) <= 10) {
      virtualKeyboardPinnedToKeyboard.value = true;
      virtualKeyboardTopOverride.value = null;
    }
  }
  window.removeEventListener('pointermove', handleVirtualKeyboardDragMove);
  window.removeEventListener('pointerup', stopVirtualKeyboardDrag);
  window.removeEventListener('pointercancel', stopVirtualKeyboardDrag);
};

const startVirtualKeyboardDrag = (event: PointerEvent) => {
  if (!isCompactLayout.value || !isVirtualKeyboardVisible.value) {
    return;
  }

  event.preventDefault();
  isDraggingVirtualKeyboard.value = true;
  virtualKeyboardPinnedToKeyboard.value = false;
  dragStartPointerY.value = event.clientY;
  const { maxTop } = getVirtualKeyboardBounds();
  dragStartKeyboardTop.value = virtualKeyboardTopOverride.value ?? maxTop;

  window.addEventListener('pointermove', handleVirtualKeyboardDragMove);
  window.addEventListener('pointerup', stopVirtualKeyboardDrag);
  window.addEventListener('pointercancel', stopVirtualKeyboardDrag);
};

const syncKeyboardShift = () => {
  return;
};

const syncMobileViewportLayout = () => {
  syncViewportWidth();
  syncVisualViewport();
  nextTick(() => {
    requestAnimationFrame(() => {
      syncKeyboardShift();
      syncVirtualKeyboardMetrics();
    });
  });
};

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeyDown);
  document.addEventListener('click', handleDocumentClick);
  window.addEventListener('resize', syncMobileViewportLayout);
  window.visualViewport?.addEventListener('resize', syncMobileViewportLayout);
  window.visualViewport?.addEventListener('scroll', syncMobileViewportLayout);

  subscribeToWorkspaceEvents('terminal:sendCommand', handleSendCommandEvent);
  subscribeToWorkspaceEvents('terminal:input', handleTerminalInput);
  subscribeToWorkspaceEvents('terminal:resize', handleTerminalResize);
  subscribeToWorkspaceEvents('terminal:ready', handleTerminalReady);
  subscribeToWorkspaceEvents('terminal:clear', handleClearTerminal);
  subscribeToWorkspaceEvents('terminal:scrollToBottomRequest', handleScrollToBottomRequest);

  if (!connections.value.length && !isLoadingConnections.value) {
    await connectionsStore.fetchConnections();
  } else if (!connections.value.length) {
    try {
      await connectionsStore.fetchConnections();
    } catch (error) {
      console.error('[WorkspaceView] 获取连接列表失败:', error);
    }
  }

  await nextTick();
  syncMobileViewportLayout();
  collapseMobilePanelsIfNeeded();
  if (!isEncryptionLocked.value) {
    attemptAutoConnect();
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeyDown);
  document.removeEventListener('click', handleDocumentClick);
  window.removeEventListener('resize', syncMobileViewportLayout);
  window.visualViewport?.removeEventListener('resize', syncMobileViewportLayout);
  window.visualViewport?.removeEventListener('scroll', syncMobileViewportLayout);

  unsubscribeFromWorkspaceEvents('terminal:sendCommand', handleSendCommandEvent);
  unsubscribeFromWorkspaceEvents('terminal:input', handleTerminalInput);
  unsubscribeFromWorkspaceEvents('terminal:resize', handleTerminalResize);
  unsubscribeFromWorkspaceEvents('terminal:ready', handleTerminalReady);
  unsubscribeFromWorkspaceEvents('terminal:clear', handleClearTerminal);
  unsubscribeFromWorkspaceEvents('terminal:scrollToBottomRequest', handleScrollToBottomRequest);

  stopVirtualKeyboardDrag();
  sessionStore.cleanupAllSessions();
});

watch(activeSessionId, (newId) => {
  activeFileManagerComponentRef.value = newId ? fileManagerComponentRefs.get(newId) ?? null : null;
}, { immediate: true });

watch([isCompactLayout, hasActiveWorkspaceSession], () => {
  collapseMobilePanelsIfNeeded();
}, { immediate: true });

watch(isEncryptionLocked, async (locked) => {
  if (!locked) {
    await connectionsStore.fetchConnections();
    attemptAutoConnect();
  }
});

watch(mobileInlineView, () => {
  collapseMobilePanelsIfNeeded();
  syncMobileViewportLayout();
});

watch([keyboardOpen, activeSessionId, isStatusPanelCollapsed, isFilesPanelCollapsed], () => {
  syncMobileViewportLayout();
});

watch(isVirtualKeyboardVisible, () => {
  syncMobileViewportLayout();
  if (!isVirtualKeyboardVisible.value) {
    virtualKeyboardTopOverride.value = null;
    virtualKeyboardPinnedToKeyboard.value = true;
  }
});

watch(keyboardOpen, (open) => {
  if (!isCompactLayout.value) {
    return;
  }

  syncMobileViewportLayout();
});
</script>

<template>
  <div
    class="workspace-shell"
    :class="{
      'is-compact': isCompactLayout,
      'is-keyboard-open': keyboardOpen,
      'mobile-view-terminal': isCompactLayout && mobileInlineView === 'terminal',
      'mobile-view-status': isCompactLayout && mobileInlineView === 'status',
      'mobile-view-files': isCompactLayout && mobileInlineView === 'files',
    }"
  >
    <section class="workspace-body">
      <div v-if="isEncryptionLocked" class="workspace-lock-screen">
        <div class="workspace-lock-card">
          <h2>连接已锁定</h2>
          <p>请输入连接加密密码以解锁连接信息并继续使用。</p>
          <input v-model="unlockPassword" type="password" placeholder="请输入加密密码" class="workspace-lock-input" />
          <p v-if="unlockError" class="workspace-lock-error">{{ unlockError }}</p>
          <button class="workspace-inline-form__submit" type="button" @click="unlockWorkspaceEncryption">解锁</button>
        </div>
      </div>

      <div v-else class="workspace-main">
        <aside class="workspace-sidepanel">
          <section
            class="workspace-card workspace-server-card"
            :class="{ 'is-collapsed': isCompactLayout && hasActiveWorkspaceSession && isStatusPanelCollapsed }"
          >
            <div class="workspace-card__header">
              <div class="workspace-server-header">
                <div class="workspace-server-summary">
                  <button
                    v-if="isCompactLayout && hasActiveWorkspaceSession"
                    class="workspace-card__collapse-toggle"
                    type="button"
                    @click="toggleStatusPanelCollapsed"
                  >
                    <p class="workspace-card__eyebrow">服务器状态</p>
                    <i class="fas" :class="isStatusPanelCollapsed ? 'fa-chevron-down' : 'fa-chevron-up'"></i>
                  </button>
                  <p v-else class="workspace-card__eyebrow">服务器状态</p>
                  <div v-if="activeConnection" class="workspace-server-summary__meta-group">
                    <span
                      class="workspace-server-summary__meta workspace-server-summary__meta--host"
                      :title="`${activeConnection.username}@${activeConnectionSummaryHost}`"
                    >
                      {{ activeConnection.username }}@{{ activeConnectionSummaryHost }}
                    </span>
                    <span class="workspace-server-summary__meta workspace-server-summary__meta--port">端口 {{ activeConnection.port }}</span>
                  </div>
                  <span v-else class="workspace-server-summary__meta workspace-server-summary__meta--empty">未连接</span>
                </div>
              </div>
              <button
                class="workspace-status-refresh"
                type="button"
                title="刷新状态"
                :disabled="!activeSessionId"
                @click="refreshActiveServerStatus"
              >
                <i class="fas fa-rotate-right"></i>
              </button>
            </div>

            <div
              v-show="!(isCompactLayout && hasActiveWorkspaceSession && isStatusPanelCollapsed)"
              class="workspace-card__body workspace-status-body"
            >
              <StatusMonitor :active-session-id="activeSessionId" />
            </div>
          </section>

          <section
            class="workspace-card workspace-files-card"
            :class="{ 'is-collapsed': isCompactLayout && hasActiveWorkspaceSession && isFilesPanelCollapsed }"
          >
            <div class="workspace-card__header workspace-card__header--files">
              <div class="workspace-server-header">
                <div class="workspace-server-summary">
                  <button
                    v-if="isCompactLayout && hasActiveWorkspaceSession"
                    class="workspace-card__collapse-toggle"
                    type="button"
                    @click="toggleFilesPanelCollapsed"
                  >
                    <p class="workspace-card__eyebrow">SFTP 文件</p>
                    <i class="fas" :class="isFilesPanelCollapsed ? 'fa-chevron-down' : 'fa-chevron-up'"></i>
                  </button>
                  <p v-else class="workspace-card__eyebrow">SFTP 文件</p>
                </div>
              </div>
              <div class="workspace-card__toolbar">
                <input
                  ref="toolbarUploadInputRef"
                  type="file"
                  class="hidden"
                  multiple
                  @change="handleToolbarFileUpload"
                />
                <button class="workspace-card__tool-button" type="button" title="上传" @click="triggerActiveFileUpload">
                  <i class="fas fa-upload"></i>
                </button>
                <button class="workspace-card__tool-button" type="button" title="新建文件夹" @click="triggerActiveNewFolder">
                  <i class="fas fa-folder-plus"></i>
                </button>
                <button class="workspace-card__tool-button" type="button" title="新建文件" @click="triggerActiveNewFile">
                  <i class="far fa-file-alt"></i>
                </button>
              </div>
            </div>

            <div
              v-show="!(isCompactLayout && hasActiveWorkspaceSession && isFilesPanelCollapsed)"
              class="workspace-card__body workspace-files-body"
            >
              <template v-if="activeFileManagerEntry">
                <div
                  v-for="entry in fileManagerEntries"
                  :key="entry.sessionId"
                  v-show="entry.sessionId === activeSessionId"
                  class="workspace-files-instance"
                >
                  <FileManager
                    :session-id="entry.sessionId"
                    :instance-id="entry.instanceId"
                    :db-connection-id="entry.dbConnectionId"
                    :ws-deps="entry.wsDeps"
                    :is-mobile="isCompactLayout"
                    :ref="(instance) => setFileManagerRef(entry.sessionId, instance)"
                    class="workspace-file-manager"
                  />
                </div>
              </template>

              <div v-else class="workspace-placeholder workspace-placeholder--compact">
                <i class="fas fa-folder-open"></i>
                <p>连接服务器后即可浏览文件</p>
              </div>
            </div>
          </section>
        </aside>

        <main class="workspace-terminal-panel">
          <section class="workspace-card workspace-terminal-card">
            <div class="workspace-card__header workspace-card__header--terminal">
              <div class="workspace-terminal-header">
                <p class="workspace-card__eyebrow">SSH 终端</p>
                <div v-if="sessionTabsWithStatus.length" class="workspace-terminal-tabbar-row">
                  <div class="workspace-terminal-tabbar">
                    <button
                      v-for="tab in sessionTabsWithStatus"
                      :key="tab.sessionId"
                      class="workspace-tab"
                      :class="{ 'is-active': tab.sessionId === activeSessionId }"
                      type="button"
                      @click="sessionStore.activateSession(tab.sessionId)"
                    >
                      <span class="workspace-tab__status" :class="`is-${tab.status}`"></span>
                      <span class="workspace-tab__title">{{ tab.connectionName }}</span>
                      <button
                        class="workspace-tab__reconnect"
                        type="button"
                        title="重新连接"
                        @click.stop="reconnectSession(tab.sessionId)"
                      >
                        <i class="fas fa-rotate-right"></i>
                      </button>
                      <span
                        class="workspace-tab__close"
                        role="button"
                        tabindex="0"
                        @click.stop="sessionStore.closeSession(tab.sessionId)"
                        @keydown.enter.stop.prevent="sessionStore.closeSession(tab.sessionId)"
                      >
                        <i class="fas fa-times"></i>
                      </span>
                    </button>
                  </div>

                  <div ref="serverPickerTabbarRef" class="workspace-picker workspace-picker--tabbar">
                    <button class="workspace-tab workspace-tab--adder" type="button" @click.stop="toggleServerPicker('tabbar')">
                      <i class="fas fa-plus"></i>
                    </button>

                    <transition name="workspace-fade">
                      <div v-if="showServerPicker && activeServerPickerPlacement === 'tabbar'" class="workspace-picker__panel is-tabbar">
                        <div class="workspace-picker__header">
                          <span>已保存服务器</span>
                          <button class="workspace-picker__close" type="button" title="关闭" @click="closeServerPicker">
                            <i class="fas fa-xmark"></i>
                          </button>
                        </div>

                        <div v-if="sshConnections.length" class="workspace-picker__list">
                          <div
                            v-for="connection in sshConnections"
                            :key="`tabbar-${connection.id}`"
                            class="workspace-picker__item"
                          >
                            <button
                              class="workspace-picker__item-main"
                              type="button"
                              @click="connectToServer(connection)"
                            >
                              <span class="workspace-picker__name">{{ connection.name || connection.host }}</span>
                              <span class="workspace-picker__meta">{{ connection.username }}@{{ connection.host }}:{{ connection.port }}</span>
                            </button>
                            <div class="workspace-picker__item-actions">
                              <button type="button" title="编辑" @click.stop="startEditConnection(connection)">
                                <i class="fas fa-pen"></i>
                              </button>
                              <button type="button" title="删除" @click.stop="deleteManagedConnection(connection)">
                                <i class="fas fa-trash"></i>
                              </button>
                            </div>
                          </div>
                        </div>

                        <div v-else class="workspace-picker__empty">
                          暂无可连接的 SSH 服务器
                        </div>
                      </div>
                    </transition>
                  </div>
                </div>
                <div v-else class="workspace-terminal-tabbar__empty">
                  无活动会话
                </div>
              </div>
              <button
                class="workspace-terminal-badge workspace-terminal-badge--copyable"
                type="button"
                :title="activeConnectionIp ? `点击复制 ${activeConnectionIp}` : '等待连接'"
                @click="copyActiveConnectionIp"
              >
                <span class="workspace-terminal-badge__text">{{ activeConnectionIp || '等待连接' }}</span>
              </button>
            </div>

            <div ref="terminalStageRef" class="workspace-terminal-stage">
              <template v-if="sessionTabsWithStatus.length">
                <div
                  v-for="tab in sessionTabsWithStatus"
                  :key="tab.sessionId"
                  v-show="tab.sessionId === activeSessionId"
                  class="workspace-terminal-instance"
                >
                  <Terminal
                    :session-id="tab.sessionId"
                    :is-active="tab.sessionId === activeSessionId"
                    :is-compact="isCompactLayout"
                    class="workspace-terminal"
                  />
                </div>
              </template>

              <div v-else class="workspace-placeholder">
                <i class="fas fa-plug"></i>
                <h3>无活动会话</h3>
                <p>点击左下角 + 添加服务器</p>
              </div>
            </div>
          </section>
        </main>
      </div>

      <div
        class="workspace-footer-grid"
        :class="{ 'has-open-picker-panel': hasOpenPickerPanel }"
      >
        <div class="workspace-inline-nav" :class="{ 'has-open-picker-panel': hasOpenPickerPanel }">
          <div v-if="isCompactLayout" class="workspace-mobile-switch-group">
            <button
              class="workspace-nav-button workspace-nav-button--mobile-switch"
              :class="{ 'is-active': mobileInlineView === 'terminal' }"
              type="button"
              @click="handleWorkspaceNavClick"
            >
              <i class="fas fa-terminal"></i>
              <span class="workspace-nav-button__label">工作台</span>
            </button>

            <button
              class="workspace-nav-button workspace-nav-button--mobile-switch"
              :class="{ 'is-active': mobileInlineView === 'files' }"
              type="button"
              @click="activateMobileInlineView('files')"
            >
              <i class="fas fa-folder-tree"></i>
              <span class="workspace-nav-button__label">SFTP</span>
            </button>

            <button
              class="workspace-nav-button workspace-nav-button--mobile-switch"
              :class="{ 'is-active': mobileInlineView === 'status' }"
              type="button"
              @click="activateMobileInlineView('status')"
            >
              <i class="fas fa-chart-line"></i>
              <span class="workspace-nav-button__label">服务器</span>
            </button>
          </div>

          <div ref="connectionPanelRef" class="workspace-picker">
            <button
              class="workspace-nav-button"
              type="button"
              :disabled="isEncryptionLocked"
              :title="isEncryptionLocked ? '请先解锁连接加密密码' : '新增连接'"
              @click.stop="toggleConnectionPanel"
            >
              <i class="fas fa-circle-plus"></i>
              <span class="workspace-nav-button__label">新增连接</span>
            </button>

            <transition name="workspace-fade">
              <div
                v-if="showConnectionPanel"
                class="workspace-picker__panel workspace-picker__panel--form is-inline"
              >
                <div class="workspace-inline-form">
                  <div class="workspace-inline-form__header">
                    <div>
                      <p class="workspace-inline-form__eyebrow">Connection</p>
                      <h3>{{ editingConnectionId ? '编辑连接' : '新增连接' }}</h3>
                    </div>
                    <button class="workspace-inline-form__close" type="button" @click="closeConnectionPanel">
                      <i class="fas fa-xmark"></i>
                    </button>
                  </div>

                  <div class="workspace-inline-form__grid">
                    <label class="workspace-inline-form__field">
                      <span>名称</span>
                      <input v-model="connectionForm.name" type="text" placeholder="例如：Tokyo" />
                    </label>
                    <label class="workspace-inline-form__field">
                      <span>IP 或域名</span>
                      <input v-model="connectionForm.host" type="text" placeholder="server.example.com" />
                    </label>
                    <label class="workspace-inline-form__field">
                      <span>端口</span>
                      <input v-model.number="connectionForm.port" type="number" min="1" max="65535" />
                    </label>
                    <label class="workspace-inline-form__field">
                      <span>用户</span>
                      <input v-model="connectionForm.username" type="text" placeholder="root" />
                    </label>
                  </div>

                  <div class="workspace-inline-form__auth-switch">
                    <button
                      type="button"
                      :class="{ 'is-active': connectionForm.auth_method === 'password' }"
                      @click="connectionForm.auth_method = 'password'"
                    >
                      密码
                    </button>
                    <button
                      type="button"
                      :class="{ 'is-active': connectionForm.auth_method === 'key' }"
                      @click="connectionForm.auth_method = 'key'"
                    >
                      密钥
                    </button>
                  </div>

                  <div v-if="connectionForm.auth_method === 'password'" class="workspace-inline-form__field workspace-inline-form__field--key">
                    <div class="workspace-inline-form__key-header">
                      <span>密码</span>
                      <div class="workspace-inline-form__key-actions">
                        <span class="workspace-inline-form__upload workspace-inline-form__upload--ghost" aria-hidden="true">
                          <i class="fas fa-upload"></i>
                          <span>上传密钥</span>
                        </span>
                      </div>
                    </div>
                    <input v-model="connectionForm.password" type="password" placeholder="输入 SSH 密码" />
                  </div>

                  <div v-else class="workspace-inline-form__field workspace-inline-form__field--key">
                    <div class="workspace-inline-form__key-header">
                      <span>SSH 密钥</span>
                      <div class="workspace-inline-form__key-actions">
                        <input
                          ref="keyUploadInputRef"
                          type="file"
                          class="hidden"
                          @change="handleKeyUpload"
                        />
                        <button class="workspace-inline-form__upload" type="button" @click="triggerKeyUpload">
                          <i class="fas fa-upload"></i>
                          <span>上传密钥</span>
                        </button>
                      </div>
                    </div>
                    <textarea
                      v-model="connectionForm.private_key"
                      rows="1"
                      placeholder="粘贴私钥内容，或上传私钥文件"
                    />
                  </div>

                  <div class="workspace-inline-form__footer">
                    <p class="workspace-inline-form__message" :class="{ 'is-success': connectionFormSuccess, 'is-error': connectionFormMessage && !connectionFormSuccess }">
                      {{ connectionFormMessage }}
                    </p>
                    <div class="workspace-inline-form__footer-actions">
                      <button
                        v-if="editingConnectionId"
                        class="workspace-inline-form__ghost"
                        type="button"
                        @click="resetConnectionForm"
                      >
                        取消编辑
                      </button>
                      <button class="workspace-inline-form__submit" type="button" :disabled="connectionFormLoading" @click="submitConnectionForm">
                        {{ connectionFormLoading ? '保存中...' : (editingConnectionId ? '保存修改' : '保存') }}
                      </button>
                    </div>
                  </div>

                </div>
              </div>
            </transition>
          </div>

          <div ref="serverPickerFooterRef" class="workspace-picker">
            <button class="workspace-nav-button" type="button" @click.stop="toggleServerPicker('footer')">
              <i class="fas fa-server"></i>
              <span class="workspace-nav-button__label">连接管理</span>
            </button>

            <transition name="workspace-fade">
              <div v-if="showServerPicker && activeServerPickerPlacement === 'footer'" class="workspace-picker__panel is-inline">
                <div class="workspace-picker__header">
                  <span>已保存服务器</span>
                  <button class="workspace-picker__close" type="button" title="关闭" @click="closeServerPicker">
                    <i class="fas fa-xmark"></i>
                  </button>
                </div>

                <div v-if="sshConnections.length" class="workspace-picker__list">
                  <div
                    v-for="connection in sshConnections"
                    :key="`footer-${connection.id}`"
                    class="workspace-picker__item"
                  >
                    <button
                      class="workspace-picker__item-main"
                      type="button"
                      @click="connectToServer(connection)"
                    >
                      <span class="workspace-picker__name">{{ connection.name || connection.host }}</span>
                      <span class="workspace-picker__meta">{{ connection.username }}@{{ connection.host }}:{{ connection.port }}</span>
                    </button>
                    <div class="workspace-picker__item-actions">
                      <button type="button" title="编辑" @click.stop="startEditConnection(connection)">
                        <i class="fas fa-pen"></i>
                      </button>
                      <button type="button" title="删除" @click.stop="deleteManagedConnection(connection)">
                        <i class="fas fa-trash"></i>
                      </button>
                    </div>
                  </div>
                </div>

                <div v-else class="workspace-picker__empty">
                  暂无可连接的 SSH 服务器
                </div>
              </div>
            </transition>
          </div>

          <div ref="settingsPanelRef" class="workspace-picker">
            <button
              class="workspace-nav-button"
              type="button"
              @click.stop="toggleSettingsPanel"
            >
              <i class="fas fa-sliders-h"></i>
              <span class="workspace-nav-button__label">设置</span>
            </button>

            <transition name="workspace-fade">
              <div
                v-if="showSettingsPanel"
                class="workspace-picker__panel workspace-picker__panel--form is-inline"
              >
                <div class="workspace-inline-form">
                  <div class="workspace-inline-form__header">
                    <div>
                      <p class="workspace-inline-form__eyebrow">Security</p>
                      <h3>修改密码</h3>
                    </div>
                    <button class="workspace-inline-form__close" type="button" @click="closeSettingsPanel">
                      <i class="fas fa-xmark"></i>
                    </button>
                  </div>

                  <label class="workspace-inline-form__field">
                    <span>当前密码</span>
                    <input v-model="passwordForm.currentPassword" type="password" placeholder="输入当前密码" />
                  </label>
                  <label class="workspace-inline-form__field">
                    <span>新密码</span>
                    <input v-model="passwordForm.newPassword" type="password" placeholder="输入新密码" />
                  </label>
                  <label class="workspace-inline-form__field">
                    <span>确认新密码</span>
                    <input v-model="passwordForm.confirmPassword" type="password" placeholder="再次输入新密码" />
                  </label>

                  <div class="workspace-inline-form__footer">
                    <p class="workspace-inline-form__message" :class="{ 'is-success': passwordFormSuccess, 'is-error': passwordFormMessage && !passwordFormSuccess }">
                      {{ passwordFormMessage }}
                    </p>
                    <button class="workspace-inline-form__submit" type="button" :disabled="passwordFormLoading" @click="submitPasswordForm">
                      {{ passwordFormLoading ? '提交中...' : '更新密码' }}
                    </button>
                  </div>

                  <div class="workspace-inline-form__divider"></div>

                  <label class="workspace-inline-form__field">
                    <span>数据操作验证密码</span>
                    <input
                      v-model="dataSecurityPassword"
                      type="password"
                      autocomplete="current-password"
                      placeholder="输入当前密码后可导出/导入/重置"
                    />
                  </label>

                  <input
                    ref="backupImportInputRef"
                    type="file"
                    class="hidden"
                    accept="application/json,.json"
                    @change="handleBackupImportFile"
                  />

                  <div class="workspace-security-actions">
                    <button
                      class="workspace-inline-form__submit workspace-inline-form__submit--secondary"
                      type="button"
                      :disabled="dataActionLoading"
                      @click="exportBackupData"
                    >
                      {{ dataActionLoading ? '处理中...' : '导出备份数据' }}
                    </button>
                    <button
                      class="workspace-inline-form__submit workspace-inline-form__submit--secondary"
                      type="button"
                      :disabled="dataActionLoading"
                      @click="triggerBackupImport"
                    >
                      {{ dataActionLoading ? '处理中...' : '导入备份数据' }}
                    </button>
                    <button
                      class="workspace-inline-form__submit workspace-inline-form__submit--danger"
                      type="button"
                      :disabled="dataActionLoading"
                      @click="resetAccountAndData"
                    >
                      {{ dataActionLoading ? '处理中...' : '重置账号和数据' }}
                    </button>
                  </div>

                  <p class="workspace-inline-form__message" :class="{ 'is-success': dataActionSuccess, 'is-error': dataActionMessage && !dataActionSuccess }">
                    {{ dataActionMessage }}
                  </p>
                </div>
              </div>
            </transition>
          </div>

          <button
            class="workspace-nav-button"
            type="button"
            @click="toggleLanguage"
          >
            <i class="fas fa-language"></i>
            <span class="workspace-nav-button__label">{{ locale === 'zh-CN' ? 'English' : '中文' }}</span>
          </button>

          <button
            class="workspace-nav-button"
            type="button"
            @click="authStore.logout()"
          >
            <i class="fas fa-right-from-bracket"></i>
            <span class="workspace-nav-button__label">退出登录</span>
          </button>
        </div>
        <div class="workspace-footer-grid__terminal">
          <CommandInputBar
            class="workspace-command-bar"
            :is-compact="isCompactLayout"
            :is-virtual-keyboard-visible="isVirtualKeyboardVisible"
            @toggle-virtual-keyboard="toggleVirtualKeyboard"
          />
        </div>
      </div>
    </section>

    <div
      v-if="isCompactLayout"
      v-show="isVirtualKeyboardVisible"
      ref="virtualKeyboardWrapperRef"
      class="workspace-keyboard workspace-keyboard--floating"
      :class="{ 'is-dragging': isDraggingVirtualKeyboard }"
      :style="virtualKeyboardStyle"
    >
      <div
        class="workspace-keyboard__drag-handle"
      >
        <span
          class="workspace-keyboard__drag-pill"
          @pointerdown.stop.prevent="startVirtualKeyboardDrag"
        ></span>
        <button
          class="workspace-keyboard__collapse"
          type="button"
          title="收起键盘"
          @click.stop="collapseVirtualKeyboard"
        >
          <i class="fas fa-chevron-down"></i>
        </button>
      </div>

      <VirtualKeyboard
        :compact="keyboardOpen"
        @send-key="handleVirtualKeyPress"
      />
    </div>
  </div>
</template>

<style scoped>
.workspace-shell {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  min-height: 0;
  overflow: hidden;
  background:
    var(--surface-page-radial),
    var(--surface-page-linear);
  color: var(--text-color);
  font-family: "SF Pro Display", "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
}

.workspace-nav-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 18px;
  background: transparent;
  color: var(--text-color-secondary);
  transition: background-color 0.18s ease, color 0.18s ease, transform 0.18s ease;
  -webkit-tap-highlight-color: transparent;
}

.workspace-nav-button:focus,
.workspace-nav-button:focus-visible {
  outline: none;
  box-shadow: none;
}

.workspace-nav-button:hover,
.workspace-nav-button.is-active {
  background: var(--accent-soft-bg);
  color: var(--accent-color);
  transform: translateY(-1px);
}

.workspace-nav-button i {
  font-size: 16px;
  color: inherit;
}

.workspace-nav-button__label {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 10px);
  transform: translateX(-50%) translateY(6px);
  padding: 8px 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--app-bg-color) 18%, #020617);
  color: #fff;
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease, transform 0.16s ease;
  z-index: 120;
}

.workspace-nav-button:hover .workspace-nav-button__label {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}

.workspace-shell.is-compact .workspace-nav-button__label {
  display: none;
}

.workspace-shell.is-compact .workspace-mobile-switch-group {
  display: inline-flex;
  align-items: center;
  gap: 0;
  padding: 4px;
  border-radius: 25px;
  background: rgba(236, 239, 244, 0.96);
  border: 1px solid rgba(156, 163, 175, 0.35);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.72);
  flex-shrink: 0;
  margin-right: 2px;
  min-height: 48px;
}

.workspace-shell.is-compact .workspace-main,
.workspace-shell.is-compact .workspace-terminal-panel,
.workspace-shell.is-compact .workspace-sidepanel,
.workspace-shell.is-compact .workspace-card {
  position: relative;
  z-index: 1;
}

.workspace-shell.is-compact .workspace-footer-grid,
.workspace-shell.is-compact .workspace-inline-nav {
  position: relative;
  z-index: 240;
}

.workspace-shell.is-compact .workspace-picker {
  position: relative;
  z-index: auto;
}

.workspace-shell.is-compact .workspace-card {
  box-shadow: none;
}

.workspace-shell.is-compact .workspace-mobile-switch-group .workspace-nav-button--mobile-switch {
  width: 40px;
  height: 40px;
  min-width: 40px;
  border-radius: 20px;
  background: transparent;
  color: #4b5563;
  border: 1px solid transparent;
}

.workspace-shell.is-compact .workspace-mobile-switch-group .workspace-nav-button--mobile-switch:hover,
.workspace-shell.is-compact .workspace-mobile-switch-group .workspace-nav-button--mobile-switch.is-active {
  background: #dfe3e8;
  color: #1f2937;
  border-color: #c9d0d8;
  transform: none;
  box-shadow: none;
}

.workspace-shell.is-compact .workspace-picker__panel {
  position: fixed;
  left: 12px !important;
  right: 12px !important;
  width: auto;
  max-width: none;
  bottom: calc(env(safe-area-inset-bottom, 0px) + var(--mobile-viewport-bottom-inset, 0px) + 96px);
  z-index: 1200;
}

.workspace-shell.is-compact .workspace-picker__panel--form {
  max-height: min(70vh, 560px);
  overflow: auto;
}

.workspace-shell.is-compact .workspace-footer-grid.has-open-picker-panel,
.workspace-shell.is-compact .workspace-inline-nav.has-open-picker-panel {
  overflow: visible !important;
}

.workspace-shell.is-compact .workspace-inline-nav.has-open-picker-panel {
  overflow-x: visible !important;
  overflow-y: visible !important;
}

.workspace-picker {
  position: relative;
}

.workspace-picker__panel {
  position: absolute;
  left: 0;
  bottom: calc(100% + 12px);
  width: 280px;
  padding: 12px;
  border: 1px solid var(--surface-card-border);
  border-radius: 24px;
  background: var(--surface-card-bg);
  box-shadow: var(--surface-card-shadow);
  backdrop-filter: blur(24px);
  z-index: 1000;
}

.workspace-picker__panel--form {
  width: 360px;
  max-width: min(360px, calc(100vw - 32px));
  padding: 14px;
}

.workspace-picker__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 6px 10px;
  color: var(--text-color-secondary);
  font-size: 12px;
  font-weight: 600;
}

.workspace-picker__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 999px;
  background: var(--surface-overlay-soft);
  color: var(--text-color-secondary);
}

.workspace-picker__close i {
  color: inherit;
  font-size: 12px;
}

.workspace-picker__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 320px;
  overflow: auto;
}

.workspace-picker__item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px;
  border: 1px solid var(--surface-input-border);
  border-radius: 18px;
  background: var(--surface-input-bg);
  text-align: left;
  transition: border-color 0.18s ease, background-color 0.18s ease, transform 0.18s ease;
}

.workspace-picker__item:hover {
  border-color: var(--input-focus-border-color);
  background: var(--accent-soft-bg);
  transform: translateY(-1px);
}

.workspace-picker__item-main {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  width: 100%;
  border: 0;
  background: transparent;
  padding: 2px 4px;
  text-align: left;
}

.workspace-picker__name {
  color: var(--text-color);
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}

.workspace-picker__meta {
  color: var(--text-color-secondary);
  font-size: 12px;
  text-align: right;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.workspace-picker__item-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.workspace-picker__item-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 999px;
  background: var(--surface-overlay-soft);
  color: var(--text-color-secondary);
  box-shadow: 0 8px 18px rgba(148, 163, 184, 0.12);
}

.workspace-picker__item-actions button:last-child {
  color: #e11d48;
}

.workspace-picker__empty {
  padding: 20px 14px;
  border-radius: 18px;
  background: var(--surface-input-bg);
  color: var(--text-color-secondary);
  font-size: 13px;
  text-align: center;
}

.workspace-inline-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.workspace-inline-form__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.workspace-inline-form__eyebrow {
  margin: 0 0 6px;
  color: var(--text-color-secondary);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.28em;
  text-transform: uppercase;
}

.workspace-inline-form__header h3 {
  margin: 0;
  color: var(--text-color);
  font-size: 22px;
  letter-spacing: -0.04em;
}

.workspace-inline-form__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 999px;
  background: var(--surface-soft-bg);
  color: var(--text-color-secondary);
}

.workspace-inline-form__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.workspace-inline-form__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.workspace-inline-form__field span {
  color: var(--text-color-secondary);
  font-size: 12px;
  font-weight: 600;
}

.workspace-inline-form__field input,
.workspace-inline-form__field select,
.workspace-inline-form__field textarea {
  width: 100%;
  border: 1px solid var(--surface-input-border);
  border-radius: 16px;
  background: var(--surface-input-bg);
  color: var(--text-color);
  font-size: 14px;
  outline: none;
  padding: 0 14px;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, background-color 0.18s ease;
}

.workspace-inline-form__field input,
.workspace-inline-form__field select {
  height: 42px;
}

.workspace-inline-form__field textarea {
  height: 42px;
  min-height: 42px;
  max-height: 180px;
  box-sizing: border-box;
  line-height: 20px;
  padding: 10px 14px;
  resize: vertical;
}

.workspace-inline-form__field input:focus,
.workspace-inline-form__field select:focus,
.workspace-inline-form__field textarea:focus {
  border-color: var(--input-focus-border-color);
  background: var(--surface-overlay-soft);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--input-focus-glow) 28%, transparent);
}

.workspace-inline-form__field--key {
  gap: 10px;
}

.workspace-inline-form__key-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.workspace-inline-form__key-actions {
  display: inline-flex;
  align-items: center;
}

.workspace-inline-form__upload {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--surface-input-border);
  border-radius: 999px;
  background: var(--surface-overlay-soft);
  color: var(--text-color);
  font-size: 12px;
  font-weight: 700;
  box-shadow: 0 10px 22px rgba(148, 163, 184, 0.08);
}

.workspace-inline-form__upload--ghost {
  visibility: hidden;
  pointer-events: none;
}

.workspace-inline-form__auth-switch {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  padding: 6px;
  border-radius: 18px;
  background: var(--surface-soft-bg);
}

.workspace-inline-form__auth-switch button {
  height: 38px;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: var(--text-color-secondary);
  font-size: 13px;
  font-weight: 700;
  transition: background-color 0.18s ease, box-shadow 0.18s ease, color 0.18s ease;
}

.workspace-inline-form__auth-switch button.is-active {
  background: var(--surface-overlay-soft);
  color: var(--text-color);
  box-shadow: 0 10px 22px rgba(148, 163, 184, 0.16);
}

.workspace-inline-form__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 4px;
  min-width: 0;
}

.workspace-inline-form__footer-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.workspace-inline-form__message {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 18px;
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.workspace-inline-form__message.is-success {
  color: #16a34a;
}

.workspace-inline-form__message.is-error {
  color: #e11d48;
}

.workspace-inline-form__submit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 42px;
  padding: 0 18px;
  border: 0;
  border-radius: 999px;
  background: var(--button-primary-gradient);
  box-shadow: var(--button-primary-shadow);
  color: white;
  font-size: 13px;
  font-weight: 700;
}

.workspace-inline-form__submit:disabled {
  opacity: 0.6;
}

.workspace-inline-form__submit--secondary {
  background: var(--surface-overlay-soft);
  color: var(--text-color);
  box-shadow: none;
  border: 1px solid var(--surface-input-border);
}

.workspace-inline-form__submit--danger {
  background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%);
  box-shadow: 0 10px 22px rgba(239, 68, 68, 0.24);
}

.workspace-inline-form__divider {
  height: 1px;
  width: 100%;
  background: var(--surface-input-border);
  margin: 4px 0;
}

.workspace-security-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.workspace-inline-form__ghost {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 42px;
  padding: 0 14px;
  border: 1px solid var(--surface-input-border);
  border-radius: 999px;
  background: var(--surface-overlay-soft);
  color: var(--text-color-secondary);
  font-size: 12px;
  font-weight: 700;
}


.workspace-server-summary__meta.is-copyable {
  cursor: pointer;
  transition: color 0.16s ease;
}

.workspace-server-summary__meta.is-copyable:hover {
  color: var(--accent-color);
}

.workspace-body {
  flex: 1 1 auto;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  padding: 12px 18px 18px 18px;
}

.workspace-tab {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  position: relative;
  min-width: 0;
  max-width: 188px;
  height: 48px;
  padding: 10px 12px;
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: 18px;
  background: transparent;
  color: var(--text-color-secondary);
  transition: background-color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
}

.workspace-tab:hover {
  background: var(--surface-overlay-soft);
}

.workspace-tab.is-active {
  border-color: color-mix(in srgb, var(--accent-color) 28%, transparent);
  background: var(--surface-card-bg);
  box-shadow: none;
  color: var(--text-color);
}

.workspace-tab__status {
  flex-shrink: 0;
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: #cbd5e1;
}

.workspace-tab__status.is-connected {
  background: #22c55e;
}

.workspace-tab__status.is-connecting {
  background: #f59e0b;
}

.workspace-tab__status.is-error {
  background: #ef4444;
}

.workspace-tab__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
}

.workspace-tab__reconnect {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-color-secondary);
  transition: color 0.18s ease, background-color 0.18s ease;
}

.workspace-tab__reconnect:hover {
  color: var(--accent-color);
  background: var(--accent-strong-soft-bg);
}

.workspace-tab__reconnect i {
  color: inherit;
  font-size: 11px;
}

.workspace-tab__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  color: var(--text-color-secondary);
}

.workspace-tab__close:hover {
  background: var(--surface-soft-bg);
  color: var(--text-color);
}

.workspace-tab__close i {
  color: inherit;
  font-size: 11px;
}

.workspace-main {
  display: grid;
  grid-template-columns: 364px minmax(0, 1fr);
  gap: 16px;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.workspace-sidepanel,
.workspace-terminal-panel {
  min-height: 0;
}

.workspace-sidepanel {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  gap: 16px;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.workspace-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--surface-card-border);
  border-radius: 28px;
  background: var(--surface-card-bg);
  box-shadow: var(--surface-card-shadow);
  overflow: hidden;
}

.workspace-server-card {
  align-self: start;
  height: 228px;
  min-height: 228px;
  max-height: 228px;
}

.workspace-card.is-collapsed {
  min-height: 0;
}

.workspace-card__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 10px;
}

.workspace-card__header--terminal {
  align-items: center;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 12px;
  padding-bottom: 10px;
  position: relative;
  overflow: hidden;
  z-index: 30;
}

.workspace-card__header--files {
  align-items: center;
}

.workspace-card__eyebrow {
  margin: 0;
  color: var(--text-color-secondary);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
  flex-shrink: 0;
}

.workspace-card__header h2 {
  margin: 0;
  color: var(--text-color);
  font-size: 17px;
  line-height: 1.2;
  font-weight: 700;
}

.workspace-card__collapse-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
}

.workspace-card__collapse-toggle i {
  font-size: 11px;
  color: var(--text-color-secondary);
}

.workspace-terminal-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
  max-width: 100%;
}

.workspace-terminal-tabbar {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 4px 2px 10px;
  margin: -4px -2px -10px;
  flex: 1 1 auto;
  scrollbar-width: none;
  max-width: 100%;
  -webkit-overflow-scrolling: touch;
}

.workspace-terminal-tabbar::-webkit-scrollbar {
  display: none;
}

.workspace-terminal-tabbar-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}

.workspace-terminal-tabbar .workspace-tab {
  flex: 0 0 auto;
}

.workspace-picker--tabbar {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.workspace-tab--adder {
  justify-content: center;
  width: 48px;
  min-width: 48px;
  padding: 0;
}

.workspace-tab--adder i {
  color: inherit;
  font-size: 13px;
}

.workspace-terminal-tabbar__empty {
  color: var(--text-color-secondary);
  font-size: 13px;
  font-weight: 500;
}

.workspace-server-header {
  min-width: 0;
}

.workspace-server-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
}

.workspace-server-summary__meta-group {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
  max-width: min(100%, 480px);
  margin-left: auto;
  text-align: right;
}

.workspace-server-summary__meta {
  display: inline-block;
  color: var(--text-color-secondary);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.workspace-server-summary__meta--host {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.workspace-server-summary__meta--port {
  flex-shrink: 0;
}

.workspace-server-summary__meta--empty {
  margin-left: auto;
}

.workspace-card__toolbar {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.workspace-card__tool-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--surface-input-border);
  border-radius: 999px;
  background: var(--surface-input-bg);
  color: var(--text-color-secondary);
  transition: background-color 0.18s ease, color 0.18s ease, transform 0.18s ease;
}

.workspace-card__tool-button:hover {
  background: var(--accent-soft-bg);
  color: var(--accent-color);
  transform: translateY(-1px);
}

.workspace-card__tool-button i {
  color: inherit;
  font-size: 13px;
}

.workspace-status-refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-color-secondary);
  flex-shrink: 0;
  transition: color 0.16s ease, transform 0.16s ease;
}

.workspace-status-refresh:hover:not(:disabled) {
  color: var(--accent-color);
  transform: translateY(-1px);
}

.workspace-status-refresh:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.workspace-status-refresh i {
  color: inherit;
  font-size: 15px;
}


.workspace-card__body {
  min-height: 0;
  flex: 1;
}

.workspace-terminal-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: flex-start;
  flex-shrink: 0;
  margin-top: 28px;
  min-height: 30px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  outline: none;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  max-width: 240px;
}

.workspace-terminal-badge {
  background: var(--accent-soft-bg);
  color: var(--accent-color);
}

.workspace-terminal-badge__text {
  display: inline-block;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-terminal-badge--copyable {
  cursor: pointer;
  transition: transform 0.16s ease, box-shadow 0.16s ease, background-color 0.16s ease;
}

.workspace-terminal-badge--copyable:hover {
  background: var(--accent-strong-soft-bg);
  box-shadow: 0 10px 22px color-mix(in srgb, var(--accent-color) 18%, transparent);
  transform: translateY(-1px);
}

.workspace-status-body {
  flex: 0 0 auto;
  min-height: 0;
  overflow: hidden;
  padding: 0 12px 12px;
}

.workspace-files-body {
  display: flex;
  min-height: 0;
  flex: 1 1 auto;
  overflow: hidden;
  padding: 0 10px 10px;
}

.workspace-files-instance,
.workspace-file-manager,
.workspace-terminal-instance,
.workspace-terminal {
  width: 100%;
  height: 100%;
  min-height: 0;
}

.workspace-files-instance {
  min-height: 0;
  flex: 1;
}

.workspace-files-card {
  min-height: 0;
}

.workspace-inline-nav {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  align-self: stretch;
  gap: 10px;
  flex-shrink: 0;
  padding: 10px 12px;
  border: 1px solid var(--surface-card-border);
  border-radius: 24px;
  background: color-mix(in srgb, var(--surface-card-bg) 88%, transparent);
  backdrop-filter: blur(18px);
  box-shadow: var(--surface-card-shadow);
  z-index: 80;
}

.workspace-inline-nav .workspace-picker {
  position: relative;
}

.workspace-picker__panel.is-inline {
  left: 0;
  bottom: calc(100% + 10px);
}

.workspace-picker__panel.is-tabbar {
  left: auto;
  right: 0;
  top: calc(100% + 10px);
  bottom: auto;
  z-index: 200;
}

.workspace-terminal-card {
  min-height: 0;
  flex: 1;
  overflow: visible;
}

.workspace-terminal-stage {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 0 10px 10px;
}

.workspace-terminal-instance {
  min-height: 0;
  flex: 1;
}

.workspace-terminal-panel {
  display: flex;
  min-height: 0;
}

.workspace-placeholder {
  display: flex;
  width: 100%;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 100%;
  min-height: 0;
  color: var(--text-color-secondary);
  text-align: center;
}

.workspace-placeholder i {
  font-size: 26px;
  color: var(--text-color-secondary);
}

.workspace-placeholder h3,
.workspace-placeholder p {
  margin: 0;
}

.workspace-placeholder h3 {
  color: var(--text-color);
  font-size: 18px;
}

.workspace-placeholder--compact {
  gap: 8px;
  padding: 20px;
}

.workspace-command-bar {
  min-width: 0;
}

.workspace-footer-grid {
  display: grid;
  grid-template-columns: 364px minmax(0, 1fr);
  gap: 16px;
  min-width: 0;
  flex-shrink: 0;
  align-items: end;
}

.workspace-footer-grid__terminal {
  min-width: 0;
  display: grid;
  gap: 6px;
  align-self: end;
}

.workspace-keyboard {
  border: 1px solid var(--surface-card-border);
  border-radius: 24px;
  overflow: hidden;
  background: var(--surface-card-bg);
}

.workspace-keyboard--floating {
  position: fixed;
  left: 12px;
  right: 12px;
  width: auto;
  border-radius: 20px;
  box-shadow: 0 18px 44px rgba(15, 23, 42, 0.22);
  z-index: 9999;
  touch-action: none;
}

.workspace-keyboard.is-dragging {
  opacity: 0.96;
}

.workspace-keyboard__drag-handle {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px 0 4px;
}

.workspace-keyboard__drag-pill {
  display: inline-block;
  width: 42px;
  height: 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-color-secondary) 28%, transparent);
  cursor: grab;
  touch-action: none;
}

.workspace-keyboard.is-dragging .workspace-keyboard__drag-pill {
  cursor: grabbing;
}

.workspace-keyboard__collapse {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 999px;
  background: var(--surface-overlay-soft);
  color: var(--text-color-secondary);
}

.workspace-keyboard__collapse i {
  color: inherit;
  font-size: 14px;
}

.workspace-fade-enter-active,
.workspace-fade-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}

.workspace-fade-enter-from,
.workspace-fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

.workspace-shell.is-compact .workspace-main,
.workspace-shell.is-compact .workspace-footer-grid {
  grid-template-columns: minmax(0, 1fr);
}

.workspace-shell.is-compact .workspace-main,
.workspace-shell.is-compact .workspace-footer-grid {
  grid-template-columns: minmax(0, 1fr);
}

.workspace-shell.is-compact {
  position: fixed;
  inset: 0;
  width: 100%;
  overflow: hidden;
  overscroll-behavior: none;
}

.workspace-shell.is-compact .workspace-sidepanel {
  display: none;
}

.workspace-shell.is-compact.mobile-view-status .workspace-sidepanel,
.workspace-shell.is-compact.mobile-view-files .workspace-sidepanel {
  display: flex;
}

.workspace-shell.is-compact.mobile-view-status .workspace-terminal-panel,
.workspace-shell.is-compact.mobile-view-files .workspace-terminal-panel {
  display: none;
}

.workspace-shell.is-compact.mobile-view-status .workspace-files-card,
.workspace-shell.is-compact.mobile-view-files .workspace-server-card {
  display: none;
}

.workspace-shell.is-compact.mobile-view-status .workspace-server-card,
.workspace-shell.is-compact.mobile-view-files .workspace-files-card {
  height: 100%;
  min-height: 0;
  max-height: none;
  flex: 1 1 auto;
}

.workspace-shell.is-compact .workspace-server-card {
  height: 220px;
  min-height: 220px;
  max-height: 220px;
}

.workspace-shell.is-compact .workspace-server-card.is-collapsed,
.workspace-shell.is-compact .workspace-files-card.is-collapsed {
  height: auto;
  min-height: 0;
  max-height: none;
}

.workspace-shell.is-compact .workspace-server-card.is-collapsed .workspace-card__header,
.workspace-shell.is-compact .workspace-files-card.is-collapsed .workspace-card__header {
  padding-bottom: 16px;
}

@media (max-width: 1200px) {
  .workspace-main,
  .workspace-footer-grid {
    grid-template-columns: 334px minmax(0, 1fr);
  }

  .workspace-inline-nav {
    justify-content: flex-start;
    gap: 8px;
    padding: 10px;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .workspace-inline-nav::-webkit-scrollbar {
    display: none;
  }
}

.workspace-shell.is-compact .workspace-footer-grid,
.workspace-shell.is-compact .workspace-inline-nav {
  overflow: visible;
  isolation: isolate;
}

.workspace-shell.is-compact .workspace-inline-nav {
  overflow-x: visible;
  overflow-y: visible;
}

@media (max-width: 960px) {
  .workspace-body {
    padding: 12px;
  }

  .workspace-shell.is-compact .workspace-body {
    padding-bottom: 12px;
  }

  .workspace-main,
  .workspace-footer-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .workspace-sidepanel {
    display: none;
  }

  .workspace-nav-button {
    width: 42px;
    height: 42px;
    border-radius: 16px;
  }

  .workspace-shell.is-compact.mobile-view-status .workspace-status-body {
    flex: 1 1 auto;
    overflow: auto;
  }

  .workspace-server-card {
    height: 220px;
    min-height: 220px;
    max-height: 220px;
  }

  .workspace-server-card.is-collapsed,
  .workspace-files-card.is-collapsed {
    height: auto;
    min-height: 0;
    max-height: none;
  }

  .workspace-picker__panel--form,
  .workspace-picker__panel.is-inline {
    position: fixed;
    left: 12px !important;
    right: 12px !important;
    width: auto;
    max-width: none;
    bottom: calc(env(safe-area-inset-bottom, 0px) + var(--mobile-viewport-bottom-inset, 0px) + 96px);
  }

  .workspace-picker__panel--form {
    max-height: min(70vh, 560px);
    overflow: auto;
  }

  .workspace-keyboard--floating {
    left: 10px;
    right: 10px;
    border-radius: 18px;
  }

  .workspace-inline-form__header {
    align-items: center;
  }

  .workspace-inline-form__header h3 {
    font-size: 20px;
  }

  .workspace-inline-form__grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .workspace-inline-form__key-header,
  .workspace-inline-form__footer {
    flex-direction: column;
    align-items: stretch;
  }

  .workspace-inline-form__key-actions,
  .workspace-inline-form__footer-actions {
    width: 100%;
  }

  .workspace-inline-form__upload,
  .workspace-inline-form__submit,
  .workspace-inline-form__ghost {
    width: 100%;
    justify-content: center;
  }

  .workspace-security-actions {
    grid-template-columns: minmax(0, 1fr);
  }
}

.workspace-lock-screen {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  flex: 1 1 auto;
}

.workspace-lock-card {
  width: min(420px, 100%);
  padding: 28px;
  border: 1px solid var(--surface-card-border);
  border-radius: 28px;
  background: var(--surface-card-bg);
  box-shadow: var(--surface-card-shadow);
}

.workspace-lock-card h2,
.workspace-lock-card p {
  margin: 0;
}

.workspace-lock-card h2 {
  color: var(--text-color);
  font-size: 22px;
}

.workspace-lock-card p {
  margin-top: 10px;
  color: var(--text-color-secondary);
  line-height: 1.6;
}

.workspace-lock-input {
  width: 100%;
  box-sizing: border-box;
  margin-top: 18px;
  padding: 14px 16px;
  border: 1px solid var(--surface-input-border);
  border-radius: 18px;
  background: var(--surface-input-bg);
  color: var(--text-color);
  font-size: 15px;
}

.workspace-lock-error {
  color: var(--danger-color) !important;
}

.workspace-lock-card .workspace-inline-form__submit {
  margin-top: 16px;
}

</style>
