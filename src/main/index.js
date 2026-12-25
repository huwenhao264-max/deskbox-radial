const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  screen,
  Tray,
  Menu,
  nativeImage,
  globalShortcut
} = require('electron');

const { DeskBoxStore } = require('./store');
const { resolveFileEntries, scanDesktopShortcuts, refreshItemsIcons } = require('./shortcutResolver');
const { resolveSystemEntries } = require('./systemEntries');

// Window dimensions (includes shadow padding so transparent window doesn't clip glow)
const COLLAPSED_SIZE = { width: 84, height: 84 };
const EXPANDED_SIZE = { width: 440, height: 440 };
const SETTINGS_SIZE = { width: 306, height: 654 };

let mainWindow = null;
let settingsWindow = null;
let tray = null;
let store = null;
let isExpanded = false;
let anchorPosition = null; // { x, y } of collapsed circular orb
let isDragging = false;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function getDefaultAnchorPosition() {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: workArea.x + workArea.width - COLLAPSED_SIZE.width - 42,
    y: workArea.y + Math.round(workArea.height * 0.24)
  };
}

function clampToDisplay(x, y, width, height) {
  const display = screen.getDisplayNearestPoint({
    x: Math.round(x + width / 2),
    y: Math.round(y + height / 2)
  });
  const wa = display.workArea;
  const clampedX = Math.max(wa.x + 8, Math.min(x, wa.x + wa.width - width - 8));
  const clampedY = Math.max(wa.y + 8, Math.min(y, wa.y + wa.height - height - 8));
  return { x: Math.round(clampedX), y: Math.round(clampedY) };
}

function computeExpandedBounds(anchor) {
  // Center the 360-degree radial disc directly on the collapsed orb's center
  const centerX = anchor.x + Math.round(COLLAPSED_SIZE.width / 2);
  const centerY = anchor.y + Math.round(COLLAPSED_SIZE.height / 2);
  const rawX = centerX - Math.round(EXPANDED_SIZE.width / 2);
  const rawY = centerY - Math.round(EXPANDED_SIZE.height / 2);
  const clamped = clampToDisplay(rawX, rawY, EXPANDED_SIZE.width, EXPANDED_SIZE.height);
  return {
    x: clamped.x,
    y: clamped.y,
    width: EXPANDED_SIZE.width,
    height: EXPANDED_SIZE.height
  };
}

function setExpandedState(nextExpanded) {
  if (!mainWindow || mainWindow.isDestroyed()) return isExpanded;
  if (nextExpanded === isExpanded) {
    if (nextExpanded) {
      mainWindow.show();
      mainWindow.focus();
    }
    return isExpanded;
  }

  isExpanded = Boolean(nextExpanded);

  if (isExpanded) {
    const [curX, curY] = mainWindow.getPosition();
    anchorPosition = { x: curX, y: curY };
    const bounds = computeExpandedBounds(anchorPosition);
    mainWindow.setBounds(bounds, false);
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('deskbox:expanded-changed', true);
  } else {
    mainWindow.webContents.send('deskbox:expanded-changed', false);
    const target = clampToDisplay(
      anchorPosition ? anchorPosition.x : getDefaultAnchorPosition().x,
      anchorPosition ? anchorPosition.y : getDefaultAnchorPosition().y,
      COLLAPSED_SIZE.width,
      COLLAPSED_SIZE.height
    );
    // Allow brief CSS collapse animation before shrinking window bounds
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || isExpanded) return;
      mainWindow.setBounds(
        {
          x: target.x,
          y: target.y,
          width: COLLAPSED_SIZE.width,
          height: COLLAPSED_SIZE.height
        },
        false
      );
    }, 150);
  }

  refreshTrayMenu();
  return isExpanded;
}

function applyAlwaysOnTop(enabled) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setAlwaysOnTop(Boolean(enabled), 'floating');
}

function applyStartupSetting(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      openAsHidden: false
    });
  } catch (err) {
    console.warn('[DeskBox] Could not update login item settings:', err.message);
  }
}

function registerGlobalToggleShortcut(accelerator) {
  globalShortcut.unregisterAll();
  if (!accelerator) return;
  try {
    globalShortcut.register(accelerator, () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (!mainWindow.isVisible()) mainWindow.show();
      setExpandedState(!isExpanded);
    });
  } catch (err) {
    console.warn(`[DeskBox] Failed to register shortcut ${accelerator}:`, err.message);
  }
}

function createWindow() {
  const settings = store.getState().settings;
  const savedPos = settings.windowPosition;
  const initialPos = savedPos && typeof savedPos.x === 'number' && typeof savedPos.y === 'number'
    ? clampToDisplay(savedPos.x, savedPos.y, COLLAPSED_SIZE.width, COLLAPSED_SIZE.height)
    : getDefaultAnchorPosition();

  anchorPosition = { ...initialPos };

  mainWindow = new BrowserWindow({
    x: initialPos.x,
    y: initialPos.y,
    width: COLLAPSED_SIZE.width,
    height: COLLAPSED_SIZE.height,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    thickFrame: false,
    alwaysOnTop: Boolean(settings.alwaysOnTop),
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  // Prevent Chromium from ever navigating away when a file is dropped on the transparent window
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.on('blur', () => {
    const settingsOpen = settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible();
    if (isExpanded && !isDragging && !settingsOpen && store.getState().settings.autoCollapseOnBlur) {
      setExpandedState(false);
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

function broadcastState(state) {
  const next = state || store.getState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('deskbox:state-updated', next);
  }
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('deskbox:state-updated', next);
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  // Position cleanly outside the 360° disc (right side if space allows, otherwise left side)
  const mainBounds = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.getBounds()
    : { x: 200, y: 200, width: EXPANDED_SIZE.width, height: EXPANDED_SIZE.height };
  const display = screen.getDisplayNearestPoint({
    x: Math.round(mainBounds.x + mainBounds.width / 2),
    y: Math.round(mainBounds.y + mainBounds.height / 2)
  });
  const wa = display.workArea;
  const gap = 14;
  const rightX = mainBounds.x + mainBounds.width + gap;
  const leftX = mainBounds.x - SETTINGS_SIZE.width - gap;
  const rawX = (rightX + SETTINGS_SIZE.width <= wa.x + wa.width - 8) ? rightX : leftX;
  const rawY = mainBounds.y + Math.round((mainBounds.height - SETTINGS_SIZE.height) / 2);
  const pos = clampToDisplay(rawX, rawY, SETTINGS_SIZE.width, SETTINGS_SIZE.height);

  settingsWindow = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: SETTINGS_SIZE.width,
    height: SETTINGS_SIZE.height,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    thickFrame: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  settingsWindow.loadFile(path.join(__dirname, '../renderer/settings.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function hideMainToTray() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.close();
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (isExpanded) {
      isExpanded = false;
      mainWindow.webContents.send('deskbox:expanded-changed', false);
      const target = clampToDisplay(
        anchorPosition ? anchorPosition.x : getDefaultAnchorPosition().x,
        anchorPosition ? anchorPosition.y : getDefaultAnchorPosition().y,
        COLLAPSED_SIZE.width,
        COLLAPSED_SIZE.height
      );
      mainWindow.setBounds(
        { x: target.x, y: target.y, width: COLLAPSED_SIZE.width, height: COLLAPSED_SIZE.height },
        false
      );
    }
    mainWindow.hide();
  }
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  const settings = store.getState().settings;
  const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  const menu = Menu.buildFromTemplate([
    {
      label: visible ? '最小化到托盘（隐藏圆球）' : '显示桌面悬浮圆球',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isVisible()) {
          hideMainToTray();
        } else {
          mainWindow.show();
          refreshTrayMenu();
        }
      }
    },
    {
      label: isExpanded ? '收起收纳盒' : '展开收纳盒',
      click: () => {
        if (mainWindow && !mainWindow.isVisible()) mainWindow.show();
        setExpandedState(!isExpanded);
      }
    },
    {
      label: '重置到桌面右上角',
      click: () => {
        const pos = getDefaultAnchorPosition();
        anchorPosition = pos;
        store.updateSettings({ windowPosition: pos });
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (isExpanded) {
            mainWindow.setBounds(computeExpandedBounds(pos), false);
          } else {
            mainWindow.setPosition(pos.x, pos.y);
          }
          mainWindow.show();
        }
      }
    },
    { type: 'separator' },
    {
      label: '窗口始终置顶',
      type: 'checkbox',
      checked: Boolean(settings.alwaysOnTop),
      click: (item) => {
        const nextState = store.updateSettings({ alwaysOnTop: item.checked });
        applyAlwaysOnTop(item.checked);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('deskbox:state-updated', nextState);
        }
      }
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: Boolean(settings.launchAtStartup),
      click: (item) => {
        const nextState = store.updateSettings({ launchAtStartup: item.checked });
        applyStartupSetting(item.checked);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('deskbox:state-updated', nextState);
        }
      }
    },
    { type: 'separator' },
    {
      label: '退出 DeskBox',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  const iconPath = path.join(__dirname, '../../assets/tray-icon.png');
  const trayIcon = nativeImage.createFromPath(iconPath);
  tray = new Tray(trayIcon);
  tray.setToolTip('DeskBox 桌面收纳盒 (Alt+Space 展开/收起)');
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) mainWindow.show();
    setExpandedState(!isExpanded);
  });
  refreshTrayMenu();
}

let iconQueue = Promise.resolve();
function refreshIcons(mode, id) {
  // Serialize startup repairs and explicit requests. Re-check the data before
  // committing to avoid replacing a manual icon picked during extraction.
  const run = async () => {
    const items = store.getState().items.filter(i => {
      if (i.ext === '.sys') return false;
      if (mode === 'one') return i.id === id;
      if (i.customIcon) return false;
      if (mode === 'auto') return !i.iconReviewed && ['.lnk', '.exe', '.url'].includes(i.ext);
      return true;
    });
    if (!items.length) return { ok: true, refreshedCount: 0, unchanged: 0, missing: 0, state: store.getState() };
    const images = await refreshItemsIcons(items, { app, shell, nativeImage }, mode);
    const res = store.applyIconRefresh(items, images, mode);
    if (res.ok && res.refreshedCount) broadcastState(res.state);
    return res;
  };
  iconQueue = iconQueue.then(run).catch(err => {
    console.warn('[DeskBox] Icon refresh failed:', err.message);
    return { ok: false, error: '刷新失败，已保留原图标' };
  });
  return iconQueue;
}

function setupIpcHandlers() {
  ipcMain.handle('deskbox:get-state', () => ({
    ...store.getState(),
    expanded: isExpanded
  }));

  ipcMain.handle('deskbox:set-expanded', (_event, expanded) => {
    return setExpandedState(Boolean(expanded));
  });

  ipcMain.handle('deskbox:toggle-expand', () => {
    return setExpandedState(!isExpanded);
  });

  ipcMain.on('deskbox:move-window', (_event, { dx, dy }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    isDragging = true;
    const [curX, curY] = mainWindow.getPosition();
    const [w, h] = mainWindow.getSize();
    const next = clampToDisplay(curX + Math.round(dx), curY + Math.round(dy), w, h);
    mainWindow.setPosition(next.x, next.y);
    if (!isExpanded) {
      anchorPosition = { x: next.x, y: next.y };
    } else {
      anchorPosition = {
        x: Math.round(next.x + (EXPANDED_SIZE.width - COLLAPSED_SIZE.width) / 2),
        y: Math.round(next.y + (EXPANDED_SIZE.height - COLLAPSED_SIZE.height) / 2)
      };
    }
  });

  ipcMain.on('deskbox:end-drag', () => {
    isDragging = false;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (anchorPosition) {
      store.updateSettings({ windowPosition: anchorPosition });
    }
  });

  ipcMain.handle('deskbox:reset-position', () => {
    const pos = getDefaultAnchorPosition();
    anchorPosition = pos;
    const state = store.updateSettings({ windowPosition: pos });
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (isExpanded) {
        mainWindow.setBounds(computeExpandedBounds(pos), false);
      } else {
        mainWindow.setPosition(pos.x, pos.y);
      }
    }
    return state;
  });

  ipcMain.handle('deskbox:snap-to-edge', () => {
    if (!mainWindow || mainWindow.isDestroyed() || isExpanded) {
      return { side: 'right' };
    }
    const [curX, curY] = mainWindow.getPosition();
    const centerX = curX + Math.round(COLLAPSED_SIZE.width / 2);
    const centerY = curY + Math.round(COLLAPSED_SIZE.height / 2);
    const display = screen.getDisplayNearestPoint({ x: centerX, y: centerY });
    const wa = display.workArea;

    const distLeft = Math.abs(centerX - wa.x);
    const distRight = Math.abs((wa.x + wa.width) - centerX);
    const side = distLeft < distRight ? 'left' : 'right';

    const targetX = side === 'left' ? wa.x : (wa.x + wa.width - COLLAPSED_SIZE.width);
    const targetY = Math.max(wa.y + 8, Math.min(curY, wa.y + wa.height - COLLAPSED_SIZE.height - 8));

    mainWindow.setPosition(Math.round(targetX), Math.round(targetY));
    anchorPosition = { x: Math.round(targetX), y: Math.round(targetY) };
    store.updateSettings({ windowPosition: anchorPosition });
    return { side };
  });

  const getVaultDir = () => path.join(app.getPath('userData'), 'shortcuts');

  const getDesktopDirs = () => {
    const dirs = [];
    try {
      dirs.push(path.resolve(app.getPath('desktop')).toLowerCase());
    } catch {
      // ignore
    }
    if (process.platform === 'win32') {
      const pub = path.resolve(path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')).toLowerCase();
      if (!dirs.includes(pub)) dirs.push(pub);
    }
    return dirs;
  };

  const findDesktopCandidates = (items) => {
    if (!Array.isArray(items) || items.length === 0) return [];
    const desktopDirs = getDesktopDirs();
    return items
      .filter((item) => {
        if (!item || !item.path || !item.vaultPath || !fs.existsSync(item.vaultPath)) return false;
        if (item.ext !== '.lnk' && item.ext !== '.url') return false;
        if (!fs.existsSync(item.path)) return false;
        const parentDir = path.resolve(path.dirname(item.path)).toLowerCase();
        return desktopDirs.includes(parentDir);
      })
      .map((item) => ({ id: item.id, name: item.name, path: item.path }));
  };

  const cleanupItemVaultFile = (item) => {
    if (!item || !item.vaultPath) return;
    const vaultDir = path.resolve(getVaultDir());
    const resolvedVaultFile = path.resolve(item.vaultPath);
    if (resolvedVaultFile.startsWith(vaultDir) && fs.existsSync(resolvedVaultFile)) {
      try {
        fs.unlinkSync(resolvedVaultFile);
      } catch {
        // ignore cleanup failure
      }
    }
  };

  const prepareDragOutFile = (item) => {
    const dragDir = path.join(app.getPath('temp'), 'deskbox-drag');
    if (!fs.existsSync(dragDir)) {
      fs.mkdirSync(dragDir, { recursive: true });
    }
    const safeName = String(item.name || 'shortcut').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'shortcut';
    const ext = (item.ext === '.lnk' || item.ext === '.url') ? item.ext : '.lnk';

    // 1) If we have a vault shortcut backup (.lnk / .url), copy with clean display name
    if (item.vaultPath && fs.existsSync(item.vaultPath)) {
      const dest = path.join(dragDir, `${safeName}${ext}`);
      fs.copyFileSync(item.vaultPath, dest);
      return dest;
    }

    // 2) If original shortcut still exists, copy with clean display name
    if (item.path && fs.existsSync(item.path) && (item.ext === '.lnk' || item.ext === '.url')) {
      const dest = path.join(dragDir, `${safeName}${ext}`);
      fs.copyFileSync(item.path, dest);
      return dest;
    }

    // 3) On Windows, synthesize a clean .lnk pointing to targetPath so we don't move the real .exe
    if (process.platform === 'win32' && item.targetPath && fs.existsSync(item.targetPath)) {
      const dest = path.join(dragDir, `${safeName}.lnk`);
      const ok = shell.writeShortcutLink(dest, 'create', { target: item.targetPath });
      if (ok && fs.existsSync(dest)) return dest;
    }

    // 4) Fallback to existing file/folder path
    if (item.path && fs.existsSync(item.path)) {
      return item.path;
    }
    return null;
  };

  ipcMain.handle('deskbox:add-files', async (_event, { filePaths, groupId }) => {
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      return { state: store.getState(), addedCount: 0, skippedCount: 0, desktopCandidates: [] };
    }
    const vaultDir = getVaultDir();
    const resolved = await resolveFileEntries(filePaths, { app, shell, vaultDir });
    const added = store.addItems(resolved, groupId);
    const desktopCandidates = findDesktopCandidates(added.addedItems);
    return { ...added, desktopCandidates };
  });

  ipcMain.handle('deskbox:pick-files', async (_event, { groupId }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { state: store.getState(), addedCount: 0, desktopCandidates: [] };
    // Temporarily prevent blur-collapse while native dialog is open
    isDragging = true;
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择要收纳到 DeskBox 的软件或快捷方式',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '应用程序与快捷方式', extensions: ['lnk', 'exe', 'url', 'bat', 'cmd', 'msi'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (result.canceled || !result.filePaths.length) {
        return { state: store.getState(), addedCount: 0, skippedCount: 0, desktopCandidates: [] };
      }
      const vaultDir = getVaultDir();
      const resolved = await resolveFileEntries(result.filePaths, { app, shell, vaultDir });
      const added = store.addItems(resolved, groupId);
      const desktopCandidates = findDesktopCandidates(added.addedItems);
      broadcastState(added.state);
      return { ...added, desktopCandidates };
    } finally {
      isDragging = false;
    }
  });

  ipcMain.handle('deskbox:scan-desktop', async (_event, { groupId }) => {
    const entries = await scanDesktopShortcuts({ app, shell, vaultDir: getVaultDir() });
    const added = store.addItems(entries, groupId);
    const desktopCandidates = findDesktopCandidates(added.addedItems);
    broadcastState(added.state);
    return { ...added, desktopCandidates };
  });

  ipcMain.handle('deskbox:delete-desktop-originals', async (_event, itemIds) => {
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      return { deletedCount: 0, failedCount: 0 };
    }
    const items = store.getState().items;
    const idSet = new Set(itemIds);
    const candidates = findDesktopCandidates(items.filter((i) => idSet.has(i.id)));
    let deletedCount = 0;
    let failedCount = 0;

    for (const c of candidates) {
      try {
        await shell.trashItem(c.path);
        deletedCount += 1;
      } catch (err) {
        console.warn('[DeskBox] Failed to trash desktop shortcut:', c.path, err.message);
        failedCount += 1;
      }
    }
    return { deletedCount, failedCount };
  });

  ipcMain.on('deskbox:start-drag-out', (event, itemId) => {
    const item = store.getState().items.find((i) => i.id === itemId);
    if (!item) return;

    const dragFilePath = prepareDragOutFile(item);
    if (!dragFilePath) return;

    let dragIcon = null;
    if (item.iconDataUrl) {
      try {
        const img = nativeImage.createFromDataURL(item.iconDataUrl);
        if (!img.isEmpty()) dragIcon = img.resize({ width: 32, height: 32 });
      } catch {
        // fallback below
      }
    }
    if (!dragIcon || dragIcon.isEmpty()) {
      dragIcon = nativeImage.createFromPath(path.join(__dirname, '../../assets/tray-icon.png'));
    }

    const dragStartTime = Date.now();
    const fileName = path.basename(dragFilePath);
    const desktopPath = path.join(app.getPath('desktop'), fileName);

    isDragging = true;
    try {
      event.sender.startDrag({
        file: dragFilePath,
        icon: dragIcon
      });
    } catch (err) {
      console.warn('[DeskBox] startDrag failed:', err.message);
    } finally {
      isDragging = false;
    }

    // Detect if the user dropped the icon onto the Windows Desktop; if so, remove it from DeskBox
    setTimeout(() => {
      try {
        if (fs.existsSync(desktopPath)) {
          const stat = fs.statSync(desktopPath);
          if (stat.mtimeMs >= dragStartTime - 2000 || stat.ctimeMs >= dragStartTime - 2000) {
            cleanupItemVaultFile(item);
            const res = store.removeItem(item.id);
            broadcastState(res.state);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('deskbox:notice', `已将「${item.name}」移回桌面`);
            }
          }
        }
      } catch {
        // ignore stat errors
      }
    }, 350);
  });

  ipcMain.handle('deskbox:add-system-entries', (_event, keys) => {
    const entries = resolveSystemEntries(keys);
    const added = store.addItems(entries, 'frequent');
    broadcastState(added.state);
    return added;
  });

  ipcMain.handle('deskbox:refresh-all-icons', () => refreshIcons('all'));
  ipcMain.handle('deskbox:refresh-icon', (_event, id) => refreshIcons('one', id));

  ipcMain.handle('deskbox:pick-custom-icon', async (_event, itemId) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    isDragging = true;
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择自定义图标图片',
        properties: ['openFile'],
        filters: [
          { name: '图标与图片', extensions: ['png', 'ico', 'jpg', 'jpeg', 'webp', 'svg'] }
        ]
      });
      if (result.canceled || !result.filePaths.length) return { ok: false };
      const imgPath = result.filePaths[0];
      let dataUrl = null;
      if (imgPath.toLowerCase().endsWith('.svg')) {
        dataUrl = `data:image/svg+xml;base64,${fs.readFileSync(imgPath).toString('base64')}`;
      } else {
        const img = nativeImage.createFromPath(imgPath);
        if (img && !img.isEmpty()) {
          dataUrl = img.resize({ width: 128, height: 128 }).toDataURL();
        }
      }
      if (!dataUrl) return { ok: false, error: '无法读取所选图片' };
      const res = store.updateItem(itemId, { iconDataUrl: dataUrl, customIcon: true });
      broadcastState(res.state);
      return { ok: true, state: res.state };
    } finally {
      isDragging = false;
    }
  });

  ipcMain.handle('deskbox:restore-to-desktop', (_event, itemId) => {
    const item = store.getState().items.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: '未找到该图标' };
    if (item.ext === '.sys') {
      return { ok: false, error: '系统虚拟入口请在 Windows 桌面图标设置中开启' };
    }
    try {
      const prepared = prepareDragOutFile(item);
      if (!prepared) return { ok: false, error: '无法生成桌面快捷方式' };
      const desktopDir = app.getPath('desktop');
      const destPath = path.join(desktopDir, path.basename(prepared));
      if (!fs.existsSync(destPath)) {
        fs.copyFileSync(prepared, destPath);
      }
      cleanupItemVaultFile(item);
      const res = store.removeItem(item.id);
      broadcastState(res.state);
      return { ok: true, state: res.state, name: item.name };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('deskbox:launch-item', async (_event, itemId) => {
    const state = store.getState();
    const item = state.items.find((i) => i.id === itemId);
    if (!item) return { ok: false, error: '未找到该应用' };

    let launched = false;
    let lastError = '';

    // 0) Built-in Windows virtual system entries (This PC, Recycle Bin, Network, Control Panel, Settings)
    if (item.ext === '.sys' && item.targetPath) {
      try {
        if (item.targetPath.startsWith('ms-settings:')) {
          await shell.openExternal(item.targetPath);
          launched = true;
        } else if (item.targetPath.startsWith('shell:')) {
          const child = spawn('explorer.exe', [item.targetPath], {
            detached: true,
            stdio: 'ignore'
          });
          child.unref();
          launched = true;
        }
      } catch (err) {
        lastError = err.message;
      }
    }

    // 1) Prefer managed vault shortcut copy (preserves args/cwd even after desktop shortcut is deleted)
    if (!launched && item.vaultPath && fs.existsSync(item.vaultPath)) {
      const err = await shell.openPath(item.vaultPath);
      if (!err) launched = true;
      else lastError = err;
    }

    // 2) Try original path
    if (!launched && item.path && fs.existsSync(item.path)) {
      const err = await shell.openPath(item.path);
      if (!err) launched = true;
      else lastError = err;
    }

    // 3) Fallback to targetPath (supports both local executables and URI protocols like steam:// / https://)
    if (!launched && item.targetPath) {
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(item.targetPath)) {
        try {
          await shell.openExternal(item.targetPath);
          launched = true;
        } catch (err) {
          lastError = err.message;
        }
      } else {
        const err = await shell.openPath(item.targetPath);
        if (!err) launched = true;
        else lastError = err;
      }
    }

    if (!launched) {
      return { ok: false, error: lastError || '目标文件不存在' };
    }

    const updatedState = store.recordLaunch(itemId);
    if (updatedState.settings.autoCollapseOnLaunch && isExpanded) {
      setExpandedState(false);
    }
    return { ok: true, state: updatedState };
  });

  ipcMain.handle('deskbox:show-in-folder', (_event, itemId) => {
    const item = store.getState().items.find((i) => i.id === itemId);
    if (!item) return false;
    if (item.path && fs.existsSync(item.path)) {
      shell.showItemInFolder(item.path);
    } else if (item.targetPath && fs.existsSync(item.targetPath)) {
      shell.showItemInFolder(item.targetPath);
    } else if (item.vaultPath && fs.existsSync(item.vaultPath)) {
      shell.showItemInFolder(item.vaultPath);
    }
    return true;
  });

  ipcMain.handle('deskbox:update-item', (_event, { itemId, patch }) => {
    return store.updateItem(itemId, patch);
  });

  ipcMain.handle('deskbox:remove-item', (_event, itemId) => {
    const item = store.getState().items.find((i) => i.id === itemId);
    cleanupItemVaultFile(item);
    return store.removeItem(itemId);
  });

  ipcMain.handle('deskbox:clear-all-items', () => {
    const items = store.getState().items;
    for (const item of items) {
      cleanupItemVaultFile(item);
    }
    const res = store.clearAllItems();
    broadcastState(res.state);
    return res;
  });

  ipcMain.handle('deskbox:reorder-items', (_event, orderedIds) => {
    return store.reorderItems(orderedIds);
  });

  ipcMain.handle('deskbox:add-group', (_event, name) => {
    return store.addGroup(name);
  });

  ipcMain.handle('deskbox:rename-group', (_event, { groupId, name }) => {
    return store.renameGroup(groupId, name);
  });

  ipcMain.handle('deskbox:delete-group', (_event, groupId) => {
    return store.deleteGroup(groupId);
  });

  // Slider previews carry only one number. They never rewrite the icon
  // database, reset the icon animations, or rebuild the tray menu.
  function sendDiscOpacity(value) {
    if (mainWindow && !mainWindow.isDestroyed() && Number.isFinite(value)) {
      mainWindow.webContents.send('deskbox:disc-opacity', Math.max(0, Math.min(1, value)));
    }
  }
  ipcMain.on('deskbox:preview-disc-opacity', (_event, value) => sendDiscOpacity(value));

  ipcMain.handle('deskbox:update-settings', (_event, patch) => {
    const nextState = store.updateSettings(patch);
    if ('discOpacity' in patch && Object.keys(patch).length === 1) {
      sendDiscOpacity(nextState.settings.discOpacity);
      return nextState;
    }
    if ('alwaysOnTop' in patch) applyAlwaysOnTop(patch.alwaysOnTop);
    if ('launchAtStartup' in patch) applyStartupSetting(patch.launchAtStartup);
    if ('shortcut' in patch) registerGlobalToggleShortcut(patch.shortcut);
    refreshTrayMenu();
    broadcastState(nextState);
    return nextState;
  });

  ipcMain.handle('deskbox:open-settings', () => {
    openSettingsWindow();
    return true;
  });

  ipcMain.on('deskbox:close-settings', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.close();
    }
  });

  ipcMain.on('deskbox:hide-to-tray', () => {
    hideMainToTray();
  });

  ipcMain.on('deskbox:quit', () => {
    isQuitting = true;
    app.quit();
  });
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    setExpandedState(true);
  }
});

app.whenReady().then(() => {
  const dataFile = path.join(app.getPath('userData'), 'deskbox-data.json');
  store = new DeskBoxStore(dataFile);

  setupIpcHandlers();
  createWindow();
  createTray();

  // Only review old entries automatically once. Never replace a normal old
  // image by guessing whether it was manually selected in 1.1.4.
  const marker = path.join(app.getPath('userData'), 'iconfix-v2-reviewed');
  if (gotLock && process.platform === 'win32' && !fs.existsSync(marker)) {
    setTimeout(async () => {
      const res = await refreshIcons('auto');
      if (res && res.ok) {
        try { fs.writeFileSync(marker, '1', { flag: 'wx' }); } catch {}
      }
    }, 1400);
  }

  const settings = store.getState().settings;
  registerGlobalToggleShortcut(settings.shortcut);
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
