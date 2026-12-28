/* ==========================================================================
   25 · 选中集、整体移动 / 旋转、走线跟随、复制粘贴
   ========================================================================== */

/* ------------------------------ 选中集 ------------------------------
   单选：{ type:'component'|'trace'|'keepout', uid } 或 { type:'pad', key }
   多选：{ type:'multi', items:[单选对象…] } */

const itemId = (it) => it.type + ':' + (it.uid || it.key);
const selItems = () => (!selection ? [] : selection.type === 'multi' ? selection.items : [selection]);
const isSelected = (it) => selItems().some((x) => itemId(x) === itemId(it));
const compById = (id) => state.components.find((c) => c.uid === id);
const traceById = (id) => state.traces.find((t) => t.uid === id);
const keepoutById = (id) => state.keepouts.find((k) => k.uid === id);

function itemExists(it) {
  if (it.type === 'component') return !!compById(it.uid);
  if (it.type === 'trace') return !!traceById(it.uid);
  if (it.type === 'keepout') return !!keepoutById(it.uid);
  return !!state.pads[it.key];
}

function makeSelection(items) {
  const seen = new Set();
  const list = items.filter((it) => itemExists(it) && !seen.has(itemId(it)) && seen.add(itemId(it)));
  return !list.length ? null : list.length === 1 ? list[0] : { type: 'multi', items: list };
}

function selectItems(items) {
  selection = makeSelection(items);
  renderOverlay();
  renderInspector();
}

function toggleSelected(it) {
  const items = selItems();
  selectItems(isSelected(it) ? items.filter((x) => itemId(x) !== itemId(it)) : [...items, it]);
}

function selectAll() {
  selectItems([
    ...state.components.map((c) => ({ type: 'component', uid: c.uid })),
    ...state.traces.map((t) => ({ type: 'trace', uid: t.uid })),
    ...state.keepouts.map((k) => ({ type: 'keepout', uid: k.uid })),
    ...Object.keys(state.pads).filter((k) => state.pads[k].source === 'manual').map((key) => ({ type: 'pad', key }))
  ]);
}

/** 框选范围（格坐标）里的对象：元件、禁布区碰到就算，走线要整条在框里 */
function itemsInRect(r) {
  const inside = (p) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;
  return [
    ...state.components.filter((c) => rectsOverlap(r, compRect(c))).map((c) => ({ type: 'component', uid: c.uid })),
    ...state.traces.filter((t) => t.pts.every(inside)).map((t) => ({ type: 'trace', uid: t.uid })),
    ...state.keepouts.filter((k) => rectsOverlap(r, k)).map((k) => ({ type: 'keepout', uid: k.uid })),
    ...Object.keys(state.pads).filter((k) => state.pads[k].source === 'manual' && inside(parseKey(k))).map((key) => ({ type: 'pad', key }))
  ];
}

/* ------------------------------ 走线跟随 ------------------------------ */

const sameHole = (a, b) => a.x === b.x && a.y === b.y;

/** 记下端点落在这些孔位上的走线。anchors: Map(孔位 → 之后用来查新位置的标识) */
function captureTraces(anchors, skip = new Set()) {
  const list = [];
  state.traces.forEach((t) => {
    if (skip.has(t.uid)) return;
    const last = t.pts[t.pts.length - 1];
    const a = anchors.get(padKey(t.pts[0].x, t.pts[0].y));
    const b = anchors.get(padKey(last.x, last.y));
    if (a || b) list.push({ uid: t.uid, pts: t.pts.map((p) => ({ ...p })), a, b });
  });
  return list;
}

/** 元件每个引脚的孔位 → { uid, num } */
function pinAnchors(comps) {
  const m = new Map();
  comps.forEach((c) => compAbsPins(c).forEach((p) => m.set(padKey(p.x, p.y), { uid: c.uid, num: p.num })));
  return m;
}
function pinPosition(ref) {
  const c = compById(ref.uid);
  const p = c && compAbsPins(c).find((q) => q.num === ref.num);
  return p ? { x: p.x, y: p.y } : null;
}

/** 去掉重复点和同一直线上的折返段 */
function tidyPts(pts) {
  const out = dedupePts(pts);
  for (let i = 1; i < out.length - 1; i++) {
    const a = out[i - 1], b = out[i], c = out[i + 1];
    const back = (a.x === b.x && b.x === c.x && (b.y - a.y) * (c.y - b.y) < 0)
      || (a.y === b.y && b.y === c.y && (b.x - a.x) * (c.x - b.x) < 0);
    if (back) {
      out.splice(i, 1);
      i = 0;
    }
  }
  return dedupePts(out);
}

/** 把走线起点挪到 n。焊锡线给出几种横平竖直的走法，挑冲突最少、最短、拐角最少的 */
function pullStart(kind, pts, n, cost) {
  const rest = pts.slice(1);
  if (kind === 'jumper') return [n, ...rest];
  const [p0, p1, p2] = pts;
  const ways = [];
  if (n.x === p1.x || n.y === p1.y) ways.push([n, ...rest]);
  // 首段平移：拐角顺着下一段滑动，不增加折点
  if (p2 && p0.y === p1.y && p1.x === p2.x) ways.push([n, { x: p1.x, y: n.y }, ...rest.slice(1)]);
  if (p2 && p0.x === p1.x && p1.y === p2.y) ways.push([n, { x: n.x, y: p1.y }, ...rest.slice(1)]);
  ways.push([n, { x: n.x, y: p1.y }, ...rest], [n, { x: p1.x, y: n.y }, ...rest]);
  const mx = Math.round((n.x + p1.x) / 2), my = Math.round((n.y + p1.y) / 2);
  ways.push([n, { x: mx, y: n.y }, { x: mx, y: p1.y }, ...rest], [n, { x: n.x, y: my }, { x: p1.x, y: my }, ...rest]);
  let best = null;
  ways.forEach((w) => {
    const way = tidyPts(w);
    const c = way.length < 2 ? 0 : cost(way) * 1000 + traceLength({ pts: way }) + way.length * 1.5;
    if (!best || c < best.c) best = { way, c };
  });
  return best.way;
}

/** 让记录下的走线跟到引脚的新位置。locate(标识) 返回新孔位，null 表示引脚没了、端点留在原地。
    返回 { moved, lost }：挪动过的走线 uid、没跟上的端点数 */
function followTraces(list, locate) {
  if (!list.length) return { moved: [], lost: 0 };
  const mine = new Set(list.map((r) => r.uid));
  const occ = new Map();
  const occupy = (t) => {
    if (t.kind === 'solder') traceHoles(t, (x, y) => {
      const k = padKey(x, y);
      if (!occ.has(k)) occ.set(k, new Set());
      occ.get(k).add(t.net);
    });
  };
  state.traces.forEach((t) => { if (!mine.has(t.uid)) occupy(t); });
  const keep = keepoutCells();
  const moved = [];
  let lost = 0;
  list.forEach((r) => {
    const t = traceById(r.uid);
    if (!t) return;
    const cost = (pts) => {
      let n = 0;
      traceHoles({ pts }, (x, y) => {
        const k = padKey(x, y), pad = state.pads[k], nets = occ.get(k);
        if (keep.has(k)) n++;
        if (pad && pad.net && pad.net !== t.net) n++;
        else if (pad && !pad.net) n += 0.2;
        if (nets) nets.forEach((v) => { if (v !== t.net) n++; });
      });
      return n;
    };
    const end = r.pts[r.pts.length - 1];
    const at = (ref) => { const p = ref && locate(ref); return p ? { x: p.x, y: p.y } : null; };
    const na = at(r.a), nb = at(r.b);
    if (r.a && !na) lost++;
    if (r.b && !nb) lost++;
    let pts = r.pts.map((p) => ({ ...p }));
    const dx = na ? na.x - pts[0].x : 0, dy = na ? na.y - pts[0].y : 0;
    const shifted = pts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    if (na && nb && nb.x - end.x === dx && nb.y - end.y === dy && shifted.every(inBoard)) {
      pts = shifted; // 两端一起平移，形状不变
    } else {
      if (na && !sameHole(na, pts[0])) pts = pullStart(t.kind, pts, na, cost);
      if (nb && !sameHole(nb, end) && pts.length > 1) pts = pullStart(t.kind, pts.reverse(), nb, cost).reverse();
    }
    // 两端落到同一个孔：引脚已经直接碰上，留一个零长度占位，收尾时清掉
    if (pts.length < 2) pts = [pts[0] || na || nb, pts[0] || na || nb].map((p) => ({ ...p }));
    if (JSON.stringify(pts) !== JSON.stringify(r.pts)) moved.push(t.uid);
    t.pts = pts;
    occupy(t);
  });
  return { moved, lost };
}

const dropEmptyTraces = () => {
  state.traces = state.traces.filter((t) => t.pts.length > 1 && t.pts.some((p) => !sameHole(p, t.pts[0])));
};

const conflictKeys = (list) => new Set(list.map((c) => `${c.x},${c.y},${c.reason}`));

/** 改动落定：记一步撤销、刷新；新增了冲突就明确说出来。返回新增的短路数 */
function commitEdit(snap, before, okMsg) {
  dropEmptyTraces();
  pushUndo(snap);
  afterChange();
  const fresh = conflictList.filter((c) => c.level === 'bad' && !before.has(`${c.x},${c.y},${c.reason}`));
  if (fresh.length) {
    const c = fresh[0];
    toast(`挪动后新增 ${fresh.length} 处走线冲突（第 ${c.x + 1} 列第 ${c.y + 1} 行：${c.reason}），已标红，请调整走线或撤销`, 'error', 5000);
  } else if (okMsg) toast(okMsg);
  return fresh.length;
}

/* ------------------------------ 整体移动 / 旋转 ------------------------------ */

/** 开始一次整体移动。每一步都从起点状态重新计算，来回拖不会累积变形 */
function beginMove(items) {
  const comps = items.filter((i) => i.type === 'component').map((i) => compById(i.uid)).filter(Boolean);
  const traces = items.filter((i) => i.type === 'trace').map((i) => traceById(i.uid)).filter(Boolean);
  const keeps = items.filter((i) => i.type === 'keepout').map((i) => keepoutById(i.uid)).filter(Boolean);
  const padKeys = items.filter((i) => i.type === 'pad' && state.pads[i.key]).map((i) => i.key);
  const anchors = pinAnchors(comps);
  padKeys.forEach((k) => { if (!anchors.has(k)) anchors.set(k, { pad: parseKey(k) }); });
  const rects = [
    ...comps.map(compRect), ...keeps.map((k) => ({ ...k })),
    ...padKeys.map((k) => ({ ...parseKey(k), w: 1, h: 1 })), ...traces.flatMap((t) => t.pts.map((p) => ({ ...p, w: 1, h: 1 })))
  ];
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return {
    comps: comps.map((c) => ({ c, x: c.x, y: c.y, rot: c.rot, nets: pinNetsMap(c), rect: compRect(c) })),
    traces: traces.map((t) => ({ t, pts: t.pts.map((p) => ({ ...p })) })),
    keeps: keeps.map((k) => ({ k, x: k.x, y: k.y, w: k.w, h: k.h })),
    pads: padKeys.map((k) => ({ ...parseKey(k), pad: state.pads[k] })),
    basePads: { ...state.pads },
    follow: captureTraces(anchors, new Set(traces.map((t) => t.uid))),
    before: conflictKeys(computeConflicts()),
    box: { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y },
    solo: comps.length === 1 && rects.length === 1,
    dx: 0, dy: 0, turn: 0
  };
}

/** 平移 (dx, dy)，turn = 1 时先顺时针转 90°。放不下返回 false，状态保持不变 */
function applyMove(m, dx, dy, turn = 0) {
  if (m.dx === dx && m.dy === dy && m.turn === turn) return false;
  const { box } = m;
  const spin = (p, w = 1, h = 1) => (turn && !m.solo
    ? { x: box.x + box.h - (p.y - box.y) - h + dx, y: box.y + (p.x - box.x) + dy, w: h, h: w }
    : { x: p.x + dx, y: p.y + dy, w: turn ? h : w, h: turn ? w : h });
  const fits = (r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= state.cols && r.y + r.h <= state.rows;
  const moving = new Set(m.comps.map((e) => e.c.uid));
  const others = state.components.filter((c) => !moving.has(c.uid)).map(compRect);
  const rects = m.comps.map((e) => spin(e.rect, e.rect.w, e.rect.h));
  if (!rects.every((r) => fits(r) && !others.some((o) => rectsOverlap(r, o)))) return false;
  if (!m.keeps.every((e) => fits(spin(e, e.w, e.h))) || !m.pads.every((e) => fits(spin(e)))) return false;
  if (!m.traces.every((e) => e.pts.every((p) => fits(spin(p))))) return false;

  Object.assign(m, { dx, dy, turn });
  state.pads = { ...m.basePads };
  m.pads.forEach((e) => { delete state.pads[padKey(e.x, e.y)]; });
  m.comps.forEach((e) => removeCompPads(e.c));
  m.comps.forEach((e, i) => Object.assign(e.c, { x: rects[i].x, y: rects[i].y, rot: (e.rot + (turn ? 90 : 0)) % 360 }));
  m.pads.forEach((e) => { const p = spin(e); state.pads[padKey(p.x, p.y)] = e.pad; });
  m.comps.forEach((e) => syncCompPads(e.c, e.nets));
  m.keeps.forEach((e) => Object.assign(e.k, spin(e, e.w, e.h)));
  m.traces.forEach((e) => {
    e.t.pts = e.pts.map((p) => { const q = spin(p); return { x: q.x, y: q.y }; });
    e.t.auto = false;
  });
  followTraces(m.follow, (ref) => (ref.pad ? spin(ref.pad) : pinPosition(ref)));
  // 手动焊盘的选中标识就是孔位，跟着一起换
  if (m.pads.length && selection) {
    const items = selItems().filter((i) => i.type !== 'pad');
    selection = makeSelection([...items, ...m.pads.map((e) => { const p = spin(e); return { type: 'pad', key: padKey(p.x, p.y) }; })]);
  }
  return true;
}

/** 键盘微调 / 按钮用：一次移动直接落定 */
function nudgeSelection(dx, dy) {
  const items = selItems();
  if (!items.length) return false;
  const snap = snapshot();
  const m = beginMove(items);
  if (!applyMove(m, dx, dy)) return false;
  commitEdit(snap, m.before);
  return true;
}

function rotateSelected() {
  const items = selItems();
  if (!items.some((i) => i.type !== 'pad') || (items.length === 1 && items[0].type === 'trace')) return;
  const snap = snapshot();
  const m = beginMove(items);
  // 原地转不下时往板内收一收
  const w = m.box.h, h = m.box.w;
  const inX = Math.min(0, state.cols - m.box.x - w), inY = Math.min(0, state.rows - m.box.y - h);
  if (!applyMove(m, 0, 0, 1) && !((inX || inY) && applyMove(m, inX, inY, 1))) {
    toast('旋转后放不下，先挪一点再试', 'error');
    return;
  }
  commitEdit(snap, m.before, '已旋转 90°');
}

function deleteSelection() {
  const items = selItems();
  if (!items.length) return;
  const snap = snapshot();
  const ids = (type) => new Set(items.filter((i) => i.type === type).map((i) => i.uid || i.key));
  const comps = ids('component'), traces = ids('trace'), keeps = ids('keepout');
  if (comps.size) {
    state.components.filter((c) => comps.has(c.uid)).forEach(removeCompPads);
    state.components = state.components.filter((c) => !comps.has(c.uid));
    state.traces.forEach((t) => { t.auto = false; });
  }
  state.traces = state.traces.filter((t) => !traces.has(t.uid));
  state.keepouts = state.keepouts.filter((k) => !keeps.has(k.uid));
  ids('pad').forEach((k) => { delete state.pads[k]; });
  selection = null;
  pushUndo(snap);
  afterChange();
  toast(items.length > 1 ? `已删除 ${items.length} 个对象` : '已删除');
}

/* ------------------------------ 复制 / 粘贴 ------------------------------ */

const CLIP_MARK = 'perfboard-clip';
let clip = null;          // 最近一次复制的内容
let clipShared = false;   // 是否已写进系统剪贴板

function readSelection() {
  const items = selItems();
  const pick = (type, get) => items.filter((i) => i.type === type).map((i) => get(i.uid || i.key)).filter(Boolean);
  const data = {
    app: CLIP_MARK,
    components: pick('component', compById).map((c) => ({ ...c, nets: pinNetsMap(c) })),
    traces: pick('trace', traceById),
    keepouts: pick('keepout', keepoutById),
    pads: items.filter((i) => i.type === 'pad' && state.pads[i.key]).map((i) => ({ ...parseKey(i.key), net: state.pads[i.key].net }))
  };
  const n = data.components.length + data.traces.length + data.keepouts.length + data.pads.length;
  return n ? JSON.parse(JSON.stringify(data)) : null;
}

function copySelection() {
  const data = readSelection();
  if (!data) return false;
  clip = data;
  clipShared = false;
  return true;
}

/** 剪贴板文本 → 干净的复制内容；不是本工具的内容返回 null */
function parseClip(text) {
  try {
    const raw = JSON.parse(text);
    if (!raw || raw.app !== CLIP_MARK) return null;
    // 借用工程规范化过滤掉坏数据；先按最大板子收，位置之后再找
    const pads = Object.fromEntries((raw.pads || []).map((p) => [padKey(p.x, p.y), { net: p.net, source: 'manual' }]));
    const st = normalizeState({ ...raw, cols: MAX_COLS, rows: MAX_ROWS, libOverrides: {}, customDefs: [], pads });
    const nets = new Map((raw.components || []).map((c) => [String(c && c.uid), c && c.nets]));
    const clean = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).map(([k, v]) => [k, normNet(v)]));
    const data = {
      app: CLIP_MARK, traces: st.traces, keepouts: st.keepouts,
      components: st.components.map((c) => ({ ...c, nets: clean(nets.get(c.uid)) })),
      pads: Object.entries(st.pads).map(([k, p]) => ({ ...parseKey(k), net: p.net }))
    };
    return data.components.length + data.traces.length + data.keepouts.length + data.pads.length ? data : null;
  } catch (err) {
    return null;
  }
}

/** 离原位置最近、整组都放得下的偏移；同样近时优先右下 */
function findFreeOffset(data) {
  const { cols, rows } = state;
  const body = new Set(), wire = new Set();
  occupiedCellsSet().forEach((k) => body.add(k));
  Object.keys(state.pads).forEach((k) => wire.add(k));
  state.traces.forEach((t) => {
    if (t.kind === 'solder') traceHoles(t, (x, y) => wire.add(padKey(x, y)));
    else t.pts.forEach((p) => wire.add(padKey(p.x, p.y)));
  });
  const keep = keepoutCells();
  const cells = [], holes = [];
  data.components.forEach((c) => {
    const r = compRect(c);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) cells.push([r.x + x, r.y + y]);
    compAbsPins(c).forEach((p) => holes.push([p.x, p.y]));
  });
  data.traces.forEach((t) => (t.kind === 'solder' ? traceHoles(t, (x, y) => holes.push([x, y])) : t.pts.forEach((p) => holes.push([p.x, p.y]))));
  data.pads.forEach((p) => holes.push([p.x, p.y]));
  const zone = data.keepouts.flatMap((k) => [[k.x, k.y], [k.x + k.w - 1, k.y + k.h - 1]]);
  const all = [...cells, ...holes, ...zone];
  const minX = Math.min(...all.map((p) => p[0])), maxX = Math.max(...all.map((p) => p[0]));
  const minY = Math.min(...all.map((p) => p[1])), maxY = Math.max(...all.map((p) => p[1]));
  const spots = [];
  for (let dy = -minY; dy <= rows - 1 - maxY; dy++) {
    for (let dx = -minX; dx <= cols - 1 - maxX; dx++) spots.push([Math.abs(dx) + Math.abs(dy) + (dx < 0) * 0.4 + (dy < 0) * 0.3, dx, dy]);
  }
  spots.sort((a, b) => a[0] - b[0]);
  const hit = spots.find(([, dx, dy]) => {
    // 只有禁布区时，也不要叠在原来的禁布区上
    if (data.keepouts.some((k) => state.keepouts.some((o) => rectsOverlap({ ...k, x: k.x + dx, y: k.y + dy }, o)))) return false;
    return cells.every(([x, y]) => !body.has(padKey(x + dx, y + dy)))
      && holes.every(([x, y]) => { const k = padKey(x + dx, y + dy); return !wire.has(k) && !keep.has(k); });
  });
  return hit ? { dx: hit[1], dy: hit[2] } : null;
}

/** 把复制内容放到最近的空位，位号重新编；放完选中新的一份 */
function pasteClip(data) {
  if (!data) return false;
  const at = findFreeOffset(data);
  if (!at) {
    toast('板上没有足够的空位放下这份复制', 'error');
    return false;
  }
  const snap = snapshot();
  const items = [];
  const move = (p) => ({ x: p.x + at.dx, y: p.y + at.dy });
  data.pads.forEach((p) => {
    const q = move(p);
    state.pads[padKey(q.x, q.y)] = { net: p.net, source: 'manual' };
    items.push({ type: 'pad', key: padKey(q.x, q.y) });
  });
  data.components.forEach(({ nets, ...src }) => {
    const prefix = /^(.*?)\d+$/.exec(src.ref || '');
    const c = { ...src, ...move(src), uid: uid('c'), ref: prefix && prefix[1] ? nextRef(prefix[1]).slice(0, 8) : src.ref, basePins: src.basePins.map((p) => ({ ...p })) };
    state.components.push(c);
    syncCompPads(c, nets);
    items.push({ type: 'component', uid: c.uid });
  });
  data.traces.forEach((t) => {
    const n = { uid: uid('t'), kind: t.kind, pts: t.pts.map(move), net: t.net, auto: false };
    state.traces.push(n);
    items.push({ type: 'trace', uid: n.uid });
  });
  data.keepouts.forEach((k) => {
    const n = { uid: uid('k'), ...move(k), w: k.w, h: k.h };
    state.keepouts.push(n);
    items.push({ type: 'keepout', uid: n.uid });
  });
  pushUndo(snap);
  selection = makeSelection(items);
  afterChange();
  toast(data.components.length ? `已粘贴 ${data.components.length} 个元件到最近的空位` : '已粘贴到最近的空位', 'ok');
  return true;
}

const duplicateSelection = () => pasteClip(readSelection());

/* ------------------------------ 定位孔 / 禁布区 ------------------------------ */

function keepoutCells() {
  const s = new Set();
  state.keepouts.forEach((k) => {
    for (let y = k.y; y < k.y + k.h; y++) for (let x = k.x; x < k.x + k.w; x++) s.add(padKey(x, y));
  });
  return s;
}

function addKeepout(x, y, w, h) {
  const k = { uid: uid('k'), x, y, w, h };
  pushUndo();
  state.keepouts.push(k);
  selection = { type: 'keepout', uid: k.uid };
  afterChange();
  toast(w * h === 1 ? '已标记定位孔，自动布线会绕开' : `已标记 ${w} × ${h} 禁布区，自动布线会绕开`);
  return k;
}
