/* ==========================================================================
   27 · 导出：PNG / SVG / 焊接清单 / 打印
   ========================================================================== */

const MM = 2.54;
const EXPORT_KEY = 'perfboard.studio.exportTheme';
let exportTheme = 'current';   // current 跟当前板面 / light / dark

function setExportTheme(v) {
  exportTheme = ['light', 'dark'].includes(v) ? v : 'current';
  try { localStorage.setItem(EXPORT_KEY, exportTheme); } catch (err) { /* ignore */ }
  syncExportUI();
}
function syncExportUI() {
  $$('[data-export-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.exportTheme === exportTheme)));
}

/** 生成一份独立的整板 SVG，不带选中、冲突圈等界面标记，也不受画布缩放影响。
    opts：view 正面 / 背面，compOpacity，onPaper 画在白纸上（打印），size 附加的宽高属性 */
function boardDocSVG({ view = state.viewMode, compOpacity = state.compOpacity, onPaper = false, size = '' } = {}) {
  const keep = { viewMode: state.viewMode, compOpacity: state.compOpacity };
  const keepZoom = labelZoom;
  const lookId = exportTheme === 'current' ? boardLookId() : exportTheme;
  try {
    lookOverride = { look: lookId, paper: BOARD_LOOKS[lookId].dark && !onPaper ? 'dark' : 'light' };
    Object.assign(state, { viewMode: view, compOpacity });
    labelZoom = onPaper ? 0.37 : 1; // 1:1 打印时 1 格只有 2.54 mm，标注放大到看得清
    const W = gridW(), H = gridH();
    const bg = onPaper ? '' : rectSVG(0, 0, W, H, 0, paper().bg);
    return `<svg id="boardSvg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" ${size} data-view="${view}">${bg}${boardMarkup()}</svg>`;
  } finally {
    Object.assign(state, keep);
    lookOverride = null;
    labelZoom = keepZoom;
    refreshNetColors();
  }
}

const svgURL = (svg) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
/** 画布单位 → 实物毫米：1 格 = 2.54 mm */
const unitMm = (n) => +(n / PITCH * MM).toFixed(3);
const boardMm = () => `${(state.cols * MM).toFixed(1)} × ${(state.rows * MM).toFixed(1)} mm`;

function exportSVG() {
  const svg = boardDocSVG({ size: `width="${unitMm(gridW())}mm" height="${unitMm(gridH())}mm"` });
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `洞洞板-${state.cols}x${state.rows}-${stamp()}.svg`);
  toast('SVG 已导出，按 1 格 = 2.54 mm 的实际尺寸', 'ok');
}

function exportPNG() {
  const W = gridW() * 2, H = gridH() * 2;
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    cv.getContext('2d').drawImage(img, 0, 0, W, H);
    cv.toBlob((blob) => {
      if (!blob) {
        toast('PNG 导出失败：板子太大时可以改用 SVG', 'error');
        return;
      }
      downloadBlob(blob, `洞洞板-${state.cols}x${state.rows}-${stamp()}.png`);
      toast('PNG 已导出', 'ok');
    }, 'image/png');
  };
  img.onerror = () => toast('PNG 导出失败，可以改用 SVG', 'error');
  img.src = svgURL(boardDocSVG({ size: `width="${W}" height="${H}"` }));
}

/* ------------------------------ 焊接清单 ------------------------------ */

function csvCell(v) {
  let s = String(v == null ? '' : v);
  // 用户填的名称以 = + - @ 开头时，防止被表格软件当成公式
  if (/^[=+\-@\t]/.test(s) && !/^[+-]?[\d.]+$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const wireStats = (kind) => {
  const list = state.traces.filter((t) => t.kind === kind);
  const grid = list.reduce((n, t) => n + traceGrid(t), 0);
  return { count: list.length, grid: +grid.toFixed(1), mm: +(grid * MM).toFixed(1) };
};

function partsCSV() {
  const r = runDesignCheck();
  const solder = wireStats('solder'), jumper = wireStats('jumper');
  const where = (p) => `第 ${p.x + 1} 列第 ${p.y + 1} 行`;
  const byRef = (a, b) => (a.ref || a.name).localeCompare(b.ref || b.name, 'zh', { numeric: true });
  const rows = [
    ['洞洞板焊接清单', new Date().toLocaleString('zh-CN')],
    [],
    ['板子规格'],
    ['列数', '行数', '孔距 mm', '孔位区尺寸'],
    [state.cols, state.rows, MM, boardMm()],
    [],
    ['元件表'],
    ['位号', '名称', '占格（列×行）', '左上角列', '左上角行', '旋转', '引脚数', '引脚网络（引脚:网络@列,行）'],
    ...state.components.slice().sort(byRef).map((c) => {
      const g = compGeom(c), pins = compAbsPins(c);
      return [c.ref, c.name, `${g.w}×${g.h}`, c.x + 1, c.y + 1, g.rot + '°', pins.length, pins.map((p) => {
        const pad = padAt(p.x, p.y);
        const label = String(p.label) === String(p.num) ? p.num : `${p.num}(${p.label})`;
        return `${label}:${(pad && pad.net) || '未命名'}@${p.x + 1},${p.y + 1}`;
      }).join('；')];
    }),
    [],
    ['走线统计'],
    ['类型', '数量', '总长（格）', '总长（mm）'],
    ['焊锡线', solder.count, solder.grid, solder.mm],
    ['飞线', jumper.count, jumper.grid, jumper.mm],
    [],
    ['走线明细'],
    ['类型', '网络', '长度（格）', '长度（mm）', '途经（列,行）'],
    ...state.traces.map((t) => [t.kind === 'solder' ? '焊锡线' : '飞线', t.net || '未命名', +traceGrid(t).toFixed(1), +(traceGrid(t) * MM).toFixed(1), t.pts.map((p) => `${p.x + 1},${p.y + 1}`).join(' → ')]),
    [],
    ['检查摘要'],
    ['短路 / 冲突', r.conflicts.length],
    ...r.conflicts.map((c) => ['', where(c), c.reason]),
    ['警告', r.warnings.length],
    ...r.warnings.map((c) => ['', where(c), c.reason]),
    ['未连通网络', r.unconnected.length],
    ...r.unconnected.map((n) => ['', n.name, `${n.pads} 个焊盘分成 ${n.parts} 段`]),
    ['未命名焊盘', r.unnamed]
  ];
  if (state.keepouts.length) {
    rows.push([], ['定位孔 / 禁布区'], ['左上角列', '左上角行', '列×行'], ...state.keepouts.map((k) => [k.x + 1, k.y + 1, `${k.w}×${k.h}`]));
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

function exportParts() {
  // 带 BOM，Excel 直接打开中文不乱码
  downloadBlob(new Blob(['\ufeff' + partsCSV()], { type: 'text/csv;charset=utf-8' }), `焊接清单-${state.cols}x${state.rows}-${stamp()}.csv`);
  toast('焊接清单已导出（CSV，可用 Excel 打开）', 'ok');
}

/* ------------------------------ 打印 ------------------------------ */

const PAPERS = [['A4', 210, 297], ['A3', 297, 420], ['A2', 420, 594], ['A1', 594, 841]];

/** 选能按 1:1 放下整板的最小纸张和方向；四周 10 mm 页边，标题与说明占 36 mm 高 */
function pickPaper(w, h) {
  for (const [name, a, b] of PAPERS) {
    if (w <= a - 20 && h + 36 <= b - 20) return { name, dir: 'portrait' };
    if (w <= b - 20 && h + 36 <= a - 20) return { name, dir: 'landscape' };
  }
  return { name: 'A1', dir: w > h ? 'landscape' : 'portrait', tooBig: true };
}

function buildPrintView() {
  const w = unitMm(gridW()), h = unitMm(gridH());
  const sheet = pickPaper(w, h);
  const solder = wireStats('solder'), jumper = wireStats('jumper');
  const date = new Date().toLocaleDateString('zh-CN');
  const page = (view, title, note, compOpacity) => `<section class="print-page">
    <header><h1>${title}</h1><p>${date} · ${state.cols} 列 × ${state.rows} 行 · 孔位区 ${boardMm()}</p>
    <p>${state.components.length} 个元件 · 焊锡线 ${solder.count} 条 ${solder.mm} mm · 飞线 ${jumper.count} 条 ${jumper.mm} mm · ${note}</p></header>
    <img alt="${title}" style="width:${w}mm;height:${h}mm" src="${svgURL(boardDocSVG({ view, compOpacity, onPaper: true, size: `width="${w}mm" height="${h}mm"` }))}">
    <footer><i></i><span>50 mm。请按 100% / 实际大小打印（${sheet.name} ${sheet.dir === 'landscape' ? '横向' : '纵向'}），用尺子量这条线核对比例${sheet.tooBig ? '；板子超出 A1，需要分张打印' : ''}</span></footer>
  </section>`;
  let root = document.getElementById('printRoot');
  if (!root) {
    root = document.createElement('div');
    root.id = 'printRoot';
    document.body.appendChild(root);
  }
  root.innerHTML = `<style>@page{size:${sheet.name} ${sheet.dir};margin:10mm}</style>`
    + page('front', '洞洞板 · 正面接线图', '元件面朝上', 100)
    + page('back', '洞洞板 · 背面走线图', '已左右镜像，等于把板子翻过来看焊锡面', 16);
  return root;
}

async function printBoard() {
  const root = buildPrintView();
  await Promise.all($$('img', root).map((i) => i.decode().catch(() => {})));
  window.print();
}
