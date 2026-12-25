/* DeskBox 360° Pure-Black Radial Dial Controller */
const api = window.deskboxAPI;

const DISC_CENTER = 204; // 408 / 2
const PAGE_SIZE = 18; // Inner ring (6) + Outer ring (12)

let appState = {
  settings: {
    alwaysOnTop: true,
    autoCollapseOnLaunch: true,
    autoCollapseOnBlur: true,
    launchAtStartup: false,
    discOpacity: 0.62,
    particleTrail: true
  },
  groups: [],
  items: []
};

let isExpanded = false;
let currentPage = 0;
let externalDragDepth = 0;
let toastTimer = null;
let editingItemId = null;
let edgeHideTimer = null;
let isOrbHovered = false;
let isOrbDragging = false;
let isCenterSettingsMode = false;
let centerClickTimer = null;

// DOM refs
const elOrb = document.getElementById('orb');
const elRadialDisc = document.getElementById('radialDisc');
const elOrbitLayer = document.getElementById('orbitLayer');
const elCenterHub = document.getElementById('centerHub');
const elHoverLabel = document.getElementById('hoverLabel');
const elEmptyHint = document.getElementById('emptyHint');
const elDropOverlay = document.getElementById('dropOverlay');
const elRenameSheet = document.getElementById('renameSheet');
const elRenameInput = document.getElementById('renameInput');
const elContextMenu = document.getElementById('contextMenu');
const elToast = document.getElementById('toast');
const elFxCanvas = document.getElementById('fxCanvas');

function showToast(msg) {
  elToast.textContent = msg;
  elToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elToast.classList.add('hidden'), 2000);
}

function setCenterSettingsMode(enabled) {
  isCenterSettingsMode = Boolean(enabled);
  elCenterHub.classList.toggle('settings-mode', isCenterSettingsMode);
  elCenterHub.title = isCenterSettingsMode
    ? '单击打开设置 · 双击切回主图标'
    : '单击收起 · 双击切换为设置按钮 · 右键菜单';
}

function clearEdgeHideTimer() {
  if (edgeHideTimer) {
    clearTimeout(edgeHideTimer);
    edgeHideTimer = null;
  }
}

function undockOrb() {
  clearEdgeHideTimer();
  elOrb.classList.remove('docked-left', 'docked-right');
}

function scheduleEdgeHide(delayMs = 1800) {
  clearEdgeHideTimer();
  if (isExpanded || isOrbHovered || isOrbDragging) return;
  if (appState.settings.autoHideEdge === false) {
    undockOrb();
    return;
  }
  edgeHideTimer = setTimeout(async () => {
    edgeHideTimer = null;
    if (isExpanded || isOrbHovered || isOrbDragging) return;
    if (appState.settings.autoHideEdge === false) return;
    const res = await api.snapToEdge();
    if (isExpanded || isOrbHovered || isOrbDragging) return;
    const side = res && res.side === 'left' ? 'left' : 'right';
    elOrb.classList.remove('docked-left', 'docked-right');
    elOrb.classList.add(side === 'left' ? 'docked-left' : 'docked-right');
  }, delayMs);
}

function setExpandedUI(expanded) {
  isExpanded = Boolean(expanded);
  document.body.dataset.expanded = isExpanded ? 'true' : 'false';
  elRadialDisc.setAttribute('aria-hidden', isExpanded ? 'false' : 'true');
  hideContextMenu();
  elHoverLabel.classList.add('hidden');
  if (!isExpanded) {
    elRenameSheet.classList.add('hidden');
    setCenterSettingsMode(false);
    scheduleEdgeHide(1800);
  } else {
    undockOrb();
    renderOrbit();
  }
  updateParticleFX();
}

function applyDiscOpacity(value) {
  const numeric = Number.isFinite(value) ? value : 0.62;
  const clamped = Math.max(0, Math.min(1, numeric));
  document.body.dataset.discClear = String(clamped === 0);
  document.documentElement.style.setProperty('--disc-opacity', clamped.toFixed(2));
}

function syncSettingsUI() {
  const s = appState.settings || {};
  applyDiscOpacity(typeof s.discOpacity === 'number' ? s.discOpacity : 0.62);
  if (s.autoHideEdge === false) {
    undockOrb();
  } else if (!isExpanded) {
    scheduleEdgeHide(1800);
  }
  updateParticleFX();
}

/**
 * Compute 360-degree radial coordinates around the center hub.
 * - 1..8 items: single balanced ring (r = 128px)
 * - 9..18 items: dual concentric rings (inner 6 at r = 84px, outer up to 12 at r = 152px)
 */
function computeRadialPositions(count) {
  const positions = [];
  if (count <= 0) return positions;

  if (count <= 8) {
    const radius = 128;
    for (let i = 0; i < count; i += 1) {
      const angle = (-Math.PI / 2) + (i * (2 * Math.PI)) / count;
      positions.push({
        x: DISC_CENTER + radius * Math.cos(angle),
        y: DISC_CENTER + radius * Math.sin(angle),
        compact: false
      });
    }
    return positions;
  }

  const innerCount = 6;
  const outerCount = count - innerCount;
  const innerRadius = 84;
  const outerRadius = 152;

  for (let i = 0; i < innerCount; i += 1) {
    const angle = (-Math.PI / 2) + (i * (2 * Math.PI)) / innerCount;
    positions.push({
      x: DISC_CENTER + innerRadius * Math.cos(angle),
      y: DISC_CENTER + innerRadius * Math.sin(angle),
      compact: true
    });
  }

  const outerOffset = Math.PI / outerCount;
  for (let i = 0; i < outerCount; i += 1) {
    const angle = (-Math.PI / 2) + outerOffset + (i * (2 * Math.PI)) / outerCount;
    positions.push({
      x: DISC_CENTER + outerRadius * Math.cos(angle),
      y: DISC_CENTER + outerRadius * Math.sin(angle),
      compact: true
    });
  }

  return positions;
}

function renderOrbit() {
  const items = appState.items || [];
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  if (currentPage >= totalPages) currentPage = totalPages - 1;
  if (currentPage < 0) currentPage = 0;

  elOrbitLayer.innerHTML = '';

  if (items.length === 0) {
    elEmptyHint.classList.remove('hidden');
    return;
  }
  elEmptyHint.classList.add('hidden');

  const pageItems = items.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const positions = computeRadialPositions(pageItems.length);

  pageItems.forEach((item, idx) => {
    const pos = positions[idx];
    const node = document.createElement('div');
    node.className = `orbit-node${pos.compact ? ' compact' : ''}`;
    node.draggable = true;
    node.style.left = `${pos.x}px`;
    node.style.top = `${pos.y}px`;
    node.style.transitionDelay = `${idx * 18}ms`;
    node.title = `${item.name}（拖到桌面可移回）`;

    const pad = document.createElement('div');
    pad.className = 'orbit-icon-pad';

    if (item.iconDataUrl) {
      const img = document.createElement('img');
      img.src = item.iconDataUrl;
      img.alt = item.name;
      pad.appendChild(img);
    } else {
      const fb = document.createElement('span');
      fb.className = 'orbit-fallback';
      fb.textContent = item.isDirectory ? '📁' : (item.name.slice(0, 1) || 'A');
      pad.appendChild(fb);
    }

    const label = document.createElement('div');
    label.className = 'orbit-name';
    label.textContent = item.name;

    node.appendChild(pad);
    node.appendChild(label);

    node.addEventListener('dragstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      elHoverLabel.classList.add('hidden');
      api.startDragOut(item.id);
    });

    node.addEventListener('mouseenter', () => {
      elHoverLabel.textContent = item.name;
      elHoverLabel.classList.remove('hidden');
    });
    node.addEventListener('mouseleave', () => {
      elHoverLabel.classList.add('hidden');
    });

    node.addEventListener('click', async (e) => {
      e.stopPropagation();
      const res = await api.launchItem(item.id);
      if (res && !res.ok) {
        showToast(`启动失败：${res.error || '文件不存在'}`);
      } else if (res && res.state) {
        appState = res.state;
      }
    });

    node.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openItemContextMenu(e.clientX, e.clientY, item);
    });

    elOrbitLayer.appendChild(node);
    requestAnimationFrame(() => node.classList.add('ready'));
  });
}

function renderAll() {
  syncSettingsUI();
  renderOrbit();
}

// ==================== Smooth Window Dragging ====================
function setupWindowDrag(element, { onClick, ignoreSelector } = {}) {
  let pointerDown = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;

  element.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (ignoreSelector && e.target.closest(ignoreSelector)) return;
    pointerDown = true;
    moved = false;
    startX = e.screenX;
    startY = e.screenY;
    lastX = e.screenX;
    lastY = e.screenY;
    element.setPointerCapture(e.pointerId);
  });

  element.addEventListener('pointermove', (e) => {
    if (!pointerDown) return;
    if (!moved && Math.hypot(e.screenX - startX, e.screenY - startY) < 5) return;
    moved = true;
    const dx = e.screenX - lastX;
    const dy = e.screenY - lastY;
    lastX = e.screenX;
    lastY = e.screenY;
    if (dx !== 0 || dy !== 0) {
      api.moveWindow(dx, dy);
    }
  });

  const finish = (e) => {
    if (!pointerDown) return;
    pointerDown = false;
    try {
      element.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (moved) {
      api.endDrag();
    } else if (typeof onClick === 'function') {
      onClick();
    }
  };

  element.addEventListener('pointerup', finish);
  element.addEventListener('pointercancel', finish);
}

// ==================== External Drag & Drop ====================
function isFileDrag(event) {
  const types = event.dataTransfer && event.dataTransfer.types;
  return types && Array.from(types).includes('Files');
}

function extractDroppedPaths(fileList) {
  if (!fileList || !fileList.length) return [];
  const files = Array.from(fileList);
  const paths = [];
  for (const file of files) {
    const p = typeof api.getPathForFile === 'function' ? api.getPathForFile(file) : (file && file.path);
    if (p) paths.push(p);
  }
  return paths;
}

const elConfirmDeleteSheet = document.getElementById('confirmDeleteSheet');
const elConfirmDeleteText = document.getElementById('confirmDeleteText');
let pendingDesktopDeleteIds = [];

function openConfirmDeleteModal(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return;
  pendingDesktopDeleteIds = candidates.map((c) => c.id);
  if (candidates.length === 1) {
    elConfirmDeleteText.textContent = `检测到「${candidates[0].name}」来自桌面且已自动托管备份，是否删除桌面上的原图标（移入回收站）？`;
  } else {
    elConfirmDeleteText.textContent = `检测到 ${candidates.length} 个图标来自桌面且已自动托管备份，是否同时删除桌面上的原图标（移入回收站）？`;
  }
  elConfirmDeleteSheet.classList.remove('hidden');
}

function closeConfirmDeleteModal() {
  elConfirmDeleteSheet.classList.add('hidden');
  pendingDesktopDeleteIds = [];
}

document.getElementById('btnCloseConfirmDelete').addEventListener('click', closeConfirmDeleteModal);
document.getElementById('btnKeepDesktop').addEventListener('click', closeConfirmDeleteModal);
document.getElementById('btnTrashDesktop').addEventListener('click', async () => {
  const ids = [...pendingDesktopDeleteIds];
  closeConfirmDeleteModal();
  if (!ids.length) return;
  const res = await api.deleteDesktopOriginals(ids);
  if (res && res.deletedCount > 0) {
    if (res.failedCount > 0) {
      showToast(`已清理 ${res.deletedCount} 个，${res.failedCount} 个公共桌面图标需手动删除`);
    } else {
      showToast(`已删除 ${res.deletedCount} 个桌面图标`);
    }
  } else {
    showToast('未能删除（可能需要管理员权限）');
  }
});

async function handleDroppedFiles(fileList) {
  const paths = extractDroppedPaths(fileList);
  if (!paths.length) {
    showToast('未能读取文件路径，请重试或点击 + 手动添加');
    return;
  }
  const res = await api.addFiles(paths, 'frequent');
  if (res && res.state) {
    appState = res.state;
    if (!isExpanded) {
      await api.setExpanded(true);
    }
    renderAll();
    if (res.addedCount > 0) {
      showToast(`已收纳 ${res.addedCount} 个图标`);
      if (res.desktopCandidates && res.desktopCandidates.length > 0) {
        openConfirmDeleteModal(res.desktopCandidates);
      }
    } else {
      showToast('这些图标已经在圆盘里了');
    }
  }
}

// Global document-level guards so dropping anywhere on the transparent window NEVER navigates away
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) {
    e.dataTransfer.dropEffect = 'copy';
  }
});

document.addEventListener('drop', async (e) => {
  e.preventDefault();
  elOrb.classList.remove('drag-over');
  externalDragDepth = 0;
  elDropOverlay.classList.add('hidden');
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    await handleDroppedFiles(e.dataTransfer.files);
  }
});

elOrb.addEventListener('dragover', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  elOrb.classList.add('drag-over');
});
elOrb.addEventListener('dragleave', () => elOrb.classList.remove('drag-over'));

elRadialDisc.addEventListener('dragenter', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  externalDragDepth += 1;
  elDropOverlay.classList.remove('hidden');
});
elRadialDisc.addEventListener('dragover', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
elRadialDisc.addEventListener('dragleave', (e) => {
  if (!isFileDrag(e)) return;
  externalDragDepth = Math.max(0, externalDragDepth - 1);
  if (externalDragDepth === 0) elDropOverlay.classList.add('hidden');
});

// ==================== Context Menus ====================
function hideContextMenu() {
  elContextMenu.classList.add('hidden');
  elContextMenu.innerHTML = '';
}

function showContextMenu(x, y, entries) {
  elContextMenu.innerHTML = '';
  for (const entry of entries) {
    const btn = document.createElement('button');
    btn.textContent = entry.label;
    if (entry.danger) btn.classList.add('danger');
    btn.addEventListener('click', () => {
      hideContextMenu();
      entry.onClick();
    });
    elContextMenu.appendChild(btn);
  }
  elContextMenu.classList.remove('hidden');
  const rect = elContextMenu.getBoundingClientRect();
  const maxX = window.innerWidth - rect.width - 10;
  const maxY = window.innerHeight - rect.height - 10;
  elContextMenu.style.left = `${Math.max(10, Math.min(x, maxX))}px`;
  elContextMenu.style.top = `${Math.max(10, Math.min(y, maxY))}px`;
}

function openItemContextMenu(x, y, item) {
  showContextMenu(x, y, [
    { label: '打开应用', onClick: () => api.launchItem(item.id) },
    { label: '打开所在位置', onClick: () => api.showInFolder(item.id) },
    {
      label: '移回桌面',
      onClick: async () => {
        const res = await api.restoreToDesktop(item.id);
        if (res && res.ok) {
          appState = res.state;
          renderAll();
          showToast(`已将「${item.name}」移回桌面`);
        } else {
          showToast(`移回失败：${(res && res.error) || '未知错误'}`);
        }
      }
    },
    ...(item.ext === '.sys' ? [] : [{
      label: item.customIcon ? '恢复应用原图标' : '刷新此图标',
      onClick: async () => {
        showToast('正在读取图标…');
        try {
          const res = await api.refreshIcon(item.id);
          if (!res.ok) return showToast(res.error || '未能刷新，已保留原图标');
          if (res.refreshedCount) {
            appState = res.state;
            renderAll();
            showToast('已更新图标');
          } else if (res.unchanged) {
            showToast('图标与原来相同');
          } else {
            showToast('未找到新图标，已保留原图标');
          }
        } catch { showToast('读取失败，已保留原图标'); }
      }
    }]),
    {
      label: '自定义图标',
      onClick: async () => {
        const res = await api.pickCustomIcon(item.id);
        if (res && res.ok) {
          appState = res.state;
          renderAll();
          showToast('已更新图标');
        } else if (res && res.error) {
          showToast(res.error);
        }
      }
    },
    {
      label: '重命名',
      onClick: () => {
        editingItemId = item.id;
        elRenameInput.value = item.name;
        elRenameSheet.classList.remove('hidden');
        elRenameInput.focus();
        elRenameInput.select();
      }
    },
    {
      label: '从圆盘移除',
      danger: true,
      onClick: async () => {
        const res = await api.removeItem(item.id);
        if (res && res.state) {
          appState = res.state;
          renderAll();
          showToast(`已移除「${item.name}」`);
        }
      }
    }
  ]);
}

function openCenterContextMenu(x, y) {
  showContextMenu(x, y, [
    { label: '添加软件 / 快捷方式', onClick: handlePickFiles },
    { label: '一键导入桌面图标', onClick: handleScanDesktop },
    { label: '圆盘设置', onClick: () => api.openSettings() },
    { label: '最小化到托盘', onClick: () => api.hideToTray() },
    { label: '退出 DeskBox', danger: true, onClick: () => api.quitApp() }
  ]);
}

document.addEventListener('click', () => hideContextMenu());

// ==================== Actions ====================
async function handlePickFiles() {
  const res = await api.pickFiles('frequent');
  if (res && res.state) {
    appState = res.state;
    renderAll();
    if (res.addedCount > 0) {
      showToast(`已收纳 ${res.addedCount} 个图标`);
      if (res.desktopCandidates && res.desktopCandidates.length > 0) {
        openConfirmDeleteModal(res.desktopCandidates);
      }
    }
  }
}

async function handleScanDesktop() {
  const res = await api.scanDesktop('frequent');
  if (res && res.state) {
    appState = res.state;
    renderAll();
    if (res.addedCount > 0) {
      showToast(`已导入 ${res.addedCount} 个桌面图标`);
      if (res.desktopCandidates && res.desktopCandidates.length > 0) {
        openConfirmDeleteModal(res.desktopCandidates);
      }
    } else {
      showToast('未发现新的桌面快捷方式');
    }
  }
}

elCenterHub.addEventListener('click', (e) => {
  e.stopPropagation();
  if (centerClickTimer) {
    clearTimeout(centerClickTimer);
    centerClickTimer = null;
    // Double-click: morph between 2x2 hub icon and Settings gear icon
    setCenterSettingsMode(!isCenterSettingsMode);
    if (isCenterSettingsMode) {
      showToast('已切换为设置按钮，单击打开设置');
    }
    return;
  }
  centerClickTimer = setTimeout(() => {
    centerClickTimer = null;
    if (isCenterSettingsMode) {
      api.openSettings();
    } else {
      api.setExpanded(false);
    }
  }, 220);
});
elCenterHub.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  openCenterContextMenu(e.clientX, e.clientY);
});

document.getElementById('btnEmptyAdd').addEventListener('click', (e) => {
  e.stopPropagation();
  handlePickFiles();
});
document.getElementById('btnEmptyScan').addEventListener('click', (e) => {
  e.stopPropagation();
  handleScanDesktop();
});

// Mouse wheel paging for 18+ icons
function changePage(delta) {
  const totalPages = Math.max(1, Math.ceil((appState.items || []).length / PAGE_SIZE));
  if (totalPages <= 1) return;
  currentPage = (currentPage + delta + totalPages) % totalPages;
  renderOrbit();
  showToast(`第 ${currentPage + 1} / ${totalPages} 页`);
}
elRadialDisc.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > 10) {
    changePage(e.deltaY > 0 ? 1 : -1);
  }
}, { passive: true });

// Rename modal
function closeRename() {
  elRenameSheet.classList.add('hidden');
  editingItemId = null;
}
document.getElementById('btnCloseRename').addEventListener('click', closeRename);
document.getElementById('btnCancelRename').addEventListener('click', closeRename);
document.getElementById('btnConfirmRename').addEventListener('click', async () => {
  const name = elRenameInput.value.trim();
  if (!name || !editingItemId) return;
  const res = await api.updateItem(editingItemId, { name });
  if (res && res.state) {
    appState = res.state;
    renderAll();
    showToast('已重命名');
  }
  closeRename();
});
elRenameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('btnConfirmRename').click();
});

// Keyboard Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!elConfirmDeleteSheet.classList.contains('hidden')) {
      closeConfirmDeleteModal();
    } else if (!elRenameSheet.classList.contains('hidden')) {
      closeRename();
    } else if (isExpanded) {
      api.setExpanded(false);
    }
  }
});

// Orb hover wake / idle edge-hide triggers
elOrb.addEventListener('mouseenter', () => {
  isOrbHovered = true;
  undockOrb();
});
elOrb.addEventListener('mouseleave', () => {
  isOrbHovered = false;
  scheduleEdgeHide(1800);
});
elOrb.addEventListener('pointerdown', () => {
  isOrbDragging = true;
  undockOrb();
});
window.addEventListener('pointerup', () => {
  if (isOrbDragging) {
    isOrbDragging = false;
    scheduleEdgeHide(1800);
  }
});

// Drag handlers
setupWindowDrag(elOrb, {
  onClick: () => api.setExpanded(true)
});
setupWindowDrag(elRadialDisc, {
  ignoreSelector: '.orbit-node, .center-hub, .empty-bottom-actions, .sheet, button, input'
});

// Main-process push listeners
api.onDiscOpacity(value => {
  appState.settings.discOpacity = value;
  applyDiscOpacity(value);
});
api.onExpandedChanged((expanded) => setExpandedUI(expanded));
api.onStateUpdated((nextState) => {
  appState = nextState;
  renderAll();
});
if (typeof api.onNotice === 'function') {
  api.onNotice((msg) => showToast(msg));
}

// ==================== 360° Silk-Wave Particle Ribbon FX ====================
const FX_SIZE = 440;
const FX_CENTER = FX_SIZE / 2;
const FX_BASE_RADIUS = 199;
const fxCtx = elFxCanvas ? elFxCanvas.getContext('2d') : null;
let fxRafId = null;
let fxTime = 0;
let fxLastTime = 0;

const FX_PALETTES = {
  'ice-blue': {
    line: [96, 185, 255],
    dot: [186, 230, 255],
    highlight: [224, 246, 255]
  },
  silver: {
    line: [212, 212, 224],
    dot: [244, 244, 250],
    highlight: [255, 255, 255]
  }
};

function syncFxColorButtons() {
  const active = appState.settings.fxColor || 'ice-blue';
  document.querySelectorAll('#fxColorSeg button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fxColor === active);
  });
}

document.querySelectorAll('#fxColorSeg button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    appState = await api.updateSettings({ fxColor: btn.dataset.fxColor });
    syncFxColorButtons();
  });
});

function drawSilkRibbonWave(t, palette) {
  const strands = 15;
  const steps = 110;
  const sweepAngle = (t * 0.95) % (Math.PI * 2);

  fxCtx.clearRect(0, 0, FX_SIZE, FX_SIZE);
  fxCtx.save();
  fxCtx.globalCompositeOperation = 'lighter';

  const [lr, lg, lb] = palette.line;
  const [dr, dg, db] = palette.dot;
  const [hr, hg, hb] = palette.highlight;

  for (let s = 0; s < strands; s += 1) {
    const u = (s / (strands - 1)) * 2 - 1; // -1 .. +1 across ribbon width
    const edgeFade = 1 - Math.abs(u) * 0.58;
    const strandPhase = s * 0.16;

    // 1) Draw flowing hairline silk curve for this strand
    fxCtx.beginPath();
    for (let i = 0; i <= steps; i += 1) {
      const theta = (i / steps) * Math.PI * 2;
      // Seamless integer harmonics wrapped 360° around the disc
      const wave1 = Math.sin(3 * theta - t * 1.15 + strandPhase) * 8.5;
      const wave2 = Math.cos(5 * theta + t * 0.75 - strandPhase * 1.2) * 4.5;
      const pinch = Math.sin(2 * theta - t * 0.65) * 0.55 + 0.65;
      const radialOffset = wave1 + wave2 + u * (10.5 * pinch);
      const r = FX_BASE_RADIUS + radialOffset;
      const x = FX_CENTER + r * Math.cos(theta);
      const y = FX_CENTER + r * Math.sin(theta);
      if (i === 0) fxCtx.moveTo(x, y);
      else fxCtx.lineTo(x, y);
    }
    fxCtx.closePath();
    fxCtx.strokeStyle = `rgba(${lr}, ${lg}, ${lb}, ${(0.17 * edgeFade).toFixed(3)})`;
    fxCtx.lineWidth = 0.85;
    fxCtx.stroke();

    // 2) Draw delicate particle dots riding along every strand
    const dotCount = 54;
    const dotShift = (t * 0.45 + s * 0.04) % (Math.PI * 2);
    for (let j = 0; j < dotCount; j += 1) {
      const theta = ((j / dotCount) * Math.PI * 2 + dotShift) % (Math.PI * 2);
      const wave1 = Math.sin(3 * theta - t * 1.15 + strandPhase) * 8.5;
      const wave2 = Math.cos(5 * theta + t * 0.75 - strandPhase * 1.2) * 4.5;
      const pinch = Math.sin(2 * theta - t * 0.65) * 0.55 + 0.65;
      const r = FX_BASE_RADIUS + wave1 + wave2 + u * (10.5 * pinch);
      const x = FX_CENTER + r * Math.cos(theta);
      const y = FX_CENTER + r * Math.sin(theta);

      // Rotating highlight pulse around 360°
      let diff = Math.abs(theta - sweepAngle);
      if (diff > Math.PI) diff = Math.PI * 2 - diff;
      const boost = Math.exp(-diff * diff * 2.2);

      const alpha = Math.min(0.95, (0.24 + boost * 0.68) * edgeFade);
      const size = 0.75 + boost * 1.05;
      if (boost > 0.35) {
        fxCtx.fillStyle = `rgba(${hr}, ${hg}, ${hb}, ${alpha.toFixed(3)})`;
      } else {
        fxCtx.fillStyle = `rgba(${dr}, ${dg}, ${db}, ${alpha.toFixed(3)})`;
      }
      fxCtx.fillRect(x - size * 0.5, y - size * 0.5, size, size);
    }
  }

  fxCtx.restore();
}

function fxTick(now) {
  if (!fxCtx) return;
  const dt = fxLastTime ? Math.min(0.05, (now - fxLastTime) / 1000) : 0.016;
  fxLastTime = now;
  fxTime += dt;

  const palette = FX_PALETTES[appState.settings.fxColor] || FX_PALETTES['ice-blue'];
  drawSilkRibbonWave(fxTime, palette);

  fxRafId = requestAnimationFrame(fxTick);
}

function updateParticleFX() {
  if (!fxCtx) return;
  syncFxColorButtons();
  const enabled = appState.settings.particleTrail !== false;
  const shouldRun = isExpanded && enabled;
  if (shouldRun && !fxRafId) {
    fxLastTime = 0;
    fxRafId = requestAnimationFrame(fxTick);
  } else if (!shouldRun && fxRafId) {
    cancelAnimationFrame(fxRafId);
    fxRafId = null;
    fxCtx.clearRect(0, 0, FX_SIZE, FX_SIZE);
  }
}

// Init
(async function init() {
  const initial = await api.getState();
  appState = {
    settings: initial.settings,
    groups: initial.groups,
    items: initial.items
  };
  setExpandedUI(Boolean(initial.expanded));
  renderAll();
})();
