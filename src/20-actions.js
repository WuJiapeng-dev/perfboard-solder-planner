/* ==========================================================================
   20 · 操作：放置、编辑、焊盘、走线、自动布线、导入导出
   ========================================================================== */

/* ------------------------------ 最小堆 ------------------------------ */

class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(v) {
    const a = this.a;
    a.push(v);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/* ------------------------------ 通用刷新 ------------------------------ */

function afterChange(opts = {}) {
  if (selection) {
    const exists = selection.type === 'component'
      ? state.components.some((c) => c.uid === selection.uid)
      : selection.type === 'trace'
        ? state.traces.some((t) => t.uid === selection.uid)
        : !!state.pads[selection.key];
    if (!exists) selection = null;
  }
  renderScene();
  renderOverlay();
  if (!opts.keepInspector) renderInspector();
  renderNetList();
  renderContextBar();
  updateCoach();
  scheduleSave();
}

function pushHistory(snap) {
  pushUndo(snap);
}

/* ------------------------------ 元件操作 ------------------------------ */

function placeComponent(def, x, y, rot) {
  const c = makeComp(def, x, y, rot || 0);
  if (!placementValid(c)) {
    toast('这个位置放不下：超出板边或与已有元件重叠', 'error');
    return null;
  }
  pushUndo();
  state.components.push(c);
  syncCompPads(c);
  selection = { type: 'component', uid: c.uid };
  afterChange();
  return c;
}

function deleteSelection() {
  if (!selection) return;
  const snap = snapshot();
  if (selection.type === 'component') {
    const c = state.components.find((x) => x.uid === selection.uid);
    if (!c) return;
    removeCompPads(c);
    state.components = state.components.filter((x) => x.uid !== c.uid);
    state.traces.forEach((t) => { t.auto = false; });
  } else if (selection.type === 'trace') {
    state.traces = state.traces.filter((x) => x.uid !== selection.uid);
  } else if (selection.type === 'pad') {
    delete state.pads[selection.key];
  }
  selection = null;
  pushUndo(snap);
  afterChange();
  toast('已删除');
}

function rotateSelected() {
  if (!selection || selection.type !== 'component') return;
  const c = state.components.find((x) => x.uid === selection.uid);
  if (!c) return;
  const snap = snapshot();
  const old = c.rot;
  c.rot = (c.rot + 90) % 360;
  if (!placementValid(c, c.uid)) {
    c.rot = old;
    toast('旋转后放不下，先挪一点再试', 'error');
    return;
  }
  const nets = pinNetsMap(c);
  pushUndo(snap);
  syncCompPads(c, nets);
  afterChange();
  toast('已旋转 90°');
}

function tryMoveComponent(c, nx, ny, nets) {
  if (c.x === nx && c.y === ny) return false;
  const oldX = c.x, oldY = c.y;
  c.x = nx;
  c.y = ny;
  if (!placementValid(c, c.uid)) {
    c.x = oldX;
    c.y = oldY;
    return false;
  }
  syncCompPads(c, nets || pinNetsMap(c));
  return true;
}

function resizeHeader(c, count) {
  if (c.kind !== 'header') return;
  count = clamp(parseInt(count, 10) || 4, 2, 20);
  const snap = snapshot();
  const oldW = c.baseW, oldPins = c.basePins;
  const pins = [];
  for (let i = 0; i < count; i++) pins.push({ dx: i, dy: 0, num: i + 1 });
  const nets = pinNetsMap(c);
  c.baseW = count;
  c.basePins = pins;
  if (!placementValid(c, c.uid)) {
    c.baseW = oldW;
    c.basePins = oldPins;
    toast('板子边缘放不下这么多针', 'error');
    return;
  }
  pushUndo(snap);
  syncCompPads(c, nets);
  afterChange();
}

function setPadNet(key, net) {
  const p = state.pads[key];
  if (p) p.net = normNet(net);
  else state.pads[key] = { net: normNet(net), source: 'manual' };
  renderScene();
  renderOverlay();
  renderNetList();
  renderInspector();
  scheduleSave();
}

/* ------------------------------ 网络重命名 / 合并 ------------------------------ */

function netUsage(name) {
  return {
    pads: Object.values(state.pads).filter((p) => p.net === name).length,
    traces: state.traces.filter((t) => t.net === name).length
  };
}

/** 整个网络改名；目标名已存在就等于合并。只记一条撤销 */
function renameNet(from, to) {
  to = normNet(to);
  if (!to || to === from) return false;
  const moved = netUsage(from);
  const target = netUsage(to);
  if (!moved.pads && !moved.traces) return false;
  const snap = snapshot();
  Object.values(state.pads).forEach((p) => { if (p.net === from) p.net = to; });
  state.traces.forEach((t) => { if (t.net === from) t.net = to; });
  pushUndo(snap);
  lastRename = { snap, highlight: highlightNet };
  if (highlightNet === from) highlightNet = to;
  if (padNet === from) {
    padNet = to;
    renderContextBar(true);
  }
  afterChange();
  toast(target.pads || target.traces
    ? `已把 ${from} 合并到 ${to}，共 ${moved.pads + target.pads} 个焊盘`
    : `已将 ${from} 重命名为 ${to}（${moved.pads} 个焊盘、${moved.traces} 条走线）`, 'ok');
  return true;
}

/* ------------------------------ 焊盘 ------------------------------ */

function applyPadAt(x, y) {
  const k = padKey(x, y);
  if (padMode === 'remove') {
    if (!state.pads[k]) return false;
    delete state.pads[k];
    return true;
  }
  const net = normNet(padNet);
  const existing = state.pads[k];
  if (existing) {
    existing.net = net;
  } else {
    state.pads[k] = { net, source: 'manual' };
  }
  return true;
}

function removePadAt(key) {
  if (!state.pads[key]) return;
  delete state.pads[key];
  renderScene();
  renderOverlay();
  renderInspector();
  renderNetList();
  scheduleSave();
}

/* ------------------------------ 走线 ------------------------------ */

function addManualTrace(kind, pts) {
  let final = kind === 'solder' ? orthogonalize(pts) : pts.slice();
  final = final.filter((p, i) => i === 0 || p.x !== final[i - 1].x || p.y !== final[i - 1].y);
  if (final.length < 2) return null;
  const nets = Array.from(new Set(final.map((p) => {
    const pd = padAt(p.x, p.y);
    return pd ? pd.net : '';
  }).filter(Boolean)));
  const net = nets.length === 1 ? nets[0] : '';
  pushUndo();
  const t = { uid: uid('t'), kind, pts: final, net, auto: false };
  state.traces.push(t);
  selection = { type: 'trace', uid: t.uid };
  afterChange();
  return t;
}

function finishDraftTrace() {
  if (!draft) return;
  const d = draft;
  draft = null;
  if (d.pts.length >= 2) {
    addManualTrace(d.kind, d.pts);
  }
  renderOverlay();
  renderContextBar();
}

function cancelDraftTrace() {
  if (!draft) return;
  draft = null;
  renderOverlay();
  renderContextBar();
}

function tryMoveTrace(t, dx, dy) {
  const pts = t.pts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
  if (pts.some((p) => p.x < 0 || p.y < 0 || p.x >= state.cols || p.y >= state.rows)) return false;
  t.pts = pts;
  return true;
}

/* ------------------------------ 自动布线 ------------------------------ */

function occupiedCellsSet() {
  const s = new Set();
  state.components.forEach((c) => {
    const g = compGeom(c);
    for (let y = 0; y < g.h; y++) {
      for (let x = 0; x < g.w; x++) s.add(padKey(c.x + x, c.y + y));
    }
  });
  return s;
}

function traceOccupancy() {
  const m = new Map();
  state.traces.forEach((t) => {
    if (t.kind !== 'solder') return;
    traceHoles(t, (x, y) => {
      const k = padKey(x, y);
      if (!m.has(k)) m.set(k, { nets: new Set() });
      m.get(k).nets.add(t.net || '');
    });
  });
  return m;
}

function simplifyPts(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
    if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) continue;
    out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function findPath(a, b, net, occ, occCells) {
  const W = state.cols, H = state.rows;
  const startKey = `${a.x},${a.y},4`;
  const nodes = new Map();
  const gScore = new Map();
  const came = new Map();
  const start = { x: a.x, y: a.y, d: 4, g: 0, f: Math.abs(a.x - b.x) + Math.abs(a.y - b.y), key: startKey };
  nodes.set(startKey, start);
  gScore.set(startKey, 0);
  const open = new MinHeap();
  open.push(start);
  const DIRS = [[1, 0, 0], [-1, 0, 2], [0, 1, 1], [0, -1, 3]];
  let guard = 0;

  while (open.size && guard++ < 160000) {
    const cur = open.pop();
    if (cur.g !== gScore.get(cur.key)) continue;
    if (cur.x === b.x && cur.y === b.y) {
      const pts = [];
      let k = cur.key;
      while (k) {
        const nd = nodes.get(k);
        if (!nd) break;
        pts.push({ x: nd.x, y: nd.y });
        k = came.get(k);
      }
      pts.reverse();
      return pts.filter((p, i) => i === 0 || p.x !== pts[i - 1].x || p.y !== pts[i - 1].y);
    }
    for (let di = 0; di < DIRS.length; di++) {
      const [dx, dy, d] = DIRS[di];
      const nx = cur.x + dx, ny = cur.y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      let cost = 1;
      if (cur.d !== 4 && cur.d !== d) cost += 2.2;
      const k = padKey(nx, ny);
      const pad = state.pads[k];
      const isGoal = nx === b.x && ny === b.y;
      // 硬约束：不能压到其他网络的焊盘，不能与其他网络的焊锡线交叉
      if (!isGoal && pad && pad.net && pad.net !== net) continue;
      const oc = occ.get(k);
      if (oc && !isGoal) {
        let blocked = false;
        oc.nets.forEach((n) => { if (n !== net) blocked = true; });
        if (blocked) continue;
      }
      if (pad && !pad.net) cost += 26;
      if (occCells.has(k) && !pad) cost += 30;
      const ng = cur.g + cost;
      const nk = `${nx},${ny},${d}`;
      if (ng < (gScore.get(nk) ?? Infinity)) {
        gScore.set(nk, ng);
        const nd = {
          x: nx, y: ny, d, g: ng,
          f: ng + Math.abs(nx - b.x) + Math.abs(ny - b.y),
          key: nk
        };
        nodes.set(nk, nd);
        came.set(nk, cur.key);
        open.push(nd);
      }
    }
  }
  return null;
}

function mstEdges(pads) {
  if (pads.length < 2) return [];
  const inTree = [0];
  const rest = pads.map((_, i) => i).slice(1);
  const edges = [];
  while (rest.length) {
    let best = null;
    inTree.forEach((i) => {
      rest.forEach((j) => {
        const d = Math.abs(pads[i].x - pads[j].x) + Math.abs(pads[i].y - pads[j].y);
        if (!best || d < best.d) best = { i, j, d };
      });
    });
    if (!best) break;
    edges.push([pads[best.i], pads[best.j]]);
    inTree.push(best.j);
    rest.splice(rest.indexOf(best.j), 1);
  }
  return edges;
}

function routeAttempt(jobs) {
  const occ = traceOccupancy();
  const occCells = occupiedCellsSet();
  const made = [];
  const failed = [];
  jobs.forEach((job) => {
    const path = findPath(job.a, job.b, job.net, occ, occCells);
    if (!path) { failed.push(job); return; }
    const pts = simplifyPts(path);
    if (pts.length < 2) return;
    const t = { uid: uid('t'), kind: 'solder', pts, net: job.net, auto: true };
    made.push(t);
    traceHoles(t, (x, y) => {
      const k = padKey(x, y);
      if (!occ.has(k)) occ.set(k, { nets: new Set() });
      occ.get(k).nets.add(job.net);
    });
  });

  let jumpers = 0;
  failed.forEach((job) => {
    let pts = null;
    // 飞线可跨越其他走线，但仍然绕开其他网络的焊盘与元件本体
    const fly = findPath(job.a, job.b, job.net, new Map(), occCells);
    if (fly) pts = simplifyPts(fly);
    if (!pts || pts.length < 2) {
      pts = [{ x: job.a.x, y: job.a.y }];
      if (job.a.x !== job.b.x && job.a.y !== job.b.y) pts.push({ x: job.b.x, y: job.a.y });
      pts.push({ x: job.b.x, y: job.b.y });
    }
    made.push({ uid: uid('t'), kind: 'jumper', pts, net: job.net, auto: true, fallback: true });
    jumpers++;
  });

  const length = made.reduce((n, t) => n + traceLength(t), 0);
  return { traces: made, made: made.length - jumpers, jumpers, length };
}

function routeAll() {
  state.traces = state.traces.filter((t) => !t.auto);
  const nets = collectNets().filter((n) => n.pads.length >= 2);
  const netOrder = new Map(nets.map((n, i) => [n.name, i]));
  const jobs = [];
  nets.forEach((n) => {
    mstEdges(n.pads).forEach(([a, b]) => {
      jobs.push({
        net: n.name, a, b,
        d: Math.abs(a.x - b.x) + Math.abs(a.y - b.y),
        no: netOrder.get(n.name) || 0
      });
    });
  });

  const orders = [
    (a, b) => a.d - b.d,
    (a, b) => b.d - a.d,
    (a, b) => a.no - b.no || a.d - b.d,
    (a, b) => b.no - a.no || b.d - a.d
  ];

  let best = null;
  for (const order of orders) {
    const attempt = routeAttempt(jobs.slice().sort(order));
    const score = attempt.jumpers * 100000 + attempt.length;
    if (!best || score < best.score) best = { ...attempt, score };
    if (best.jumpers === 0) break;
  }

  if (!best) {
    routeAll.lastStats = { made: 0, jumpers: 0, failed: 0, nets: nets.length, jumperList: [] };
    return routeAll.lastStats;
  }

  state.traces = state.traces.concat(best.traces);
  const stats = {
    made: best.made,
    jumpers: best.jumpers,
    failed: 0,
    nets: nets.length,
    length: best.length,
    jumperList: best.traces.filter((t) => t.kind === 'jumper').map((t) => t.net)
  };
  routeAll.lastStats = stats;
  return stats;
}

function autoRoute() {
  const nets = collectNets().filter((n) => n.pads.length >= 2);
  if (!nets.length) {
    toast('还没有可连线的网络：先给两个以上焊盘设置同一个网络名', 'error');
    return;
  }
  const snap = snapshot();
  const stats = routeAll();
  pushUndo(snap);
  selection = null;
  afterChange();
  if (stats.made || stats.jumpers) {
    const extra = stats.jumpers ? `、${stats.jumpers} 条飞线跨接` : '';
    toast(`已生成 ${stats.made} 条背面焊锡走线${extra}，正在显示背面`, 'ok');
    setViewMode('back', { silent: true });
  } else {
    toast('没有生成新的走线，请检查焊盘网络', 'error');
  }
}

/* ------------------------------ 板子 ------------------------------ */

function regenerateBoard(cols, rows) {
  cols = clamp(parseInt(cols, 10) || 30, MIN_COLS, MAX_COLS);
  rows = clamp(parseInt(rows, 10) || 20, MIN_ROWS, MAX_ROWS);
  const run = () => {
    const snap = snapshot();
    const bg = state.bg;
    const defs = state.customDefs;
    state = freshState(cols, rows);
    state.bg = bg;
    state.customDefs = defs;
    selection = null;
    draft = null;
    placing = null;
    pushUndo(snap);
    zoom = 1;
    syncBoardInputs();
    renderAll();
    fitZoom();
    renderInspector();
    renderNetList();
    renderBgPanel();
    updateCoach();
    scheduleSave();
    toast(`已生成 ${cols} × ${rows} 的洞洞板`, 'ok');
  };
  if (state.components.length || state.traces.length || Object.keys(state.pads).length) {
    askConfirm('重新生成板子？', '当前画布上的元件、焊盘和走线会被清空，板子尺寸将重新生成。', run, '重新生成');
  } else {
    run();
  }
}

function clearBoard() {
  if (!state.components.length && !state.traces.length && !Object.keys(state.pads).length) {
    toast('画布已经是空的');
    return;
  }
  const snap = snapshot();
  state.components = [];
  state.traces = [];
  state.pads = {};
  selection = null;
  draft = null;
  pushUndo(snap);
  afterChange();
  toast('已清空画布', 'ok');
}

function resetAll() {
  askConfirm('全部重置？', '板子恢复为 30 × 20，元件、走线、底图和自定义元件都会清除。', () => {
    const snap = snapshot();
    state = freshState(30, 20);
    selection = null;
    draft = null;
    placing = null;
    highlightNet = null;
    coachDismissed = false;
    try { localStorage.removeItem(HINT_KEY); } catch (err) { /* ignore */ }
    pushUndo(snap);
    zoom = 1;
    syncBoardInputs();
    renderAll();
    renderBgPanel();
    renderInspector();
    renderNetList();
    setTool('select');
    updateCoach();
    scheduleSave();
    fitZoom();
    toast('已全部重置', 'ok');
  }, '全部重置');
}

/* ------------------------------ 底图 ------------------------------ */

function compressImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type || !file.type.startsWith('image/')) {
      reject(new Error('not-image'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          const max = 1500;
          const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const h = Math.max(1, Math.round(img.naturalHeight * scale));
          const cv = document.createElement('canvas');
          cv.width = w;
          cv.height = h;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          let data = cv.toDataURL('image/png');
          if (data.length > 1100000) data = cv.toDataURL('image/jpeg', 0.86);
          resolve(data);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('decode'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('read'));
    reader.readAsDataURL(file);
  });
}

async function useImageFile(file) {
  try {
    const data = await compressImageFile(file);
    const snap = snapshot();
    state.bg.data = data;
    if (!state.bg.opacity) state.bg.opacity = 0.35;
    pushUndo(snap);
    renderAll();
    renderBgPanel();
    scheduleSave();
    toast('底图已添加，可调透明度作为参考', 'ok');
  } catch (err) {
    toast('这张图片读不出来，换一张 PNG/JPG 截图试试', 'error');
  }
}

async function pasteFromClipboard() {
  try {
    if (!navigator.clipboard || !navigator.clipboard.read) throw new Error('unsupported');
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) {
        const blob = await item.getType(type);
        const file = new File([blob], 'clipboard.png', { type });
        await useImageFile(file);
        return;
      }
    }
    toast('剪贴板里没有图片，先在 Proteus 里截图复制', 'error');
  } catch (err) {
    toast('浏览器没给剪贴板权限，直接按 Ctrl+V 粘贴也可以', 'error');
  }
}

function removeBg() {
  if (!state.bg.data) return;
  const snap = snapshot();
  state.bg.data = '';
  pushUndo(snap);
  renderAll();
  renderBgPanel();
  scheduleSave();
  toast('底图已移除');
}

/* ------------------------------ 导入 / 导出 ------------------------------ */

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 800);
}

function exportJSON() {
  const payload = {
    app: 'perfboard-studio',
    exportedAt: new Date().toISOString(),
    ...state
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `洞洞板工程-${state.cols}x${state.rows}-${stamp()}.json`);
  toast('工程文件已下载（.json），可备份或发给别人打开', 'ok');
}

async function importJSONFile(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    // 必须是本工具的工程文件：至少有 cols / rows，否则别把任意 JSON 当空板打开
    if (!data || typeof data !== 'object'
      || !Number.isFinite(Number(data.cols)) || !Number.isFinite(Number(data.rows))) {
      throw new Error('bad');
    }
    const next = normalizeState(data);
    if (!next) throw new Error('bad');
    const name = String(file.name || '工程文件').slice(0, 40);
    const doImport = () => {
      const snap = snapshot();
      applyState(next);
      pushUndo(snap);
      syncBoardInputs();
      zoom = 1;
      renderAll();
      fitZoom();
      renderInspector();
      renderNetList();
      renderBgPanel();
      updateCoach();
      scheduleSave();
      toast(`已打开 ${name}：${next.cols}×${next.rows} · ${next.components.length} 个元件 · ${next.traces.length} 条走线`, 'ok');
    };
    if (state.components.length || state.traces.length) {
      askConfirm('打开工程文件？', `当前画布会被「${name}」替换，可用撤销恢复；也可以先把当前布局保存成文件。`, doImport, '打开');
    } else {
      doImport();
    }
  } catch (err) {
    toast('这不是本工具的工程文件（需要 .json）', 'error');
  }
}

function exportPNG() {
  try {
    const W = gridW(), H = gridH();
    const clone = boardSvg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.removeAttribute('style');
    clone.setAttribute('width', String(W * 2));
    clone.setAttribute('height', String(H * 2));
    const overlay = clone.querySelector('#layerOverlay');
    if (overlay) overlay.remove();
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', '0');
    bg.setAttribute('y', '0');
    bg.setAttribute('width', String(W));
    bg.setAttribute('height', String(H));
    bg.setAttribute('fill', '#f7f9fc');
    clone.insertBefore(bg, clone.firstChild);

    const xml = new XMLSerializer().serializeToString(clone);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = W * 2;
      cv.height = H * 2;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#f7f9fc';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      cv.toBlob((blob) => {
        if (!blob) {
          toast('PNG 导出失败', 'error');
          return;
        }
        downloadBlob(blob, `洞洞板-${state.cols}x${state.rows}-${stamp()}.png`);
        toast('PNG 已导出', 'ok');
      }, 'image/png');
    };
    img.onerror = () => toast('PNG 导出失败，试试导出 JSON', 'error');
    img.src = url;
  } catch (err) {
    toast('PNG 导出失败：浏览器不支持画布导出', 'error');
  }
}

/* ------------------------------ 示例布局 ------------------------------ */

function loadDemo() {
  const run = () => {
    const snap = snapshot();
    const defs = state.customDefs;
    state = freshState(30, 16);
    state.customDefs = defs;
    state.bg = { data: '', opacity: 0.35 };
    selection = null;
    draft = null;
    placing = null;

    const add = (libId, x, y, rot) => {
      const c = makeComp(LIB_BY_ID[libId], x, y, rot || 0);
      state.components.push(c);
      syncCompPads(c);
      return c;
    };
    const setNet = (c, pin, net) => {
      const p = compAbsPins(c).find((q) => q.num === pin);
      if (!p) return;
      const k = padKey(p.x, p.y);
      if (state.pads[k]) state.pads[k].net = net;
    };

    const U = add('dip8', 8, 6);
    const R1 = add('resistor', 14, 6);
    const R2 = add('resistor', 14, 9);
    const R3 = add('resistor', 14, 12);
    const C1 = add('cap', 22, 9);
    const D1 = add('led', 22, 12);
    const J1 = add('header4', 3, 3);

    // NE555 无稳态多谐振荡器示例
    setNet(U, 1, 'GND'); setNet(U, 2, 'THR'); setNet(U, 3, 'OUT'); setNet(U, 4, 'VCC');
    setNet(U, 5, 'CTRL'); setNet(U, 6, 'THR'); setNet(U, 7, 'DIS'); setNet(U, 8, 'VCC');
    setNet(R1, 1, 'VCC'); setNet(R1, 2, 'DIS');
    setNet(R2, 1, 'DIS'); setNet(R2, 2, 'THR');
    setNet(R3, 1, 'OUT'); setNet(R3, 2, 'LED_A');
    setNet(C1, 1, 'THR'); setNet(C1, 2, 'GND');
    setNet(D1, 1, 'LED_A'); setNet(D1, 2, 'GND');
    setNet(J1, 1, 'VCC'); setNet(J1, 2, 'GND'); setNet(J1, 3, 'OUT');

    routeAll();
    state.viewMode = 'back';
    state.compOpacity = 100;
    pushUndo(snap);
    selection = { type: 'component', uid: U.uid };
    coachDismissed = true;
    try { localStorage.setItem(HINT_KEY, '1'); } catch (err) { /* ignore */ }
    zoom = 1;
    renderAll();
    renderInspector();
    renderNetList();
    renderBgPanel();
    updateCoach();
    syncBoardInputs();
    scheduleSave();
    fitZoom();
    toast('已载入 NE555 闪烁灯示例，可点元件看引脚网络', 'ok');
  };

  if (state.components.length || state.traces.length) {
    askConfirm('载入示例？', '当前画布会被示例布局替换，可用撤销恢复。', run, '载入示例');
  } else {
    run();
  }
}


/* ------------------------------ 设计检查 ------------------------------ */

function runDesignCheck() {
  conflictList = computeConflicts();
  const nets = collectNets();
  const parent = new Map();
  const find = (k) => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(k) !== r) { const n = parent.get(k); parent.set(k, r); k = n; }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  Object.keys(state.pads).forEach((k) => parent.set(k, k));
  state.traces.forEach((t) => {
    const keys = [];
    if (t.kind === 'jumper') {
      [t.pts[0], t.pts[t.pts.length - 1]].forEach((p) => {
        const k = padKey(p.x, p.y);
        if (state.pads[k]) keys.push(k);
      });
    } else {
      traceHoles(t, (x, y) => {
        const k = padKey(x, y);
        if (state.pads[k]) keys.push(k);
      });
    }
    for (let i = 1; i < keys.length; i++) union(keys[0], keys[i]);
  });

  const unconnected = [];
  nets.forEach((n) => {
    if (n.pads.length < 2) return;
    const roots = new Set(n.pads.map((p) => find(p.key)));
    if (roots.size > 1) unconnected.push({ name: n.name, pads: n.pads.length, parts: roots.size });
  });
  const unnamed = Object.values(state.pads).filter((p) => !p.net).length;
  const solder = state.traces.filter((t) => t.kind === 'solder').length;
  const jumper = state.traces.filter((t) => t.kind === 'jumper').length;
  return { conflicts: conflictList.slice(), unconnected, unnamed, nets, solder, jumper };
}

function totalLengthText(kind) {
  const g = state.traces.filter((t) => t.kind === kind).reduce((n, t) => n + traceGrid(t), 0);
  return `${mmText(g)}（${gridText(g)}）`;
}

function showDesignCheck() {
  clearLocate();
  const r = runDesignCheck();
  const body = document.getElementById('checkBody');
  if (!body) return;
  const bad = r.conflicts.length + r.unconnected.length;
  let html = `<div class="check-summary ${bad ? 'has-issue' : 'is-clean'}">
    <span class="check-icon">${bad ? '!' : '✓'}</span>
    <div>
      <strong>${bad ? `发现 ${bad} 个需要处理的问题` : '布局检查通过'}</strong>
      <p>${bad ? '红色圆圈标出了短路位置；未连通网络需要补线。' : '没有焊锡短路，所有多焊盘网络都已连通。'}</p>
    </div>
  </div>
  <div class="kv-grid" style="margin-top:12px">
    <div class="kv"><b>${r.solder}</b><span>焊锡走线</span></div>
    <div class="kv"><b>${r.jumper}</b><span>飞线</span></div>
    <div class="kv"><b>${r.conflicts.length}</b><span>短路点</span></div>
    <div class="kv"><b>${r.unnamed}</b><span>未命名焊盘</span></div>
  </div>
  <p class="check-length">焊锡总长 ${totalLengthText('solder')} · 飞线总长 ${totalLengthText('jumper')}</p>`;

  if (r.conflicts.length) {
    html += `<div class="prop-section"><div class="prop-section-title"><span>走线短路</span><span class="pill">${r.conflicts.length}</span></div>
      <div class="check-list">${r.conflicts.slice(0, 12).map((c) =>
        `<button class="check-item" type="button" data-locate="${padKey(c.x, c.y)}" title="在画布上定位"><span class="check-dot is-bad"></span>第 ${c.x + 1} 列 · 第 ${c.y + 1} 行：${esc(c.reason)}</button>`
      ).join('')}${r.conflicts.length > 12 ? `<div class="check-item">还有 ${r.conflicts.length - 12} 处…</div>` : ''}</div></div>`;
  }
  if (r.unconnected.length) {
    html += `<div class="prop-section"><div class="prop-section-title"><span>未连通网络</span><span class="pill">${r.unconnected.length}</span></div>
      <div class="check-list">${r.unconnected.map((n) =>
        `<button class="check-item" type="button" data-locate-net="${esc(n.name)}" data-parts="${n.parts}" title="在画布上定位"><span class="check-dot is-warn"></span><b>${esc(n.name)}</b> · ${n.pads} 个焊盘分成 ${n.parts} 段</button>`
      ).join('')}</div>
      <p class="pane-hint">可以点「生成背面走线」按网络补全，或手动用焊锡线 / 飞线连接。</p></div>`;
  }
  if (!bad && r.unnamed > 0) {
    html += `<p class="pane-hint">还有 ${r.unnamed} 个未命名焊盘，它们不参与生成走线。</p>`;
  }
  body.innerHTML = html;
  const dlg = document.getElementById('checkDlg');
  if (!dlg.open) dlg.showModal();
}

/* ------------------------------ 焊锡线配色 ------------------------------ */

function setSolderColor(mode) {
  const next = mode === 'copper' ? 'copper' : 'net';
  if (state.solderColor === next) return;
  state.solderColor = next;
  renderScene();
  if (typeof syncRailUI === 'function') syncRailUI();
  scheduleSave();
}

function toggleSolderColor() {
  setSolderColor(state.solderColor === 'copper' ? 'net' : 'copper');
  toast(state.solderColor === 'copper' ? '焊锡线：统一铜色' : '焊锡线：按网络分色（不同网络不同颜色）');
}

/* ------------------------------ 正面 / 背面 视图 ------------------------------ */

function applyViewUI() {
  const front = state.viewMode !== 'back';
  const bf = document.getElementById('btnViewFront');
  const bb = document.getElementById('btnViewBack');
  if (bf) {
    bf.setAttribute('aria-pressed', String(front));
    bf.classList.toggle('is-on', front);
  }
  if (bb) {
    bb.setAttribute('aria-pressed', String(!front));
    bb.classList.toggle('is-on', !front);
  }
  const svg = document.getElementById('boardSvg');
  if (svg) svg.dataset.view = front ? 'front' : 'back';
}

/** 切换视图：front = 正面俯视接线图（元件 + 该连的线）；back = 背面焊锡走线 */
function setViewMode(mode, opts = {}) {
  const next = mode === 'back' ? 'back' : 'front';
  const changed = state.viewMode !== next;
  state.viewMode = next;
  // 正面要看清元件，背面要透过元件看焊锡走线
  if (next === 'back') {
    if (state.compOpacity > 40) state.compOpacity = 16;
  } else if (state.compOpacity < 40) {
    state.compOpacity = 100;
  }
  applyViewUI();
  if (changed) renderScene();
  if (typeof syncRailUI === 'function') syncRailUI();
  if (!opts.silent) scheduleSave();
  return next;
}

/* ------------------------------ 元件透明度 / 侧板 ------------------------------ */

function setCompOpacity(v) {
  const nv = clamp(Math.round(Number(v) || 0), 0, 100);
  if (nv === state.compOpacity) return;
  state.compOpacity = nv;
  applyCompOpacity();
  if (typeof syncRailUI === 'function') syncRailUI();
  scheduleSave();
}

function cycleCompOpacity() {
  const cur = state.compOpacity == null ? 100 : state.compOpacity;
  const next = cur > 70 ? 55 : cur > 35 ? 25 : 100;
  setCompOpacity(next);
  if (next === 100) toast('元件已恢复不透明');
  else toast(`元件不透明度 ${next}%，可透过元件检查焊盘与走线`);
}

function setSideBg(on) {
  const next = !!on;
  if (next === state.sideBg) return;
  state.sideBg = next;
  renderMini();
  if (typeof syncRailUI === 'function') syncRailUI();
  scheduleSave();
  toast(next ? '侧板已叠加底板图' : '侧板已隐藏底板图');
}

/* ------------------------------ 折线增删折点 ------------------------------ */

function distToSeg(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!len2) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** 在最近的一段走线上插入一个折点（吸附到孔位），返回插入的序号，失败返回 -1 */
function insertTraceVertex(t, cell) {
  const pts = t.pts;
  if (!pts || pts.length < 2) return -1;
  if (pts.some((p) => p.x === cell.x && p.y === cell.y)) return -1;
  let best = { d: Infinity, i: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distToSeg(cell, pts[i], pts[i + 1]);
    if (d < best.d) best = { d, i };
  }
  if (!Number.isFinite(best.d)) return -1;
  const idx = best.i + 1;
  pts.splice(idx, 0, { x: cell.x, y: cell.y });
  t.pts = dedupePts(pts);
  if (t.kind === 'solder') t.pts = orthogonalize(t.pts);
  t.pts = dedupePts(t.pts);
  t.auto = false;
  const found = t.pts.findIndex((p) => p.x === cell.x && p.y === cell.y);
  return found < 0 ? -1 : found;
}

/** 删除第 i 个折点（端点不可删） */
function removeTraceVertex(t, i) {
  if (!t.pts || t.pts.length <= 2) return false;
  if (i <= 0 || i >= t.pts.length - 1) return false;
  t.pts.splice(i, 1);
  t.pts = dedupePts(t.pts);
  if (t.kind === 'solder') t.pts = orthogonalize(t.pts);
  t.pts = dedupePts(t.pts);
  if (t.pts.length < 2) return false;
  t.auto = false;
  return true;
}
