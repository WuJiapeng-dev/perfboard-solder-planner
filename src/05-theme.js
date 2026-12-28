/* ==========================================================================
   05 · 主题：界面明暗、板面配色
   ========================================================================== */

/* 板面配色：画布 SVG 用到的颜色全部从这里取，主画布、缩略图、导出、打印共用一套 */
const BOARD_LOOKS = {
  light: {
    name: '浅灰白', dark: false,
    face: ['#f5f7f4', '#e9ede8'], back: ['#f1f4f0', '#e6eae5'], side: '#b3bbb4', rim: '#c3cac3', gloss: 0.9,
    grid: '#8f9c93', ring: '#dfe1d9', ringEdge: '#c9cdc4', ringB: '#e0cdb8', ringBEdge: '#c6a686', hole: '#99a29b', lip: 0.8,
    ink: '#3d4a5c', halo: '#f1f4f0', accent: '#4f46e5', bad: '#dc2626', warn: '#c2740a', jumper: '#2563eb', casing: '#ffffff',
    copper: { dark: '#6f3c10', base: '#b87333', light: '#dcae74', node: '#c98a4b' }
  },
  classic: {
    name: '经典米黄', dark: false,
    face: ['#f9f2e0', '#eee1c4'], back: ['#f6ebd2', '#ecdec0'], side: '#b99c66', rim: '#c6ab76', gloss: 0.85,
    grid: '#b89f6c', ring: '#ead3b0', ringEdge: '#cfad80', ringB: '#dcae7c', ringBEdge: '#a8733f', hole: '#8d7a5c', lip: 0.7,
    ink: '#46546a', halo: '#f6eedb', accent: '#4f46e5', bad: '#dc2626', warn: '#b45309', jumper: '#2563eb', casing: '#ffffff',
    copper: { dark: '#653409', base: '#a8662a', light: '#dcae74', node: '#b97a3e' }
  },
  dark: {
    name: '深色', dark: true,
    face: ['#2e363e', '#242b32'], back: ['#2c343b', '#22282f'], side: '#101418', rim: '#4a5662', gloss: 0.07,
    grid: '#8494a5', ring: '#3a444e', ringEdge: '#4b5763', ringB: '#5a4b3d', ringBEdge: '#7d654c', hole: '#101417', lip: 0.1,
    ink: '#e3e9f0', halo: '#20262c', accent: '#a5b4fc', bad: '#ff7b72', warn: '#facc15', jumper: '#60a5fa', casing: '#0d1116',
    copper: { dark: '#5a300c', base: '#c4803f', light: '#f0c794', node: '#d6965a' }
  }
};
/* 板子外面的底色与标尺：跟界面明暗走 */
const PAPER = {
  light: { bg: '#f6f7f9', ruler: '#5b687c', tick: '#a5b0c0' },
  dark: { bg: '#14171c', ruler: '#93a0b2', tick: '#4a5563' }
};
const BOARD_THEMES = ['auto', 'light', 'classic', 'dark'];
const UI_THEMES = ['system', 'light', 'dark'];
const THEME_KEY = 'perfboard.studio.theme';

let uiTheme = 'system';
let lookOverride = null;   // 导出 / 打印时临时指定：{ look, paper }
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

const uiDark = () => uiTheme === 'dark' || (uiTheme === 'system' && !!(darkQuery && darkQuery.matches));

/** 当前板面配色的键名：auto 跟界面明暗走 */
function boardLookId() {
  if (lookOverride) return lookOverride.look;
  return state.boardTheme === 'auto' ? (uiDark() ? 'dark' : 'light') : state.boardTheme;
}
const look = () => BOARD_LOOKS[boardLookId()];
const paper = () => PAPER[lookOverride ? lookOverride.paper : uiDark() ? 'dark' : 'light'];

function applyUiTheme() {
  const dark = uiDark();
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#1a1d24' : '#ffffff';
  $$('[data-ui-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.uiTheme === uiTheme)));
}

/** 画布颜色是画进 SVG 的，换主题后整体重画一遍 */
function repaintTheme() {
  applyUiTheme();
  renderLibrary();
  renderAll();
  renderNetList();
  renderContextBar(true);
}

function setUiTheme(next) {
  uiTheme = UI_THEMES.includes(next) ? next : 'system';
  try { localStorage.setItem(THEME_KEY, uiTheme); } catch (err) { /* ignore */ }
  repaintTheme();
}

function loadUiTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (UI_THEMES.includes(v)) uiTheme = v;
  } catch (err) { /* ignore */ }
  applyUiTheme();
  if (darkQuery && darkQuery.addEventListener) {
    darkQuery.addEventListener('change', () => { if (uiTheme === 'system') repaintTheme(); });
  }
}

function setBoardTheme(next) {
  const v = BOARD_THEMES.includes(next) ? next : 'auto';
  if (v === state.boardTheme) return;
  state.boardTheme = v;
  renderLibrary();
  renderAll();
  renderNetList();
  scheduleSave();
}

/* ------------------------------ 对比度 ------------------------------ */

function hslLum(h, s, l) {
  s /= 100;
  l /= 100;
  const a = s * Math.min(l, 1 - l);
  const ch = (n) => {
    const k = (n + h / 30) % 12;
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(0) + 0.7152 * ch(8) + 0.0722 * ch(4);
}

/** 从 l 开始往压深（浅底）或提亮（深底）方向找，直到写在板面上 ≥ 4.6:1 */
function readableL(h, s, l) {
  const dark = look().dark;
  const bg = dark ? 0.037 : 0.73;   // 三套板面里最不利的底色亮度
  for (; l > 4 && l < 96; l += dark ? 1 : -1) {
    const v = hslLum(h, s, l);
    if ((Math.max(v, bg) + 0.05) / (Math.min(v, bg) + 0.05) >= 4.6) break;
  }
  return l;
}
