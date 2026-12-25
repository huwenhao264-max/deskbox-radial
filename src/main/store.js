const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_GROUPS = [
  { id: 'all', name: '全部', builtin: true },
  { id: 'frequent', name: '常用', builtin: false },
  { id: 'work', name: '办公', builtin: false },
  { id: 'dev', name: '开发', builtin: false },
  { id: 'media', name: '娱乐', builtin: false }
];

const DEFAULT_SETTINGS = {
  theme: 'dark-glass', // 'dark-glass' | 'light-frost' | 'aurora'
  alwaysOnTop: true,
  autoCollapseOnLaunch: true,
  autoCollapseOnBlur: true,
  launchAtStartup: false,
  shortcut: 'Alt+Space',
  iconSize: 'medium', // 'small' | 'medium' | 'large'
  capsuleLabel: '收纳盒',
  discOpacity: 0.62, // 0 = clear, 1 = opaque
  particleTrail: true,
  fxColor: 'ice-blue', // 'ice-blue' | 'silver'
  autoHideEdge: true,
  windowPosition: null // { x, y }
};

function createDefaultData() {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    groups: DEFAULT_GROUPS.map((g) => ({ ...g })),
    items: []
  };
}

function normalizePathKey(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  return filePath.trim().replace(/\//g, '\\').toLowerCase();
}

function createId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

class DeskBoxStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        const base = createDefaultData();
        const groups = Array.isArray(parsed.groups) && parsed.groups.length > 0
          ? parsed.groups
          : base.groups;
        if (!groups.some((g) => g.id === 'all')) {
          groups.unshift({ id: 'all', name: '全部', builtin: true });
        }
        return {
          version: 1,
          settings: { ...base.settings, ...(parsed.settings || {}) },
          groups,
          items: Array.isArray(parsed.items) ? parsed.items : []
        };
      }
    } catch (err) {
      console.error('[DeskBoxStore] Failed to load data, using defaults:', err.message);
    }
    return createDefaultData();
  }

  save() {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
      return true;
    } catch (err) {
      console.error('[DeskBoxStore] Failed to save data:', err.message);
      return false;
    }
  }

  getState() {
    return {
      settings: { ...this.data.settings },
      groups: this.data.groups.map((g) => ({ ...g })),
      items: this.data.items.map((item) => ({ ...item }))
    };
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.getState();
    const next = { ...this.data.settings, ...patch };
    if ('discOpacity' in patch) {
      next.discOpacity = Number.isFinite(patch.discOpacity)
        ? Math.min(1, Math.max(0, patch.discOpacity))
        : this.data.settings.discOpacity;
    }
    this.data.settings = next;
    this.save();
    return this.getState();
  }

  addGroup(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return { state: this.getState(), error: '分组名称不能为空' };
    if (this.data.groups.some((g) => g.name === trimmed)) {
      return { state: this.getState(), error: '已存在同名分组' };
    }
    const group = {
      id: createId('grp'),
      name: trimmed.slice(0, 16),
      builtin: false
    };
    this.data.groups.push(group);
    this.save();
    return { state: this.getState(), group };
  }

  renameGroup(groupId, name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return { state: this.getState(), error: '分组名称不能为空' };
    const target = this.data.groups.find((g) => g.id === groupId);
    if (!target || target.builtin) {
      return { state: this.getState(), error: '该分组不可重命名' };
    }
    target.name = trimmed.slice(0, 16);
    this.save();
    return { state: this.getState(), group: { ...target } };
  }

  deleteGroup(groupId) {
    const target = this.data.groups.find((g) => g.id === groupId);
    if (!target || target.builtin) {
      return { state: this.getState(), error: '默认分组不可删除' };
    }
    this.data.groups = this.data.groups.filter((g) => g.id !== groupId);
    // Items in deleted group remain in "all" (groupId cleared)
    this.data.items = this.data.items.map((item) =>
      item.groupId === groupId ? { ...item, groupId: 'frequent' } : item
    );
    this.save();
    return { state: this.getState() };
  }

  addItems(entries, defaultGroupId = 'frequent') {
    if (!Array.isArray(entries) || entries.length === 0) {
      return { state: this.getState(), addedCount: 0, skippedCount: 0 };
    }
    const existingKeys = new Set(this.data.items.map((i) => normalizePathKey(i.path)));
    const validGroupIds = new Set(this.data.groups.map((g) => g.id));
    const fallbackGroup = validGroupIds.has(defaultGroupId) && defaultGroupId !== 'all'
      ? defaultGroupId
      : (this.data.groups.find((g) => !g.builtin)?.id || 'all');

    let addedCount = 0;
    let skippedCount = 0;
    const addedItems = [];

    for (const entry of entries) {
      if (!entry || !entry.path) {
        skippedCount += 1;
        continue;
      }
      const key = normalizePathKey(entry.path);
      if (existingKeys.has(key)) {
        skippedCount += 1;
        continue;
      }
      existingKeys.add(key);
      const groupId = entry.groupId && validGroupIds.has(entry.groupId) && entry.groupId !== 'all'
        ? entry.groupId
        : fallbackGroup;
      const newItem = {
        id: createId('app'),
        name: String(entry.name || path.basename(entry.path)).trim() || '未命名应用',
        path: entry.path,
        vaultPath: entry.vaultPath || null,
        targetPath: entry.targetPath || entry.path,
        ext: entry.ext || path.extname(entry.path).toLowerCase(),
        isDirectory: Boolean(entry.isDirectory),
        groupId,
        iconDataUrl: entry.iconDataUrl || null,
        iconReviewed: !!entry.iconDataUrl,
        customIcon: false,
        addedAt: Date.now(),
        launchCount: 0,
        lastLaunchedAt: null
      };
      this.data.items.push(newItem);
      addedItems.push({ ...newItem });
      addedCount += 1;
    }

    if (addedCount > 0) {
      this.save();
    }
    return { state: this.getState(), addedCount, skippedCount, addedItems };
  }

  updateItem(itemId, patch) {
    const item = this.data.items.find((i) => i.id === itemId);
    if (!item) return { state: this.getState(), error: '未找到该图标' };
    if (typeof patch.name === 'string' && patch.name.trim()) {
      item.name = patch.name.trim().slice(0, 48);
    }
    if (typeof patch.groupId === 'string') {
      item.groupId = patch.groupId;
    }
    if (typeof patch.iconDataUrl === 'string' || patch.iconDataUrl === null) {
      item.iconDataUrl = patch.iconDataUrl;
      if (typeof patch.customIcon === 'boolean') item.customIcon = patch.customIcon;
    }
    this.save();
    return { state: this.getState(), item: { ...item } };
  }

  // Keep launch paths, ordering, user names and any concurrent edits intact.
  applyIconRefresh(snapshot, images, mode) {
    const prior = new Map(snapshot.map(v => [v.id, v]));
    const next = [];
    let changed = 0, unchanged = 0, missing = 0;
    for (const item of this.data.items) {
      const old = prior.get(item.id);
      if (!old || old.iconDataUrl !== item.iconDataUrl || old.customIcon !== item.customIcon ||
          (mode !== 'one' && item.customIcon)) {
        next.push(item);
        continue;
      }
      const url = images.get(item.id);
      if (!url || !url.startsWith('data:image/png;base64,')) {
        next.push(item);
        missing++;
        continue;
      }
      if (item.iconDataUrl === url && !item.customIcon) {
        next.push(item);
        unchanged++;
      } else {
        next.push({ ...item, iconDataUrl: url, customIcon: false, iconReviewed: true });
        changed++;
      }
    }
    if (changed) {
      try {
        const backup = path.join(path.dirname(this.filePath), 'deskbox-data.before-iconfix.json');
        if (fs.existsSync(this.filePath) && !fs.existsSync(backup)) {
          fs.copyFileSync(this.filePath, backup, fs.constants.COPYFILE_EXCL);
        }
      } catch {
        return { ok: false, error: '备份失败，已保留原图标' };
      }
      const previous = this.data.items;
      this.data.items = next;
      if (!this.save()) {
        this.data.items = previous;
        return { ok: false, error: '保存失败，已保留原图标' };
      }
    }
    return { ok: true, refreshedCount: changed, unchanged, missing, state: this.getState() };
  }

  removeItem(itemId) {
    const before = this.data.items.length;
    this.data.items = this.data.items.filter((i) => i.id !== itemId);
    if (this.data.items.length !== before) {
      this.save();
    }
    return { state: this.getState() };
  }

  clearAllItems() {
    const removedCount = this.data.items.length;
    if (removedCount > 0) {
      this.data.items = [];
      this.save();
    }
    return { state: this.getState(), removedCount };
  }

  reorderItems(orderedIds) {
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      return { state: this.getState() };
    }
    const map = new Map(this.data.items.map((item) => [item.id, item]));
    const reordered = [];
    for (const id of orderedIds) {
      if (map.has(id)) {
        reordered.push(map.get(id));
        map.delete(id);
      }
    }
    for (const leftover of map.values()) {
      reordered.push(leftover);
    }
    this.data.items = reordered;
    this.save();
    return { state: this.getState() };
  }

  recordLaunch(itemId) {
    const item = this.data.items.find((i) => i.id === itemId);
    if (!item) return this.getState();
    item.launchCount = (item.launchCount || 0) + 1;
    item.lastLaunchedAt = Date.now();
    this.save();
    return this.getState();
  }
}

module.exports = {
  DeskBoxStore,
  DEFAULT_GROUPS,
  DEFAULT_SETTINGS,
  normalizePathKey
};
