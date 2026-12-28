/* ==========================================================================
   00 · 核心：常量、工具、元件库定义、状态、几何
   ========================================================================== */

const APP_VERSION = 1;
const STORE_KEY = 'perfboard.studio.v1';
const HINT_KEY = 'perfboard.studio.hint';
const RAIL_KEY = 'perfboard.studio.sideRail';
const PITCH = 26;
const MX = 34;          // 画布左右留白（含行号）
const MY = 30;          // 画布上下留白（含列号）
const PAD_R = 7.4;
const HOLE_R = 3.15;
const MIN_COLS = 4, MAX_COLS = 250;
const MIN_ROWS = 4, MAX_ROWS = 100;
const HISTORY_LIMIT = 40;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[m]));
const padKey = (x, y) => x + ',' + y;
const parseKey = (k) => {
  const [x, y] = String(k).split(',').map(Number);
  return { x, y };
};
let uidSeq = 0;
const uid = (p = 'u') => p + (++uidSeq).toString(36) + Math.random().toString(36).slice(2, 5);

function px(x) { return MX + (x + 0.5) * PITCH; }
function py(y) { return MY + (y + 0.5) * PITCH; }
function gridW() { return MX * 2 + state.cols * PITCH; }
function gridH() { return MY * 2 + state.rows * PITCH; }

/* ------------------------------ 走线配色（唯一取色出口） ------------------------------
   固定调色板：[色相, 饱和度, 浅板面明度, 深板面明度]。前 8 个彼此差别最大，先用完再用后面的。
   任意两色的色相差 ≥ 26° 或明度差 ≥ 12%；三套板面上每个颜色对底色都 ≥ 3:1。 */
const NET_PALETTE = [
  [222, 82, 52, 62], [358, 78, 50, 58], [136, 75, 32, 48], [285, 66, 52, 66],
  [26, 95, 41, 54], [190, 95, 33, 44], [322, 78, 48, 60], [75, 80, 21, 44],
  [258, 72, 62, 67], [48, 95, 28, 67], [345, 85, 35, 74], [163, 95, 24, 62],
  [206, 85, 20, 75], [240, 60, 38, 80], [100, 60, 34, 62], [300, 70, 35, 80]
];
const MAIN_COLORS = 8;
let netSlots = new Map();     // 网络名 → 色板项
let looseSlots = new Map();   // 没有网络的焊锡线 uid → 色板项

/** 网络按名字挑固定位置，被占用才顺延；没网络的线按先后顺序用剩下的颜色。
    只由当前布局决定，刷新、导入后不变，不用写进存档 */
function refreshNetColors() {
  const names = new Set();
  Object.values(state.pads).forEach((p) => { if (p.net) names.add(p.net); });
  state.traces.forEach((t) => { if (t.net) names.add(t.net); });
  const used = new Set();
  const total = NET_PALETTE.length;
  netSlots = new Map(Array.from(names).sort().map((name) => {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    let slot = h % MAIN_COLORS;
    if (used.size < total) {
      const range = used.size < MAIN_COLORS ? MAIN_COLORS : total;
      while (used.has(slot)) slot = (slot + 1) % range;
    }
    used.add(slot);
    return [name, NET_PALETTE[slot]];
  }));
  const free = NET_PALETTE.filter((c, i) => !used.has(i));
  const pool = free.length ? free : NET_PALETTE;
  looseSlots = new Map(state.traces.filter((t) => t.kind === 'solder' && !t.net)
    .map((t, i) => [t.uid, pool[i % pool.length]]));
}
function netSlot(net) {
  if (!netSlots.has(net)) refreshNetColors();
  return netSlots.get(net) || NET_PALETTE[0];
}
const hsl = (h, s, l) => `hsl(${h} ${s}% ${l}%)`;
const slotL = ([, , light, dark]) => (look().dark ? dark : light);
const slotColor = (c) => hsl(c[0], c[1], slotL(c));
const slotDark = (c) => hsl(c[0], Math.min(c[1], 70), Math.round(slotL(c) * 0.55));
const netColor = (net) => slotColor(netSlot(net));
const netColorDark = (net) => slotDark(netSlot(net));
/** 直接写在板面上的网络名文字用，保证小字对比度 */
function netColorText(net) {
  const c = netSlot(net);
  return hsl(c[0], c[1], readableL(c[0], c[1], slotL(c)));
}

/* ------------------------------ 元件库定义 ------------------------------ */

function dipPins(per, h) {
  // 标准 DIP 俯视、缺口朝上（竖放）：左列自上而下 1..N，右列自下而上 N+1..2N。
  // 横放时等价于「下排自左向右 1..N，上排自右向左 N+1..2N」，与数码管/点阵同一方向。
  const pins = [];
  for (let i = 0; i < per; i++) pins.push({ dx: i, dy: h - 1, num: i + 1 });
  for (let i = 0; i < per; i++) pins.push({ dx: per - 1 - i, dy: 0, num: per + i + 1 });
  return pins;
}
function rowPins(n, w, h, bottom) {
  const pins = [];
  for (let i = 0; i < n; i++) pins.push({ dx: i, dy: bottom ? h - 1 : 0, num: i + 1 });
  for (let i = 0; i < n; i++) pins.push({ dx: w - 1 - i, dy: bottom ? 0 : h - 1, num: n + i + 1 });
  return pins;
}

const LIB = [];

function addLib(o) { LIB.push(o); return o; }

/** 单排引脚：从 (x0, y) 起每隔 step 一脚 */
function linePins(n, y = 0, labels = [], step = 1, x0 = 0) {
  return Array.from({ length: n }, (_, i) => ({ dx: x0 + i * step, dy: y, num: i + 1, ...(labels[i] ? { label: labels[i] } : {}) }));
}
/** 双排针：每行 2 脚，自左向右、自上而下编号 */
function pairPins(rows) {
  return Array.from({ length: rows * 2 }, (_, i) => ({ dx: i % 2, dy: i >> 1, num: i + 1 }));
}
const lib = (group, id, name, kind, prefix, w, h, pins, note) => addLib({ id, group, name, kind, prefix, w, h, pins, note });

lib('基础', 'resistor', '电阻', 'resistor', 'R', 5, 1, linePins(2, 0, [], 4), '1/4W 色环电阻卧装，脚距约 10mm');
lib('基础', 'cap', '无极性电容', 'cap', 'C', 2, 1, linePins(2), '瓷片 / 薄膜电容，2.54mm 脚距');
lib('基础', 'ecap', '电解电容', 'ecap', 'C', 2, 1, linePins(2, 0, ['+', '−']), '长脚为正极，色带一侧为负极');
lib('基础', 'crystal', '晶振', 'crystal', 'X', 3, 1, linePins(2, 0, [], 2), '两脚之间空 1 格（HC-49S）');
lib('基础', 'trimmer', '微调电位器', 'trimmer', 'RP', 3, 2, linePins(3, 1), '3296 蓝白款，2 脚为滑动端');
lib('基础', 'pot', '旋转电位器', 'pot', 'RP', 3, 3, linePins(3, 2), '底部一排 3 脚，2 脚为滑动端');
lib('基础', 'tact', '轻触按键', 'tact', 'SW', 3, 3, [[0, 0], [2, 0], [0, 2], [2, 2]].map(([dx, dy], i) => ({ dx, dy, num: i + 1 })), '6×6 轻触键，四角引脚（按网格折算）');
lib('基础', 'buzzer', '有源蜂鸣器', 'buzzer', 'BZ', 2, 1, linePins(2, 0, ['+', '−']), '外壳比占格大，周围请留空');
lib('基础', 'twopin', '两脚元件', 'twopin', 'E', 2, 1, linePins(2), '通用两脚元件，脚距 1 格');

lib('半导体', 'diode', '二极管', 'diode', 'D', 4, 1, linePins(2, 0, ['A', 'K'], 3), '1N4148、1N4007 等，色环端为 K');
lib('半导体', 'led', 'LED', 'led', 'D', 2, 1, linePins(2, 0, ['A', 'K']), '5mm / 3mm 圆头通用，长脚为正极 A');
lib('半导体', 'led2', '双色 LED', 'led2', 'D', 3, 1, linePins(3, 0, ['R', 'COM', 'G']), '共阴 / 共阳通用，中间为公共端');
lib('半导体', 'ledrgb', 'RGB LED', 'ledrgb', 'D', 4, 1, linePins(4, 0, ['R', 'COM', 'G', 'B']), '4 脚，常见为共阴，最长脚为公共端');
lib('半导体', 'to92', '三极管（TO-92）', 'to92', 'Q', 3, 1, linePins(3, 0, ['E', 'B', 'C']), 'S8050、S8550、S9013、2N3904 等；2N2222 等请核对脚序');
lib('半导体', 'to220', '功率管 / 稳压管（TO-220）', 'to220', 'Q', 3, 3, linePins(3, 2, ['G', 'D', 'S']), 'IRF540 为 G/D/S；7805 对应 IN/GND/OUT；三极管为 B/C/E');

[
  [4, 'PC817 等光耦'], [6, '4N25、4N35 等光耦'], [8, 'NE555、LM358 等'], [14, '74HC00、LM324 等'],
  [16, '74HC595、CD4017 等'], [18, 'ULN2803、PIC16F84 等'], [20, 'ATtiny2313、74HC245 等'],
  [28, '窄体：ATmega8 / 328P、STC15 等单片机'], [40, '宽体：51 / STC89C52、ATmega16 等单片机']
].forEach(([n, use]) => {
  const h = n === 40 ? 7 : 4;
  lib('芯片', 'dip' + n, `DIP-${n} 芯片`, 'dip', 'U', n / 2, h, dipPins(n / 2, h), use);
});

lib('显示', 'seg10', '数码管（10 脚）', 'seg', 'DP', 5, 6, rowPins(5, 5, 6, true), '上下各 5 脚，单位数码管');
lib('显示', 'matrix16', '点阵（16 脚）', 'matrix', 'MX', 8, 8, rowPins(8, 8, 8, true), '8×8 点阵，上下各 8 脚');
lib('显示', 'matrix20', '点阵（20 脚）', 'matrix', 'MX', 10, 8, rowPins(10, 10, 8, true), '上下各 10 脚的点阵');

lib('接插件', 'header4', '排针', 'header', 'J', 4, 1, linePins(4), '单排，编辑里可直接填针数');
lib('接插件', 'header2x4', '双排针', 'header2', 'J', 2, 4, pairPins(4), '2 列 × 4 行，行距 1 格');
lib('接插件', 'dipsw4', '拨码开关（4 位）', 'dipsw', 'SW', 4, 4, dipPins(4, 4), '上下各 4 脚，上下相对的为一组');
lib('接插件', 'term2', '接线端子 2P', 'term', 'J', 3, 2, linePins(2, 1, [], 2), '脚距 2 格 ≈ 5.08mm');

const LIB_BY_ID = Object.fromEntries(LIB.map((d) => [d.id, d]));

/** 元件的当前定义：内置元件叠加用户修改，自定义元件直接取 customDefs */
function getDef(id) {
  const base = LIB_BY_ID[id];
  if (base) return state.libOverrides[id] ? { ...base, ...state.libOverrides[id] } : base;
  const d = state.customDefs.find((x) => x.id === id);
  return d ? { ...d, kind: 'custom', prefix: 'U' } : null;
}
function specText(d) {
  const gap = d.kind === 'resistor' && d.h === 1 && d.pins.length === 2 ? Math.abs(d.pins[1].dx - d.pins[0].dx) - 1 : 0;
  return `${d.h === 1 ? d.w : d.w + '×' + d.h} 格 · ${d.pins.length} 脚${gap > 0 ? ` · 中间空 ${gap} 格` : ''}`;
}

/* ------------------------------ 状态 ------------------------------ */

function freshState(cols = 30, rows = 20) {
  return {
    v: APP_VERSION,
    cols: clamp(cols, MIN_COLS, MAX_COLS),
    rows: clamp(rows, MIN_ROWS, MAX_ROWS),
    components: [],
    traces: [],
    pads: {},
    customDefs: [],
    libOverrides: {},   // 用户改过的内置元件：{ 元件 id: { name, w, h, pins } }
    bg: { data: '', opacity: 0.35 },
    compOpacity: 100,   // 元件不透明度 0-100
    sideBg: true,       // 侧板是否叠加底板图
    viewMode: 'front',  // front = 正面俯视接线图 / back = 背面焊锡走线
    solderColor: 'multi', // multi = 多彩 / net = 只给有网络的线分色 / copper = 统一铜色
    boardTheme: 'auto', // auto = 跟界面明暗 / light = 浅灰白 / classic = 经典米黄 / dark = 深色
    showRefs: true,     // 显示位号
    showPins: true,     // 显示引脚编号
    keepouts: []        // 定位孔 / 禁布区：{ uid, x, y, w, h }
  };
}

let state = freshState();

/* 交互状态（渲染与操作共享） */
let tool = 'select';
let selection = null;      // 单选或多选，结构见 25-edit.js
let draft = null;          // 正在绘制的走线
let placing = null;        // 正在放置的元件定义
let hoverGhost = null;     // 放置/拖拽预览
let drag = null;           // 拖拽会话
let highlightNet = null;   // 高亮的网络名
let lastRename = null;     // 最近一次网络重命名：{ snap, highlight }
let zoom = 1;
let padMode = 'add';
let padNet = '';
let coachDismissed = false;
let conflictList = [];
let locateMark = null;     // 检查结果定位标记 { x, y }，纯界面状态，不进存档
let locateTimer = null;

const history = { undo: [], redo: [] };

function snapshot() { return JSON.stringify(state); }

function pushUndo(snap) {
  history.undo.push(snap == null ? snapshot() : snap);
  if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
  history.redo.length = 0;
  syncHistoryUI();
}

function undo() {
  if (!history.undo.length) return;
  const cur = snapshot();
  const prev = history.undo.pop();
  history.redo.push(cur);
  applyState(JSON.parse(prev), { silent: true });
  // 撤销网络重命名时，把当时的高亮也还原
  if (lastRename && lastRename.snap === prev && lastRename.highlight) {
    highlightNet = lastRename.highlight;
    renderNetList();
    renderOverlay();
  }
  syncHistoryUI();
  scheduleSave();
  toast('已撤销上一步');
}

function redo() {
  if (!history.redo.length) return;
  const cur = snapshot();
  const next = history.redo.pop();
  history.undo.push(cur);
  applyState(JSON.parse(next), { silent: true });
  syncHistoryUI();
  scheduleSave();
  toast('已重做');
}

/* ------------------------------ 规范化 ------------------------------ */

function normNet(v) {
  return String(v == null ? '' : v).trim().slice(0, 24);
}

/** 引脚表规范化：去重、裁到范围内，没有编号的补上最小可用编号 */
function normalizePins(list, w, h) {
  const seen = new Set(), nums = new Set();
  const pins = (Array.isArray(list) ? list : [])
    .filter((p) => p && Number.isFinite(p.dx) && Number.isFinite(p.dy))
    .map((p) => ({ dx: p.dx | 0, dy: p.dy | 0, num: p.num | 0, label: p.label == null ? undefined : String(p.label).slice(0, 6) }))
    .filter((p) => {
      const k = padKey(p.dx, p.dy);
      if (p.dx < 0 || p.dy < 0 || p.dx >= w || p.dy >= h || seen.has(k)) return false;
      seen.add(k);
      if (p.num < 1 || nums.has(p.num)) p.num = 0;
      else nums.add(p.num);
      return true;
    });
  pins.forEach((p) => {
    if (p.num) return;
    p.num = freeNum(nums);
    nums.add(p.num);
  });
  return pins;
}
function freeNum(nums) {
  let n = 1;
  while (nums.has(n)) n++;
  return n;
}
function normalizeDef(d) {
  if (!d || typeof d !== 'object') return null;
  const w = clamp(parseInt(d.w, 10) || 1, 1, 50);
  const h = clamp(parseInt(d.h, 10) || 1, 1, 50);
  return { name: String(d.name || '自定义元件').slice(0, 24), w, h, pins: normalizePins(d.pins, w, h) };
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // 没有 libOverrides 字段的是旧版存档，需要做规格迁移
  const legacy = !raw.libOverrides || typeof raw.libOverrides !== 'object';
  const cols = clamp(parseInt(raw.cols, 10) || 30, MIN_COLS, MAX_COLS);
  const rows = clamp(parseInt(raw.rows, 10) || 20, MIN_ROWS, MAX_ROWS);
  const out = freshState(cols, rows);

  if (Number.isFinite(Number(raw.compOpacity))) {
    out.compOpacity = clamp(Math.round(Number(raw.compOpacity)), 0, 100);
  }
  if (typeof raw.sideBg === 'boolean') out.sideBg = raw.sideBg;
  // 旧版只有「按网络 / 铜色」两档，'net' 是当时的默认值，按新的默认「多彩」处理
  out.solderColor = raw.solderColor === 'copper' || (raw.solderColor === 'net' && !legacy) ? raw.solderColor : 'multi';
  if (['light', 'classic', 'dark'].includes(raw.boardTheme)) out.boardTheme = raw.boardTheme;
  if (typeof raw.showRefs === 'boolean') out.showRefs = raw.showRefs;
  if (typeof raw.showPins === 'boolean') out.showPins = raw.showPins;
  if (Array.isArray(raw.keepouts)) {
    out.keepouts = raw.keepouts.map((k) => {
      if (!k || typeof k !== 'object' || ![k.x, k.y, k.w, k.h].every(Number.isFinite)) return null;
      const x = k.x | 0, y = k.y | 0, w = k.w | 0, h = k.h | 0;
      return x < 0 || y < 0 || w < 1 || h < 1 || x + w > cols || y + h > rows ? null : { uid: String(k.uid || uid('k')), x, y, w, h };
    }).filter(Boolean);
  }
  if (Array.isArray(raw.customDefs)) {
    out.customDefs = raw.customDefs.map((d) => {
      const def = normalizeDef(d);
      return def && { id: String(d.id || uid('def')), ...def };
    }).filter(Boolean);
  }
  if (!legacy) {
    LIB.forEach(({ id }) => {
      const def = Object.prototype.hasOwnProperty.call(raw.libOverrides, id) ? normalizeDef(raw.libOverrides[id]) : null;
      if (def && def.pins.length) out.libOverrides[id] = def;
    });
  }

  if (Array.isArray(raw.components)) {
    out.components = raw.components.map((c) => {
      if (!c || typeof c !== 'object') return null;
      const baseW = parseInt(c.baseW, 10);
      const baseH = parseInt(c.baseH, 10);
      if (!Number.isFinite(baseW) || !Number.isFinite(baseH) || baseW < 1 || baseH < 1) return null;
      if (!Array.isArray(c.basePins)) return null;
      const basePins = normalizePins(c.basePins, baseW, baseH);
      const comp = {
        uid: String(c.uid || uid('c')),
        name: String(c.name || '元件').slice(0, 24),
        ref: String(c.ref || '').slice(0, 8),
        kind: String(c.kind || 'custom'),
        libId: String(c.libId || ''),
        baseW, baseH, basePins,
        x: parseInt(c.x, 10) || 0,
        y: parseInt(c.y, 10) || 0,
        rot: ((parseInt(c.rot, 10) || 0) % 360 + 360) % 360,
        occupy: !!c.occupy
      };
      const g = compGeomFor(comp);
      if (!g || comp.x < 0 || comp.y < 0 || comp.x + g.w > cols || comp.y + g.h > rows) return null;
      return comp;
    }).filter(Boolean);
  }

  if (raw.pads && typeof raw.pads === 'object') {
    Object.entries(raw.pads).forEach(([k, p]) => {
      if (!p || typeof p !== 'object') return;
      const { x, y } = parseKey(k);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= cols || y >= rows) return;
      out.pads[k] = {
        net: normNet(p.net),
        source: p.source === 'pin' ? 'pin' : 'manual',
        owner: p.owner ? String(p.owner) : '',
        pin: p.pin == null ? undefined : (p.pin | 0)
      };
    });
  }

  if (Array.isArray(raw.traces)) {
    out.traces = raw.traces.map((t) => {
      if (!t || !Array.isArray(t.pts)) return null;
      const pts = t.pts
        .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ x: clamp(p.x | 0, 0, cols - 1), y: clamp(p.y | 0, 0, rows - 1) }));
      if (pts.length < 2) return null;
      return {
        uid: String(t.uid || uid('t')),
        kind: t.kind === 'jumper' ? 'jumper' : 'solder',
        pts,
        net: normNet(t.net),
        auto: !!t.auto
      };
    }).filter(Boolean);
  }

  if (raw.bg && typeof raw.bg === 'object') {
    out.bg = {
      data: typeof raw.bg.data === 'string' && raw.bg.data.slice(0, 11).startsWith('data:image/') ? raw.bg.data : '',
      opacity: clamp(Number(raw.bg.opacity), 0, 1) || 0
    };
    if (!out.bg.data) out.bg.opacity = 0.35;
  }

  // 旧存档没有 viewMode：已有走线就按背面打开，否则正面
  out.viewMode = raw.viewMode === 'front' || raw.viewMode === 'back'
    ? raw.viewMode
    : (out.traces.length ? 'back' : 'front');

  // 旧版自定义元件刷新后会丢引脚编号，按位置把焊盘重新对上
  out.components.forEach((c) => compAbsPins(c).forEach((p) => {
    const pad = out.pads[padKey(p.x, p.y)];
    if (pad && pad.owner === c.uid && pad.pin == null) pad.pin = p.num;
  }));

  if (legacy) {
    // 旧存档的 DIP 还是旧编号方向：按引脚号把引脚和焊盘一起迁到新位置
    migrateLegacyDipPins(out);
    migrateLegacyResistors(out);
  }

  return out;
}

/** 旧版 DIP 引脚方向迁移：保持每个引脚号的网络，只把引脚/焊盘挪到正确位置 */
function migrateLegacyDipPins(st) {
  st.components.forEach((c) => {
    if (c.kind !== 'dip' || !Array.isArray(c.basePins) || !c.basePins.length) return;
    const next = dipPins(c.baseW, c.baseH);
    const same = next.every((np) => {
      const op = c.basePins.find((p) => p.num === np.num);
      return op && op.dx === np.dx && op.dy === np.dy;
    });
    if (same) return;
    const oldG = compGeomFor({ ...c, basePins: c.basePins });
    const newG = compGeomFor({ ...c, basePins: next });
    const moves = [];
    newG.pins.forEach((np) => {
      const op = oldG.pins.find((q) => q.num === np.num);
      if (!op) return;
      const oldKey = padKey(c.x + op.dx, c.y + op.dy);
      const newKey = padKey(c.x + np.dx, c.y + np.dy);
      const pad = st.pads[oldKey];
      if (!pad || (pad.owner && pad.owner !== c.uid)) return;
      moves.push({ oldKey, newKey, pad, num: np.num });
    });
    // 先全部取下再写入，避免引脚互换位置时互相覆盖
    moves.forEach((m) => { delete st.pads[m.oldKey]; });
    moves.forEach((m) => {
      if (!st.pads[m.newKey]) {
        st.pads[m.newKey] = { net: m.pad.net || '', source: 'pin', owner: c.uid, pin: m.num };
      }
    });
    c.basePins = next;
  });
}

/** 旧版电阻占 6 格，新规格 5 格：2 脚内移一格，网络跟着走，接到旧孔位的走线补一段过去 */
function migrateLegacyResistors(st) {
  st.components.forEach((c) => {
    if (c.kind !== 'resistor' || c.libId !== 'resistor' || c.baseW !== 6 || c.baseH !== 1) return;
    const before = compAbsPins(c);
    c.baseW = 5;
    c.basePins = linePins(2, 0, [], 4);
    const after = compAbsPins(c);
    const moves = after.map((np) => {
      const op = before.find((p) => p.num === np.num);
      const key = op && padKey(op.x, op.y);
      const pad = key && st.pads[key] && st.pads[key].owner === c.uid ? st.pads[key] : null;
      return { op, np, key, net: pad ? pad.net : '', owned: !!pad };
    });
    moves.forEach((m) => { if (m.owned) delete st.pads[m.key]; });
    moves.forEach(({ op, np, net }) => {
      const k = padKey(np.x, np.y);
      const there = st.pads[k];
      st.pads[k] = { net: net || (there ? there.net : ''), source: 'pin', owner: c.uid, pin: np.num };
      if (!op || (op.x === np.x && op.y === np.y)) return;
      st.traces.forEach((t) => {
        const at = (p) => p.x === op.x && p.y === op.y;
        const to = { x: np.x, y: np.y };
        if (at(t.pts[t.pts.length - 1])) t.pts = dedupePts([...t.pts, to]);
        else if (at(t.pts[0])) t.pts = dedupePts([to, ...t.pts]);
      });
      st.traces = st.traces.filter((t) => t.pts.length > 1);
    });
  });
}

/* ------------------------------ 持久化 ------------------------------ */

let saveTimer = null;
let saveStateLabel = 'saved';
let saveFailure = '';      // 当前失败周期：'' 正常 / 'bg' 底图没存下 / 'all' 全部没存下

const SAVE_ERRORS = {
  bg: { chip: '未保存底图', msg: '底图太大，浏览器存不下：布局已保存，底图未保存。建议点「保存工程文件」备份' },
  all: { chip: '保存失败', msg: '自动保存失败：浏览器存储已满或不可用。请点「保存工程文件」备份当前布局' }
};

function scheduleSave() {
  saveStateLabel = 'saving';
  // 失败后保持错误状态，直到真正存成功
  if (!saveFailure) setSaveUI('saving');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 260);
}

function trySave(st) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(st));
    return true;
  } catch (err) {
    return false;
  }
}

/** 返回是否完整保存；同一失败周期只提示一次（从丢底图恶化为全部失败时再提示一次），手动保存每次都答复 */
function saveNow(manual) {
  clearTimeout(saveTimer);
  const failure = trySave(state) ? ''
    : state.bg.data && trySave({ ...state, bg: { ...state.bg, data: '' } }) ? 'bg' : 'all';
  const isNew = failure && failure !== saveFailure && saveFailure !== 'all';
  saveFailure = failure;
  saveStateLabel = failure ? 'error' : 'saved';
  if (!failure) {
    setSaveUI('saved');
    return true;
  }
  const e = SAVE_ERRORS[failure];
  setSaveUI('error', e.chip, e.msg);
  if (isNew || manual === true) toast(e.msg, 'error', 7000);
  return false;
}

function loadSaved() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    return normalizeState(JSON.parse(raw));
  } catch (err) {
    return null;
  }
}

function applyState(next, opts = {}) {
  state = next;
  selection = null;
  draft = null;
  placing = null;
  hoverGhost = null;
  drag = null;
  highlightNet = null;
  clearLocate();
  if (!opts.keepBg) { /* 保留传入 bg */ }
  if (!opts.silent) scheduleSave();
  renderAll();
  renderInspector();
  renderNetList();
  renderBgPanel();
  syncBoardInputs();
  if (typeof updateToolUI === 'function') updateToolUI();
  if (typeof renderLibrary === 'function') renderLibrary();
  if (typeof renderContextBar === 'function') renderContextBar(true);
  if (typeof updateCoach === 'function') updateCoach();
  if (typeof syncRailUI === 'function') syncRailUI();
  if (typeof applyViewUI === 'function') applyViewUI();
  syncHistoryUI();
}

/* ------------------------------ 几何 ------------------------------ */

function compGeomFor(c) {
  const rot = ((c.rot || 0) % 360 + 360) % 360;
  if (!c.basePins || !Array.isArray(c.basePins)) return { w: c.baseW, h: c.baseH, pins: [], rot };
  const swap = rot === 90 || rot === 270;
  const w = swap ? c.baseH : c.baseW;
  const h = swap ? c.baseW : c.baseH;
  const pins = c.basePins.map((p) => {
    let dx = p.dx, dy = p.dy;
    if (rot === 90) { dx = c.baseH - 1 - p.dy; dy = p.dx; }
    else if (rot === 180) { dx = c.baseW - 1 - p.dx; dy = c.baseH - 1 - p.dy; }
    else if (rot === 270) { dx = p.dy; dy = c.baseW - 1 - p.dx; }
    return { dx, dy, num: p.num, label: p.label != null ? p.label : String(p.num == null ? '' : p.num) };
  });
  return { w, h, pins, rot };
}

function compGeom(c) { return compGeomFor(c); }

function compAbsPins(c) {
  const g = compGeom(c);
  return g.pins.map((p) => ({ x: c.x + p.dx, y: c.y + p.dy, num: p.num, label: p.label, dx: p.dx, dy: p.dy }));
}

function compRect(c) {
  const g = compGeom(c);
  return { x: c.x, y: c.y, w: g.w, h: g.h };
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function placementValid(c, ignoreUid) {
  const g = compGeom(c);
  if (c.x < 0 || c.y < 0 || c.x + g.w > state.cols || c.y + g.h > state.rows) return false;
  const r = { x: c.x, y: c.y, w: g.w, h: g.h };
  return !state.components.some((o) => o.uid !== ignoreUid && rectsOverlap(r, { ...compRect(o) }));
}

function nextRef(prefix) {
  if (!prefix) return '';
  const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d+)$');
  let max = 0;
  state.components.forEach((c) => {
    const m = re.exec(c.ref || '');
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return prefix + (max + 1);
}

function makeComp(def, x, y, rot = 0, opts = {}) {
  const prefix = opts.occupy ? '' : (def.prefix || 'U');
  const c = {
    uid: uid('c'),
    name: opts.name || def.name || '元件',
    ref: prefix ? nextRef(prefix) : '',
    kind: def.kind || 'custom',
    libId: def.id || '',
    baseW: def.w,
    baseH: def.h,
    basePins: (def.pins || []).map((p) => ({ dx: p.dx, dy: p.dy, num: p.num, label: p.label })),
    x, y, rot,
    occupy: !!opts.occupy
  };
  if (opts.libId) c.libId = opts.libId;
  return c;
}

/* ------------------------------ 焊盘 / 网络 ------------------------------ */

function padAt(x, y) { return state.pads[padKey(x, y)]; }

function pinNetsMap(c) {
  const map = {};
  Object.values(state.pads).forEach((p) => {
    if (p.owner === c.uid) map[p.pin] = p.net;
  });
  return map;
}

function syncCompPads(c, prevNets) {
  Object.keys(state.pads).forEach((k) => {
    if (state.pads[k].owner === c.uid) delete state.pads[k];
  });
  compAbsPins(c).forEach((p) => {
    if (p.x < 0 || p.y < 0 || p.x >= state.cols || p.y >= state.rows) return;
    const k = padKey(p.x, p.y);
    const existing = state.pads[k];
    let net = '';
    if (prevNets && Object.prototype.hasOwnProperty.call(prevNets, p.num)) net = prevNets[p.num];
    else if (existing && existing.net) net = existing.net;
    state.pads[k] = { net, source: 'pin', owner: c.uid, pin: p.num };
  });
}

function removeCompPads(c) {
  Object.keys(state.pads).forEach((k) => {
    if (state.pads[k].owner === c.uid) delete state.pads[k];
  });
}

function collectNets() {
  const map = new Map();
  Object.entries(state.pads).forEach(([k, p]) => {
    if (!p.net) return;
    if (!map.has(p.net)) map.set(p.net, []);
    const { x, y } = parseKey(k);
    map.get(p.net).push({ key: k, x, y, ...p });
  });
  return Array.from(map.entries())
    .map(([name, pads]) => ({ name, pads }))
    .sort((a, b) => b.pads.length - a.pads.length || a.name.localeCompare(b.name, 'zh'));
}

/* ------------------------------ 走线几何 ------------------------------ */

function orthogonalize(points) {
  if (!points.length) return [];
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const last = out[out.length - 1];
    if (last.x === p.x || last.y === p.y) {
      if (last.x !== p.x || last.y !== p.y) out.push(p);
      continue;
    }
    // 拐角方向：在 last 处先转 90°，避免路径沿原方向继续后又折返
    let horizontalFirst = true;
    if (out.length >= 2) {
      const prev = out[out.length - 2];
      if (prev.y === last.y) horizontalFirst = false;      // 上一段是水平的 → 本段先垂直
      else if (prev.x === last.x) horizontalFirst = true;  // 上一段是垂直的 → 本段先水平
    }
    const elbow = horizontalFirst ? { x: p.x, y: last.y } : { x: last.x, y: p.y };
    out.push(elbow, p);
  }
  return out;
}

/** 去掉相邻重复点与 A-B-A 折返（保留共线折点，方便用户手动插点） */
function dedupePts(pts) {
  const out = (pts || [])
    .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: p.x, y: p.y }));
  let changed = true;
  while (changed && out.length > 1) {
    changed = false;
    for (let i = 1; i < out.length; i++) {
      if (out[i].x === out[i - 1].x && out[i].y === out[i - 1].y) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
    if (changed) continue;
    for (let i = 1; i < out.length - 1; i++) {
      const a = out[i - 1], c = out[i + 1];
      if (a.x === c.x && a.y === c.y) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

function traceHoles(t, fn) {
  const pts = t.pts;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (a.x === b.x) {
      const s = Math.min(a.y, b.y), e = Math.max(a.y, b.y);
      for (let y = s; y <= e; y++) fn(a.x, y, i, i === 0 && y === s);
    } else if (a.y === b.y) {
      const s = Math.min(a.x, b.x), e = Math.max(a.x, b.x);
      for (let x = s; x <= e; x++) fn(x, a.y, i, i === 0 && x === s);
    } else {
      const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      for (let k = 0; k <= n; k++) {
        fn(Math.round(a.x + (b.x - a.x) * k / n), Math.round(a.y + (b.y - a.y) * k / n), i, k === 0);
      }
    }
  }
}

function distToSegment(p, a, b) {
  const ax = px(a.x), ay = py(a.y), bx = px(b.x), by = py(b.y);
  const vx = bx - ax, vy = by - ay;
  const wx = p.x - ax, wy = p.y - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 ? (wx * vx + wy * vy) / len2 : 0;
  t = clamp(t, 0, 1);
  const dx = p.x - (ax + vx * t), dy = p.y - (ay + vy * t);
  return Math.hypot(dx, dy);
}

/** 实际长度（格，1 格 = 2.54 mm）：焊锡线按正交步数，飞线按折线直线距离 */
function traceGrid(t) {
  if (t.kind !== 'jumper') return traceLength(t);
  return t.pts.slice(1).reduce((n, p, i) => n + Math.hypot(p.x - t.pts[i].x, p.y - t.pts[i].y), 0);
}
const gridText = (g) => (Math.abs(g - Math.round(g)) < 1e-6 ? Math.round(g) : g.toFixed(1)) + ' 格';
const mmText = (g) => `≈ ${(g * 2.54).toFixed(1)} mm`;
const lengthText = (t) => `${gridText(traceGrid(t))} · ${mmText(traceGrid(t))}`;

/** 曼哈顿长度，自动布线打分用 */
function traceLength(t) {
  let n = 0;
  for (let i = 0; i < t.pts.length - 1; i++) {
    n += Math.abs(t.pts[i + 1].x - t.pts[i].x) + Math.abs(t.pts[i + 1].y - t.pts[i].y);
  }
  return n;
}
