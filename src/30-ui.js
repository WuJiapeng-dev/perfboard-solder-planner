/* ==========================================================================
   30 · 界面：面板、对话框、工具栏、指针交互与快捷键
   ========================================================================== */

const els = {
  toolGroup: document.getElementById('toolGroup'),
  contextBar: document.getElementById('contextBar'),
  libList: document.getElementById('libList'),
  inspector: document.getElementById('inspector'),
  netList: document.getElementById('netList'),
  netCount: document.getElementById('netCount'),
  bgControls: document.getElementById('bgControls'),
  bgFile: document.getElementById('bgFile'),
  bgOpacity: document.getElementById('bgOpacity'),
  bgOpacityVal: document.getElementById('bgOpacityVal'),
  dropzone: document.getElementById('dropzone'),
  jsonFile: document.getElementById('jsonFile'),
  coach: document.getElementById('coach'),
  saveChip: document.getElementById('saveChip'),
  saveText: document.getElementById('saveText'),
  panelLeft: document.getElementById('panelLeft'),
  panelRight: document.getElementById('panelRight'),
  scrim: document.getElementById('scrim'),
  confirmDlg: document.getElementById('confirmDlg'),
  customDlg: document.getElementById('customDlg'),
  netDlg: document.getElementById('netDlg'),
  miniGrid: document.getElementById('miniGrid'),
  toasts: document.getElementById('toasts'),
  stage: document.getElementById('stage')
};

const ICON = {
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6.5 7l1 13h9l1-13M9 7V4h6v3"/></svg>',
  rotate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/></svg>',
  cursor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M5 3l6.2 16 2.3-6.4L20 10.2 5 3z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13 7l4 4"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};

let ctxKey = '';
let confirmCb = null;
let pointer = { down: false, mode: null, start: null, last: null, moved: false };
let lastFocus = null;

/** 主要输入是触屏时，提示文案不提键盘键 */
const isCoarse = () => !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

/* ------------------------------ 提示条 ------------------------------ */

function toast(msg, kind, ms = 2600) {
  if (!els.toasts) return;
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' is-' + kind : '');
  el.textContent = msg;
  els.toasts.appendChild(el);
  while (els.toasts.children.length > 3) els.toasts.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('is-out');
    setTimeout(() => el.remove(), 220);
  }, ms);
}

/* ------------------------------ 确认框 ------------------------------ */

function askConfirm(title, msg, onOk, okText) {
  if (!els.confirmDlg) { if (window.confirm(msg)) onOk(); return; }
  document.getElementById('confirmTitle').textContent = title;
  document.getElementById('confirmMsg').textContent = msg;
  document.getElementById('btnConfirmYes').textContent = okText || '确定';
  confirmCb = onOk;
  if (els.confirmDlg.open) els.confirmDlg.close();
  els.confirmDlg.showModal();
}

function closeConfirm() {
  confirmCb = null;
  if (els.confirmDlg && els.confirmDlg.open) els.confirmDlg.close();
}

/* ------------------------------ 保存 / 历史 UI ------------------------------ */

function setSaveUI(kind, msg, detail) {
  if (!els.saveChip) return;
  els.saveChip.title = detail || '';
  els.saveChip.classList.toggle('is-saving', kind === 'saving');
  els.saveChip.classList.toggle('is-error', kind === 'error');
  if (els.saveText) {
    els.saveText.textContent = msg || (kind === 'saving' ? '保存中…' : kind === 'error' ? '保存失败' : '已保存');
  }
}

function syncHistoryUI() {
  const undoBtn = document.getElementById('btnUndo');
  const redoBtn = document.getElementById('btnRedo');
  const delBtn = document.getElementById('btnDelete');
  if (undoBtn) undoBtn.disabled = !history.undo.length;
  if (redoBtn) redoBtn.disabled = !history.redo.length;
  if (delBtn) delBtn.disabled = !selection;
}

/* ------------------------------ 工具切换 ------------------------------ */

function setTool(next) {
  clearLocate();
  if (draft) cancelDraftTrace();
  if (placing) placing = null;
  if (drag) drag = null;
  tool = next;
  if (next !== 'select') {
    selection = null;
    highlightNet = null;
  }
  hoverGhost = null;
  updateToolUI();
  renderLibrary();
  renderContextBar(true);
  renderOverlay();
  renderInspector();
  renderNetList();
  syncHistoryUI();
}

function updateToolUI() {
  $$('.tool', els.toolGroup).forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  });
  boardSvg.dataset.tool = placing ? 'place' : tool;
  if (placing) boardSvg.dataset.tool = 'place';
}

function startPlacing(def) {
  if (draft) cancelDraftTrace();
  placing = { def, rot: 0 };
  tool = 'select';
  selection = null;
  highlightNet = null;
  hoverGhost = null;
  updateToolUI();
  renderLibrary();
  renderContextBar(true);
  renderOverlay();
  renderInspector();
  closeDrawers();
  toast(isCoarse()
    ? `放置「${def.name}」：在板上点一下；旋转、取消按钮在画布上方`
    : `放置「${def.name}」：在板上点一下，F 旋转，Esc 取消`);
}

/* ------------------------------ 上下文工具条 ------------------------------ */

function netOptionsHTML() {
  const nets = collectNets();
  return nets.map((n) => `<option value="${esc(n.name)}"></option>`).join('');
}

function netChipsInner(limit) {
  const nets = collectNets();
  if (!nets.length) return '';
  return nets.slice(0, limit || 6).map((n) =>
    `<button class="chip" type="button" data-net="${esc(n.name)}" aria-label="使用网络 ${esc(n.name)}"><span class="chip-dot" style="background:${netColor(n.name)}"></span>${esc(n.name)}</button>`
  ).join('');
}

function renderContextBar(force) {
  const el = els.contextBar;
  if (!el) return;
  let key = 'idle';
  if (placing) key = `place:${placing.def.id}:${placing.rot}`;
  else if (tool === 'pad') key = `pad:${padMode}`;
  else if (tool === 'solder' || tool === 'jumper') key = `${tool}:${draft ? draft.pts.length : 0}`;
  else if (tool === 'occupy') key = 'occupy';
  if (!force && key === ctxKey) { updateNetDatalist(); return; }
  ctxKey = key;

  if (placing) {
    el.hidden = false;
    el.innerHTML = `
      <span class="ctx-label">放置元件</span>
      <span class="ctx-hint"><b>${esc(placing.def.name)}</b> · ${placing.def.w} × ${placing.def.h} 格 · ${placing.def.pins.length} 脚</span>
      <button class="btn btn-sm btn-ghost" type="button" data-ctx="rotate">${ICON.rotate} 旋转 90°</button>
      <button class="btn btn-sm btn-ghost" type="button" data-ctx="cancel">取消</button>
      <span class="ctx-hint">${isCoarse() ? '可连续放置，点「取消」退出' : '连续放置，Esc 退出'}</span>`;
    return;
  }
  if (tool === 'pad') {
    el.hidden = false;
    el.innerHTML = `
      <span class="ctx-label">焊盘网络</span>
      <input class="ctx-input" id="padNetInput" list="netOptions" type="text" maxlength="24"
        placeholder="如 GND / VCC" value="${esc(padNet)}" aria-label="当前网络名">
      <div class="seg" role="group" aria-label="焊盘模式">
        <button class="seg-btn" type="button" data-padmode="add" aria-pressed="${padMode === 'add'}">设为焊盘</button>
        <button class="seg-btn" type="button" data-padmode="remove" aria-pressed="${padMode === 'remove'}">移除焊盘</button>
      </div>
      <div class="ctx-chips" id="ctxChips" aria-label="已有网络">${netChipsInner(5)}</div>
      <span class="ctx-hint">点孔或拖动连续标记</span>`;
    return;
  }
  if (tool === 'solder' || tool === 'jumper') {
    el.hidden = false;
    const isSolder = tool === 'solder';
    el.innerHTML = `
      <span class="ctx-label" style="color:${isSolder ? 'var(--c-copper-2)' : 'var(--c-primary-3)'}">${isSolder ? '焊锡走线' : '飞线'}</span>
      <span class="ctx-hint">${draft
        ? `已放 <b>${draft.pts.length}</b> 个点 · 点下一个孔继续，${isCoarse() ? '点「完成」结束' : 'Enter 完成'}`
        : '点第一个孔开始，连续点多孔形成一条线'}</span>
      <button class="btn btn-sm btn-primary" type="button" data-ctx="done" ${draft ? '' : 'disabled'}>完成</button>
      <button class="btn btn-sm btn-ghost" type="button" data-ctx="cancel" ${draft ? '' : 'disabled'}>取消</button>`;
    return;
  }
  if (tool === 'occupy') {
    el.hidden = false;
    el.innerHTML = `<span class="ctx-label">占用格</span>
      <span class="ctx-hint">从一个孔拖到另一个孔，先框出这个元件要占的位置</span>
      <span class="ctx-hint">松开后再用焊盘工具定义焊盘</span>`;
    return;
  }
  el.hidden = true;
  el.innerHTML = '';
}

function updateNetDatalist() {
  const dl = document.getElementById('netOptions');
  if (dl) dl.innerHTML = netOptionsHTML();
  const chips = document.getElementById('ctxChips');
  if (chips) chips.innerHTML = netChipsInner(5);
}

/* ------------------------------ 元件库 ------------------------------ */

const LIB_GROUPS = ['基础', '半导体', '芯片', '显示', '接插件'];

function libCardHTML(d, custom) {
  const id = esc(d.id), name = esc(d.name);
  const changed = !custom && state.libOverrides[d.id];
  const note = custom ? '自定义元件' : changed ? '已修改，编辑里可恢复默认' : esc(d.note);
  return `<div class="lib-item">
    <button class="lib-card${placing && placing.def.id === d.id ? ' is-active' : ''}" type="button" data-lib="${id}" title="${note}" aria-label="放置 ${name}">
      <span class="lib-thumb" aria-hidden="true">${libThumbSVG(d)}</span>
      <strong>${name}</strong>
      <em>${esc(specText(d))}</em>
      <small>${note}</small>
    </button>
    <button class="lib-act" type="button" data-edit-def="${id}" aria-label="编辑 ${name}" title="编辑尺寸 / 引脚">${ICON.pencil}</button>
    ${custom ? `<button class="lib-act is-del" type="button" data-del-def="${id}" aria-label="删除自定义元件 ${name}" title="删除">${ICON.trash}</button>` : ''}
  </div>`;
}

function renderLibrary() {
  const groups = LIB_GROUPS.map((g) => [g, LIB.filter((d) => d.group === g).map((d) => libCardHTML(getDef(d.id)))]);
  if (state.customDefs.length) groups.push(['自定义', state.customDefs.map((d) => libCardHTML(getDef(d.id), true))]);
  document.getElementById('libNav').innerHTML = groups.map(([g]) => `<button type="button" data-group="${g}">${g}</button>`).join('');
  els.libList.innerHTML = groups.map(([g, cards]) => `<section class="lib-group" data-group="${g}">
    <h3>${g}<span class="pill">${cards.length}</span></h3><div class="lib-grid">${cards.join('')}</div></section>`).join('');
}

/* ------------------------------ 属性面板 ------------------------------ */

function renderInspector() {
  if (!els.inspector) return;
  let html = '';
  if (!selection) {
    html = `<div class="insp-empty">
      <div class="insp-empty-head">
        <span class="insp-empty-icon">${ICON.cursor}</span>
        <div>
          <h3>未选中对象</h3>
          <p>点画布上的元件、焊盘或走线，这里会显示可编辑属性。</p>
        </div>
      </div>
      <div class="kv-grid">
        <div class="kv"><b>${state.cols * state.rows}</b><span>孔位总数</span></div>
        <div class="kv"><b>${state.components.length}</b><span>元件</span></div>
        <div class="kv"><b>${state.traces.length}</b><span>走线</span></div>
        <div class="kv"><b>${collectNets().length}</b><span>网络</span></div>
      </div>
    </div>`;
  } else if (selection.type === 'component') {
    const c = state.components.find((x) => x.uid === selection.uid);
    if (!c) { selection = null; return renderInspector(); }
    const g = compGeom(c);
    const pins = compAbsPins(c);
    const badge = c.occupy ? '占位' : (c.ref || '元件');
    html = `<div class="prop-head">
      <div class="prop-title">
        <span class="ref-badge ${c.occupy ? '' : 'is-blue'}">${esc(badge)}</span>
        <div><strong>${esc(c.name)}</strong><small>${g.w} × ${g.h} 格${c.occupy ? '' : ` · ${pins.length} 脚`}</small></div>
      </div>
      <button class="btn btn-danger-soft btn-icon btn-sm" type="button" data-act="delete" aria-label="删除该元件">${ICON.trash}</button>
    </div>`;
    if (c.occupy || c.libId.startsWith('custom') || !LIB_BY_ID[c.libId]) {
      html += `<div class="field" style="margin-bottom:10px">
        <label for="compName">名称</label>
        <input id="compName" data-field="compName" type="text" maxlength="24" value="${esc(c.name)}">
      </div>`;
    }
    html += `<div class="prop-rows">
      <div class="prop-row"><span>位置</span><b>第 ${c.x + 1} 列 · 第 ${c.y + 1} 行</b></div>
      <div class="prop-row"><span>旋转</span><span class="btn-row"><button class="mini-btn" type="button" data-act="rotate">${ICON.rotate.replace('<svg', '<svg style="width:12px;height:12px;display:inline-block;vertical-align:-2px"')} 旋转 90°</button></span></div>
    </div>
    <button class="btn btn-outline btn-sm btn-block prop-edit" type="button" data-act="edit">${ICON.pencil} 编辑尺寸 / 引脚</button>`;
    if (c.occupy) {
      html += `<p class="pane-hint" style="margin-top:10px">这是纯占位块：用工具条上的「焊盘」在块内点孔，给需要的孔位命名网络，再用焊锡线或点「生成背面走线」。</p>`;
    } else {
      html += `<div class="prop-section">
        <div class="prop-section-title"><span>引脚网络</span><span class="pill">${pins.length}</span></div>
        <div class="pin-table">${pins.map((p, i) => {
          const pad = state.pads[padKey(p.x, p.y)];
          const tag = c.basePins[i].label;
          return `<div class="pin-row">
            <span class="pin-no">${esc(p.num)}${tag ? ` ${esc(tag)}` : ''}</span>
            <input class="pin-net" list="netOptions" data-pin="${p.num}" type="text" maxlength="24" value="${esc(pad ? pad.net : '')}"
              placeholder="未命名网络" aria-label="引脚 ${esc(p.num)} 的网络名">
          </div>`;
        }).join('')}</div>
        <p class="field-hint" style="margin-top:6px">填相同的网络名（如 GND、VCC）即可用「生成背面走线」连起来。</p>
      </div>`;
    }
  } else if (selection.type === 'trace') {
    const t = state.traces.find((x) => x.uid === selection.uid);
    if (!t) { selection = null; return renderInspector(); }
    const isSolder = t.kind === 'solder';
    html = `<div class="prop-head">
      <div class="prop-title">
        <span class="ref-badge ${isSolder ? 'is-copper' : 'is-blue'}">${isSolder ? '焊锡' : '飞线'}</span>
        <div><strong>${isSolder ? '焊锡走线' : '飞线跨接'}</strong><small>${t.pts.length} 个点 · ${lengthText(t)}</small></div>
      </div>
      <button class="btn btn-danger-soft btn-icon btn-sm" type="button" data-act="delete" aria-label="删除走线">${ICON.trash}</button>
    </div>
    <div class="field" style="margin-bottom:10px">
      <label for="traceNet">网络名（用于冲突检查）</label>
      <input id="traceNet" list="netOptions" data-field="traceNet" type="text" maxlength="24" value="${esc(t.net)}" placeholder="未命名">
    </div>
    <p class="pane-hint">拖动线体整体平移；拖白色圆点移拐点；双击线体加折点；双击圆点删折点。</p>`;
  } else if (selection.type === 'pad') {
    const p = state.pads[selection.key];
    if (!p) { selection = null; return renderInspector(); }
    const { x, y } = parseKey(selection.key);
    html = `<div class="prop-head">
      <div class="prop-title">
        <span class="ref-badge is-copper">焊盘</span>
        <div><strong>第 ${x + 1} 列 · 第 ${y + 1} 行</strong><small>${p.source === 'pin' ? '元件引脚焊盘' : '手动焊盘'}</small></div>
      </div>
      <button class="btn btn-danger-soft btn-icon btn-sm" type="button" data-act="delete" aria-label="删除焊盘">${ICON.trash}</button>
    </div>
    <div class="field">
      <label for="padNetOne">网络名</label>
      <input id="padNetOne" list="netOptions" data-field="padNet" type="text" maxlength="24" value="${esc(p.net)}" placeholder="如 GND">
      <p class="field-hint">留空表示焊盘存在但暂不参与生成走线。</p>
    </div>`;
  }
  els.inspector.innerHTML = html;
  syncHistoryUI();
}

/* ------------------------------ 网络列表 ------------------------------ */

function renderNetList() {
  if (!els.netList) return;
  const nets = collectNets();
  refreshNetColors();
  if (highlightNet && !nets.some((n) => n.name === highlightNet)) highlightNet = null;
  els.netCount.textContent = String(nets.length);
  updateNetDatalist();
  if (!nets.length) {
    els.netList.innerHTML = `<p class="pane-empty">还没有网络。用「焊盘」工具给孔位命名，同名焊盘才能连起来。</p>`;
    return;
  }
  els.netList.innerHTML = nets.map((n) => `<div class="net-item">
    <button class="net-row" type="button" data-net-row="${esc(n.name)}" aria-pressed="${highlightNet === n.name}">
      <span class="net-dot" style="--net:${netColor(n.name)}" aria-hidden="true"></span>
      <span class="net-name">${esc(n.name)}</span>
      <span class="net-count">${n.pads.length}</span>
    </button>
    <button class="net-edit" type="button" data-net-edit="${esc(n.name)}" aria-label="重命名网络 ${esc(n.name)}" title="重命名 / 合并">${ICON.pencil}</button>
  </div>`).join('');
}

/** 列表重绘后把焦点放回同一个网络的按钮上 */
function focusNetButton(key, name) {
  const btn = $$('button', els.netList).find((b) => b.dataset[key] === name);
  if (btn) btn.focus({ preventScroll: true });
}

/* ------------------------------ 网络重命名对话框 ------------------------------ */

let netEdit = null;   // { from, mergeOk }：mergeOk 是已提示过合并、等待再次确认的目标名

function setNetDlgNotice(error, merge) {
  document.getElementById('netError').hidden = !error;
  const el = document.getElementById('netMerge');
  el.hidden = !merge;
  el.textContent = merge || '';
  document.getElementById('btnNetSave').textContent = merge ? '合并' : '保存';
}

function openNetDialog(name) {
  netEdit = { from: name, mergeOk: '' };
  const input = document.getElementById('netNewName');
  input.value = name;
  setNetDlgNotice(false, '');
  els.netDlg.showModal();
  input.focus();
  input.select();
}

function submitNetDialog() {
  if (!netEdit) return;
  const { from } = netEdit;
  const to = normNet(document.getElementById('netNewName').value);
  if (!to) {
    setNetDlgNotice(true, '');
    return;
  }
  const target = netUsage(to);
  if (to !== from && (target.pads || target.traces) && netEdit.mergeOk !== to) {
    netEdit.mergeOk = to;
    setNetDlgNotice(false, `将合并到已有网络 ${to}（当前 ${target.pads} 个焊盘），合并后两者视为同一网络。确认请点「合并」。`);
    return;
  }
  els.netDlg.close();
  if (renameNet(from, to)) focusNetButton('netEdit', to);
}

/* ------------------------------ 画布定位 ------------------------------ */

/** 板坐标 → 屏幕坐标。取 #mirrorRoot 的矩阵，背面镜像已包含在内 */
function boardToScreen(x, y) {
  const root = document.getElementById('mirrorRoot');
  const m = root && root.getScreenCTM();
  if (!m) return null;
  const pt = boardSvg.createSVGPoint();
  pt.x = px(x);
  pt.y = py(y);
  return pt.matrixTransform(m);
}

function centerOnScreenPoint(p) {
  const r = canvasScroll.getBoundingClientRect();
  canvasScroll.scrollLeft += p.x - (r.left + canvasScroll.clientWidth / 2);
  canvasScroll.scrollTop += p.y - (r.top + canvasScroll.clientHeight / 2);
}

function clearLocate() {
  clearTimeout(locateTimer);
  locateMark = null;
  const el = document.getElementById('locateMark');
  if (!el) return;
  el.parentNode.lastHTML = '';
  el.remove();
}

function locateHole(x, y) {
  const p = boardToScreen(x, y);
  if (p) centerOnScreenPoint(p);
  clearLocate();
  locateMark = { x, y };
  renderOverlay();
  locateTimer = setTimeout(clearLocate, 2400);
  toast(`已定位：第 ${x + 1} 列 · 第 ${y + 1} 行`);
}

function locateNet(name, parts) {
  highlightNet = name;
  renderNetList();
  renderOverlay();
  revealNet(name);
  toast(`网络 ${name} 分成 ${parts} 段，已高亮它的焊盘`);
}

/** 焊盘整体不在可视区时滚动过去；范围比可视区还大时，改为对准离中心最近的焊盘 */
function revealNet(name) {
  const pts = Object.keys(state.pads).filter((k) => state.pads[k].net === name)
    .map((k) => { const { x, y } = parseKey(k); return boardToScreen(x, y); }).filter(Boolean);
  if (!pts.length) return;
  const r = canvasScroll.getBoundingClientRect();
  const w = canvasScroll.clientWidth, h = canvasScroll.clientHeight, m = 24;
  const visible = (p) => p.x >= r.left + m && p.x <= r.left + w - m && p.y >= r.top + m && p.y <= r.top + h - m;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const mid = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  if (visible(mid) && pts.some(visible)) return;
  const fits = maxX - minX <= w - m * 2 && maxY - minY <= h - m * 2;
  const dist = (p) => Math.hypot(p.x - mid.x, p.y - mid.y);
  centerOnScreenPoint(fits ? mid : pts.reduce((a, b) => (dist(b) < dist(a) ? b : a)));
}

/* ------------------------------ 底图面板 ------------------------------ */

function renderBgPanel() {
  if (!els.bgControls) return;
  const has = !!state.bg.data;
  els.bgControls.hidden = !has;
  if (has) {
    const v = Math.round(state.bg.opacity * 100);
    els.bgOpacity.value = String(v);
    els.bgOpacityVal.textContent = v + '%';
    const span = els.dropzone.querySelector('span');
    if (span) span.innerHTML = '<b>更换截图</b> · 点击选择文件';
  } else {
    const span = els.dropzone.querySelector('span');
    if (span) span.innerHTML = '<b>上传截图</b> 或拖到这里';
  }
  els.dropzone.classList.toggle('has-image', has);
  if (typeof syncRailUI === 'function') syncRailUI();
}

function syncBoardInputs() {
  const c = document.getElementById('colsInput');
  const r = document.getElementById('rowsInput');
  if (c) c.value = String(state.cols);
  if (r) r.value = String(state.rows);
}

function updateCoach() {
  if (!els.coach) return;
  const show = !coachDismissed && state.components.length === 0 && state.traces.length === 0;
  els.coach.hidden = !show;
}

/* ------------------------------ 抽屉 ------------------------------ */

function openDrawer(panel, btn) {
  closeDrawers();
  if (!panel) return;
  panel.scrollTop = 0;
  panel.classList.add('is-open');
  els.scrim.hidden = false;
  lastFocus = btn || null;
  if (btn) btn.setAttribute('aria-expanded', 'true');
  setTimeout(() => {
    const close = panel.querySelector('[data-close-panel]');
    if (close) close.focus();
  }, 40);
}

function closeDrawers() {
  [els.panelLeft, els.panelRight].forEach((p) => p && p.classList.remove('is-open'));
  if (els.scrim) els.scrim.hidden = true;
  const b1 = document.getElementById('btnOpenLib');
  const b2 = document.getElementById('btnOpenInspector');
  if (b1) b1.setAttribute('aria-expanded', 'false');
  if (b2) b2.setAttribute('aria-expanded', 'false');
}

/* ------------------------------ 元件编辑器 ------------------------------
   新建自定义元件、改元件库定义、改板上单个元件共用一个对话框 */

let editor = null;   // { mode:'new'|'lib'|'inst', id, uid, kind, occupy, w, h, pins: Map('dx,dy' → { num, label }) }

/** 能用一个数字直接生成引脚的类型 */
const QUICK_PINS = {
  header: { label: '针数（2–50）', get: (e) => e.w, set: (e, n) => { e.w = n; e.h = 1; setEditorPins(linePins(n)); } },
  header2: { label: '每排针数（2–50）', get: (e) => e.h, set: (e, n) => { e.w = 2; e.h = n; setEditorPins(pairPins(n)); } },
  dip: { label: '每排针数（2–50）', get: (e) => e.w, set: (e, n) => { e.w = n; e.h = Math.max(2, e.h); setEditorPins(dipPins(n, e.h)); } }
};

function setEditorPins(pins) {
  editor.pins = new Map(pins.map((p) => [padKey(p.dx, p.dy), { num: p.num, label: p.label }]));
}

/** 新建时按从上到下、从左到右编号；修改时保留原编号，网络才能跟着引脚走 */
function editorPins() {
  const list = Array.from(editor.pins, ([k, p]) => {
    const { x, y } = parseKey(k);
    return { dx: x, dy: y, num: p.num, ...(p.label ? { label: p.label } : {}) };
  });
  if (editor.mode !== 'new') return list.sort((a, b) => a.num - b.num);
  return list.sort((a, b) => a.dy - b.dy || a.dx - b.dx).map((p, i) => ({ ...p, num: i + 1 }));
}

function renderMiniGrid(focusKey) {
  const { w, h, occupy } = editor;
  const pins = new Map(editorPins().map((p) => [padKey(p.dx, p.dy), p]));
  els.miniGrid.style.setProperty('--w', String(w));
  const cells = [];
  for (let y = 0; y < h && !occupy; y++) {
    for (let x = 0; x < w; x++) {
      const k = padKey(x, y), p = pins.get(k);
      cells.push(`<button class="mini-cell" type="button" data-cell="${k}" aria-pressed="${!!p}" aria-label="第 ${x + 1} 列第 ${y + 1} 行${p ? '，引脚 ' + p.num : ''}">${p ? p.num : ''}</button>`);
    }
  }
  els.miniGrid.innerHTML = cells.join('');
  document.getElementById('cPinCount').textContent = `${pins.size} 脚`;
  document.getElementById('cW').value = String(w);
  document.getElementById('cH').value = String(h);
  const quick = QUICK_PINS[editor.kind];
  if (quick) document.getElementById('cQuick').value = String(quick.get(editor));
  setEditorError('');
  const cell = focusKey && els.miniGrid.querySelector(`[data-cell="${focusKey}"]`);
  if (cell) cell.focus();
}

function setEditorError(msg) {
  const el = document.getElementById('cError');
  el.hidden = !msg;
  el.textContent = msg;
  if (msg) el.scrollIntoView({ block: 'nearest' });
}

/** target：省略 = 新建；{ id } = 元件库定义；{ uid } = 板上元件 */
function openEditor(target = {}) {
  const inst = target.uid ? state.components.find((c) => c.uid === target.uid) : null;
  const id = inst ? inst.libId : target.id;
  const def = inst ? { name: inst.name, kind: inst.kind, w: inst.baseW, h: inst.baseH, pins: inst.basePins }
    : id ? getDef(id) : { name: '', kind: 'custom', w: 4, h: 4, pins: [] };
  if (!def) return;
  const mode = inst ? 'inst' : id ? 'lib' : 'new';
  editor = { mode, id, uid: inst ? inst.uid : '', kind: def.kind, occupy: !!(inst && inst.occupy), w: def.w, h: def.h, pins: new Map() };
  setEditorPins(def.pins);

  const byId = (x) => document.getElementById(x);
  const same = state.components.filter((c) => c.libId === id && !c.occupy).length;
  byId('customTitle').textContent = mode === 'new' ? '自定义元件' : '编辑元件';
  byId('customSub').textContent = mode === 'new' ? '设定占位尺寸，再点格子放引脚'
    : inst ? `只改板上的 ${compLabel(inst)}，已填的网络按引脚编号保留`
      : same ? `会同步更新板上 ${same} 个同款，已填的网络按引脚编号保留` : '改完后，之后放置的都用新规格';
  byId('cName').value = def.name;
  const quick = QUICK_PINS[def.kind];
  byId('cQuickField').hidden = !quick;
  if (quick) byId('cQuickLabel').textContent = quick.label;
  byId('cPinField').hidden = editor.occupy;
  byId('cPinHint').textContent = mode === 'new'
    ? '点亮的格子就是引脚，编号按从上到下、从左到右自动生成。'
    : '点格子增减引脚。保留的引脚编号不变，新引脚用最小的空号；按未旋转的方向显示。';
  byId('cAllField').hidden = !inst || editor.occupy || (same < 2 && !LIB_BY_ID[id]);
  byId('cAll').checked = false;
  byId('btnCustomDefault').hidden = !LIB_BY_ID[id];
  byId('btnCustomCreate').textContent = mode === 'new' ? '创建并放置' : '保存修改';
  renderMiniGrid();
  if (!els.customDlg.open) els.customDlg.showModal();
  byId(isCoarse() ? 'btnCustomClose' : 'cName').focus(); // 触屏不主动弹键盘
}

function closeEditor() {
  if (els.customDlg.open) els.customDlg.close();
  editor = null;
}

function resizeEditor(w, h) {
  const { w: oldW, h: oldH, kind, mode } = editor;
  w = clamp(parseInt(w, 10) || 1, 1, 50);
  h = clamp(parseInt(h, 10) || 1, 1, 50);
  if (w === oldW && h === oldH) { renderMiniGrid(); return; }
  if (kind === 'dip') {
    h = Math.max(2, h);
    Object.assign(editor, { w, h });
    setEditorPins(dipPins(w, h));
  } else if (kind === 'header' && w !== oldW) {
    Object.assign(editor, { w, h });
    setEditorPins(linePins(w));
  } else {
    // 贴着右边 / 下边的引脚跟着边走（电阻拉长后两脚仍在两端）；挤到一起或出界的去掉
    const stick = mode !== 'new';
    const next = new Map();
    const move = (v, old, now) => (stick && old > 1 && v === old - 1 ? now - 1 : v);
    const items = Array.from(editor.pins, ([k, p]) => {
      const { x, y } = parseKey(k);
      const nx = move(x, oldW, w), ny = move(y, oldH, h);
      return { p, nx, ny, moved: nx !== x || ny !== y };
    });
    items.sort((a, b) => a.moved - b.moved).forEach(({ p, nx, ny }) => {
      const k = padKey(nx, ny);
      if (nx < w && ny < h && !next.has(k)) next.set(k, p);
    });
    Object.assign(editor, { w, h, pins: next });
  }
  renderMiniGrid();
}

function toggleEditorPin(k) {
  if (editor.pins.has(k)) editor.pins.delete(k);
  else editor.pins.set(k, { num: freeNum(new Set(Array.from(editor.pins.values(), (p) => p.num))) });
  renderMiniGrid(k);
}

function submitEditor() {
  if (!editor) return;
  const { mode, id, uid: target, occupy, w, h } = editor;
  const pins = editorPins();
  if (!pins.length && !occupy) {
    setEditorError('至少保留 1 个引脚');
    return;
  }
  const name = document.getElementById('cName').value.trim().slice(0, 24) || '自定义元件';
  const def = { name, w, h, pins };
  if (mode === 'new') {
    pushUndo();
    const created = { id: uid('def'), ...def };
    state.customDefs.push(created);
    scheduleSave();
    closeEditor();
    startPlacing(getDef(created.id));
    toast(`自定义元件「${name}」已加入元件库`, 'ok');
    return;
  }
  const err = applyDefEdit({ id, uid: target, all: document.getElementById('cAll').checked, def });
  if (err) setEditorError(err);
  else closeEditor();
}

/** 一键还原内置元件：填回出厂规格并直接保存，放不下时留在编辑器里提示 */
function restoreDefault() {
  const base = editor && LIB_BY_ID[editor.id];
  if (!base) return;
  Object.assign(editor, { w: base.w, h: base.h });
  setEditorPins(base.pins);
  document.getElementById('cName').value = base.name;
  renderMiniGrid();
  submitEditor();
}

/* ------------------------------ 指针交互 ------------------------------ */

function svgPointFromEvent(e) {
  const pt = boardSvg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const ctm = boardSvg.getScreenCTM();
  if (!ctm) return null;
  const p = pt.matrixTransform(ctm.inverse());
  // 背面视图整体镜像过：把 viewBox 坐标反镜像回板子内容坐标
  if (state.viewMode === 'back') return { x: gridW() - p.x, y: p.y };
  return { x: p.x, y: p.y };
}

function cellFromPoint(p) {
  return {
    x: Math.round((p.x - MX - PITCH / 2) / PITCH),
    y: Math.round((p.y - MY - PITCH / 2) / PITCH)
  };
}

function inBoard(g) {
  return g.x >= 0 && g.y >= 0 && g.x < state.cols && g.y < state.rows;
}

function hitComponent(g) {
  for (let i = state.components.length - 1; i >= 0; i--) {
    const c = state.components[i];
    const r = compRect(c);
    if (g.x >= r.x && g.x < r.x + r.w && g.y >= r.y && g.y < r.y + r.h) return c;
  }
  return null;
}

function hitTrace(p) {
  let best = null, bd = 9;
  state.traces.forEach((t) => {
    if (!t.pts || t.pts.length < 2) return;
    for (let i = 0; i < t.pts.length - 1; i++) {
      const d = distToSegment(p, t.pts[i], t.pts[i + 1]);
      if (d < bd) { bd = d; best = t; }
    }
  });
  return best;
}

function selectOnly(sel) {
  selection = sel;
  renderOverlay();
  renderInspector();
  syncHistoryUI();
}

function paintPadAt(g, first) {
  if (!inBoard(g)) return;
  const snap = first ? snapshot() : null;
  const changed = applyPadAt(g.x, g.y);
  if (changed) {
    if (snap) pushUndo(snap);
    renderScene();
    renderOverlay();
    renderNetList();
    updateNetDatalist();
    scheduleSave();
  }
}

function onPointerDown(e) {
  if (e.button != null && e.button !== 0) return;
  if (document.querySelector('dialog[open]')) return;
  const p = svgPointFromEvent(e);
  if (!p) return;
  const g = cellFromPoint(p);

  if (placing) {
    if (!inBoard(g)) return;
    const ok = placeComponent(placing.def, g.x, g.y, placing.rot);
    if (ok) {
      hoverGhost = null;
      renderOverlay();
    }
    return;
  }

  if (tool === 'pad') {
    if (!inBoard(g)) return;
    pointer.down = true;
    pointer.mode = 'pad';
    pointer.last = padKey(g.x, g.y);
    paintPadAt(g, true);
    try { boardSvg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    return;
  }

  if (tool === 'occupy') {
    if (!inBoard(g)) return;
    pointer.down = true;
    pointer.mode = 'occupy';
    drag = { type: 'occupy', start: g, end: g };
    renderOverlay();
    try { boardSvg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    return;
  }

  if (tool === 'solder' || tool === 'jumper') {
    if (!inBoard(g)) return;
    const kind = tool;
    if (!draft) {
      draft = { kind, pts: [g], cursor: null };
    } else {
      if (draft.kind !== kind) draft.kind = kind;
      const last = draft.pts[draft.pts.length - 1];
      if (last.x === g.x && last.y === g.y) {
        finishDraftTrace();
        return;
      }
      if (draft.pts.length >= 3 && draft.pts[0].x === g.x && draft.pts[0].y === g.y) {
        finishDraftTrace();
        return;
      }
      draft.pts.push(g);
      draft.cursor = null;
    }
    renderOverlay();
    renderContextBar();
    return;
  }

  // 选择工具
  const vertexEl = e.target.closest ? e.target.closest('.vertex') : null;
  if (vertexEl) {
    const t = state.traces.find((x) => x.uid === vertexEl.dataset.trace);
    if (t) {
      selection = { type: 'trace', uid: t.uid };
      renderInspector();
      drag = {
        type: 'vertex', uid: t.uid, index: parseInt(vertexEl.dataset.vertex, 10),
        snap: snapshot(), moved: false
      };
      pointer.down = true;
      pointer.mode = 'vertex';
      try { boardSvg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      return;
    }
  }

  const comp = hitComponent(g);
  const pad = inBoard(g) ? padAt(g.x, g.y) : null;

  if (comp && !comp.occupy) {
    selection = { type: 'component', uid: comp.uid };
    renderOverlay();
    renderInspector();
    syncHistoryUI();
    drag = {
      type: 'comp', uid: comp.uid, snap: snapshot(),
      offsetX: g.x - comp.x, offsetY: g.y - comp.y,
      nets: pinNetsMap(comp), moved: false
    };
    pointer.down = true;
    pointer.mode = 'comp';
    try { boardSvg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    return;
  }
  if (pad && pad.source === 'manual') {
    selection = { type: 'pad', key: padKey(g.x, g.y) };
    renderOverlay();
    renderInspector();
    syncHistoryUI();
    return;
  }
  if (comp) {
    selection = { type: 'component', uid: comp.uid };
    renderOverlay();
    renderInspector();
    syncHistoryUI();
    drag = {
      type: 'comp', uid: comp.uid, snap: snapshot(),
      offsetX: g.x - comp.x, offsetY: g.y - comp.y,
      nets: pinNetsMap(comp), moved: false
    };
    pointer.down = true;
    pointer.mode = 'comp';
    try { boardSvg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    return;
  }
  const tr = hitTrace(p);
  if (tr) {
    selection = { type: 'trace', uid: tr.uid };
    renderOverlay();
    renderInspector();
    syncHistoryUI();
    drag = {
      type: 'trace', uid: tr.uid, snap: snapshot(), start: g,
      orig: tr.pts.map((q) => ({ ...q })), moved: false
    };
    pointer.down = true;
    pointer.mode = 'trace';
    try { boardSvg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    return;
  }

  selection = null;
  renderOverlay();
  renderInspector();
  syncHistoryUI();
}

function onPointerMove(e) {
  const p = svgPointFromEvent(e);
  if (!p) return;
  const g = cellFromPoint(p);

  if (!pointer.down) {
    if (placing) {
      if (inBoard(g)) {
        const comp = makeComp(placing.def, g.x, g.y, placing.rot);
        hoverGhost = { comp, valid: placementValid(comp) };
      } else {
        hoverGhost = null;
      }
      renderOverlay();
      return;
    }
    if ((tool === 'solder' || tool === 'jumper') && draft) {
      if (inBoard(g)) {
        draft.cursor = g;
        renderOverlay();
      }
      return;
    }
    if (tool === 'occupy' && drag && drag.type === 'occupy') {
      drag.end = g;
      renderOverlay();
    }
    return;
  }

  if (pointer.mode === 'pad') {
    if (!inBoard(g)) return;
    const k = padKey(g.x, g.y);
    if (k === pointer.last) return;
    pointer.last = k;
    paintPadAt(g, false);
    return;
  }

  if (pointer.mode === 'occupy' && drag && drag.type === 'occupy') {
    drag.end = { x: clamp(g.x, 0, state.cols - 1), y: clamp(g.y, 0, state.rows - 1) };
    renderOverlay();
    return;
  }

  if (pointer.mode === 'comp' && drag && drag.type === 'comp') {
    const c = state.components.find((x) => x.uid === drag.uid);
    if (!c) return;
    const nx = clamp(g.x - drag.offsetX, 0, state.cols - 1);
    const ny = clamp(g.y - drag.offsetY, 0, state.rows - 1);
    if (tryMoveComponent(c, nx, ny, drag.nets)) {
      drag.moved = true;
      renderScene();
      renderOverlay();
      renderContextBar();
    }
    return;
  }

  if (pointer.mode === 'trace' && drag && drag.type === 'trace') {
    const t = state.traces.find((x) => x.uid === drag.uid);
    if (!t) return;
    const dx = g.x - drag.start.x;
    const dy = g.y - drag.start.y;
    t.pts = drag.orig.map((q) => ({ x: q.x + dx, y: q.y + dy }));
    if (t.pts.some((q) => q.x < 0 || q.y < 0 || q.x >= state.cols || q.y >= state.rows)) {
      t.pts = drag.orig.map((q) => ({ ...q }));
      return;
    }
    drag.moved = dx !== 0 || dy !== 0;
    t.auto = false;
    renderScene();
    renderOverlay();
    return;
  }

  if (pointer.mode === 'vertex' && drag && drag.type === 'vertex') {
    const t = state.traces.find((x) => x.uid === drag.uid);
    if (!t || !t.pts[drag.index]) return;
    if (!inBoard(g)) return;
    t.pts[drag.index] = { x: g.x, y: g.y };
    t.auto = false;
    drag.moved = true;
    renderScene();
    renderOverlay();
    renderInspector(); // 长度跟着折点实时更新
  }
}

function onPointerUp(e) {
  if (!pointer.down) {
    return;
  }
  const mode = pointer.mode;
  pointer.down = false;
  pointer.mode = null;
  pointer.last = null;

  if (mode === 'pad') {
    afterChange();
    return;
  }

  if (mode === 'occupy') {
    const d = drag;
    drag = null;
    if (!d || d.type !== 'occupy') { renderOverlay(); return; }
    const x = Math.min(d.start.x, d.end.x);
    const y = Math.min(d.start.y, d.end.y);
    const w = Math.abs(d.end.x - d.start.x) + 1;
    const h = Math.abs(d.end.y - d.start.y) + 1;
    if (w < 1 || h < 1) { renderOverlay(); return; }
    const count = state.components.filter((c) => c.occupy).length + 1;
    const def = { id: 'occupy', name: `占用块 ${count}`, w, h, pins: [], kind: 'occupy' };
    const c = makeComp(def, x, y, 0, { occupy: true, name: `占用块 ${count}` });
    if (!placementValid(c)) {
      toast('这块地方放不下，换个范围', 'error');
      renderOverlay();
      return;
    }
    pushUndo();
    state.components.push(c);
    selection = { type: 'component', uid: c.uid };
    afterChange();
    toast('占用块已创建，用「焊盘」工具在块内点孔定义焊盘');
    return;
  }

  if (mode === 'comp' && drag && drag.type === 'comp') {
    const moved = drag.moved;
    const snap = drag.snap;
    drag = null;
    if (moved) {
      pushUndo(snap);
      afterChange();
    } else {
      renderOverlay();
      renderInspector();
      syncHistoryUI();
    }
    return;
  }

  if (mode === 'trace' && drag && drag.type === 'trace') {
    const moved = drag.moved;
    const snap = drag.snap;
    drag = null;
    if (moved) {
      pushUndo(snap);
      afterChange();
    } else {
      renderOverlay();
    }
    return;
  }

  if (mode === 'vertex' && drag && drag.type === 'vertex') {
    const t = state.traces.find((x) => x.uid === drag.uid);
    const moved = drag.moved;
    const snap = drag.snap;
    drag = null;
    if (t && moved) {
      t.pts = dedupePts(t.pts);
      if (t.kind === 'solder') t.pts = orthogonalize(t.pts);
      t.pts = dedupePts(t.pts);
      if (t.pts.length < 2) {
        applyState(JSON.parse(snap), { silent: true });
        toast('走线至少保留两个点', 'error');
        return;
      }
      pushUndo(snap);
      afterChange();
    } else {
      renderOverlay();
    }
    return;
  }
  drag = null;
}

/* ------------------------------ 侧板 ------------------------------ */

function toggleSideRail(force) {
  const rail = document.getElementById('sideRail');
  const btn = document.getElementById('btnSideRail');
  if (!rail) return;
  const open = force === undefined ? rail.hidden : !!force;
  rail.hidden = !open;
  if (btn) {
    btn.setAttribute('aria-pressed', String(open));
    btn.classList.toggle('is-on', open);
  }
  try { localStorage.setItem(RAIL_KEY, open ? '1' : '0'); } catch (err) { /* ignore */ }
  if (open) {
    renderMini();
    syncRailUI();
  }
  // 侧板开/关都会改变画布可用宽度，重新适应一次避免整板被裁
  if (typeof fitZoom === 'function') setTimeout(fitZoom, 60);
}

function syncRailUI() {
  const v = clamp(state.compOpacity == null ? 100 : state.compOpacity, 0, 100);
  const ghost = document.getElementById('btnGhost');
  if (ghost) {
    ghost.textContent = v === 100 ? '元件 100%' : `元件 ${v}%`;
    ghost.setAttribute('aria-pressed', String(v < 100));
    ghost.classList.toggle('is-on', v < 100);
  }
  const range = document.getElementById('railCompOpacity');
  const out = document.getElementById('railCompOpacityVal');
  if (range && Number(range.value) !== v) range.value = String(v);
  if (out) out.textContent = v + '%';

  const bgv = Math.round((state.bg ? state.bg.opacity : 0.35) * 100);
  const bgRange = document.getElementById('railBgOpacity');
  const bgOut = document.getElementById('railBgOpacityVal');
  if (bgRange) bgRange.value = String(bgv);
  if (bgOut) bgOut.textContent = bgv + '%';

  const hasBg = !!(state.bg && state.bg.data);
  const bgBtn = document.getElementById('btnRailBg');
  const bgText = document.getElementById('railBgText');
  if (bgBtn) {
    bgBtn.setAttribute('aria-pressed', String(!!state.sideBg));
    bgBtn.classList.toggle('is-on', !!state.sideBg);
    bgBtn.disabled = !hasBg;
    bgBtn.title = hasBg ? '显示 / 隐藏侧板里的底板图' : '还没有底板图，先上传 Proteus 截图';
  }
  if (bgText) bgText.textContent = state.sideBg ? '显示' : '隐藏';

  $$('[data-solder]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.solder === state.solderColor)));

  const zt = document.getElementById('railZoomText');
  if (zt) zt.textContent = '缩放 ' + Math.round(miniView.scale * 100) + '%';

  const foot = document.getElementById('railFoot');
  if (foot) {
    foot.textContent = hasBg
      ? '底板图来自「参考底图」，可缩放拖动查看。'
      : '还没有底板图，可上传 Proteus 截图作为参考。';
  }
}

function bindSideRailPeek() {
  const svg = document.getElementById('miniSvg');
  if (!svg) return;

  const toLocal = (e) => {
    try {
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const m = svg.getScreenCTM();
      if (!m) return null;
      const q = pt.matrixTransform(m.inverse());
      return { x: q.x, y: q.y };
    } catch (err) {
      return null;
    }
  };

  const zoomAt = (v, factor) => {
    const W = gridW(), H = gridH();
    const s0 = miniView.scale;
    const s1 = clamp(s0 * factor, 0.5, 10);
    if (s1 === s0) return;
    // 保持指针位置不动
    const cx0 = W / 2 + miniView.tx;
    const cy0 = H / 2 + miniView.ty;
    const lx = W / 2 + (v.x - cx0) / s0;
    const ly = H / 2 + (v.y - cy0) / s0;
    miniView.tx = v.x - s1 * (lx - W / 2) - W / 2;
    miniView.ty = v.y - s1 * (ly - H / 2) - H / 2;
    miniView.scale = s1;
    applyMiniTransform();
    syncRailUI();
  };

  let panning = false;
  let last = null;

  svg.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    const p = toLocal(e);
    if (!p) return;
    panning = true;
    last = p;
    svg.classList.add('is-panning');
    try { svg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });

  svg.addEventListener('pointermove', (e) => {
    if (!panning || !last) return;
    const p = toLocal(e);
    if (!p) return;
    miniView.tx += p.x - last.x;
    miniView.ty += p.y - last.y;
    last = p;
    applyMiniTransform();
  });

  const endPan = () => {
    panning = false;
    last = null;
    svg.classList.remove('is-panning');
  };
  svg.addEventListener('pointerup', endPan);
  svg.addEventListener('pointercancel', endPan);

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = toLocal(e);
    if (!p) return;
    zoomAt(p, e.deltaY < 0 ? 1.12 : 0.9);
  }, { passive: false });

  svg.addEventListener('dblclick', () => {
    resetMiniView();
    syncRailUI();
  });
}

/* ------------------------------ 取消当前操作（右键） ------------------------------ */

function cancelCurrentGesture() {
  // 放置元件
  if (placing) {
    placing = null;
    hoverGhost = null;
    updateToolUI();
    renderLibrary();
    renderContextBar(true);
    renderOverlay();
    toast('已取消放置');
    return 'placing';
  }
  // 正在绘制走线
  if (draft) {
    finishDraftTrace();
    return 'draft';
  }
  // 拖拽 / 涂抹会话
  if (pointer.down || drag) {
    const d = drag;
    pointer.down = false;
    pointer.mode = null;
    pointer.last = null;
    drag = null;
    if (d && d.snap) {
      try {
        applyState(JSON.parse(d.snap), { silent: true });
      } catch (err) {
        renderOverlay();
      }
    } else {
      afterChange();
    }
    toast('已取消当前操作');
    return 'drag';
  }
  // 选中状态
  if (selection) {
    selection = null;
    renderOverlay();
    renderInspector();
    syncHistoryUI();
    return 'selection';
  }
  return '';
}

/* ------------------------------ 事件绑定 ------------------------------ */

function bindEvents() {
  // 工具条
  els.toolGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.tool');
    if (!btn) return;
    setTool(btn.dataset.tool);
  });

  document.getElementById('btnAuto').addEventListener('click', autoRoute);
  document.getElementById('btnCheck').addEventListener('click', showDesignCheck);
  document.getElementById('btnCheckClose').addEventListener('click', () => document.getElementById('checkDlg').close());
  document.getElementById('btnCheckOk').addEventListener('click', () => document.getElementById('checkDlg').close());
  document.getElementById('checkDlg').addEventListener('click', (e) => {
    if (e.target.id === 'checkDlg') e.target.close();
  });
  // 点检查结果：关掉弹窗，跳到画布上的问题位置
  document.getElementById('checkBody').addEventListener('click', (e) => {
    const item = e.target.closest('button.check-item');
    if (!item) return;
    document.getElementById('checkDlg').close();
    if (item.dataset.locate) {
      const { x, y } = parseKey(item.dataset.locate);
      locateHole(x, y);
    } else {
      locateNet(item.dataset.locateNet, item.dataset.parts);
    }
  });
  window.addEventListener('pointerdown', () => { if (locateMark) clearLocate(); }, true);
  document.getElementById('btnUndo').addEventListener('click', undo);
  document.getElementById('btnRedo').addEventListener('click', redo);
  document.getElementById('btnDelete').addEventListener('click', deleteSelection);

  // 板子尺寸
  document.getElementById('boardForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const cols = document.getElementById('colsInput').value;
    const rows = document.getElementById('rowsInput').value;
    regenerateBoard(cols, rows);
  });

  // 元件库
  document.getElementById('libNav').addEventListener('click', (e) => {
    const b = e.target.closest('[data-group]');
    const sec = b && $$('.lib-group', els.libList).find((x) => x.dataset.group === b.dataset.group);
    if (sec) sec.scrollIntoView({ block: 'start' });
  });
  els.libList.addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit-def]');
    if (edit) {
      openEditor({ id: edit.dataset.editDef });
      return;
    }
    const del = e.target.closest('[data-del-def]');
    if (del) {
      e.stopPropagation();
      const id = del.dataset.delDef;
      const def = state.customDefs.find((d) => d.id === id);
      if (!def) return;
      askConfirm('删除自定义元件？', `「${def.name}」会从元件库移除，已放在板上的元件不受影响。`, () => {
        pushUndo();
        state.customDefs = state.customDefs.filter((d) => d.id !== id);
        renderLibrary();
        scheduleSave();
        toast('自定义元件已删除');
      }, '删除');
      return;
    }
    const libBtn = e.target.closest('[data-lib]');
    if (libBtn) {
      const def = getDef(libBtn.dataset.lib);
      if (def) startPlacing(def);
    }
  });

  document.getElementById('btnCustom').addEventListener('click', () => openEditor());
  document.getElementById('btnCustomClose').addEventListener('click', closeEditor);
  document.getElementById('btnCustomCancel').addEventListener('click', closeEditor);
  document.getElementById('btnCustomDefault').addEventListener('click', restoreDefault);
  document.getElementById('confirmDlg').addEventListener('click', (e) => {
    if (e.target === document.getElementById('confirmDlg')) closeConfirm();
  });
  document.getElementById('btnConfirmNo').addEventListener('click', closeConfirm);
  document.getElementById('btnConfirmYes').addEventListener('click', () => {
    const cb = confirmCb;
    closeConfirm();
    if (cb) cb();
  });

  // 元件编辑器
  document.getElementById('customForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitEditor();
  });
  document.getElementById('cW').addEventListener('change', (e) => { if (editor) resizeEditor(e.target.value, editor.h); });
  document.getElementById('cH').addEventListener('change', (e) => { if (editor) resizeEditor(editor.w, e.target.value); });
  document.getElementById('cQuick').addEventListener('change', (e) => {
    if (!editor || !QUICK_PINS[editor.kind]) return;
    QUICK_PINS[editor.kind].set(editor, clamp(parseInt(e.target.value, 10) || 2, 2, 50));
    renderMiniGrid();
  });
  els.miniGrid.addEventListener('click', (e) => {
    const cell = e.target.closest('[data-cell]');
    if (cell && editor) toggleEditorPin(cell.dataset.cell);
  });

  // 上下文工具条（事件委托）
  els.contextBar.addEventListener('input', (e) => {
    if (e.target.id === 'padNetInput') padNet = e.target.value;
  });
  els.contextBar.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-net]');
    if (chip) {
      padNet = chip.dataset.net;
      const input = document.getElementById('padNetInput');
      if (input) input.value = padNet;
      return;
    }
    const modeBtn = e.target.closest('[data-padmode]');
    if (modeBtn) {
      padMode = modeBtn.dataset.padmode;
      renderContextBar(true);
      return;
    }
    const act = e.target.closest('[data-ctx]');
    if (!act) return;
    if (act.dataset.ctx === 'done') finishDraftTrace();
    if (act.dataset.ctx === 'cancel') {
      if (placing) { placing = null; hoverGhost = null; updateToolUI(); renderContextBar(true); renderLibrary(); renderOverlay(); }
      else cancelDraftTrace();
    }
    if (act.dataset.ctx === 'rotate') {
      if (placing) {
        placing.rot = (placing.rot + 90) % 360;
        hoverGhost = null;
        renderContextBar(true);
        renderLibrary();
      }
    }
  });

  // 属性面板（事件委托）
  els.inspector.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'delete') deleteSelection();
    if (act.dataset.act === 'rotate') rotateSelected();
    if (act.dataset.act === 'edit' && selection) openEditor({ uid: selection.uid });
  });
  els.inspector.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.field === 'compName') {
      if (!selection || selection.type !== 'component') return;
      const c = state.components.find((x) => x.uid === selection.uid);
      if (!c) return;
      pushUndo();
      c.name = (el.value || '').trim().slice(0, 24) || c.name;
      renderScene();
      renderInspector();
      renderLibrary();
      scheduleSave();
      return;
    }
    if (el.dataset.field === 'traceNet') {
      if (!selection || selection.type !== 'trace') return;
      const t = state.traces.find((x) => x.uid === selection.uid);
      if (!t) return;
      pushUndo();
      t.net = normNet(el.value);
      renderScene();
      renderOverlay();
      renderNetList();
      renderContextBar();
      scheduleSave();
      return;
    }
    if (el.dataset.field === 'padNet') {
      if (!selection || selection.type !== 'pad') return;
      pushUndo();
      setPadNet(selection.key, el.value);
      return;
    }
    if (el.classList.contains('pin-net')) {
      if (!selection || selection.type !== 'component') return;
      const c = state.components.find((x) => x.uid === selection.uid);
      if (!c) return;
      const num = parseInt(el.dataset.pin, 10);
      const pin = compAbsPins(c).find((p) => p.num === num);
      if (!pin) return;
      pushUndo();
      const k = padKey(pin.x, pin.y);
      if (state.pads[k]) state.pads[k].net = normNet(el.value);
      else state.pads[k] = { net: normNet(el.value), source: 'pin', owner: c.uid, pin: num };
      renderScene();
      renderOverlay();
      renderNetList();
      renderContextBar();
      scheduleSave();
    }
  });

  // 网络列表
  els.netList.addEventListener('click', (e) => {
    const edit = e.target.closest('[data-net-edit]');
    if (edit) {
      openNetDialog(edit.dataset.netEdit);
      return;
    }
    const row = e.target.closest('[data-net-row]');
    if (!row) return;
    const name = row.dataset.netRow;
    highlightNet = highlightNet === name ? null : name;
    renderNetList();
    renderOverlay();
    focusNetButton('netRow', name);
    if (highlightNet) revealNet(name);
  });
  document.getElementById('netForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitNetDialog();
  });
  document.getElementById('netNewName').addEventListener('input', () => {
    if (netEdit) netEdit.mergeOk = '';
    setNetDlgNotice(false, '');
  });
  document.getElementById('btnNetCancel').addEventListener('click', () => els.netDlg.close());
  els.netDlg.addEventListener('click', (e) => {
    if (e.target === els.netDlg) els.netDlg.close();
  });

  // 底图
  els.dropzone.addEventListener('click', () => els.bgFile.click());
  els.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.bgFile.click();
    }
  });
  els.bgFile.addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) useImageFile(f);
    e.target.value = '';
  });
  els.bgOpacity.addEventListener('input', (e) => {
    const v = clamp(parseInt(e.target.value, 10) || 0, 0, 100);
    state.bg.opacity = v / 100;
    els.bgOpacityVal.textContent = v + '%';
    const g = document.getElementById('pcbBgImage');
    if (g) g.setAttribute('opacity', String(state.bg.opacity));
    scheduleSave();
  });
  document.getElementById('btnBgPaste').addEventListener('click', pasteFromClipboard);
  document.getElementById('btnBgRemove').addEventListener('click', removeBg);

  // 文件
  document.getElementById('btnExportJson').addEventListener('click', exportJSON);
  document.getElementById('btnImportJson').addEventListener('click', () => els.jsonFile.click());
  document.getElementById('btnExportPng').addEventListener('click', exportPNG);
  document.getElementById('btnClear').addEventListener('click', clearBoard);
  document.getElementById('btnReset').addEventListener('click', resetAll);
  els.jsonFile.addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) importJSONFile(f);
    e.target.value = '';
  });

  // 正面 / 背面 视图切换
  document.getElementById('btnViewFront').addEventListener('click', () => {
    setViewMode('front');
    toast('正面视图：看元件和接线关系，焊锡走线收在背面');
  });
  document.getElementById('btnViewBack').addEventListener('click', () => {
    setViewMode('back');
    toast('背面视图：显示焊锡走线');
  });

  document.getElementById('solderSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-solder]');
    if (!b) return;
    setSolderColor(b.dataset.solder);
    toast(SOLDER_TIPS[state.solderColor]);
  });

  // 元件透明度（切换 100 / 55 / 25 / 100）
  document.getElementById('btnGhost').addEventListener('click', cycleCompOpacity);
  // 侧板开关
  document.getElementById('btnSideRail').addEventListener('click', () => toggleSideRail());
  document.getElementById('btnRailClose').addEventListener('click', () => toggleSideRail(false));
  document.getElementById('btnRailFit').addEventListener('click', () => {
    resetMiniView();
    syncRailUI();
    toast('侧板已复位');
  });
  document.getElementById('btnRailBg').addEventListener('click', () => setSideBg(!state.sideBg));
  document.getElementById('btnRailUpload').addEventListener('click', () => els.bgFile.click());

  document.getElementById('railBgOpacity').addEventListener('input', (e) => {
    const v = clamp(parseInt(e.target.value, 10) || 0, 0, 100);
    state.bg.opacity = v / 100;
    const out = document.getElementById('railBgOpacityVal');
    if (out) out.textContent = v + '%';
    if (els.bgOpacity) els.bgOpacity.value = String(v);
    if (els.bgOpacityVal) els.bgOpacityVal.textContent = v + '%';
    const g = document.getElementById('pcbBgImage');
    if (g) g.setAttribute('opacity', String(state.bg.opacity));
    renderMini();
    scheduleSave();
  });

  document.getElementById('railCompOpacity').addEventListener('input', (e) => {
    const v = clamp(parseInt(e.target.value, 10) || 0, 0, 100);
    state.compOpacity = v;
    applyCompOpacity();
    syncRailUI();
    scheduleSave();
  });

  bindSideRailPeek();

  // 缩放
  document.getElementById('btnZoomIn').addEventListener('click', () => setZoom(zoom * 1.15));
  document.getElementById('btnZoomOut').addEventListener('click', () => setZoom(zoom / 1.15));
  document.getElementById('btnZoomFit').addEventListener('click', fitZoom);
  zoomValueEl.addEventListener('click', () => setZoom(1));

  // 新手提示
  document.getElementById('btnCoachClose').addEventListener('click', () => {
    coachDismissed = true;
    try { localStorage.setItem(HINT_KEY, '1'); } catch (err) { /* ignore */ }
    updateCoach();
  });

  // 抽屉
  document.getElementById('btnOpenLib').addEventListener('click', (e) => openDrawer(els.panelLeft, e.currentTarget));
  document.getElementById('btnOpenInspector').addEventListener('click', (e) => openDrawer(els.panelRight, e.currentTarget));
  $$('[data-close-panel]').forEach((b) => b.addEventListener('click', closeDrawers));
  els.scrim.addEventListener('click', closeDrawers);

  const nav = document.getElementById('drawerNav');
  const navTop = (b) => document.getElementById(b.dataset.jump).offsetTop - nav.offsetHeight + 8;
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-jump]');
    if (b) els.panelRight.scrollTop = b.dataset.jump === 'inspector' ? 0 : navTop(b);
  });
  els.panelRight.addEventListener('scroll', () => {
    if (!nav.offsetHeight) return;
    const btns = $$('[data-jump]', nav);
    const cur = btns.filter((b, i) => !i || navTop(b) <= els.panelRight.scrollTop + 2).pop();
    btns.forEach((b) => (b === cur ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
  }, { passive: true });

  // 画布指针
  boardSvg.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  boardSvg.addEventListener('pointerleave', () => {
    if (!pointer.down && (placing || (draft && !draft.pts.length))) {
      if (placing) {
        hoverGhost = null;
        renderOverlay();
      }
    }
  });
  // 右键 = 取消当前操作：整个画布区域（含洞洞板四周的空白）都生效
  canvasScroll.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    cancelCurrentGesture();
  });

  boardSvg.addEventListener('dblclick', (e) => {
    if (tool === 'solder' || tool === 'jumper') {
      if (draft) finishDraftTrace();
      return;
    }
    // 双击折点 → 删除该折点
    // 按下时做过 setPointerCapture，dblclick 的 target 恒为画布，要按坐标重新命中
    const at = document.elementFromPoint(e.clientX, e.clientY);
    const v = at ? at.closest('.vertex') : null;
    if (v && selection && selection.type === 'trace') {
      const t = state.traces.find((x) => x.uid === selection.uid);
      if (!t) return;
      if (t.pts.length <= 2) {
        toast('至少保留两个点，可直接删除整条走线', 'error');
        return;
      }
      const idx = parseInt(v.dataset.vertex, 10);
      if (idx <= 0 || idx >= t.pts.length - 1) {
        toast('端点不能删除，可整条删除或移动', 'error');
        return;
      }
      const keyOf = (tr) => tr.pts.map((p) => p.x + ',' + p.y).join('|');
      const beforeKey = keyOf(t);
      const snap = snapshot();
      if (!removeTraceVertex(t, idx)) {
        toast('至少保留两个点，可直接删除整条走线', 'error');
        return;
      }
      if (keyOf(t) === beforeKey) {
        // 删掉后必须补一个拐角，路径没变化，不记撤销
        renderOverlay();
        toast('这个折点删掉后必须补回一个拐角，可以改拖相邻折点');
        return;
      }
      pushUndo(snap);
      afterChange();
      toast('已删除折点');
      return;
    }
    // 双击走线 → 在最近的一段上插入折点
    if (selection && selection.type === 'trace') {
      const p = svgPointFromEvent(e);
      const t = p && hitTrace(p);
      if (!t) return;
      const cell = cellFromPoint(p);
      if (!inBoard(cell)) return;
      selection = { type: 'trace', uid: t.uid };
      const snap = snapshot();
      const idx = insertTraceVertex(t, cell);
      if (idx < 0) {
        toast('这个位置已经有折点了', 'error');
        renderOverlay();
        return;
      }
      pushUndo(snap);
      afterChange();
      toast('已插入折点，拖动它可以改变走向；双击折点可删除');
    }
  });

  // 滚轮缩放（Ctrl / Cmd）
  canvasScroll.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setZoom(zoom * (e.deltaY < 0 ? 1.08 : 0.92));
    }
  }, { passive: false });

  // 拖拽底图
  ['dragover', 'dragenter'].forEach((ev) => {
    els.stage.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.add('is-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    els.stage.addEventListener(ev, (e) => {
      if (ev === 'dragleave') {
        els.dropzone.classList.remove('is-over');
        return;
      }
      e.preventDefault();
      els.dropzone.classList.remove('is-over');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      if (/\.json$/i.test(f.name || '') || f.type === 'application/json') importJSONFile(f);
      else if (f.type.startsWith('image/')) useImageFile(f);
      else toast('请拖入 PNG / JPG 图片或 .json 工程文件', 'error');
    });
  });

  // 粘贴截图
  document.addEventListener('paste', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          e.preventDefault();
          useImageFile(f);
          return;
        }
      }
    }
  });

  // 键盘
  document.addEventListener('keydown', onKeyDown);

  // 对话框点击遮罩关闭
  [els.customDlg, els.confirmDlg].forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) {
        if (dlg === els.confirmDlg) closeConfirm();
        else closeEditor();
      }
    });
  });

  // 窗口尺寸变化：关闭抽屉
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (window.innerWidth > 1140) closeDrawers();
    }, 120);
  });

  window.addEventListener('beforeunload', () => {
    if (saveStateLabel === 'saving') saveNow();
  });
}

/* ------------------------------ 键盘 ------------------------------ */

function onKeyDown(e) {
  const tag = (e.target && e.target.tagName) || '';
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
  const dialogOpen = !!document.querySelector('dialog[open]');

  if (dialogOpen) {
    if (e.key === 'Escape') {
      if (els.confirmDlg.open) closeConfirm();
      else if (els.customDlg.open) closeEditor();
    }
    return;
  }

  if (typing) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }

  const mod = e.ctrlKey || e.metaKey;

  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redo();
    return;
  }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (saveNow(true)) toast('已保存到本机浏览器', 'ok');
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selection) {
      e.preventDefault();
      deleteSelection();
    }
    return;
  }
  if (e.key === 'Escape') {
    if (placing) {
      placing = null;
      hoverGhost = null;
      updateToolUI();
      renderContextBar(true);
      renderLibrary();
      renderOverlay();
      return;
    }
    if (draft) { cancelDraftTrace(); return; }
    if (selection) {
      selection = null;
      renderOverlay();
      renderInspector();
      syncHistoryUI();
      return;
    }
    closeDrawers();
    return;
  }
  if (e.key === 'Enter') {
    if (draft) {
      e.preventDefault();
      finishDraftTrace();
    }
    return;
  }
  if (e.key.toLowerCase() === 'f' && !mod) {
    if (placing) {
      placing.rot = (placing.rot + 90) % 360;
      hoverGhost = null;
      renderContextBar(true);
      renderOverlay();
      return;
    }
    if (selection && selection.type === 'component') {
      rotateSelected();
      return;
    }
  }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    if (selection && selection.type === 'component') {
      const c = state.components.find((x) => x.uid === selection.uid);
      if (!c) return;
      e.preventDefault();
      const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      const nets = pinNetsMap(c);
      const oldX = c.x, oldY = c.y;
      c.x += dx; c.y += dy;
      if (!placementValid(c, c.uid)) {
        c.x = oldX; c.y = oldY;
        return;
      }
      pushUndo();
      syncCompPads(c, nets);
      afterChange();
      return;
    }
  }

  if (e.key === '+' || e.key === '=') { setZoom(zoom * 1.1); return; }
  if (e.key === '-' || e.key === '_') { setZoom(zoom / 1.1); return; }

  const map = { q: 'select', w: 'occupy', e: 'pad', r: 'solder', t: 'jumper' };
  const t = map[e.key.toLowerCase()];
  if (t) {
    setTool(t);
  }
}
