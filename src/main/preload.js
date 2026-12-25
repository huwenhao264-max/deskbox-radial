const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('deskboxAPI', {
  getState: () => ipcRenderer.invoke('deskbox:get-state'),
  setExpanded: (expanded) => ipcRenderer.invoke('deskbox:set-expanded', expanded),
  toggleExpand: () => ipcRenderer.invoke('deskbox:toggle-expand'),
  moveWindow: (dx, dy) => ipcRenderer.send('deskbox:move-window', { dx, dy }),
  endDrag: () => ipcRenderer.send('deskbox:end-drag'),
  resetPosition: () => ipcRenderer.invoke('deskbox:reset-position'),
  snapToEdge: () => ipcRenderer.invoke('deskbox:snap-to-edge'),

  // File & App operations
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || (file && file.path) || '';
    } catch {
      return (file && file.path) || '';
    }
  },
  getPathsFromFiles: (fileArray) => {
    const paths = [];
    if (!fileArray) return paths;
    const len = typeof fileArray.length === 'number' ? fileArray.length : 0;
    for (let i = 0; i < len; i += 1) {
      const file = fileArray[i];
      try {
        const p = webUtils.getPathForFile(file);
        if (p) paths.push(p);
      } catch {
        if (file && file.path) paths.push(file.path);
      }
    }
    return paths;
  },
  addFiles: (filePaths, groupId) => ipcRenderer.invoke('deskbox:add-files', { filePaths, groupId }),
  pickFiles: (groupId) => ipcRenderer.invoke('deskbox:pick-files', { groupId }),
  scanDesktop: (groupId) => ipcRenderer.invoke('deskbox:scan-desktop', { groupId }),
  launchItem: (itemId) => ipcRenderer.invoke('deskbox:launch-item', itemId),
  showInFolder: (itemId) => ipcRenderer.invoke('deskbox:show-in-folder', itemId),
  updateItem: (itemId, patch) => ipcRenderer.invoke('deskbox:update-item', { itemId, patch }),
  removeItem: (itemId) => ipcRenderer.invoke('deskbox:remove-item', itemId),
  clearAllItems: () => ipcRenderer.invoke('deskbox:clear-all-items'),
  reorderItems: (orderedIds) => ipcRenderer.invoke('deskbox:reorder-items', orderedIds),
  deleteDesktopOriginals: (itemIds) => ipcRenderer.invoke('deskbox:delete-desktop-originals', itemIds),
  startDragOut: (itemId) => ipcRenderer.send('deskbox:start-drag-out', itemId),
  restoreToDesktop: (itemId) => ipcRenderer.invoke('deskbox:restore-to-desktop', itemId),
  addSystemEntries: (keys) => ipcRenderer.invoke('deskbox:add-system-entries', keys),
  refreshIcon: (id) => ipcRenderer.invoke('deskbox:refresh-icon', id),
  refreshAllIcons: () => ipcRenderer.invoke('deskbox:refresh-all-icons'),
  pickCustomIcon: (itemId) => ipcRenderer.invoke('deskbox:pick-custom-icon', itemId),

  // Group operations
  addGroup: (name) => ipcRenderer.invoke('deskbox:add-group', name),
  renameGroup: (groupId, name) => ipcRenderer.invoke('deskbox:rename-group', { groupId, name }),
  deleteGroup: (groupId) => ipcRenderer.invoke('deskbox:delete-group', groupId),

  // Settings
  previewDiscOpacity: value => ipcRenderer.send('deskbox:preview-disc-opacity', value),
  onDiscOpacity: callback => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('deskbox:disc-opacity', listener);
    return () => ipcRenderer.removeListener('deskbox:disc-opacity', listener);
  },
  updateSettings: (patch) => ipcRenderer.invoke('deskbox:update-settings', patch),
  openSettings: () => ipcRenderer.invoke('deskbox:open-settings'),
  closeSettings: () => ipcRenderer.send('deskbox:close-settings'),
  hideToTray: () => ipcRenderer.send('deskbox:hide-to-tray'),
  quitApp: () => ipcRenderer.send('deskbox:quit'),

  // Events from main process
  onExpandedChanged: (callback) => {
    const listener = (_event, expanded) => callback(expanded);
    ipcRenderer.on('deskbox:expanded-changed', listener);
    return () => ipcRenderer.removeListener('deskbox:expanded-changed', listener);
  },
  onStateUpdated: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('deskbox:state-updated', listener);
    return () => ipcRenderer.removeListener('deskbox:state-updated', listener);
  },
  onNotice: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('deskbox:notice', listener);
    return () => ipcRenderer.removeListener('deskbox:notice', listener);
  }
});
