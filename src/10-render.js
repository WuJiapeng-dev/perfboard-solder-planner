/* ==========================================================================
   10 · 渲染：SVG 画板、元件、焊盘、走线、选中态与冲突标记
   ========================================================================== */

const boardSvg = document.getElementById('boardSvg');
const canvasScroll = document.getElementById('canvasScroll');
const zoomValueEl = document.getElementById('zoomValue');

const f = (n) => Math.round(n * 100) / 100;
const C = {
  board: '#f3ecdd',
  copper: '#b87333',
  copperDark: '#7a4214',
  copperLight: '#d8a56b',
  chip: '#333b47',
  ink: '#334155'
};

function lineSVG(x1, y1, x2, y2, stroke, width, extra = '') {
  return `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${stroke}" stroke-width="${width}" ${extra}/>`;
}
function circleSVG(cx, cy, r, fill, extra = '') {
  return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${fill}" ${extra}/>`;
}
function rectSVG(x, y, w, h, r, fill, extra = '') {
  return `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${f(r)}" fill="${fill}" ${extra}/>`;
}
function textSVG(x, y, str, opts = {}) {
  const attrs = [
    `x="${f(x)}"`, `y="${f(y)}"`,
    `font-size="${opts.size || 10}"`,
    opts.weight ? `font-weight="${opts.weight}"` : '',
    `fill="${opts.fill || '#64748b'}"`,
    opts.anchor ? `text-anchor="${opts.anchor}"` : 'text-anchor="middle"',
    opts.mono ? 'font-family="Consolas, \'Courier New\', monospace"' : '',
    opts.stroke ? `stroke="${opts.stroke}" stroke-width="${opts.strokeWidth || 2.4}" paint-order="stroke"` : '',
    'style="pointer-events:none"'
  ].filter(Boolean).join(' ');
  return `<text ${attrs}>${esc(str)}</text>`;
}

/* ------------------------------ 外框样式 ------------------------------ */

const SVG_CSS = `
#boardSvg { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif; }
#boardSvg .hole { fill: #c3b293; stroke: #ebe1cc; stroke-width: 2.1; }
#boardSvg .hole.pad-under { fill: #b07a45; }
#boardSvg .ruler-text { fill: #a2937a; font-size: 8.5px; font-family: Consolas, "Courier New", monospace; }
#boardSvg .ruler-tick { stroke: #cfc1a6; stroke-width: 1; }
#boardSvg .comp { cursor: inherit; }
#boardSvg .comp:hover .comp-frame { stroke: rgba(37, 99, 235, 0.45); stroke-width: 1.4; }
#boardSvg .trace { cursor: inherit; }
#boardSvg .conflict-ring { animation: pcb-pulse 1.9s ease-in-out infinite; }
#boardSvg[data-view="back"] #layerWire { display: none; }
/* 背面视图整体左右镜像；文字再翻一次，保证数字和编号还能正着读 */
#boardSvg[data-view="back"] #mirrorRoot text {
  transform: scaleX(-1);
  transform-box: fill-box;
  transform-origin: center;
}
#boardSvg .wire-link { pointer-events: none; }
#boardSvg[data-tool="pad"], #boardSvg[data-tool="solder"], #boardSvg[data-tool="jumper"], #boardSvg[data-tool="occupy"], #boardSvg[data-tool="place"] { cursor: crosshair; }
#boardSvg.ghost-mode #layerComp .comp-frame { stroke: rgba(100, 116, 139, 0.5); stroke-width: 1; stroke-dasharray: 4 3; }
#boardSvg[data-tool="select"] .comp { cursor: move; }
#boardSvg[data-tool="select"] .trace { cursor: move; }
#boardSvg .vertex { cursor: grab; }
#boardSvg .vertex:active { cursor: grabbing; }
#boardSvg text { user-select: none; }
@keyframes pcb-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
#boardSvg .locate-pulse { animation: pcb-pulse 0.8s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { #boardSvg .conflict-ring, #boardSvg .locate-pulse { animation: none; } }
`;

/* ------------------------------ 外壳 / 板面 ------------------------------ */

function buildShell() {
  const W = gridW(), H = gridH();
  boardSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  boardSvg.setAttribute('width', W);
  boardSvg.setAttribute('height', H);
  boardSvg.setAttribute('aria-label', `洞洞板 ${state.cols} 列 × ${state.rows} 行`);
  boardSvg.innerHTML = `
    <defs>${svgDefs()}</defs>
    <style>${SVG_CSS}</style>
    <g id="mirrorRoot">
      ${boardLayerSVG()}
      <g id="layerSolder"></g>
      <g id="layerComp"></g>
      <g id="layerWire"></g>
      <g id="layerPad"></g>
      <g id="layerPinNum"></g>
      <g id="layerJumper"></g>
      <g id="layerOverlay"></g>
    </g>
  `;
  applyZoomSize();
}

function svgDefs() {
  return `
  <linearGradient id="pcbBoardGrad" x1="0" y1="0" x2="0.25" y2="1">
    <stop offset="0" stop-color="#f7f1e4"/>
    <stop offset="1" stop-color="#eee4cf"/>
  </linearGradient>
  <radialGradient id="pcbPadGrad" cx="0.35" cy="0.3" r="0.85">
    <stop offset="0" stop-color="#dda263"/>
    <stop offset="0.55" stop-color="#bd7735"/>
    <stop offset="1" stop-color="#9c5920"/>
  </radialGradient>
  <linearGradient id="pcbChipGrad" x1="0" y1="0" x2="0.2" y2="1">
    <stop offset="0" stop-color="#3c4552"/>
    <stop offset="1" stop-color="#2b323c"/>
  </linearGradient>
  <linearGradient id="pcbMetalGrad" x1="0" y1="0" x2="0.4" y2="1">
    <stop offset="0" stop-color="#eef1f4"/>
    <stop offset="0.45" stop-color="#c3c9d1"/>
    <stop offset="1" stop-color="#9aa2ad"/>
  </linearGradient>
  <radialGradient id="pcbLedGrad" cx="0.36" cy="0.3" r="0.8">
    <stop offset="0" stop-color="#ffb3a7"/>
    <stop offset="0.55" stop-color="#ef4444"/>
    <stop offset="1" stop-color="#a51d1d"/>
  </radialGradient>
  <pattern id="pcbHatch" width="8" height="8" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
    <line x1="0" y1="0" x2="0" y2="8" stroke="#8c9aae" stroke-width="1" opacity="0.4"/>
  </pattern>
  <pattern id="pcbHoles" width="${PITCH}" height="${PITCH}" patternUnits="userSpaceOnUse" x="${MX}" y="${MY}">
    <circle cx="${PITCH / 2}" cy="${PITCH / 2}" r="${HOLE_R}" fill="#c3b293" stroke="#ebe1cc" stroke-width="2.1"/>
  </pattern>
  <clipPath id="pcbBoardClip">
    <rect x="${MX}" y="${MY}" width="${state.cols * PITCH}" height="${state.rows * PITCH}" rx="7"/>
  </clipPath>
  <filter id="pcbShadow" x="-8%" y="-8%" width="116%" height="126%">
    <feDropShadow dx="0" dy="4" stdDeviation="4" flood-color="#334155" flood-opacity="0.16"/>
    <feDropShadow dx="0" dy="16" stdDeviation="14" flood-color="#334155" flood-opacity="0.16"/>
  </filter>
  `;
}

function boardLayerSVG() {
  const x = MX, y = MY, w = state.cols * PITCH, h = state.rows * PITCH;
  const parts = [];
  parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="url(#pcbBoardGrad)" filter="url(#pcbShadow)"/>`);
  if (state.bg.data) {
    parts.push(`<g id="pcbBgImage" clip-path="url(#pcbBoardClip)" opacity="${f(state.bg.opacity)}">
      <image href="${state.bg.data}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/>
    </g>`);
  }
  parts.push(`<rect x="${x + 0.5}" y="${y + 0.5}" width="${w - 1}" height="${h - 1}" rx="7" fill="none" stroke="#d7c8ab" stroke-width="1"/>`);

  // 孔位：用图案平铺，250×100 也只是一个 rect，不生成上万个节点
  parts.push(`<rect class="holes" x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="url(#pcbHoles)" aria-hidden="true"/>`);

  // 行号 / 列号
  const marks = [];
  for (let gx = 0; gx < state.cols; gx++) {
    if (gx === 0 || (gx + 1) % 5 === 0) {
      marks.push(textSVG(px(gx), y - 10, String(gx + 1), { size: 8.5, fill: '#a2937a', mono: true }));
      marks.push(lineSVG(px(gx), y - 6, px(gx), y - 2, '#cfc1a6', 1));
    }
  }
  for (let gy = 0; gy < state.rows; gy++) {
    if (gy === 0 || (gy + 1) % 5 === 0) {
      marks.push(`<text x="${x - 10}" y="${f(py(gy) + 2.5)}" text-anchor="end" font-size="8.5" fill="#a2937a" font-family="Consolas, monospace">${gy + 1}</text>`);
      marks.push(lineSVG(x - 6, py(gy), x - 2, py(gy), '#cfc1a6', 1));
    }
  }
  parts.push(`<g class="rulers" aria-hidden="true">${marks.join('')}</g>`);
  return parts.join('');
}

function renderAll() {
  buildShell();
  renderScene();
  renderOverlay();
  updateStatus();
  applyViewUI(); // 换板 / 载入示例会直接改 viewMode，按钮状态要跟上
  syncRailUI();
}

function renderScene() {
  refreshNetColors();
  const compLayer = document.getElementById('layerComp');
  const padLayer = document.getElementById('layerPad');
  const solderLayer = document.getElementById('layerSolder');
  const jumperLayer = document.getElementById('layerJumper');
  if (!compLayer || !padLayer || !solderLayer || !jumperLayer) return;
  compLayer.innerHTML = state.components.map(compSVG).join('');
  padLayer.innerHTML = padsSVG();
  solderLayer.innerHTML = state.traces.filter((t) => t.kind === 'solder').map(traceSVG).join('');
  jumperLayer.innerHTML = state.traces.filter((t) => t.kind === 'jumper').map(traceSVG).join('');
  const svgEl = document.getElementById('boardSvg');
  if (svgEl) svgEl.dataset.view = state.viewMode === 'front' ? 'front' : 'back';
  applyViewTransform();
  const wireLayer = document.getElementById('layerWire');
  if (wireLayer) wireLayer.innerHTML = state.viewMode === 'front' ? wireLayerSVG() : '';
  const pinLayer = document.getElementById('layerPinNum');
  if (pinLayer) pinLayer.innerHTML = pinNumbersSVG();
  applyCompOpacity();
  conflictList = computeConflicts();
  updateStatus();
  renderMini();
}

/* 背面视图 = 从板子背面看过去：左右镜像（翻板子），y 不变 */
function applyViewTransform() {
  const root = document.getElementById('mirrorRoot');
  if (!root) return;
  if (state.viewMode === 'back') {
    root.setAttribute('transform', `translate(${gridW()} 0) scale(-1 1)`);
  } else {
    root.removeAttribute('transform');
  }
}

/* 元件整体不透明度：0 = 完全透明（只看得到焊盘与走线） */
function applyCompOpacity() {
  const layer = document.getElementById('layerComp');
  if (!layer) return;
  const v = clamp(state.compOpacity == null ? 100 : state.compOpacity, 0, 100);
  layer.setAttribute('opacity', String(v / 100));
  layer.style.pointerEvents = v < 6 ? 'none' : '';
  const svg = document.getElementById('boardSvg');
  if (svg) svg.classList.toggle('ghost-mode', v < 60);
}

function applyZoomSize() {
  const W = gridW(), H = gridH();
  boardSvg.style.width = Math.round(W * zoom) + 'px';
  boardSvg.style.height = Math.round(H * zoom) + 'px';
  if (zoomValueEl) zoomValueEl.textContent = Math.round(zoom * 100) + '%';
}

function setZoom(z) {
  zoom = clamp(z, 0.05, 2.5);
  applyZoomSize();
}

function fitZoom() {
  if (!canvasScroll) return;
  const availW = canvasScroll.clientWidth - 56;
  const availH = canvasScroll.clientHeight - 56;
  if (availW <= 0 || availH <= 0) return;
  const z = Math.min(availW / gridW(), availH / gridH(), 1);
  // 大板（如 250×100）必须能缩到整板可见，下限放宽到 0.05
  setZoom(Math.max(0.05, z));
}

/* ------------------------------ 元件绘制 ------------------------------ */

function compSVG(c) {
  const g = compGeom(c);
  const x0 = MX + c.x * PITCH;
  const y0 = MY + c.y * PITCH;
  const W = g.w * PITCH;
  const H = g.h * PITCH;
  let art = '';
  if (c.occupy) art = artOccupy(c, g, x0, y0, W, H);
  else if (c.kind === 'dip') art = artDip(c, g, x0, y0, W, H);
  else if (c.kind === 'resistor') art = artResistor(c, x0, y0, W, H);
  else if (c.kind === 'crystal') art = artCrystal(c, x0, y0, W, H);
  else if (c.kind === 'led') art = artLed(c, x0, y0, W, H);
  else if (c.kind === 'cap') art = artCap(c, x0, y0, W, H);
  else if (c.kind === 'tact') art = artTact(c, g, x0, y0, W, H);
  else if (c.kind === 'seg') art = artSeg(c, x0, y0, W, H);
  else if (c.kind === 'matrix') art = artMatrix(c, x0, y0, W, H);
  else if (c.kind === 'header') art = artHeader(c, g, x0, y0, W, H);
  else art = artGeneric(c, g, x0, y0, W, H);
  return `<g class="comp kind-${esc(c.kind)}" data-uid="${c.uid}" role="listitem">${art}
    <rect class="comp-frame" x="${f(x0 + 1.5)}" y="${f(y0 + 1.5)}" width="${f(W - 3)}" height="${f(H - 3)}" rx="5" fill="none" stroke="none" pointer-events="none"/>
    <title>${esc(c.ref ? c.ref + ' · ' : '')}${esc(c.name)}（${g.w}×${g.h} 格）</title>
  </g>`;
}

function refLabel(c, x, y, W, H, inside, opts = {}) {
  if (!c.ref) return '';
  if (inside) {
    return textSVG(x + W / 2, y + H / 2 + 3.6, c.ref, {
      size: opts.size || 11, weight: 700, fill: opts.fill || '#e9eef7'
    });
  }
  const above = c.y > 0;
  const ty = above ? y - 5 : y + H + 10;
  return textSVG(x + W / 2, ty, c.ref, {
    size: opts.size || 9.5, weight: 600, fill: opts.fill || '#6a7688',
    stroke: '#f3ecdd', strokeWidth: 2.6
  });
}

function artDip(c, g, x, y, W, H) {
  // 用引脚的实际范围决定芯片本体，避免旋转/旧数据导致本体过窄
  const xs = g.pins.map((p) => p.dx);
  const ys = g.pins.map((p) => p.dy);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const px0 = x + minX * PITCH;
  const py0 = y + minY * PITCH;
  const pw = (maxX - minX + 1) * PITCH;
  const ph = (maxY - minY + 1) * PITCH;

  // 长边方向几乎铺满，两排引脚之间留出本体厚度 → 看起来更“饱满”
  const swapped = c.rot === 90 || c.rot === 270;
  const ix = swapped ? PITCH * 0.56 : 2;
  const iy = swapped ? 2 : PITCH * 0.56;
  const bx = px0 + ix, by = py0 + iy;
  const bw = pw - ix * 2, bh = ph - iy * 2;
  const r = Math.min(6, Math.min(bw, bh) * 0.12);

  let s = rectSVG(bx, by, bw, bh, r, 'url(#pcbChipGrad)', 'stroke="#1a222c" stroke-width="1.2"');
  s += rectSVG(bx + 3, by + 3, bw - 6, bh - 6, Math.max(1, r - 2), 'none', 'stroke="#ffffff" stroke-opacity="0.055" stroke-width="1"');

  const p1 = g.pins.find((q) => q.num === 1) || g.pins[0];
  if (p1) {
    const ax = x + (p1.dx + 0.5) * PITCH;
    const ay = y + (p1.dy + 0.5) * PITCH;
    s += circleSVG(ax + (bx + bw / 2 - ax) * 0.42, ay + (by + bh / 2 - ay) * 0.42, 2.5, '#0c1117', 'opacity="0.9"');
  }
  s += textSVG(bx + bw / 2, by + bh / 2 + 3.6, c.ref, {
    size: Math.min(12, Math.max(9.5, bw / 10)), weight: 700, fill: '#e9eef7'
  });
  return s;
}

function artResistor(c, x, y, W, H) {
  const cy = y + H / 2;
  const bx = x + 1.35 * PITCH;
  const bw = 3.3 * PITCH;
  const bh = Math.min(16, H * 0.64);
  let s = '';
  s += lineSVG(x + PITCH * 0.5, cy, bx, cy, '#8d929a', 1.7, 'stroke-linecap="round"');
  s += lineSVG(bx + bw, cy, x + PITCH * 5.5, cy, '#8d929a', 1.7, 'stroke-linecap="round"');
  s += rectSVG(bx, cy - bh / 2, bw, bh, 3, '#f2e2c4', 'stroke="#c8a468" stroke-width="1"');
  const bands = ['#6b4423', '#1f2937', '#b91c1c'];
  bands.forEach((col, i) => {
    s += rectSVG(bx + bw * (0.2 + i * 0.19), cy - bh / 2 + 1, 3.2, bh - 2, 0.8, col);
  });
  s += refLabel(c, x, y, W, H, false);
  return s;
}

function artCrystal(c, x, y, W, H) {
  const cy = y + H / 2;
  const bx = x + 0.92 * PITCH;
  const bw = 1.16 * PITCH;
  const bh = Math.min(17, H * 0.66);
  let s = '';
  s += lineSVG(x + PITCH * 0.5, cy, bx, cy, '#8d929a', 1.7, 'stroke-linecap="round"');
  s += lineSVG(bx + bw, cy, x + PITCH * 2.5, cy, '#8d929a', 1.7, 'stroke-linecap="round"');
  s += rectSVG(bx, cy - bh / 2, bw, bh, bh / 2.4, 'url(#pcbMetalGrad)', 'stroke="#8e97a3" stroke-width="1"');
  s += rectSVG(bx + 3, cy - bh / 2 + 2, bw - 6, bh - 4, 2, 'none', 'stroke="#ffffff" stroke-opacity="0.4" stroke-width="0.8"');
  s += refLabel(c, x, y, W, H, false);
  return s;
}

function artLed(c, x, y, W, H) {
  const cx = x + PITCH;
  const cy = y + H / 2;
  const r = Math.min(13, H * 0.55);
  let s = '';
  s += lineSVG(x + PITCH * 0.5, cy, cx - r + 2, cy, '#8d929a', 1.6, 'stroke-linecap="round"');
  s += lineSVG(cx + r - 2, cy, x + PITCH * 1.5, cy, '#8d929a', 1.6, 'stroke-linecap="round"');
  s += circleSVG(cx, cy, r, 'url(#pcbLedGrad)', 'stroke="#8e2222" stroke-width="1"');
  s += circleSVG(cx - r * 0.25, cy - r * 0.28, r * 0.32, '#ffffff', 'opacity="0.38"');
  s += lineSVG(cx - r * 0.7, cy + r * 0.62, cx + r * 0.7, cy + r * 0.62, '#7f1d1d', 2, 'stroke-linecap="round"');
  s += textSVG(x + PITCH * 0.5, y + 4.5, '+', { size: 9, weight: 700, fill: '#b45309' });
  s += refLabel(c, x, y, W, H, false);
  return s;
}

function artCap(c, x, y, W, H) {
  const cx = x + PITCH;
  const cy = y + H / 2;
  const rx = PITCH * 0.34;
  const ry = Math.min(11, H * 0.42);
  let s = '';
  s += lineSVG(x + PITCH * 0.5, cy, cx - rx, cy, '#8d929a', 1.6, 'stroke-linecap="round"');
  s += lineSVG(cx + rx, cy, x + PITCH * 1.5, cy, '#8d929a', 1.6, 'stroke-linecap="round"');
  s += `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx)}" ry="${f(ry)}" fill="#ecdfc8" stroke="#b9a483" stroke-width="1"/>`;
  s += `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx * 0.5)}" ry="${f(ry * 0.5)}" fill="none" stroke="#c9b795" stroke-width="0.8" opacity="0.8"/>`;
  s += refLabel(c, x, y, W, H, false);
  return s;
}

function artTact(c, g, x, y, W, H) {
  const inset = 0.42 * PITCH;
  const s0 = Math.min(W, H) - inset * 2;
  const bx = x + (W - s0) / 2;
  const by = y + (H - s0) / 2;
  let s = '';
  g.pins.forEach((p) => {
    const px0 = x + (p.dx + 0.5) * PITCH;
    const py0 = y + (p.dy + 0.5) * PITCH;
    const tx = clamp(px0, bx + 3, bx + s0 - 3);
    const ty = clamp(py0, by + 3, by + s0 - 3);
    s += lineSVG(px0, py0, tx, ty, '#8d929a', 1.6, 'stroke-linecap="round"');
  });
  s += rectSVG(bx, by, s0, s0, 5, '#dfe4ea', 'stroke="#9aa6b5" stroke-width="1"');
  s += rectSVG(bx + 3, by + 3, s0 - 6, s0 - 6, 4, 'none', 'stroke="#ffffff" stroke-opacity="0.55" stroke-width="1"');
  s += circleSVG(bx + s0 / 2, by + s0 / 2, s0 * 0.26, '#c4ccd7', 'stroke="#8e9aa9" stroke-width="1"');
  s += circleSVG(bx + s0 / 2, by + s0 / 2, s0 * 0.13, '#aeb8c5');
  s += refLabel(c, x, y, W, H, false);
  return s;
}

function artSeg(c, x, y, W, H) {
  let s = '';
  s += rectSVG(x + 3, y + 3, W - 6, H - 6, 5, '#262c35', 'stroke="#12171d" stroke-width="1.2"');
  s += rectSVG(x + 7, y + 7, W - 14, H - 14, 3, '#1b2027', 'stroke="#3a424e" stroke-width="0.8"');
  const l = x + W * 0.3, t = y + H * 0.14, sw = W * 0.4, sh = H * 0.6;
  const segs = [
    [l + 7, t, l + sw - 7, t, 0.85],
    [l, t + 7, l, t + sh / 2 - 6, 0.28],
    [l + sw, t + 7, l + sw, t + sh / 2 - 6, 0.28],
    [l + 7, t + sh / 2, l + sw - 7, t + sh / 2, 0.28],
    [l, t + sh / 2 + 6, l, t + sh - 7, 0.28],
    [l + sw, t + sh / 2 + 6, l + sw, t + sh - 7, 0.28],
    [l + 7, t + sh, l + sw - 7, t + sh, 0.28]
  ];
  segs.forEach(([x1, y1, x2, y2, op]) => {
    s += lineSVG(x1, y1, x2, y2, '#f87171', 4, `stroke-linecap="round" opacity="${op}"`);
  });
  s += circleSVG(l + sw + 7, t + sh, 2.4, '#f87171', 'opacity="0.5"');
  s += textSVG(x + W / 2, y + H - 8, c.ref, { size: 8, weight: 600, fill: '#8ea0b6', mono: true });
  return s;
}

function artMatrix(c, x, y, W, H) {
  let s = '';
  s += rectSVG(x + 3, y + 3, W - 6, H - 6, 5, '#232830', 'stroke="#11151b" stroke-width="1.2"');
  s += rectSVG(x + 8, y + 8, W - 16, H - 16, 3, '#171b21', 'stroke="#333b46" stroke-width="0.8"');
  const cols = 8, rows = 8;
  const areaX = x + 0.8 * PITCH;
  const areaY = y + 0.8 * PITCH;
  const areaW = W - 1.6 * PITCH;
  const areaH = H - 1.6 * PITCH;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      s += circleSVG(areaX + areaW * (k / (cols - 1)), areaY + areaH * (r / (rows - 1)), 1.7, '#f87171', 'opacity="0.32"');
    }
  }
  s += textSVG(x + W / 2, y + H - 6, c.ref, { size: 8, weight: 600, fill: '#7f8b9c', mono: true });
  return s;
}

function artHeader(c, g, x, y, W, H) {
  const stripH = Math.min(15, H * 0.58);
  let s = '';
  s += rectSVG(x + 2.5, y + H / 2 - stripH / 2, W - 5, stripH, 2, '#1f2937', 'stroke="#0f172a" stroke-width="0.8"');
  g.pins.forEach((p) => {
    const cx = x + (p.dx + 0.5) * PITCH;
    s += rectSVG(cx - 3.3, y + H / 2 - 3.3, 6.6, 6.6, 1, '#d4a24c', 'stroke="#8f6520" stroke-width="0.7"');
    s += rectSVG(cx - 1.7, y + H / 2 - 1.7, 3.4, 3.4, 0.6, '#2b3138');
  });
  s += refLabel(c, x, y, W, H, false);
  return s;
}

function artGeneric(c, g, x, y, W, H) {
  let s = '';
  const inset = 2.5;
  s += rectSVG(x + inset, y + inset, W - inset * 2, H - inset * 2, 4, '#e9edf5', 'stroke="#a7b4c7" stroke-width="1"');
  s += rectSVG(x + inset + 2, y + inset + 2, W - inset * 2 - 4, Math.max(2, H * 0.16), 2, '#ffffff', 'opacity="0.55"');
  if (H >= 48 && W >= 52) {
    s += refLabel(c, x, y, W, H, true, { size: 11, fill: '#57657a' });
  } else {
    s += refLabel(c, x, y, W, H, false);
  }
  return s;
}

function artOccupy(c, g, x, y, W, H) {
  let s = '';
  s += rectSVG(x + 3, y + 3, W - 6, H - 6, 5, 'url(#pcbHatch)', 'stroke="#8c9aae" stroke-width="1.3" stroke-dasharray="7 4"');
  s += textSVG(x + W / 2, y + H / 2 - 1, c.name || '占用块', { size: Math.min(11, Math.max(8, W / 9)), weight: 600, fill: '#64748b' });
  s += textSVG(x + W / 2, y + H / 2 + 13, `${g.w} × ${g.h} 格`, { size: 8.5, fill: '#94a3b8', mono: true });
  return s;
}

/* ------------------------------ 焊盘 / 走线 ------------------------------ */

function padsSVG() {
  const out = [];
  Object.entries(state.pads).forEach(([k, p]) => {
    const { x, y } = parseKey(k);
    const cx = px(x), cy = py(y);
    const fill = p.net ? netColor(p.net) : 'url(#pcbPadGrad)';
    const rim = p.net ? netColorDark(p.net) : '#7f4519';
    out.push(`<g class="pad" data-key="${k}" data-net="${esc(p.net)}">
      <circle cx="${f(cx)}" cy="${f(cy)}" r="${PAD_R}" fill="${fill}" stroke="${rim}" stroke-width="1.1"/>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="${PAD_R - 2.1}" fill="none" stroke="#e8c39a" stroke-opacity="0.35" stroke-width="0.9"/>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="3.1" fill="#5a3817"/>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="2.2" fill="#38230e"/>
      <title>焊盘（第 ${x + 1} 列，第 ${y + 1} 行）${p.net ? ' · 网络 ' + esc(p.net) : ' · 未命名网络'}</title>
    </g>`);
  });
  return out.join('');
}

function pathD(pts, chamfer) {
  if (!pts.length) return '';
  if (pts.length === 1) return `M ${f(px(pts[0].x))} ${f(py(pts[0].y))}`;
  let d = `M ${f(px(pts[0].x))} ${f(py(pts[0].y))}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
    const p0 = { x: px(prev.x), y: py(prev.y) };
    const p1 = { x: px(cur.x), y: py(cur.y) };
    const p2 = { x: px(next.x), y: py(next.y) };
    const d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const d2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const c = Math.min(chamfer || 0, d1 / 2, d2 / 2);
    const straight = p0.x === p1.x || p0.y === p1.y;
    const straight2 = p1.x === p2.x || p1.y === p2.y;
    if (c < 0.6 || !straight || !straight2) {
      d += ` L ${f(p1.x)} ${f(p1.y)}`;
      continue;
    }
    const a = { x: p1.x + (p0.x - p1.x) / d1 * c, y: p1.y + (p0.y - p1.y) / d1 * c };
    const b = { x: p1.x + (p2.x - p1.x) / d2 * c, y: p1.y + (p2.y - p1.y) / d2 * c };
    d += ` L ${f(a.x)} ${f(a.y)} L ${f(b.x)} ${f(b.y)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${f(px(last.x))} ${f(py(last.y))}`;
  return d;
}

/** 焊锡线配色：默认按网络分色；state.solderColor = 'copper' 或没有网络时用铜色 */
function solderPalette(t) {
  if (state.solderColor === 'copper' || !t.net) {
    return { dark: '#6f3c10', base: '#b87333', light: '#dcae74', node: '#c98a4b' };
  }
  const [h, l] = netSlot(t.net);
  return {
    dark: netColorDark(t.net),
    base: netColor(t.net),
    light: hsl(h, 80, 78),
    node: hsl(h, l + 7)
  };
}

function traceSVG(t) {
  if (!t.pts || t.pts.length < 2) return '';
  const netLabel = t.net ? ` · 网络 ${esc(t.net)}` : '';
  if (t.kind === 'solder') {
    const d = pathD(t.pts, 6);
    const pal = solderPalette(t);
    let s = `<g class="trace trace-solder" data-uid="${t.uid}">
      <path d="${d}" fill="none" stroke="${pal.dark}" stroke-width="8.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>
      <path d="${d}" fill="none" stroke="${pal.base}" stroke-width="5.6" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="${d}" fill="none" stroke="${pal.light}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>`;
    t.pts.forEach((p) => {
      s += `<circle cx="${f(px(p.x))}" cy="${f(py(p.y))}" r="3.5" fill="${pal.node}" stroke="${pal.dark}" stroke-width="0.9"/>`;
    });
    s += `<title>焊锡走线${netLabel} · ${lengthText(t)}</title></g>`;
    return s;
  }
  const d = pathD(t.pts, 0);
  let s = `<g class="trace trace-jumper" data-uid="${t.uid}">
    <path d="${d}" fill="none" stroke="#ffffff" stroke-width="6.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>
    <path d="${d}" fill="none" stroke="#2563eb" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="7 5"/>`;
  [t.pts[0], t.pts[t.pts.length - 1]].forEach((p) => {
    s += `<circle cx="${f(px(p.x))}" cy="${f(py(p.y))}" r="3" fill="#ffffff" stroke="#2563eb" stroke-width="1.7"/>`;
  });
  s += `<title>飞线${netLabel} · ${lengthText(t)}</title></g>`;
  return s;
}

/* ------------------------------ 正面接线示意（未布线逻辑连接） ------------------------------ */

/** 这个网络的焊盘是否已经全部被焊锡走线连通 */
function netIsRouted(n) {
  if (n.pads.length < 2) return false;
  const parent = new Map(n.pads.map((p) => [p.key, p.key]));
  const find = (k) => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(k) !== r) { const nx = parent.get(k); parent.set(k, r); k = nx; }
    return r;
  };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  state.traces.forEach((t) => {
    if (t.kind !== 'solder') return;
    const keys = [];
    traceHoles(t, (x, y) => {
      const k = padKey(x, y);
      if (parent.has(k)) keys.push(k);
    });
    for (let i = 1; i < keys.length; i++) union(keys[0], keys[i]);
  });
  const root = find(n.pads[0].key);
  return n.pads.every((p) => find(p.key) === root);
}

function wireLayerSVG() {
  // 只提示“还没连通”的网络；已经用焊锡线连好的不再画虚线
  const nets = collectNets().filter((n) => n.pads.length >= 2 && !netIsRouted(n));
  if (!nets.length) return '';
  const parts = [];
  nets.forEach((n) => {
    const col = netColor(n.name);
    mstEdges(n.pads).forEach(([a, b]) => {
      parts.push(`<line class="wire-link" x1="${f(px(a.x))}" y1="${f(py(a.y))}" x2="${f(px(b.x))}" y2="${f(py(b.y))}" stroke="${col}" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="2 6" opacity="0.9"/>`);
    });
    n.pads.forEach((p) => {
      parts.push(`<circle class="wire-link" cx="${f(px(p.x))}" cy="${f(py(p.y))}" r="3.6" fill="${col}" stroke="#ffffff" stroke-width="1.2"/>`);
    });
  });
  return parts.join('');
}

/* ------------------------------ 侧板缩略图 ------------------------------ */

const miniView = { scale: 1, tx: 0, ty: 0 };

function miniTf(W, H) {
  const s = miniView.scale;
  const cx = W / 2 + miniView.tx;
  const cy = H / 2 + miniView.ty;
  return `translate(${f(cx)} ${f(cy)}) scale(${s.toFixed(4)}) translate(${f(-W / 2)} ${f(-H / 2)})`;
}

function applyMiniTransform() {
  const g = document.getElementById('miniRoot');
  if (!g) return;
  g.setAttribute('transform', miniTf(gridW(), gridH()));
}

function miniTraceSVG(t) {
  if (!t.pts || t.pts.length < 2) return '';
  const d = pathD(t.pts, 0);
  if (t.kind === 'solder') {
    const pal = solderPalette(t);
    return `<path d="${d}" fill="none" stroke="${pal.base}" stroke-width="5.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>`;
  }
  return `<path d="${d}" fill="none" stroke="#2563eb" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="6 4"/>`;
}

function miniCompSVG(c) {
  const g = compGeom(c);
  const x = MX + c.x * PITCH + 2;
  const y = MY + c.y * PITCH + 2;
  const w = g.w * PITCH - 4;
  const h = g.h * PITCH - 4;
  if (c.occupy) {
    return `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="4" fill="rgba(37,99,235,0.12)" stroke="#2563eb" stroke-width="1.4" stroke-dasharray="5 4"/>`;
  }
  let s = `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="4" fill="#39424f" stroke="#1b222b" stroke-width="1.2"/>`;
  if (c.ref) {
    s += `<text x="${f(x + w / 2)}" y="${f(y + h / 2 + 3.4)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#e9eef7">${esc(c.ref)}</text>`;
  }
  return s;
}

function miniPadsSVG() {
  const keys = Object.keys(state.pads);
  if (!keys.length) return '';
  return keys.map((k) => {
    const parts = k.split(',');
    const pad = state.pads[k];
    const fill = pad && pad.net ? netColor(pad.net) : '#b87333';
    return `<circle cx="${f(px(Number(parts[0])))}" cy="${f(py(Number(parts[1])))}" r="3.2" fill="${fill}" opacity="0.9"/>`;
  }).join('');
}

function renderMini() {
  const svg = document.getElementById('miniSvg');
  if (!svg) return;
  const W = gridW();
  const H = gridH();
  const bx = MX;
  const by = MY;
  const bw = state.cols * PITCH;
  const bh = state.rows * PITCH;

  const p = [];
  p.push(`<defs>
    <pattern id="miniHoles" width="${PITCH}" height="${PITCH}" patternUnits="userSpaceOnUse" x="${bx}" y="${by}">
      <circle cx="${PITCH / 2}" cy="${PITCH / 2}" r="${f(HOLE_R * 0.92)}" fill="#cdbc9c"/>
    </pattern>
    <clipPath id="miniClip"><rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="6"/></clipPath>
  </defs>`);
  const mirrored = state.viewMode === 'back';
  p.push(`<g id="miniRoot" transform="${miniTf(W, H)}">`);
  // 背面视图时侧板也跟着左右镜像，和主画布方向一致
  if (mirrored) p.push(`<g id="miniMirror" transform="translate(${f(2 * (bx + bw / 2))} 0) scale(-1 1)">`);
  p.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="6" fill="#f6f0e2" stroke="#d9c9a9" stroke-width="1.4"/>`);
  if (state.sideBg && state.bg.data) {
    p.push(`<g clip-path="url(#miniClip)" opacity="${f(state.bg.opacity)}"><image href="${state.bg.data}" x="${bx}" y="${by}" width="${bw}" height="${bh}" preserveAspectRatio="xMidYMid meet"/></g>`);
  }
  p.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="6" fill="url(#miniHoles)" opacity="0.85"/>`);
  p.push(miniPadsSVG());
  p.push(state.traces.map(miniTraceSVG).join(''));
  p.push(state.components.map(miniCompSVG).join(''));
  if (mirrored) p.push('</g>');
  p.push('</g>');
  svg.classList.toggle('mirrored', mirrored);

  const pad = 6;
  svg.setAttribute('viewBox', `${bx - pad} ${by - pad} ${bw + pad * 2} ${bh + pad * 2}`);
  svg.setAttribute('aria-label', `洞洞板 ${state.cols} 列 × ${state.rows} 行 · ${state.components.length} 个元件 · ${state.traces.length} 条走线`);
  svg.innerHTML = p.join('');
}

function resetMiniView() {
  miniView.scale = 1;
  miniView.tx = 0;
  miniView.ty = 0;
  applyMiniTransform();
}

/* ------------------------------ 覆盖层 ------------------------------ */

function renderOverlay() {
  const layer = document.getElementById('layerOverlay');
  if (!layer) return;
  let s = '';
  s += highlightSVG();
  s += selectionSVG();
  s += conflictSVG();
  s += ghostSVG();
  s += occupyPreviewSVG();
  s += draftSVG();
  s += locateSVG();
  // 内容没变就不重建：按下时把指针下的节点换掉，浏览器就不会再派发 click / dblclick
  if (layer.lastHTML === s) return;
  layer.lastHTML = s;
  layer.innerHTML = s;
}

/** 引脚编号：芯片（DIP）和 10 脚以上的封装常驻显示数字，方便对线 */
function pinNumbersSVG() {
  const parts = [];
  state.components.forEach((c) => {
    if (c.occupy) return;
    const g = compGeom(c);
    if (!(c.kind === 'dip' || g.pins.length >= 10)) return;
    const x0 = MX + c.x * PITCH;
    const y0 = MY + c.y * PITCH;
    const chip = c.kind === 'dip';
    g.pins.forEach((p) => {
      const cx = x0 + (p.dx + 0.5) * PITCH;
      const cy = y0 + (p.dy + 0.5) * PITCH;
      let ox = 0, oy = 0;
      if (chip) {
        if (p.dy === 0) oy = PITCH * 0.38;
        else if (p.dy === g.h - 1) oy = -PITCH * 0.38;
        else if (p.dx === 0) ox = PITCH * 0.38;
        else if (p.dx === g.w - 1) ox = -PITCH * 0.38;
      } else if (g.h === 1) {
        oy = c.y > 0 ? -PITCH * 0.42 : PITCH * 0.52;
      } else {
        if (p.dx === 0) ox = -PITCH * 0.4;
        else if (p.dx === g.w - 1) ox = PITCH * 0.4;
        if (p.dy === 0) oy = -PITCH * 0.36;
        else if (p.dy === g.h - 1) oy = PITCH * 0.44;
      }
      parts.push(textSVG(cx + ox, cy + oy + 2.8, String(p.num == null ? '' : p.num), {
        size: 9, weight: 700,
        fill: chip ? '#e8eef7' : '#3f4c5f',
        stroke: chip ? '#1b222b' : '#f7f3e9',
        strokeWidth: 2.4
      }));
    });
  });
  return parts.join('');
}

function selectionSVG() {
  if (!selection) return '';
  let s = '';
  if (selection.type === 'component') {
    const c = state.components.find((x) => x.uid === selection.uid);
    if (!c) return '';
    const g = compGeom(c);
    const x0 = MX + c.x * PITCH, y0 = MY + c.y * PITCH;
    const W = g.w * PITCH, H = g.h * PITCH;
    s += rectSVG(x0 - 2, y0 - 2, W + 4, H + 4, 7, 'none', 'stroke="#2563eb" stroke-width="1.7" stroke-dasharray="7 4"');
  } else if (selection.type === 'trace') {
    const t = state.traces.find((x) => x.uid === selection.uid);
    if (!t) return '';
    const d = pathD(t.pts, t.kind === 'solder' ? 6 : 0);
    s += `<path d="${d}" fill="none" stroke="#2563eb" stroke-width="13" stroke-linecap="round" stroke-linejoin="round" opacity="0.16"/>`;
    t.pts.forEach((p, i) => {
      s += `<circle class="vertex" data-vertex="${i}" data-trace="${t.uid}" cx="${f(px(p.x))}" cy="${f(py(p.y))}" r="4.6" fill="#ffffff" stroke="#2563eb" stroke-width="2" style="cursor:grab"/>`;
    });
  } else if (selection.type === 'pad') {
    const p = state.pads[selection.key];
    if (!p) return '';
    const { x, y } = parseKey(selection.key);
    s += `<circle cx="${f(px(x))}" cy="${f(py(y))}" r="11.5" fill="none" stroke="#2563eb" stroke-width="2" stroke-dasharray="5 3"/>`;
    s += textSVG(px(x), py(y) - 15, p.net || '未命名焊盘', {
      size: 9, weight: 700, fill: p.net ? netColorText(p.net) : '#64748b', stroke: '#f7f3e9', strokeWidth: 2.6
    });
  }
  return s;
}

function conflictSVG() {
  if (!conflictList.length) return '';
  return conflictList.map((c) => {
    const cx = px(c.x), cy = py(c.y);
    return `<g>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="10.5" fill="none" stroke="#dc2626" stroke-width="2" class="conflict-ring"/>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="10.5" fill="#dc2626" opacity="0.08"/>
    </g>`;
  }).join('');
}

/** 从检查结果跳过来时的定位标记：蓝色双环 + 十字，和红色冲突圈区分开 */
function locateSVG() {
  if (!locateMark) return '';
  const cx = px(locateMark.x), cy = py(locateMark.y);
  const ring = (r, w, cls) => `<circle class="${cls}" cx="${f(cx)}" cy="${f(cy)}" r="${r}" fill="none" stroke="#2563eb" stroke-width="${w}"/>`;
  const ticks = [[0, -1], [1, 0], [0, 1], [-1, 0]]
    .map(([dx, dy]) => lineSVG(cx + dx * 15, cy + dy * 15, cx + dx * 29, cy + dy * 29, '#2563eb', 2.4, 'stroke-linecap="round"')).join('');
  return `<g id="locateMark" pointer-events="none">${ring(15, 2.6, '')}${ring(22, 2, 'locate-pulse')}${ticks}</g>`;
}

function highlightSVG() {
  if (!highlightNet) return '';
  const color = netColor(highlightNet);
  const items = Object.entries(state.pads).filter(([, p]) => p.net === highlightNet);
  if (!items.length) return '';
  return items.map(([k]) => {
    const { x, y } = parseKey(k);
    const cx = px(x), cy = py(y);
    return `<g>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="10.8" fill="none" stroke="${color}" stroke-width="1.8" opacity="0.9"/>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="12.5" fill="none" stroke="${color}" stroke-width="0.8" opacity="0.35"/>
      ${textSVG(cx, cy - 14, highlightNet, { size: 8.5, weight: 700, fill: netColorText(highlightNet), stroke: '#f7f3e9', strokeWidth: 2.6 })}
    </g>`;
  }).join('');
}

function ghostSVG() {
  if (!hoverGhost || !hoverGhost.comp) return '';
  const c = hoverGhost.comp;
  const valid = hoverGhost.valid;
  const g = compGeom(c);
  const x0 = MX + c.x * PITCH, y0 = MY + c.y * PITCH;
  const W = g.w * PITCH, H = g.h * PITCH;
  const color = valid ? '#2563eb' : '#dc2626';
  let s = `<g opacity="0.72" pointer-events="none">
    <rect x="${f(x0 + 1)}" y="${f(y0 + 1)}" width="${f(W - 2)}" height="${f(H - 2)}" rx="6" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="1.8" stroke-dasharray="6 4"/>`;
  g.pins.forEach((p) => {
    s += `<circle cx="${f(x0 + (p.dx + 0.5) * PITCH)}" cy="${f(y0 + (p.dy + 0.5) * PITCH)}" r="5.2" fill="${color}" opacity="0.55" stroke="#ffffff" stroke-width="1"/>`;
  });
  s += textSVG(x0 + W / 2, y0 + H / 2 + 4, `${g.w} × ${g.h}`, { size: 11, weight: 700, fill: color });
  s += `</g>`;
  return s;
}

function occupyPreviewSVG() {
  if (!drag || drag.type !== 'occupy') return '';
  const x = Math.min(drag.start.x, drag.end.x);
  const y = Math.min(drag.start.y, drag.end.y);
  const w = Math.abs(drag.end.x - drag.start.x) + 1;
  const h = Math.abs(drag.end.y - drag.start.y) + 1;
  const x0 = MX + x * PITCH, y0 = MY + y * PITCH;
  return `<g pointer-events="none">
    <rect x="${f(x0 + 1)}" y="${f(y0 + 1)}" width="${f(w * PITCH - 2)}" height="${f(h * PITCH - 2)}" rx="5"
      fill="#2563eb" fill-opacity="0.1" stroke="#2563eb" stroke-width="1.8" stroke-dasharray="7 4"/>
    ${textSVG(x0 + w * PITCH / 2, y0 + h * PITCH / 2 + 4, `${w} × ${h}`, { size: 11, weight: 700, fill: '#2563eb' })}
  </g>`;
}

function draftSVG() {
  if (!draft || !draft.pts.length) return '';
  const isSolder = draft.kind === 'solder';
  const pts = isSolder ? orthogonalize(draft.pts.concat(draft.cursor ? [draft.cursor] : [])) : draft.pts.concat(draft.cursor ? [draft.cursor] : []);
  if (pts.length < 2) {
    const p = pts[0];
    return `<circle cx="${f(px(p.x))}" cy="${f(py(p.y))}" r="6" fill="none" stroke="${isSolder ? '#b87333' : '#2563eb'}" stroke-width="2"/>`;
  }
  const d = pathD(pts, isSolder ? 6 : 0);
  const color = isSolder ? '#b87333' : '#2563eb';
  let s = `<g pointer-events="none">
    <path d="${d}" fill="none" stroke="#ffffff" stroke-width="7" opacity="0.65" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-dasharray="6 5" stroke-linecap="round" stroke-linejoin="round"/>`;
  draft.pts.forEach((p) => {
    s += `<circle cx="${f(px(p.x))}" cy="${f(py(p.y))}" r="3.6" fill="${color}" stroke="#ffffff" stroke-width="1.2"/>`;
  });
  s += `</g>`;
  return s;
}

/* ------------------------------ 冲突检测 ------------------------------ */

function computeConflicts() {
  const byHole = new Map();
  state.traces.forEach((t) => {
    if (t.kind !== 'solder') return;
    traceHoles(t, (x, y) => {
      const k = padKey(x, y);
      if (!byHole.has(k)) byHole.set(k, []);
      const arr = byHole.get(k);
      if (!arr.some((a) => a.uid === t.uid)) arr.push({ uid: t.uid, net: t.net || '' });
    });
  });
  const out = [];
  byHole.forEach((arr, k) => {
    const named = new Set(arr.map((a) => a.net).filter(Boolean));
    let bad = named.size > 1;
    if (!bad && named.size === 1 && arr.some((a) => !a.net)) bad = true;
    if (bad) {
      const { x, y } = parseKey(k);
      out.push({ x, y, reason: '走线交叉' });
      return;
    }
    const pad = state.pads[k];
    if (pad && pad.net) {
      const hit = arr.some((a) => a.net && a.net !== pad.net);
      if (hit) {
        const { x, y } = parseKey(k);
        out.push({ x, y, reason: '压到其他网络焊盘' });
      }
    }
  });
  return out;
}

/* ------------------------------ 状态栏 / 缩略图 ------------------------------ */

function updateStatus() {
  const elBoard = document.getElementById('statBoard');
  const elParts = document.getElementById('statParts');
  const elTraces = document.getElementById('statTraces');
  const elPads = document.getElementById('statPads');
  const elConflict = document.getElementById('statConflict');
  if (elBoard) elBoard.textContent = `${state.cols} × ${state.rows} · ${state.cols * state.rows} 孔`;
  if (elParts) elParts.textContent = `${state.components.length} 个元件`;
  if (elTraces) elTraces.textContent = `${state.traces.length} 条走线`;
  if (elPads) elPads.textContent = `${Object.keys(state.pads).length} 个焊盘`;
  if (elConflict) {
    if (conflictList.length) {
      elConflict.hidden = false;
      elConflict.textContent = `${conflictList.length} 处走线冲突`;
      elConflict.title = '焊锡线在同一个孔交叉或压到其他网络的焊盘，建议改为飞线。';
    } else {
      elConflict.hidden = true;
    }
  }
}

function libThumbSVG(def) {
  const pad = 7;
  const s = Math.min((54 - pad) / def.w, (40 - pad) / def.h);
  const bx = (54 - def.w * s) / 2;
  const by = (40 - def.h * s) / 2;
  const chip = def.kind === 'dip' || def.kind === 'seg' || def.kind === 'matrix' || def.kind === 'header';
  const bodyFill = chip ? '#3d4653' : '#e2d2b4';
  const stroke = chip ? '#20262e' : '#b9a078';
  let svg = `<svg viewBox="0 0 54 40" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`;
  svg += `<rect width="54" height="40" fill="#f4efe3"/>`;
  for (let i = 1; i < 6; i++) {
    svg += `<line x1="${i * 9}" y1="0" x2="${i * 9}" y2="40" stroke="#e6dcc7" stroke-width="0.6"/>`;
  }
  svg += `<rect x="${f(bx + 1)}" y="${f(by + 1)}" width="${f(def.w * s - 2)}" height="${f(def.h * s - 2)}" rx="2.5" fill="${bodyFill}" stroke="${stroke}" stroke-width="0.9"/>`;
  def.pins.forEach((p) => {
    svg += `<circle cx="${f(bx + (p.dx + 0.5) * s)}" cy="${f(by + (p.dy + 0.5) * s)}" r="1.7" fill="#b87333" stroke="#7a4214" stroke-width="0.5"/>`;
  });
  svg += `</svg>`;
  return svg;
}
