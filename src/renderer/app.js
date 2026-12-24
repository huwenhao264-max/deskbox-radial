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

// DOM refs
const elOrb = document.getElementById('orb');
const elRadialDisc = document.getElementById('radialDisc');
const elOrbitLayer = document.getElementById('orbitLayer');
const elCenterHub = document.getElementById('centerHub');
const elHoverLabel = document.getElementById('hoverLabel');
const elEmptyHint = document.getElementById('emptyHint');
const elDropOverlay = document.getElementById('dropOverlay');
const elSettingsSheet = document.getElementById('settingsSheet');
const elRenameSheet = document.getElementById('renameSheet');
const elRenameInput = document.getElementById('renameInput');
const elContextMenu = document.getElementById('contextMenu');
const elPager = document.getElementById('pager');
const elPageText = document.getElementById('pageText');
const elToast = document.getElementById('toast');
const elFxCanvas = document.getElementById('fxCanvas');

function showToast(msg) {
  elToast.textContent = msg;
  elToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elToast.classList.add('hidden'), 2000);
}

function setExpandedUI(expanded) {
  isExpanded = Boolean(expanded);
  document.body.dataset.expanded = isExpanded ? 'true' : 'false';
  elRadialDisc.setAttribute('aria-hidden', isExpanded ? 'false' : 'true');
  hideContextMenu();
  elHoverLabel.classList.add('hidden');
  if (!isExpanded) {
    elSettingsSheet.classList.add('hidden');
    elRenameSheet.classList.add('hidden');
  } else {
    renderOrbit();
  }
  updateParticleFX();
}

function applyDiscOpacity(value) {
  const numeric = typeof value === 'number' && !Number.isNaN(value) ? value : 0.62;
  const clamped = Math.max(0.2, Math.min(0.95, numeric));
  document.documentElement.style.setProperty('--disc-opacity', clamped.toFixed(2));
  const pct = Math.round(clamped * 100);
  const slider = document.getElementById('optDiscOpacity');
  const valEl = document.getElementById('opacityValue');
  if (slider) slider.value = String(pct);
  if (valEl) valEl.textContent = `${pct}%`;
}

function syncSettingsUI() {
  const s = appState.settings || {};
  applyDiscOpacity(typeof s.discOpacity === 'number' ? s.discOpacity : 0.62);
  const fxEnabled = s.particleTrail !== false;
  const fxToggle = document.getElementById('optParticleTrail');
  if (fxToggle) fxToggle.checked = fxEnabled;
  document.getElementById('optAlwaysOnTop').checked = Boolean(s.alwaysOnTop);
  document.getElementById('optAutoCollapseLaunch').checked = Boolean(s.autoCollapseOnLaunch);
  document.getElementById('optAutoCollapseBlur').checked = Boolean(s.autoCollapseOnBlur);
  document.getElementById('optLaunchAtStartup').checked = Boolean(s.launchAtStartup);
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

  if (totalPages > 1) {
    elPager.classList.remove('hidden');
    elPageText.textContent = `${currentPage + 1}/${totalPages}`;
  } else {
    elPager.classList.add('hidden');
  }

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
    node.style.left = `${pos.x}px`;
    node.style.top = `${pos.y}px`;
    node.style.transitionDelay = `${idx * 18}ms`;
    node.title = item.name;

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
    { label: '圆盘设置', onClick: () => elSettingsSheet.classList.remove('hidden') },
    { label: '隐藏到系统托盘', onClick: () => api.hideToTray() },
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
    if (res.addedCount > 0) showToast(`已收纳 ${res.addedCount} 个图标`);
  }
}

async function handleScanDesktop() {
  const res = await api.scanDesktop('frequent');
  if (res && res.state) {
    appState = res.state;
    renderAll();
    if (res.addedCount > 0) {
      showToast(`已导入 ${res.addedCount} 个桌面图标`);
    } else {
      showToast('未发现新的桌面快捷方式');
    }
  }
}

elCenterHub.addEventListener('click', (e) => {
  e.stopPropagation();
  api.setExpanded(false);
});
elCenterHub.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  openCenterContextMenu(e.clientX, e.clientY);
});

document.getElementById('btnAdd').addEventListener('click', (e) => {
  e.stopPropagation();
  handlePickFiles();
});
document.getElementById('btnEmptyAdd').addEventListener('click', (e) => {
  e.stopPropagation();
  handlePickFiles();
});
document.getElementById('btnEmptyScan').addEventListener('click', (e) => {
  e.stopPropagation();
  handleScanDesktop();
});
document.getElementById('btnSettings').addEventListener('click', (e) => {
  e.stopPropagation();
  elSettingsSheet.classList.remove('hidden');
});
document.getElementById('btnCloseSettings').addEventListener('click', () => {
  elSettingsSheet.classList.add('hidden');
});
document.getElementById('btnScanDesktop').addEventListener('click', async () => {
  elSettingsSheet.classList.add('hidden');
  await handleScanDesktop();
});
document.getElementById('btnPickFiles').addEventListener('click', async () => {
  elSettingsSheet.classList.add('hidden');
  await handlePickFiles();
});

// Paging (buttons & mouse wheel)
function changePage(delta) {
  const totalPages = Math.max(1, Math.ceil((appState.items || []).length / PAGE_SIZE));
  if (totalPages <= 1) return;
  currentPage = (currentPage + delta + totalPages) % totalPages;
  renderOrbit();
}
document.getElementById('btnPrevPage').addEventListener('click', (e) => {
  e.stopPropagation();
  changePage(-1);
});
document.getElementById('btnNextPage').addEventListener('click', (e) => {
  e.stopPropagation();
  changePage(1);
});
elRadialDisc.addEventListener('wheel', (e) => {
  if (!elSettingsSheet.classList.contains('hidden')) return;
  if (Math.abs(e.deltaY) > 10) {
    changePage(e.deltaY > 0 ? 1 : -1);
  }
}, { passive: true });

// Settings toggles & opacity slider
const elOpacitySlider = document.getElementById('optDiscOpacity');
elOpacitySlider.addEventListener('input', (e) => {
  const val = Number(e.target.value) / 100;
  applyDiscOpacity(val);
});
elOpacitySlider.addEventListener('change', async (e) => {
  const val = Math.round(Number(e.target.value)) / 100;
  appState = await api.updateSettings({ discOpacity: val });
});
document.getElementById('optParticleTrail').addEventListener('change', async (e) => {
  appState = await api.updateSettings({ particleTrail: e.target.checked });
  updateParticleFX();
});
document.getElementById('optAlwaysOnTop').addEventListener('change', async (e) => {
  appState = await api.updateSettings({ alwaysOnTop: e.target.checked });
});
document.getElementById('optAutoCollapseLaunch').addEventListener('change', async (e) => {
  appState = await api.updateSettings({ autoCollapseOnLaunch: e.target.checked });
});
document.getElementById('optAutoCollapseBlur').addEventListener('change', async (e) => {
  appState = await api.updateSettings({ autoCollapseOnBlur: e.target.checked });
});
document.getElementById('optLaunchAtStartup').addEventListener('change', async (e) => {
  appState = await api.updateSettings({ launchAtStartup: e.target.checked });
});
document.getElementById('btnResetPos').addEventListener('click', async () => {
  appState = await api.resetPosition();
  elSettingsSheet.classList.add('hidden');
  showToast('已重置位置');
});
document.getElementById('btnQuit').addEventListener('click', () => api.quitApp());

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
    if (!elRenameSheet.classList.contains('hidden')) {
      closeRename();
    } else if (!elSettingsSheet.classList.contains('hidden')) {
      elSettingsSheet.classList.add('hidden');
    } else if (isExpanded) {
      api.setExpanded(false);
    }
  }
});

// Drag handlers
setupWindowDrag(elOrb, {
  onClick: () => api.setExpanded(true)
});
setupWindowDrag(elRadialDisc, {
  ignoreSelector: '.orbit-node, .center-hub, .disc-controls, .empty-bottom-actions, .sheet, button, input'
});

// Main-process push listeners
api.onExpandedChanged((expanded) => setExpandedUI(expanded));
api.onStateUpdated((nextState) => {
  appState = nextState;
  renderAll();
});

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
