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
#boardSvg[data-view="back"] .board-face { fill: url(#pcbBoardBack); }
#boardSvg[data-view="back"] .holes { fill: url(#pcbHolesBack); }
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

function gradSVG(id, stops, attrs = 'x1="0" y1="0" x2="0" y2="1"', tag = 'linearGradient') {
  return `<${tag} id="${id}" ${attrs}>${stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a == null ? '' : ` stop-opacity="${a}"`}/>`).join('')}</${tag}>`;
}

function svgDefs() {
  const dome = 'cx="0.38" cy="0.32" r="0.78"';
  const radial = (id, stops, attrs = dome) => gradSVG(id, stops, attrs, 'radialGradient');
  const c = PITCH / 2;
  // 孔位图案：正面铜环较淡，背面（焊接面）铜环明显；整板只用一个矩形平铺
  const holes = (id, ring, edge, op) => `<pattern id="${id}" width="${PITCH}" height="${PITCH}" patternUnits="userSpaceOnUse" x="${MX}" y="${MY}">
    <path d="M${PITCH} 0V${PITCH}H0" fill="none" stroke="#b89f6c" stroke-width="0.6" opacity="0.22"/>
    <circle cx="${c}" cy="${c}" r="6.6" fill="${ring}" stroke="${edge}" stroke-width="0.7" opacity="${op}"/>
    <circle cx="${c}" cy="${c}" r="${HOLE_R}" fill="#5b4a33"/>
    <path d="M${c - 2.6} ${c + 1.7}A${HOLE_R} ${HOLE_R} 0 0 0 ${c + 2.6} ${c + 1.7}" fill="none" stroke="#fff6df" stroke-width="0.9" opacity="0.7"/>
  </pattern>`;
  return [
    gradSVG('pcbBoardGrad', [[0, '#f9f2e0'], [1, '#eee1c4']], 'x1="0" y1="0" x2="0.3" y2="1"'),
    gradSVG('pcbBoardBack', [[0, '#f6ebd2'], [1, '#ead9b6']], 'x1="0" y1="0" x2="0.3" y2="1"'),
    radial('pcbPadGrad', [[0, '#eebd84'], [0.55, '#c98544'], [1, '#9c5920']], 'cx="0.35" cy="0.3" r="0.85"'),
    // 元件材质
    gradSVG('mChip', [[0, '#4a525e'], [0.12, '#363d48'], [0.88, '#262c35'], [1, '#1a1f26']]),
    gradSVG('mBlack', [[0, '#545b66'], [0.35, '#2d333c'], [1, '#15181d']]),
    gradSVG('mMetal', [[0, '#fbfcfd'], [0.45, '#c6ccd4'], [0.55, '#aab2bc'], [1, '#e2e6ea']]),
    gradSVG('mLead', [[0, '#f4f6f8'], [0.5, '#b4bbc4'], [1, '#7f8791']]),
    gradSVG('mResistor', [[0, '#fbeed0'], [0.35, '#ecd3a0'], [1, '#b98f4f']]),
    gradSVG('mGreen', [[0, '#4fbd80'], [0.5, '#279158'], [1, '#17683c']]),
    gradSVG('mBlue', [[0, '#5a9bf0'], [0.5, '#2c6fd0'], [1, '#1a4a96']]),
    gradSVG('mGold', [[0, '#fff0b8'], [0.5, '#dcae4c'], [1, '#94691c']]),
    gradSVG('mModule', [[0, '#e9eef6'], [1, '#c5d0e0']]),
    gradSVG('mShine', [[0, '#ffffff', 0.55], [1, '#ffffff', 0]]),
    radial('mCeramic', [[0, '#fbd79a'], [0.6, '#e0a14c'], [1, '#a9691f']]),
    radial('mCan', [[0, '#ffffff'], [0.6, '#cdd3da'], [1, '#8d96a1']]),
    radial('mKnob', [[0, '#6d7683'], [0.6, '#363d47'], [1, '#171b20']]),
    radial('mRed', [[0, '#ffc9c0'], [0.45, '#f2504a'], [1, '#a11717']]),
    radial('mMilk', [[0, '#ffffff'], [0.6, '#e6ebf2'], [1, '#a5b0bf']]),
    gradSVG('mTwoTone', [[0, '#e5403c'], [0.42, '#f38a7c'], [0.58, '#8fd694'], [1, '#22913f']], 'x1="0" y1="0" x2="1" y2="0"'),
    `<pattern id="pcbHatch" width="8" height="8" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
      <rect width="8" height="8" fill="#e8eefb" opacity="0.55"/><line x1="0" y1="0" x2="0" y2="8" stroke="#7d93bd" stroke-width="1.6" opacity="0.4"/></pattern>`,
    holes('pcbHoles', '#dcb888', '#b98a52', 0.42),
    holes('pcbHolesBack', '#d59a5c', '#935a24', 0.95),
    `<clipPath id="pcbBoardClip"><rect x="${MX}" y="${MY}" width="${state.cols * PITCH}" height="${state.rows * PITCH}" rx="4"/></clipPath>`,
    `<filter id="pcbShadow" x="-8%" y="-8%" width="116%" height="126%">
      <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#4a3a1c" flood-opacity="0.22"/>
      <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#1f2a3d" flood-opacity="0.18"/>
    </filter>`
  ].join('');
}

function boardLayerSVG() {
  const x = MX, y = MY, w = state.cols * PITCH, h = state.rows * PITCH;
  const E = 7; // 板边比孔位区多出的宽度
  const parts = [
    // 板厚 + 板面 + 边缘高光
    `<rect x="${x - E}" y="${y - E + 3}" width="${w + E * 2}" height="${h + E * 2}" rx="9" fill="#b99c66" filter="url(#pcbShadow)"/>`,
    `<rect class="board-face" x="${x - E}" y="${y - E}" width="${w + E * 2}" height="${h + E * 2}" rx="9" fill="url(#pcbBoardGrad)" stroke="#c6ab76" stroke-width="1"/>`,
    `<rect x="${x - E + 1.6}" y="${y - E + 1.6}" width="${w + E * 2 - 3.2}" height="${h + E * 2 - 3.2}" rx="7.6" fill="none" stroke="#fffaf0" stroke-width="1.3" opacity="0.85"/>`
  ];
  if (state.bg.data) {
    parts.push(`<g id="pcbBgImage" clip-path="url(#pcbBoardClip)" opacity="${f(state.bg.opacity)}">
      <image href="${esc(state.bg.data)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/>
    </g>`);
  }
  // 孔位：用图案平铺，250×100 也只是一个 rect，不生成上万个节点
  parts.push(`<rect class="holes" x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#pcbHoles)" aria-hidden="true"/>`);

  // 标尺：每 5 格一个数字
  const marks = [];
  for (let gx = 0; gx < state.cols; gx++) {
    if (gx && (gx + 1) % 5) continue;
    marks.push(textSVG(px(gx), y - E - 7, String(gx + 1), { size: 9, fill: '#6d7f99', mono: true }));
    marks.push(lineSVG(px(gx), y - E - 4.5, px(gx), y - E - 1.5, '#a9b7cb', 1));
  }
  for (let gy = 0; gy < state.rows; gy++) {
    if (gy && (gy + 1) % 5) continue;
    marks.push(textSVG(x - E - 6, py(gy) + 3, String(gy + 1), { size: 9, fill: '#6d7f99', mono: true, anchor: 'end' }));
    marks.push(lineSVG(x - E - 4.5, py(gy), x - E - 1.5, py(gy), '#a9b7cb', 1));
  }
  parts.push(`<g class="rulers" aria-hidden="true">${marks.join('')}</g>`);
  return parts.join('');
}

function renderAll() {
  buildShell();
  renderScene();
  renderOverlay();
  updateStatus();
  applyViewUI(); // 换板会直接改 viewMode，按钮状态要跟上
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

/* ------------------------------ 元件绘制 ------------------------------
   所有 art* 都在「未旋转」的本地坐标里作画：原点是占格左上角，单位 px；
   旋转由 compSVG 统一套 transform。引脚位置一律取自 basePins，改过尺寸的元件也能画对。 */

const ART = {
  resistor: artResistor, crystal: artCrystal, led: artLed, led2: artLed, ledrgb: artLed,
  cap: artCap, ecap: artEcap, diode: artDiode, buzzer: artBuzzer, tact: artTact,
  trimmer: artTrimmer, pot: artPot, to92: artTo92, to220: artTo220, dip: artDip,
  seg: artSeg, matrix: artMatrix, header: artHeader, header2: artHeader, dipsw: artDipSwitch, term: artTerminal
};

/** 元件本体（本地坐标）。a = { kind, W, H, pins:[{ x, y, num, label }] } */
function compArt(c) {
  const a = {
    kind: c.kind, W: c.baseW * PITCH, H: c.baseH * PITCH,
    pins: c.basePins.map((p) => ({ x: (p.dx + 0.5) * PITCH, y: (p.dy + 0.5) * PITCH, num: p.num, label: p.label }))
  };
  return (a.pins.length && ART[c.kind] ? ART[c.kind] : artGeneric)(a);
}

function compSVG(c) {
  const g = compGeom(c);
  const x0 = MX + c.x * PITCH;
  const y0 = MY + c.y * PITCH;
  const W = g.w * PITCH;
  const H = g.h * PITCH;
  let art;
  if (c.occupy) {
    art = artOccupy(c, g, x0, y0, W, H);
  } else {
    const shift = { 0: [0, 0], 90: [W, 0], 180: [W, H], 270: [0, H] }[g.rot] || [0, 0];
    art = `<g transform="translate(${f(x0 + shift[0])} ${f(y0 + shift[1])}) rotate(${g.rot})">${compArt(c)}</g>${refLabel(c, g, x0, y0, W, H)}`;
  }
  // 透明的整块矩形让空隙处也能悬停出提示
  return `<g class="comp kind-${esc(c.kind)}" data-uid="${esc(c.uid)}" role="listitem">
    <rect x="${f(x0)}" y="${f(y0)}" width="${f(W)}" height="${f(H)}" fill="#fff" fill-opacity="0"/>${art}
    <rect class="comp-frame" x="${f(x0 + 1.5)}" y="${f(y0 + 1.5)}" width="${f(W - 3)}" height="${f(H - 3)}" rx="5" fill="none" stroke="none" pointer-events="none"/>
    <title>${esc(c.ref ? c.ref + ' · ' : '')}${esc(c.name)}（${g.w}×${g.h} 格）</title>
  </g>`;
}

const REF_INSIDE = new Set(['dip', 'seg', 'matrix', 'custom', 'twopin']);

/** 位号始终正着读：大块元件写在本体中间，小元件写在外侧 */
function refLabel(c, g, x, y, W, H) {
  if (!c.ref) return '';
  const cx = x + W / 2;
  if (REF_INSIDE.has(c.kind) && Math.min(W, H) >= PITCH * 3) {
    const light = c.kind === 'custom' || c.kind === 'twopin';
    const low = c.kind === 'seg' || c.kind === 'matrix';
    const size = low ? 8 : 12;
    return textSVG(cx, low ? y + H - PITCH * 0.95 : y + H / 2 + 4, c.ref, { size, weight: 700, fill: light ? '#3c4a60' : low ? '#a9b6c8' : '#f1f5fb' });
  }
  const below = c.y === 0;
  return textSVG(cx, below ? y + H + (g.h === 1 && pinTagged(c) ? 21 : 12) : y - (c.kind === 'header2' && c.rot % 180 ? 14 : 5), c.ref, {
    size: 9.5, weight: 700, fill: '#46546a', stroke: '#f6eedb', strokeWidth: 2.8
  });
}

const softShadow = (x, y, w, h, r) => rectSVG(x + 1, y + 2.4, w, h, r, '#2a2110', 'opacity="0.24"');
const roundShadow = (cx, cy, r) => circleSVG(cx + 1, cy + 2.4, r, '#2a2110', 'opacity="0.24"');

/** 金属引线 */
function leadSVG(x1, y1, x2, y2, w = 2.6) {
  if (Math.hypot(x2 - x1, y2 - y1) < 1) return '';
  return lineSVG(x1, y1, x2, y2, '#79828d', w, 'stroke-linecap="round"') + lineSVG(x1, y1 - 0.4, x2, y2 - 0.4, '#e9edf1', w * 0.42, 'stroke-linecap="round"');
}

/** 两脚元件：以首尾两脚连线为轴作画，draw 收到半轴长 L 与放大系数 k */
function axialArt(a, draw) {
  const p = a.pins[0], q = a.pins[a.pins.length - 1];
  const len = Math.hypot(q.x - p.x, q.y - p.y);
  const ang = Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI;
  const k = clamp(Math.min(a.W, a.H) / PITCH, 1, 4);
  return `<g transform="translate(${f((p.x + q.x) / 2)} ${f((p.y + q.y) / 2)}) rotate(${f(ang)})">${draw(len / 2, k)}</g>`;
}

/** 多脚小元件：本体中心，引线从各脚连过来 */
const pinsCenter = (a) => ({
  x: a.pins.reduce((n, p) => n + p.x, 0) / a.pins.length,
  y: a.pins.reduce((n, p) => n + p.y, 0) / a.pins.length
});

function artResistor(a) {
  return axialArt(a, (L, k) => {
    const b = clamp(L - 15, 9, 36 * k), r = 7.4 * k, n = r * 0.78, e = Math.min(9 * k, b * 0.4);
    const body = `M${f(-b + 3)} ${f(-r)}H${f(-b + e)}Q${f(-b + e + 3)} ${f(-n)} ${f(-b + e + 6)} ${f(-n)}H${f(b - e - 6)}Q${f(b - e - 3)} ${f(-n)} ${f(b - e)} ${f(-r)}H${f(b - 3)}Q${f(b + 1)} 0 ${f(b - 3)} ${f(r)}H${f(b - e)}Q${f(b - e - 3)} ${f(n)} ${f(b - e - 6)} ${f(n)}H${f(-b + e + 6)}Q${f(-b + e + 3)} ${f(n)} ${f(-b + e)} ${f(r)}H${f(-b + 3)}Q${f(-b - 1)} 0 ${f(-b + 3)} ${f(-r)}Z`;
    const bands = [[-b + e * 0.45, '#8a4b1f', r], [-b * 0.3, '#1d1d1f', n], [b * 0.02, '#c9302c', n], [b - e * 0.75, '#c99a2e', r]];
    return leadSVG(-L, 0, L, 0)
      + `<path d="${body}" transform="translate(1 2.4)" fill="#2a2110" opacity="0.24"/><path d="${body}" fill="url(#mResistor)" stroke="#8d6a34" stroke-width="0.8"/>`
      + bands.map(([x, col, h]) => rectSVG(x - 1.6, -h + 0.5, 3.4, h * 2 - 1, 0.6, col)).join('')
      + rectSVG(-b + 5, -n + 1.4, b * 2 - 10, 2, 1, '#ffffff', 'opacity="0.5"');
  });
}

function artDiode(a) {
  return axialArt(a, (L, k) => {
    const b = clamp(L - 13, 8, 24 * k), r = 7 * k;
    return leadSVG(-L, 0, L, 0) + softShadow(-b, -r, b * 2, r * 2, 2.5)
      + rectSVG(-b, -r, b * 2, r * 2, 2.5, 'url(#mBlack)', 'stroke="#0d1014" stroke-width="0.8"')
      + rectSVG(b - 9 * Math.min(k, b / 14), -r + 0.4, 5, r * 2 - 0.8, 0.5, 'url(#mMetal)')
      + rectSVG(-b + 3, -r + 1.6, b * 2 - 6, 1.6, 0.8, '#ffffff', 'opacity="0.28"');
  });
}

function artCrystal(a) {
  return axialArt(a, (L, k) => {
    const b = clamp(L - 4, 13, 24 * k), r = 8.6 * k;
    return leadSVG(-L, 0, L, 0) + softShadow(-b, -r, b * 2, r * 2, r)
      + rectSVG(-b, -r, b * 2, r * 2, r, 'url(#mMetal)', 'stroke="#7d8793" stroke-width="0.9"')
      + rectSVG(-b + 3, -r + 3, b * 2 - 6, r * 2 - 6, r - 3, 'url(#mMetal)', 'stroke="#ffffff" stroke-width="0.8"')
      + rectSVG(-b * 0.42, -1.1, b * 0.84, 2.2, 1, '#7d8793', 'opacity="0.55"');
  });
}

function artCap(a) {
  return axialArt(a, (L, k) => {
    const rx = clamp(L * 0.95, 12.5, 17 * k), ry = 11.6 * k;
    const el = (x, y, w, h, fill, extra = '') => `<ellipse cx="${f(x)}" cy="${f(y)}" rx="${f(w)}" ry="${f(h)}" fill="${fill}" ${extra}/>`;
    return leadSVG(-L, 0, L, 0) + el(1, 2.4, rx, ry, '#2a2110', 'opacity="0.24"')
      + el(0, 0, rx, ry, 'url(#mCeramic)', 'stroke="#8f5a1c" stroke-width="0.8"')
      + el(-rx * 0.2, -ry * 0.52, rx * 0.5, ry * 0.2, '#ffffff', 'opacity="0.5"');
  });
}

function artEcap(a) {
  return axialArt(a, (L, k) => {
    const r = Math.max(12.8, Math.min(L * 0.98, 12.8 * k)), t = r - 2.6;
    // 负极色带在 − 脚一侧
    const arc = (R, deg) => { const d = deg * Math.PI / 180; return [f(R * Math.cos(d)), f(R * Math.sin(d))]; };
    const [x1, y1] = arc(r, -58), [x2, y2] = arc(r, 58);
    return roundShadow(0, 0, r) + circleSVG(0, 0, r, '#22335c', 'stroke="#101a33" stroke-width="0.8"')
      + `<path d="M0 0L${x1} ${y1}A${f(r)} ${f(r)} 0 0 1 ${x2} ${y2}Z" fill="#dfe6f2"/>`
      + circleSVG(0, 0, t, 'url(#mCan)', 'stroke="#7c8693" stroke-width="0.6"')
      + [0, 60, 120].map((d) => { const [x, y] = arc(t * 0.78, d + 90); return lineSVG(-x, -y, x, y, '#6f7985', 1.1, 'stroke-linecap="round"'); }).join('');
  });
}

function artBuzzer(a) {
  return axialArt(a, (L, k) => {
    const r = Math.max(13, Math.min(L, 13 * k));
    return roundShadow(0, 0, r) + circleSVG(0, 0, r, 'url(#mKnob)', 'stroke="#0d1014" stroke-width="0.9"')
      + circleSVG(0, 0, r - 2.8, 'none', 'stroke="#ffffff" stroke-opacity="0.16" stroke-width="1"')
      + circleSVG(0, 0, r * 0.24, '#05070a', 'stroke="#8b94a0" stroke-width="0.9"')
      + textSVG(-r * 0.5, -r * 0.5, '+', { size: 8, weight: 700, fill: '#ffffff' });
  });
}

/** 圆头灯珠：普通 / 双色 / RGB */
function artLed(a) {
  const c = pinsCenter(a);
  const k = clamp(Math.min(a.W, a.H) / PITCH, 1, 4);
  const r = 12.6 * k;
  const last = a.pins[a.pins.length - 1];
  const fill = { led: 'mRed', led2: 'mTwoTone', ledrgb: 'mMilk' }[a.kind];
  let s = a.pins.map((p) => leadSVG(p.x, p.y, c.x, c.y, 2.2)).join('');
  s += roundShadow(c.x, c.y, r) + circleSVG(c.x, c.y, r, `url(#${fill})`, 'stroke="#5d1d1d" stroke-opacity="0.55" stroke-width="0.9"');
  // 负极一侧的切边
  if (a.kind === 'led') {
    const d = Math.atan2(last.y - c.y, last.x - c.x) * 180 / Math.PI;
    s += `<path transform="translate(${f(c.x)} ${f(c.y)}) rotate(${f(d)})" d="M${f(r * 0.86)} ${f(-r * 0.5)}V${f(r * 0.5)}" stroke="#7f1717" stroke-width="2.2" stroke-linecap="round"/>`;
  }
  s += circleSVG(c.x, c.y, r * 0.72, 'none', 'stroke="#ffffff" stroke-opacity="0.45" stroke-width="1"');
  if (a.kind === 'ledrgb') {
    s += [['#ef4444', -0.32, 0.12], ['#22c55e', 0, -0.3], ['#3b82f6', 0.32, 0.12]].map(([col, dx, dy]) => circleSVG(c.x + r * dx, c.y + r * dy, r * 0.24, col, 'opacity="0.85"')).join('');
  }
  return s + `<ellipse cx="${f(c.x - r * 0.3)}" cy="${f(c.y - r * 0.42)}" rx="${f(r * 0.3)}" ry="${f(r * 0.16)}" fill="#ffffff" opacity="0.75"/>`;
}

function artTo92(a) {
  const c = pinsCenter(a);
  const k = clamp(Math.min(a.W / 3, a.H) / PITCH, 1, 4), r = 17 * k, top = -9.5 * k, bot = 12 * k;
  // 俯视 D 形：上边是平面，下边是圆弧
  const d = `M${f(-r)} ${f(top)}H${f(r)}C${f(r)} ${f(bot * 0.7)} ${f(r * 0.55)} ${f(bot)} 0 ${f(bot)}C${f(-r * 0.55)} ${f(bot)} ${f(-r)} ${f(bot * 0.7)} ${f(-r)} ${f(top)}Z`;
  return a.pins.map((p) => leadSVG(p.x, p.y, c.x, c.y)).join('')
    + `<g transform="translate(${f(c.x)} ${f(c.y)})"><path d="${d}" transform="translate(1 2.4)" fill="#2a2110" opacity="0.24"/>
      <path d="${d}" fill="url(#mBlack)" stroke="#0d1014" stroke-width="0.8" stroke-linejoin="round"/>
      <path d="M${f(-r + 2)} ${f(top + 1.4)}H${f(r - 2)}" stroke="#ffffff" stroke-opacity="0.4" stroke-width="1.2"/></g>`;
}

/** 引脚集中在下边时，返回引脚行以上可以放本体的高度 */
const bodyDepth = (a) => Math.max(PITCH * 0.9, Math.min(...a.pins.map((p) => p.y)) - PITCH * 0.42);

function artTo220(a) {
  const d = bodyDepth(a), tab = d * 0.46, m = 4, w = a.W - m * 2, cx = a.W / 2;
  return a.pins.map((p) => leadSVG(p.x, p.y, p.x, d - 2, 4)).join('')
    + softShadow(m, 2, w, d - 2, 2.5)
    + rectSVG(m, 2, w, tab + 4, 2.5, 'url(#mMetal)', 'stroke="#7d8793" stroke-width="0.9"')
    + circleSVG(cx, 2 + tab / 2, Math.min(5.4, tab * 0.32), '#efe4ca', 'stroke="#6f7985" stroke-width="1.1"')
    + rectSVG(m, 2 + tab, w, d - 2 - tab, 2, 'url(#mBlack)', 'stroke="#0d1014" stroke-width="0.8"')
    + rectSVG(m + 3, tab + 4.5, w - 6, 1.4, 0.7, '#ffffff', 'opacity="0.3"');
}

function artTrimmer(a) {
  const m = 2.5, w = a.W - m * 2, h = a.H - m * 2, r = Math.min(8, h * 0.2);
  const cx = a.W - m - r - 5, cy = m + r + 3.5;
  return softShadow(m, m, w, h, 3) + rectSVG(m, m, w, h, 3, 'url(#mBlue)', 'stroke="#163b78" stroke-width="0.9"')
    + rectSVG(m + 2.4, m + 1.8, w - 4.8, 2, 1, '#ffffff', 'opacity="0.4"')
    + rectSVG(m + 6, cy - 5, Math.max(8, w * 0.42), 9, 1.5, '#f3f7ff', 'opacity="0.92"')
    + [0, 3.2].map((o) => rectSVG(m + 8.5, cy - 2.8 + o, Math.max(4, w * 0.42 - 5) * (o ? 0.65 : 1), 1.3, 0.6, '#5b79ad')).join('')
    + circleSVG(cx, cy, r, 'url(#mGold)', 'stroke="#7a5716" stroke-width="0.9"')
    + lineSVG(cx - r * 0.62, cy, cx + r * 0.62, cy, '#5f430f', 1.9, 'stroke-linecap="round"')
    + lineSVG(cx, cy - r * 0.62, cx, cy + r * 0.62, '#5f430f', 1.9, 'stroke-linecap="round"');
}

function artPot(a) {
  const d = bodyDepth(a), cx = a.W / 2, r = Math.min(a.W / 2 - 3, (d + 8) / 2), cy = 2 + r;
  return a.pins.map((p) => leadSVG(p.x, p.y, cx + (p.x - cx) * 0.7, cy + r * 0.55, 3.6)).join('')
    + roundShadow(cx, cy, r) + circleSVG(cx, cy, r, 'url(#mCan)', 'stroke="#7c8693" stroke-width="1"')
    + circleSVG(cx, cy, r * 0.8, 'none', 'stroke="#ffffff" stroke-opacity="0.8" stroke-width="1"')
    + circleSVG(cx, cy, r * 0.56, 'url(#mKnob)', 'stroke="#0d1014" stroke-width="0.9"')
    + circleSVG(cx, cy, r * 0.46, 'none', 'stroke="#c3cad3" stroke-opacity="0.5" stroke-width="1.6" stroke-dasharray="1.2 1.8"')
    + lineSVG(cx, cy, cx + r * 0.32, cy - r * 0.32, '#ffffff', 2, 'stroke-linecap="round"');
}

function artTact(a) {
  const s0 = Math.min(a.W, a.H) - PITCH * 0.8, x = (a.W - s0) / 2, y = (a.H - s0) / 2, cx = a.W / 2, cy = a.H / 2;
  return a.pins.map((p) => leadSVG(p.x, p.y, clamp(p.x, x + 3, x + s0 - 3), clamp(p.y, y + 3, y + s0 - 3), 3.4)).join('')
    + softShadow(x, y, s0, s0, 4) + rectSVG(x, y, s0, s0, 4, 'url(#mMetal)', 'stroke="#7d8793" stroke-width="1"')
    + [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => circleSVG(x + 6 + i * (s0 - 12), y + 6 + j * (s0 - 12), 2.1, '#59636f')).join('')
    + circleSVG(cx + 0.6, cy + 1.6, s0 * 0.31, '#2a2110', 'opacity="0.35"')
    + circleSVG(cx, cy, s0 * 0.31, 'url(#mKnob)', 'stroke="#0d1014" stroke-width="0.9"')
    + circleSVG(cx, cy, s0 * 0.23, 'none', 'stroke="#ffffff" stroke-opacity="0.2" stroke-width="1.2"');
}

function artDip(a) {
  const ys = a.pins.map((p) => p.y), top = Math.min(...ys), bot = Math.max(...ys), mid = (top + bot) / 2;
  const inset = bot - top > PITCH ? 10.5 : 4;
  const y = top + (bot > top ? inset : -9), h = Math.max(12, bot - top - inset * 2), x = 2, w = a.W - 4;
  const p1 = a.pins.find((p) => p.num === 1) || a.pins[0];
  let s = a.pins.map((p) => {
    const e = p.y < mid ? y + 2 : y + h - 2;
    return rectSVG(p.x - 3.4, Math.min(p.y, e), 6.8, Math.abs(e - p.y), 1, 'url(#mLead)', 'stroke="#737c87" stroke-width="0.5"');
  }).join('');
  s += softShadow(x, y, w, h, 3) + rectSVG(x, y, w, h, 3, 'url(#mChip)', 'stroke="#11151a" stroke-width="1"');
  s += rectSVG(x + 2.5, y + 1.8, w - 5, 1.5, 0.7, '#ffffff', 'opacity="0.22"');
  // 缺口在 1 脚所在的短边
  const nr = Math.min(6.5, h * 0.2), ny = y + h / 2;
  s += `<path d="M${x} ${f(ny - nr)}A${f(nr)} ${f(nr)} 0 0 1 ${x} ${f(ny + nr)}Z" fill="#0c0f13" stroke="#5c6572" stroke-width="0.8"/>`;
  return s + circleSVG(x + 9, p1.y > mid ? y + h - 7.5 : y + 7.5, 2.3, '#c9d1db', 'opacity="0.9"');
}

function artSeg(a) {
  const { W, H } = a, m = 3;
  const dw = Math.min(W * 0.42, (H - PITCH * 2) * 0.58), dh = dw * 1.72, x = (W - dw) / 2 - 3, y = (H - dh) / 2 - 3, t = Math.max(3.4, dw * 0.13);
  const seg = (x1, y1, x2, y2, on) => lineSVG(x1, y1, x2, y2, on ? '#ff4b3e' : '#4a2a2c', t, 'stroke-linecap="round"');
  const g = t * 0.85, my = y + dh / 2;
  return softShadow(m, m, W - m * 2, H - m * 2, 4)
    + rectSVG(m, m, W - m * 2, H - m * 2, 4, '#e8ebef', 'stroke="#9aa4b1" stroke-width="1"')
    + rectSVG(m + 3.5, m + 3.5, W - m * 2 - 7, H - m * 2 - 7, 2.5, 'url(#mChip)')
    + `<g transform="translate(${f(dh * 0.05)} 0) skewX(-6) translate(${f(y * 0.1)} 0)">`
    + seg(x + g, y, x + dw - g, y, 1) + seg(x + dw, y + g, x + dw, my - g, 1) + seg(x + dw, my + g, x + dw, y + dh - g, 1)
    + seg(x + g, y + dh, x + dw - g, y + dh, 1) + seg(x, my + g, x, y + dh - g, 1) + seg(x, y + g, x, my - g, 1) + seg(x + g, my, x + dw - g, my, 1)
    + circleSVG(x + dw + t * 1.7, y + dh, t * 0.62, '#4a2a2c') + '</g>'
    + `<path d="M${m + 3.5} ${m + 3.5}H${f(W * 0.6)}L${f(W * 0.32)} ${f(H - m - 3.5)}H${m + 3.5}Z" fill="#ffffff" opacity="0.05"/>`;
}

function artMatrix(a) {
  const { W, H } = a, m = 3, ix = PITCH * 0.75, iy = PITCH * 0.98;
  const sx = (W - ix * 2) / 7, sy = (H - iy * 2) / 7, r = clamp(Math.min(sx, sy) * 0.37, 1.2, 8);
  // 8×8 点用图案式的虚线圆点画，每行只要一条线
  const row = (i, col, n) => `<line x1="${f(ix)}" y1="${f(iy + sy * i)}" x2="${f(ix + sx * (n - 1) + 0.01)}" y2="${f(iy + sy * i)}" stroke="${col}" stroke-width="${f(r * 2)}" stroke-linecap="round" stroke-dasharray="0 ${f(sx)}"/>`;
  let s = softShadow(m, m, W - m * 2, H - m * 2, 4)
    + rectSVG(m, m, W - m * 2, H - m * 2, 4, 'url(#mChip)', 'stroke="#0d1014" stroke-width="1"')
    + rectSVG(m + 2.5, m + 1.8, W - m * 2 - 5, 1.5, 0.7, '#ffffff', 'opacity="0.2"');
  for (let i = 0; i < 8; i++) s += row(i, '#8f3a36', 8);
  // 点亮一个笑脸，看得出是点阵
  [[1, 2], [1, 5], [2, 2], [2, 5], [4, 1], [4, 6], [5, 2], [5, 5], [6, 3], [6, 4]].forEach(([y, x]) => {
    s += circleSVG(ix + sx * x, iy + sy * y, r, '#ff5a4d');
  });
  return s;
}

function artHeader(a) {
  const q = 11.2;
  const box = (p, d, fill, extra = '') => {
    const c = 3.4;
    return `<path transform="translate(${f(p.x + d)} ${f(p.y + d * 2)})" d="M${-q + c} ${-q}H${q - c}L${q} ${-q + c}V${q - c}L${q - c} ${q}H${-q + c}L${-q} ${q - c}V${-q + c}Z" fill="${fill}" ${extra}/>`;
  };
  const xs = a.pins.map((p) => p.x), ys = a.pins.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return a.pins.map((p) => box(p, 1.2, '#2a2110', 'opacity="0.2"')).join('')
    + rectSVG(x - 7, y - 7, Math.max(...xs) - x + 14, Math.max(...ys) - y + 14, 2, '#1c2026')
    + a.pins.map((p) => box(p, 0, 'url(#mBlack)', 'stroke="#0d1014" stroke-width="0.8"')
      + rectSVG(p.x - 3.6, p.y - 3.6, 7.2, 7.2, 1, 'url(#mGold)', 'stroke="#7a5716" stroke-width="0.6"')).join('');
}

function artDipSwitch(a) {
  const ys = a.pins.map((p) => p.y), top = Math.min(...ys), bot = Math.max(...ys);
  const y = top + 9.5, h = Math.max(14, bot - top - 19), x = 2.5, w = a.W - 5;
  const xs = Array.from(new Set(a.pins.map((p) => p.x)));
  const sh = Math.min(30, h * 0.6), sy = y + (h - sh) / 2 + 2;
  return a.pins.map((p) => leadSVG(p.x, p.y, p.x, p.y < y + h / 2 ? y + 2 : y + h - 2, 5)).join('')
    + softShadow(x, y, w, h, 3) + rectSVG(x, y, w, h, 3, 'url(#mChip)', 'stroke="#0d1014" stroke-width="1"')
    + rectSVG(x + 2.5, y + 1.8, w - 5, 1.5, 0.7, '#ffffff', 'opacity="0.22"')
    + textSVG(x + 13, sy - 2.5, 'ON', { size: 6.5, weight: 700, fill: '#ffffff' })
    + xs.map((cx, i) => rectSVG(cx - 5, sy, 10, sh, 1.6, '#0a0d11', 'stroke="#5c6572" stroke-width="0.7"')
      + rectSVG(cx - 4, i % 2 ? sy + sh / 2 : sy + 1, 8, sh / 2 - 1, 1.3, '#f7f9fb', 'stroke="#aab2bc" stroke-width="0.6"')).join('');
}

function artTerminal(a) {
  const m = 2, w = a.W - m * 2, h = a.H - m * 2, sy = Math.max(12, Math.min(...a.pins.map((p) => p.y)) - PITCH * 0.95);
  return softShadow(m, m, w, h, 2.5) + rectSVG(m, m, w, h, 2.5, 'url(#mGreen)', 'stroke="#0f4e2b" stroke-width="1"')
    + rectSVG(m + 2.5, m + 1.6, w - 5, 1.6, 0.8, '#ffffff', 'opacity="0.4"')
    + a.pins.map((p) => rectSVG(p.x - 9, p.y - 7, 18, h + m - p.y + 5, 1.5, '#0d3f23', 'opacity="0.75"')
      + circleSVG(p.x, sy, 8.6, '#0f4e2b') + circleSVG(p.x, sy, 7.2, 'url(#mCan)', 'stroke="#6f7985" stroke-width="0.8"')
      + lineSVG(p.x - 4.6, sy + 1.6, p.x + 4.6, sy - 1.6, '#4b5561', 2, 'stroke-linecap="round"')).join('')
    + a.pins.slice(1).map((p, i) => lineSVG((p.x + a.pins[i].x) / 2, m + 3, (p.x + a.pins[i].x) / 2, m + h - 3, '#0f4e2b', 1.4, 'opacity="0.6"')).join('');
}

function artGeneric(a) {
  const m = 2.5, w = a.W - m * 2, h = a.H - m * 2;
  return softShadow(m, m, w, h, 4) + rectSVG(m, m, w, h, 4, 'url(#mModule)', 'stroke="#8796ad" stroke-width="1"')
    + rectSVG(m + 2, m + 1.6, w - 4, Math.min(8, h * 0.3), 2.5, 'url(#mShine)')
    + (h > 40 && w > 40 ? rectSVG(m + 4, m + 4, w - 8, h - 8, 2.5, 'none', 'stroke="#8796ad" stroke-opacity="0.45" stroke-width="0.8"') : '');
}

function artOccupy(c, g, x, y, W, H) {
  let s = rectSVG(x + 3, y + 3, W - 6, H - 6, 5, 'url(#pcbHatch)', 'stroke="#5f79ad" stroke-width="1.4" stroke-dasharray="7 4"');
  const size = Math.min(11, Math.max(8, W / 9));
  s += textSVG(x + W / 2, y + H / 2 - 1, c.name || '占用块', { size, weight: 700, fill: '#3b4c70', stroke: '#eef2fb', strokeWidth: 2.4 });
  return s + textSVG(x + W / 2, y + H / 2 + 12, `${g.w} × ${g.h} 格`, { size: 8.5, fill: '#3b4c70', stroke: '#eef2fb', strokeWidth: 2.2, mono: true });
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

/** 焊锡线配色三档：multi 有网络按网络、没网络的各给一色；net 没网络的用铜色；copper 全部铜色 */
function solderPalette(t) {
  if (state.solderColor === 'copper' || (!t.net && state.solderColor === 'net')) {
    return { dark: '#6f3c10', base: '#b87333', light: '#dcae74', node: '#c98a4b' };
  }
  if (!t.net && !looseSlots.has(t.uid)) refreshNetColors();
  const slot = t.net ? netSlot(t.net) : looseSlots.get(t.uid) || NET_PALETTE[0];
  const [h, s, l] = slot;
  return { dark: slotDark(slot), base: slotColor(slot), light: hsl(h, s, 86), node: hsl(h, s, l + 7) };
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

const PIN_NUMBERED = new Set(['dip', 'trimmer', 'pot', 'header2', 'dipsw', 'term']);
/** 常驻显示引脚标记的元件：带极性 / 脚名的、上面这些类型，以及 10 脚以上的封装 */
function pinTagged(c) {
  return !c.occupy && (PIN_NUMBERED.has(c.kind) || c.basePins.length >= 10 || c.basePins.some((p) => p.label));
}

/** 引脚标记单独一层，元件变透明时也看得清。偏移在未旋转坐标里定，再跟着元件转 */
function pinNumbersSVG() {
  const parts = [];
  state.components.forEach((c) => {
    if (!pinTagged(c)) return;
    const chip = c.kind === 'dip';
    const outward = !chip && c.basePins.length >= 10;
    compAbsPins(c).forEach((p, i) => {
      const b = c.basePins[i];
      let ox = 0, oy = 0;
      const line = c.baseH === 1;
      if (c.kind === 'header2') ox = b.dx === 0 ? -14.5 : 14.5;
      else if (b.dy === 0) oy = outward ? -11 : 12.5;
      else if (b.dy === c.baseH - 1) oy = outward ? 12 : -12.5;
      else if (b.dx === 0) ox = 11;
      else if (b.dx === c.baseW - 1) ox = -11;
      else oy = -12;
      for (let r = 0; r < c.rot; r += 90) [ox, oy] = [-oy, ox];
      // 单排元件统一标在下方 / 左侧，不和上方的位号打架
      if (line) [ox, oy] = c.rot % 180 ? [-14.5, 0] : [0, 14.5];
      parts.push(textSVG(px(p.x) + ox, py(p.y) + oy + 3, p.label === 'COM' ? '公' : p.label, {
        size: 9, weight: 700,
        fill: chip ? '#f1f5fb' : '#2f3b4e',
        stroke: chip ? '#1b2027' : '#fbf5e6',
        strokeWidth: 2.6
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

/** 元件库缩略图：直接用板上的同一套画法，等比缩小 */
function libThumbSVG(def) {
  const W = def.w * PITCH, H = def.h * PITCH, m = 5;
  const vw = Math.max(W + m * 2, 96), vh = Math.max(H + m * 2, 48);
  const pads = def.pins.map((p) => circleSVG((p.dx + 0.5) * PITCH, (p.dy + 0.5) * PITCH, PAD_R * 0.72, 'url(#pcbPadGrad)', 'stroke="#7f4519" stroke-width="1"')).join('');
  const art = compArt({ kind: def.kind, baseW: def.w, baseH: def.h, basePins: def.pins });
  return `<svg viewBox="${f((W - vw) / 2)} ${f((H - vh) / 2)} ${f(vw)} ${f(vh)}" aria-hidden="true">${art}${pads}</svg>`;
}
