function svgToDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

const SYSTEM_ENTRIES = {
  'this-pc': {
    key: 'this-pc',
    name: '此电脑',
    path: 'sys:this-pc',
    targetPath: 'shell:MyComputerFolder',
    ext: '.sys',
    isDirectory: false,
    iconDataUrl: svgToDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <defs><linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#2563eb"/></linearGradient></defs>
      <rect x="6" y="8" width="36" height="24" rx="4" fill="url(#g1)" stroke="#e0f2fe" stroke-width="2"/>
      <rect x="19" y="34" width="10" height="4" rx="1" fill="#cbd5e1"/>
      <rect x="14" y="38" width="20" height="3" rx="1.5" fill="#94a3b8"/>
    </svg>`)
  },
  'recycle-bin': {
    key: 'recycle-bin',
    name: '回收站',
    path: 'sys:recycle-bin',
    targetPath: 'shell:RecycleBinFolder',
    ext: '.sys',
    isDirectory: false,
    iconDataUrl: svgToDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <rect x="11" y="13" width="26" height="28" rx="4" fill="#334155" stroke="#cbd5e1" stroke-width="2"/>
      <path d="M8 13h32M18 8h12a2 2 0 0 1 2 2v3H16v-3a2 2 0 0 1 2-2z" stroke="#e2e8f0" stroke-width="2.2" fill="none" stroke-linecap="round"/>
      <path d="M19 20v14M24 20v14M29 20v14" stroke="#94a3b8" stroke-width="2.2" stroke-linecap="round"/>
    </svg>`)
  },
  network: {
    key: 'network',
    name: '网络',
    path: 'sys:network',
    targetPath: 'shell:NetworkPlacesFolder',
    ext: '.sys',
    isDirectory: false,
    iconDataUrl: svgToDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <defs><linearGradient id="g2" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#22d3ee"/><stop offset="100%" stop-color="#3b82f6"/></linearGradient></defs>
      <circle cx="24" cy="24" r="16" fill="url(#g2)" stroke="#e0f2fe" stroke-width="2"/>
      <ellipse cx="24" cy="24" rx="7.5" ry="16" fill="none" stroke="#e0f2fe" stroke-width="1.8"/>
      <path d="M9 19h30M9 29h30" stroke="#e0f2fe" stroke-width="1.8"/>
    </svg>`)
  },
  'control-panel': {
    key: 'control-panel',
    name: '控制面板',
    path: 'sys:control-panel',
    targetPath: 'shell:ControlPanelFolder',
    ext: '.sys',
    isDirectory: false,
    iconDataUrl: svgToDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <rect x="7" y="9" width="34" height="30" rx="5" fill="#1e293b" stroke="#94a3b8" stroke-width="2"/>
      <path d="M14 19h20M14 29h20" stroke="#64748b" stroke-width="2.6" stroke-linecap="round"/>
      <circle cx="20" cy="19" r="3.5" fill="#38bdf8"/>
      <circle cx="29" cy="29" r="3.5" fill="#a5f3fc"/>
    </svg>`)
  },
  settings: {
    key: 'settings',
    name: '系统设置',
    path: 'sys:settings',
    targetPath: 'ms-settings:',
    ext: '.sys',
    isDirectory: false,
    iconDataUrl: svgToDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <circle cx="24" cy="24" r="16" fill="#1e293b" stroke="#cbd5e1" stroke-width="2"/>
      <circle cx="24" cy="24" r="5.5" fill="none" stroke="#38bdf8" stroke-width="2.8"/>
      <path d="M24 12v4M24 32v4M12 24h4M32 24h4M15.5 15.5l2.8 2.8M29.7 29.7l2.8 2.8M32.5 15.5l-2.8 2.8M18.3 29.7l-2.8 2.8" stroke="#e2e8f0" stroke-width="2.4" stroke-linecap="round"/>
    </svg>`)
  }
};

function resolveSystemEntries(keys) {
  if (!Array.isArray(keys)) return [];
  return keys
    .map((k) => SYSTEM_ENTRIES[k])
    .filter(Boolean)
    .map((entry) => ({ ...entry }));
}

module.exports = {
  SYSTEM_ENTRIES,
  resolveSystemEntries
};
