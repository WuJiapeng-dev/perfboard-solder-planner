// 零依赖 UI 验收脚本：node tools/ui-audit.mjs [--shots=目录] [--only=T5,T7]
// 需要 Node 22+（内置 WebSocket）和本机 Chrome / Edge；可用环境变量 CHROME_PATH 指定浏览器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = path.join(root, 'index.html');
const arg = (k) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3);
const shotDir = arg('shots');
const only = arg('only').split(',').filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(group, name, ok, detail = '') {
  results.push({ group, name, ok: !!ok, detail: String(detail) });
}
// 每节用独立的浏览器上下文，互不影响，所以排队后并行执行，最后按登记顺序输出
const jobs = [];
function section(group, fn) {
  if (!only.length || only.some((o) => group.split(' ')[0] === o)) jobs.push({ group, fn });
}
async function runJobs(limit = 5) {
  const queue = jobs.slice();
  await Promise.all(Array.from({ length: limit }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      try { await j.fn(); } catch (err) { check(j.group, '执行过程无异常', false, err.message.split('\n')[0]); }
    }
  }));
}
function finish() {
  const order = ['构建', ...jobs.map((j) => j.group), '控制台'];
  results.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  results.forEach((r) => console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.group}] ${r.name}${r.detail !== '' ? '  → ' + r.detail : ''}`));
  const bad = results.filter((r) => !r.ok);
  console.log(`\n合计 ${results.length} 项：PASS ${results.length - bad.length}，FAIL ${bad.length}`);
  return bad.length ? 1 : 0;
}

/* ------------------------------ 构建 ------------------------------ */

const hash = () => crypto.createHash('sha256').update(fs.readFileSync(htmlPath)).digest('hex');
const committed = hash();
const build = () => execFileSync(process.execPath, [path.join(root, 'tools', 'build.mjs')], { encoding: 'utf8' }).trim();
console.log(build());
const h1 = hash();
build();
const html = fs.readFileSync(htmlPath, 'utf8');
const kb = Buffer.byteLength(html) / 1024;
check('构建', 'index.html 与 src/ 同步', committed === h1);
check('构建', '连续两次构建哈希相同', h1 === hash());
check('构建', '无外链资源', !/\b(src|href)=["']https?:/i.test(html));
check('构建', '体积 ≤ 300 KB', kb <= 300, kb.toFixed(1) + ' KB');

/* ------------------------------ 浏览器 / CDP ------------------------------ */

const browserPath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'
].find((p) => p && fs.existsSync(p));

if (!browserPath || typeof WebSocket === 'undefined') {
  console.log('\n未验证：需要本机 Chrome/Edge 与 Node 22+，以下界面检查全部没有执行。');
  finish();
  process.exit(2);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'perfboard-audit-'));
const downloads = path.join(profile, 'dl');
fs.mkdirSync(downloads);
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
const proc = spawn(browserPath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'
], { stdio: 'ignore' });

async function connect() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (fs.existsSync(portFile)) {
      const [port, ws] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
      if (port && ws) {
        const sock = new WebSocket(`ws://127.0.0.1:${port.trim()}${ws.trim()}`);
        await new Promise((res, rej) => { sock.onopen = res; sock.onerror = () => rej(new Error('CDP 连接失败')); });
        return sock;
      }
    }
    await sleep(100);
  }
  throw new Error('浏览器没有启动');
}

const sock = await connect();
let seq = 0;
const pending = new Map();
const errorsLog = [];
sock.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
  } else if (m.method === 'Runtime.exceptionThrown') {
    errorsLog.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    errorsLog.push(m.params.entry.text);
  } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    errorsLog.push(m.params.args.map((a) => a.value || a.description).join(' '));
  }
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  sock.send(JSON.stringify({ id, method, params, sessionId }));
});

/* 注入页面的辅助函数 */
const fixture = fs.readFileSync(path.join(root, 'tools', 'fixtures', 'ne555-legacy.json'), 'utf8');
const HELPERS = `
window.__fixture = ${fixture};
window.__toastLog = [];
document.addEventListener('DOMContentLoaded', () => {
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => window.__toastLog.push({ text: n.textContent, error: n.classList.contains('is-error') }))))
    .observe(document.getElementById('toasts'), { childList: true });
});
window.__h = {
  // 打开旧版工程（NE555，含旧 6 格电阻），并选中芯片
  async demo() { const b = __perfboard; b.testReset(30, 20); await b.importJSONFile(new File([JSON.stringify(__fixture)], 'ne555.json')); b.setSelection({ type: 'component', uid: b.state.components.find((c) => c.kind === 'dip').uid }); },
  over(sel) { const e = document.querySelector(sel); return { sw: e.scrollWidth, cw: e.clientWidth, h: Math.round(e.getBoundingClientRect().height) }; },
  rect(sel) { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; },
  // 真正可点：有尺寸、在视口内、命中测试落在自己身上
  hit(sel) { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect(); if (!r.width || !r.height) return false;
    if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) return false;
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (e === at || e.contains(at)); },
  rgb(c) { const d = document.createElement('i'); d.style.color = c; if (!d.style.color) return null; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v.match(/[\\d.]+/g).map(Number); },
  hsl(c) { const v = __h.rgb(c); if (!v) return null; const [r, g, b] = v.map((x) => x / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
    if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return { h: (h * 60 + 360) % 360, l: (mx + mn) * 50 }; },
  lum(c) { const f = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; },
  ratio(a, b) { const x = __h.lum(a), y = __h.lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); },
  // 板坐标 → 屏幕坐标（独立于应用代码的参考实现）
  hole(x, y) { const s = document.getElementById('boardSvg'), st = __perfboard.state, W = 68 + st.cols * 26; let bx = 34 + (x + 0.5) * 26; if (st.viewMode === 'back') bx = W - bx;
    const p = new DOMPoint(bx, 30 + (y + 0.5) * 26).matrixTransform(s.getScreenCTM()); return { x: p.x, y: p.y }; },
  inView(p, m) { const r = document.getElementById('canvasScroll').getBoundingClientRect(); return p.x >= r.left + m && p.x <= r.right - m && p.y >= r.top + m && p.y <= r.bottom - m; },
  dots() { return Object.fromEntries([...document.querySelectorAll('[data-net-row]')].map((e) => [e.dataset.netRow, getComputedStyle(e.querySelector('.net-dot')).backgroundColor])); },
  contrast() {
    const parse = (s) => { const v = s.match(/[\\d.]+/g).map(Number); return { c: v.slice(0, 3), a: v[3] === undefined ? 1 : v[3] }; };
    const mix = (t, b) => t.c.map((v, i) => v * t.a + b[i] * (1 - t.a));
    const bgs = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) { chain.push(e); if (e.tagName === 'DIALOG') break; }
      let cur = [[255, 255, 255]];
      chain.reverse().forEach((e) => { const cs = getComputedStyle(e); const bc = parse(cs.backgroundColor); cur = cur.map((b) => mix(bc, b));
        if (cs.backgroundImage.includes('gradient')) { const stops = cs.backgroundImage.match(/rgba?\\([^)]+\\)/g) || []; cur = stops.flatMap((s) => cur.map((b) => mix(parse(s), b))).slice(0, 12); } });
      return cur; };
    const bad = [], seen = new Set(); let n = 0;
    const test = (el, color, text) => { const bg = bgs(el), fg = parse(color); n++; const r = Math.min(...bg.map((b) => __h.ratio(mix(fg, b), b)));
      const key = el.className + '|' + r.toFixed(2); if (r < 4.495 && !seen.has(key)) { seen.add(key); bad.push(r.toFixed(2) + ' ' + (el.className || el.tagName) + '「' + text.trim().slice(0, 14) + '」'); } };
    const dlg = document.querySelector('dialog[open]');
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const t = w.currentNode, el = t.parentElement; if (!t.data.trim() || el.closest('svg,script,style,datalist,[aria-hidden="true"],:disabled,.visually-hidden,.skip-link')) continue;
      const r = el.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
      if (dlg && !dlg.contains(el)) continue; test(el, getComputedStyle(el).color, t.data); }
    document.querySelectorAll('input[placeholder]').forEach((el) => { if (el.getBoundingClientRect().width && !el.value) test(el, getComputedStyle(el, '::placeholder').color, el.placeholder); });
    return { n, bad };
  }
};`;

async function openPage(w, h, touch = false) {
  const { browserContextId } = await send('Target.createBrowserContext');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', browserContextId, downloadPath: downloads });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  await Promise.all([s('Page.enable'), s('Runtime.enable'), s('Log.enable')]);
  const size = (nw, nh) => s('Emulation.setDeviceMetricsOverride', { width: nw, height: nh, deviceScaleFactor: 1, mobile: touch });
  await size(w, h);
  await s('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (touch) await s('Emulation.setTouchEmulationEnabled', { enabled: true });
  await s('Page.addScriptToEvaluateOnNewDocument', { source: HELPERS });
  const page = {
    w, h, size,
    async ev(expr) {
      const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async load() {
      await s('Page.navigate', { url: pathToFileURL(htmlPath).href });
      for (let i = 0; i < 100; i++) {
        if (await page.ev('document.readyState === "complete" && !!window.__perfboard').catch(() => false)) break;
        await sleep(50);
      }
      await sleep(260);
      await page.ev('__perfboard.fitZoom()');
    },
    async clickAt(x, y) {
      await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await s('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      await sleep(40);
    },
    async drag(a, b) {
      await s('Input.dispatchMouseEvent', { type: 'mousePressed', ...a, button: 'left', clickCount: 1 });
      for (const k of [0.3, 0.7, 1]) await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, button: 'left', buttons: 1 });
    },
    async drop(b) { await s('Input.dispatchMouseEvent', { type: 'mouseReleased', ...b, button: 'left', clickCount: 1 }); await sleep(40); },
    async dbl(x, y) {
      const q = await page.ev(`__h.hole(${x},${y})`);
      for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await s('Input.dispatchMouseEvent', { type, ...q, button: 'left', clickCount });
      await sleep(40);
    },
    async click(sel) {
      if (!(await page.ev(`__h.hit(${JSON.stringify(sel)})`))) throw new Error('点不到 ' + sel);
      const r = await page.ev(`__h.rect(${JSON.stringify(sel)})`);
      await page.clickAt((r.l + r.r) / 2, (r.t + r.b) / 2);
    },
    async hole(x, y) { const p = await page.ev(`__h.hole(${x},${y})`); await page.clickAt(p.x, p.y); },
    async key(key, code, vk, modifiers = 0) {
      const text = key === 'Enter' ? '\r' : undefined;
      await s('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
      await s('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
      await sleep(40);
    },
    async shot(name) {
      if (!shotDir) return;
      const r = await s('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(shotDir, name + '.png'), Buffer.from(r.data, 'base64'));
    },
    close: () => send('Target.disposeBrowserContext', { browserContextId })
  };
  await page.load();
  return page;
}
async function withPage(w, h, touch, fn) {
  const p = await openPage(w, h, touch);
  try { return await fn(p); } finally { await p.close(); }
}
const PHONES = [[390, 844], [375, 667], [360, 640]];
const fmt = (o) => `${o.sw}/${o.cw} 高 ${o.h}`;

try {
  /* ------------------------------ 溢出与可见性（T1 / T5） ------------------------------ */
  for (const [w, h] of [[1440, 900], [1366, 768], [1280, 800], [1024, 768]]) {
    section(`T1 ${w}`, () => withPage(w, h, false, async (p) => {
      const g = `T1 ${w}`;
      const tb = await p.ev(`__h.over('.toolbar')`), st = await p.ev(`__h.over('.statusbar')`);
      check(g, '工具条不溢出', tb.sw <= tb.cw, fmt(tb));
      check(g, '状态栏不溢出', st.sw <= st.cw, fmt(st));
      for (const b of ['btnCheck', 'btnUndo', 'btnRedo', 'btnDelete', 'btnZoomFit']) {
        check(g, `#${b} 完整可见`, await p.ev(`(() => { const e = document.getElementById('${b}'), r = e.getBoundingClientRect(), c = e.closest('.toolbar,.statusbar').getBoundingClientRect(); return r.width > 0 && r.left >= c.left && r.right <= c.right + 0.5 && __h.hit('#${b}'); })()`));
      }
      check(g, '工具条高 58±2、状态栏高 39±2', Math.abs(tb.h - 58) <= 2 && Math.abs(st.h - 39) <= 2, `${tb.h} / ${st.h}`);
      check(g, '五个工具文字可见', await p.ev(`[...document.querySelectorAll('.tool span')].every((e) => e.getBoundingClientRect().width > 10)`));
      await p.shot(`${w}-empty`);
    }));
  }
  section('T1 扫描', () => withPage(1440, 900, false, async (p) => {
    const bad = [];
    for (const w of [1400, 1330, 1320, 1240, 1200, 1141, 1140, 1000, 901, 900, 800, 721, 720, 660, 621]) {
      await p.size(w, 800);
      await sleep(60);
      const o = await p.ev(`[__h.over('.toolbar'), __h.over('.statusbar'), __h.over('.appbar')]`);
      if (o.some((x) => x.sw > x.cw)) bad.push(`${w}: ${o.map((x) => x.sw + '/' + x.cw).join(' ')}`);
    }
    check('T1 扫描', '621–1400 之间没有溢出断档', !bad.length, bad.join('；'));
  }));

  for (const [w, h] of [...PHONES, [320, 568]]) {
    section(`T5 ${w}`, () => withPage(w, h, true, async (p) => {
      const g = `T5 ${w}`;
      const tb = await p.ev(`__h.over('.toolbar')`), st = await p.ev(`__h.over('.statusbar')`);
      check(g, '工具条不溢出', tb.sw <= tb.cw, fmt(tb));
      check(g, '状态栏不溢出', st.sw <= st.cw, fmt(st));
      const co = await p.ev(`__h.over('.coach')`);
      check(g, '新手提示一行放得下', w === 320 || co.sw <= co.cw, fmt(co));
      check(g, '页面不横向滚动', await p.ev(`document.documentElement.scrollWidth <= ${w} && innerWidth === ${w}`));
      if (w === 320) return;
      const ch = await p.ev(`document.getElementById('canvasScroll').clientHeight`);
      check(g, '画布可视高度 ≥ 180', ch >= 180, ch);
      check(g, '五个工具 + 生成 + 检查 + 撤销/重做/删除直接可见', await p.ev(`[...document.querySelectorAll('.tool')].every((e) => __h.hit('[data-tool="' + e.dataset.tool + '"]')) && ['btnAuto','btnCheck','btnUndo','btnRedo','btnDelete'].every((i) => __h.hit('#' + i))`));
      const small = await p.ev(`[...document.querySelectorAll('.toolbar button, .statusbar button')].filter((e) => e.getBoundingClientRect().height < 31.9).map((e) => (e.id || e.dataset.tool) + ':' + Math.round(e.getBoundingClientRect().height))`);
      check(g, '触屏命中高度 ≥ 32', !small.length, small.join(' '));
      await p.shot(`${w}-empty`);

      // 真实点击：选中 → 删除 → 撤销 → 重做
      await p.ev(`__h.demo()`);
      await sleep(200);
      const n = () => p.ev(`__perfboard.state.components.length`);
      check(g, '无重做历史时重做禁用', await p.ev(`document.getElementById('btnRedo').disabled`));
      await p.click('#btnDelete');
      const a = await n(); await p.click('#btnUndo'); const b = await n(); await p.click('#btnRedo'); const c = await n();
      check(g, '删除 / 撤销 / 重做 各 1 次点击生效', a === 6 && b === 7 && c === 6, `${a} ${b} ${c}`);
      await p.click('#btnCheck');
      check(g, '设计检查 1 次点击打开', await p.ev(`document.getElementById('checkDlg').open`));
    }));
  }

  /* ------------------------------ 上下文条（T2） ------------------------------ */
  for (const [w, h] of [[390, 844], [360, 640]]) {
    section(`T2 ${w}`, () => withPage(w, h, true, async (p) => {
      const g = `T2 ${w}`;
      const clipped = () => p.ev(`(() => { const e = document.getElementById('contextBar'); const o = __h.over('#contextBar'); const bad = [...e.querySelectorAll('button,input,.ctx-hint')].filter((b) => { const r = b.getBoundingClientRect(); return r.width && !(b.closest('.ctx-chips') && r.top >= b.closest('.ctx-chips').getBoundingClientRect().bottom) && (r.left < 4 || r.right > ${w} - 4); }).map((b) => b.textContent.trim().slice(0, 8) || b.id); return { ...o, bad, text: e.innerText }; })()`);
      const report = async (name) => {
        const r = await clipped();
        check(g, `${name}：无裁切`, r.sw <= r.cw + 1 && !r.bad.length, `${fmt(r)}${r.bad.length ? ' 被裁：' + r.bad.join('、') : ''}`);
        check(g, `${name}：不提示键盘键`, !/Esc|Enter|\bF\b/.test(r.text));
        return r;
      };
      check(g, '已模拟触屏（pointer: coarse）', await p.ev(`matchMedia('(pointer: coarse)').matches`));
      await p.ev(`document.querySelector('[data-lib="header4"]').click()`);
      await report('放置元件');
      check(g, '放置提示 toast 不提示键盘键', await p.ev(`!/Esc|F 旋转/.test(__toastLog.at(-1).text)`));
      await p.click('[data-ctx="rotate"]');
      await p.click('[data-ctx="cancel"]');
      check(g, '放置：取消生效', await p.ev(`document.getElementById('contextBar').hidden`));

      await p.ev(`__h.demo()`);
      await p.click('[data-tool="pad"]');
      const pad = await report('焊盘');
      check(g, '焊盘：≤ 2 行（≤ 84 px）', pad.h <= 84, pad.h);
      check(g, '焊盘：输入框 ≥ 110 px', await p.ev(`__h.rect('#padNetInput').w >= 110`));
      await p.shot(`${w}-pad`);
      const chip = await p.ev(`document.querySelector('#ctxChips .chip').dataset.net`);
      await p.click('#ctxChips .chip');
      check(g, '焊盘：点已有网络即填入', await p.ev(`document.getElementById('padNetInput').value`) === chip, chip);

      await p.ev(`__perfboard.testReset(30, 20)`);
      for (const [tool, name] of [['solder', '焊锡线'], ['jumper', '飞线']]) {
        await p.click(`[data-tool="${tool}"]`);
        await report(`${name}（未开始）`);
        await p.hole(3, 3); await p.hole(8, 3);
        await report(`${name}草稿`);
        if (tool === 'solder') await p.shot(`${w}-draft`);
        await p.click('[data-ctx="cancel"]');
        const c0 = await p.ev(`[__perfboard.state.traces.length, document.querySelector('[data-ctx="cancel"]').disabled]`);
        check(g, `${name}：取消结束草稿`, c0[0] === (tool === 'solder' ? 0 : 1) && c0[1]);
        await p.hole(3, 5); await p.hole(8, 5);
        await p.click('[data-ctx="done"]');
        check(g, `${name}：完成生成走线`, await p.ev(`__perfboard.state.traces.length`) === (tool === 'solder' ? 1 : 2));
      }
      await p.click('[data-tool="occupy"]');
      await report('占用格');
    }));
  }
  section('T2 桌面', () => withPage(1280, 800, false, async (p) => {
    await p.ev(`__h.demo()`);
    await p.click('[data-tool="pad"]');
    const o = await p.ev(`__h.over('#contextBar')`);
    check('T2 桌面', '上下文条单行', o.h <= 48, fmt(o));
    await p.click('[data-tool="solder"]');
    await p.hole(1, 1); await p.hole(4, 1);
    check('T2 桌面', '保留 Enter 提示', await p.ev(`/Enter 完成/.test(document.getElementById('contextBar').innerText)`));
  }));

  /* ------------------------------ 网络分色（T3） ------------------------------ */
  section('T3', () => withPage(1440, 900, false, async (p) => {
    const pairs = (map) => p.ev(`(() => { const e = Object.entries(${JSON.stringify(map)}).map(([n, c]) => [n, __h.hsl(c)]); let min = 999; const bad = [];
      for (let i = 0; i < e.length; i++) for (let j = i + 1; j < e.length; j++) { let d = Math.abs(e[i][1].h - e[j][1].h); d = Math.min(d, 360 - d); const l = Math.abs(e[i][1].l - e[j][1].l); min = Math.min(min, d); if (d < 26 && l < 11.5) bad.push(e[i][0] + '/' + e[j][0] + ' ' + d.toFixed(0) + '°'); }
      return { n: e.length, min, bad, hues: e.map(([n, c]) => n + ' ' + Math.round(c.h) + '°').join('，') }; })()`);
    await p.ev(`__h.demo()`);
    const dots = await p.ev(`__h.dots()`);
    const demo = await pairs(dots);
    check('T3', '示例 7 网两两可分', demo.n === 7 && !demo.bad.length, `最小色相差 ${demo.min.toFixed(0)}°；${demo.hues}`);
    const cons = await p.ev(`(() => { const bad = []; const st = __perfboard.state, dots = __h.dots(); const near = (a, b) => { const x = __h.hsl(a), y = __h.hsl(b); if (!x || !y) return false; const d = Math.abs(x.h - y.h); return Math.min(d, 360 - d) <= 5; };
      const mini = {}; document.querySelectorAll('#miniMirror > circle, #miniRoot > circle').forEach((c) => { mini[c.getAttribute('cx') + ',' + c.getAttribute('cy')] = c.getAttribute('fill'); });
      document.querySelectorAll('#layerPad .pad').forEach((g) => { const n = g.dataset.net; if (!n) return; const c = g.querySelector('circle'); if (!near(dots[n], c.getAttribute('fill'))) bad.push('焊盘 ' + n); if (mini[c.getAttribute('cx') + ',' + c.getAttribute('cy')] !== c.getAttribute('fill')) bad.push('缩略图 ' + n); });
      st.traces.filter((t) => t.kind === 'solder' && t.net).forEach((t) => { const e = document.querySelector('[data-uid="' + t.uid + '"]').querySelectorAll('path')[1]; if (!near(dots[t.net], e.getAttribute('stroke'))) bad.push('走线 ' + t.net); });
      Object.keys(dots).forEach((n) => { if (__perfboard.netColorOf && __h.rgb(__perfboard.netColorOf(n)).join() !== __h.rgb(dots[n]).join()) bad.push('netColorOf ' + n); });
      return [...new Set(bad)]; })()`);
    check('T3', '色点 / 焊盘 / 焊锡线 / 缩略图同色', !cons.length, cons.slice(0, 6).join('、'));
    await p.shot('1440-demo-back');
    await sleep(400);
    await p.load();
    check('T3', '刷新后颜色不变', JSON.stringify(await p.ev(`__h.dots()`)) === JSON.stringify(dots));
    await p.ev(`(async () => { const j = JSON.stringify(__perfboard.state); __perfboard.clearBoard(); await __perfboard.importJSONFile(new File([j], 'a.json')); })()`);
    check('T3', '导出再导入后颜色不变', JSON.stringify(await p.ev(`__h.dots()`)) === JSON.stringify(dots));
    await p.ev(`__perfboard.setSolderColor('copper')`);
    check('T3', '铜色模式：线为铜色、色点仍为网络色', await p.ev(`[...document.querySelectorAll('.trace-solder')].every((g) => g.querySelectorAll('path')[1].getAttribute('stroke') === '#b87333')`) && JSON.stringify(await p.ev(`__h.dots()`)) === JSON.stringify(dots));
    await p.ev(`__perfboard.testReset(30, 20); 'GND,OUT,LED_A,VCC,SCL,SDA,TX,RX,BST,IN,SW,EN,FB,3V3'.split(',').forEach((n, i) => __perfboard.setPadNet(i * 2 + ',2', n))`);
    const big = await pairs(await p.ev(`__h.dots()`));
    check('T3', '14 网压力集两两可分', big.n === 14 && !big.bad.length, `${big.bad.length} 对不可分 ${big.bad.slice(0, 6).join('，')}`);
  }));

  /* ------------------------------ 保存状态（T4） ------------------------------ */
  for (const [w, h, touch] of [[1440, 900, false], [1024, 768, false], [390, 844, true], [360, 640, true]]) {
    section(`T4 ${w}`, () => withPage(w, h, touch, async (p) => {
      const g = `T4 ${w}`;
      const chip = () => p.ev(`({ vis: __h.hit('#saveChip') && document.getElementById('saveText').getBoundingClientRect().width > 8, text: document.getElementById('saveText').textContent, err: document.getElementById('saveChip').classList.contains('is-error') })`);
      const edit = async (i) => { await p.ev(`__perfboard.setPadNet('${i},0', 'N${i}')`); await sleep(420); };
      const bar = () => p.ev(`__h.over('.appbar')`);
      const h0 = await bar();
      await edit(1);
      let c = await chip();
      check(g, '编辑后可见「已保存」', c.vis && c.text === '已保存', JSON.stringify(c));
      if (touch) check(g, '顶栏两行、高 95±2、不溢出', Math.abs(h0.h - 95) <= 4 && h0.sw <= h0.cw, fmt(h0));

      const toasts = () => p.ev(`__toastLog.filter((t) => t.error)`);
      await p.ev(`window.__set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'perfboard.studio.v1') throw new Error('quota'); return __set.call(this, k, v); }; __toastLog.length = 0`);
      for (const i of [2, 3, 4, 5]) await edit(i);
      c = await chip();
      check(g, '完全失败：错误文字可见', c.vis && c.err && /失败/.test(c.text), c.text);
      check(g, '完全失败：4 次编辑恰好 1 条错误提示', (await toasts()).length === 1, (await toasts()).map((t) => t.text).join(' | '));
      const h1 = await bar();
      check(g, '错误态顶栏不增高不溢出', h1.h === h0.h && h1.sw <= h1.cw, fmt(h1));
      await p.shot(`${w}-save-error`);
      await p.ev(`document.activeElement.blur()`);
      await p.key('s', 'KeyS', 83, 2);
      check(g, 'Ctrl+S 失败时不谎报已保存', await p.ev(`!__toastLog.some((t) => /已保存到本机/.test(t.text))`));
      await p.ev(`Storage.prototype.setItem = __set; __toastLog.length = 0`);
      await edit(6);
      c = await chip();
      check(g, '恢复后回到「已保存」', !c.err && c.text === '已保存' && !(await toasts()).length, c.text);

      await p.ev(`Storage.prototype.setItem = function (k, v) { if (String(v).length > 20000) throw new Error('quota'); return __set.call(this, k, v); }; __perfboard.state.bg.data = 'data:image/png;base64,' + 'A'.repeat(30000)`);
      for (const i of [7, 8, 9]) await edit(i);
      c = await chip();
      const t = await toasts();
      check(g, '底图超配额：错误文字可见', c.vis && c.err && /底图/.test(c.text), c.text);
      check(g, '底图超配额：1 条提示且说明布局已保存', t.length === 1 && /布局已保存/.test(t[0].text) && /底图未保存/.test(t[0].text) && /保存工程文件/.test(t[0].text), t.map((x) => x.text).join(' | '));
      await p.load();
      check(g, '底图超配额：刷新后布局仍在', await p.ev(`Object.keys(__perfboard.state.pads).length`) === 9);
    }));
  }

  /* ------------------------------ 对比度（T6） ------------------------------ */
  section('T6', () => withPage(1440, 900, false, async (p) => {
    const tk = await p.ev(`(() => { const v = (n) => __h.rgb(getComputedStyle(document.documentElement).getPropertyValue(n).trim()); const r = (a, b) => +__h.ratio(a, b).toFixed(2); const i4 = v('--c-ink-4');
      const em = __h.rgb(getComputedStyle(document.querySelector('.lib-card em')).color); const stops = getComputedStyle(document.getElementById('btnAuto')).backgroundImage.match(/rgba?\\([^)]+\\)/g).map((s) => s.match(/[\\d.]+/g).map(Number));
      return { ink4: [r(i4, [255, 255, 255]), r(i4, v('--c-surface-2')), r(i4, v('--c-surface-3'))], copper: [r(em, [255, 255, 255]), r(em, v('--c-copper-soft'))], cta: Math.min(...stops.map((s) => r([255, 255, 255], s))), ladder: ['--c-ink', '--c-ink-2', '--c-ink-3', '--c-ink-4'].map((n) => r(v(n), [255, 255, 255])) }; })()`);
    check('T6', 'ink-4 对白 / surface-2 / surface-3 ≥ 4.5', tk.ink4.every((x) => x >= 4.5), tk.ink4.join(' / '));
    check('T6', '铜色文字对白 / copper-soft ≥ 4.5', tk.copper.every((x) => x >= 4.5), tk.copper.join(' / '));
    check('T6', '白字对铜色按钮（最浅处）≥ 4.5', tk.cta >= 4.5, tk.cta);
    check('T6', '四级文字明度单调', tk.ladder.every((x, i) => !i || x < tk.ladder[i - 1] - 0.8), tk.ladder.join(' > '));
    const scan = async (name) => { await sleep(250); const r = await p.ev(`__h.contrast()`); check('T6', `文本扫描：${name}（${r.n} 处）`, !r.bad.length, r.bad.slice(0, 8).join('；')); };
    await sleep(300);
    await scan('空板');
    await p.click('[data-tool="pad"]');
    await scan('焊盘工具');
    await p.ev(`__perfboard.setTool('select'); __h.demo()`);
    await sleep(400);
    await scan('示例背面 + 选中元件');
    await p.ev(`document.querySelector('[data-net-row="GND"]').click()`);
    await scan('网络高亮');
    await p.click('#btnViewFront');
    await sleep(300); // 等按钮配色过渡结束
    await scan('示例正面');
    await p.click('#btnCheck');
    await sleep(300);
    await scan('设计检查弹窗');
    await p.ev(`document.getElementById('checkDlg').close(); __perfboard.setSelection({ type: 'trace', uid: __perfboard.state.traces[0].uid })`);
    await scan('选中走线');
    await p.ev(`document.getElementById('btnCustom').click()`);
    await sleep(300);
    await scan('自定义元件弹窗');
  }));
  section('T6 手机', () => withPage(390, 844, true, async (p) => {
    await p.ev(`__h.demo()`);
    await p.click('#btnOpenInspector');
    await sleep(400);
    const r = await p.ev(`__h.contrast()`);
    check('T6 手机', `文本扫描：抽屉打开（${r.n} 处）`, !r.bad.length, r.bad.slice(0, 8).join('；'));
  }));

  /* ------------------------------ 网络重命名 / 合并 / 定位（T7） ------------------------------ */
  section('T7', () => withPage(1440, 900, false, async (p) => {
    const g = 'T7';
    await p.ev(`__h.demo()`);
    await sleep(100);
    const cnt = (n) => p.ev(`[Object.values(__perfboard.state.pads).filter((x) => x.net === ${JSON.stringify(n)}).length, __perfboard.state.traces.filter((x) => x.net === ${JSON.stringify(n)}).length].join()`);
    const edit = (n) => p.ev(`(() => { const b = [...document.querySelectorAll('[data-net-edit]')].find((e) => e.dataset.netEdit === ${JSON.stringify(n)}); if (!b) throw new Error('没有重命名入口'); b.scrollIntoView({ block: 'nearest' }); b.focus(); b.click(); })()`);
    const submit = async (v) => { await p.ev(`(() => { const i = document.getElementById('netNewName'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await p.click('#btnNetSave'); };
    const dlgOpen = () => p.ev(`document.getElementById('netDlg').open`);
    const g0 = await cnt('GND'), before = await p.ev(`JSON.stringify(__perfboard.state)`);

    await p.ev(`document.querySelector('[data-net-row="GND"]').click()`);
    await edit('GND');
    check(g, '铅笔打开对话框并预填原名', await dlgOpen() && await p.ev(`document.getElementById('netNewName').value`) === 'GND');
    check(g, '铅笔命中区 ≥ 28 px 且有中文名称', await p.ev(`(() => { const e = document.querySelector('[data-net-edit]'), r = e.getBoundingClientRect(); return r.width >= 28 && r.height >= 28 && /^重命名网络 /.test(e.getAttribute('aria-label')); })()`));
    await submit('   ');
    check(g, '空名报错不离框', await dlgOpen() && await p.ev(`!document.getElementById('netError').hidden`));
    await submit('GND1');
    check(g, '重命名同步 pads 与 traces', await cnt('GND') === '0,0' && await cnt('GND1') === g0, `GND ${g0} → GND1 ${await cnt('GND1')}`);
    check(g, '高亮跟随、列表更新', await p.ev(`document.querySelector('[data-net-row="GND1"]').getAttribute('aria-pressed')`) === 'true');
    await p.click('#btnUndo');
    check(g, '一次撤销全部还原', await p.ev(`JSON.stringify(__perfboard.state)`) === before && await p.ev(`document.querySelector('[data-net-row="GND"]').getAttribute('aria-pressed')`) === 'true');

    const o0 = await cnt('OUT'), t0 = await cnt('THR');
    await edit('THR');
    await submit('OUT');
    check(g, '目标已存在：先提示合并，不直接执行', await dlgOpen() && await cnt('THR') === t0 && /合并.*OUT/.test(await p.ev(`document.getElementById('netMerge').textContent`)), await p.ev(`document.getElementById('netMerge').textContent`));
    await p.shot('1440-net-merge');
    await p.click('#btnNetSave');
    const sum = [0, 1].map((i) => +o0.split(',')[i] + +t0.split(',')[i]).join();
    check(g, '确认后合并', !(await dlgOpen()) && await cnt('THR') === '0,0' && await cnt('OUT') === sum, `OUT ${o0} + THR ${t0} = ${await cnt('OUT')}`);
    await p.click('#btnUndo');
    check(g, '合并一次撤销还原', await cnt('OUT') === o0 && await cnt('THR') === t0);

    await p.ev(`document.querySelector('[data-net-edit]').focus()`);
    const who = await p.ev(`document.activeElement.dataset.netEdit`);
    await p.key('Enter', 'Enter', 13);
    const op = await dlgOpen();
    await p.key('Escape', 'Escape', 27);
    check(g, '键盘 Enter 打开、Esc 关闭、焦点回铅笔', op && !(await dlgOpen()) && await p.ev(`document.activeElement.dataset.netEdit`) === who);
    await p.key('Enter', 'Enter', 13);
    await p.clickAt(5, 5);
    check(g, '点遮罩关闭', !(await dlgOpen()));

    const evil = '<img src=x onerror=x=1>';
    await edit('DIS');
    await submit(evil);
    check(g, '网络名按纯文本显示', await p.ev(`[...document.querySelectorAll('.net-name')].some((e) => e.textContent === ${JSON.stringify(evil)}) && !document.querySelector('#netList img, #toasts img')`));
    await p.click('#btnUndo');

    await p.ev(`(() => { const c = __perfboard.state.components.find((x) => x.kind === 'dip'); __perfboard.setSelection({ type: 'component', uid: c.uid }); })()`);
    check(g, '8 个引脚输入均有候选、候选含 7 网', await p.ev(`[...document.querySelectorAll('.pin-net')].filter((e) => e.list && e.list.options.length === 7).length`) === 8);
    await p.ev(`__perfboard.setSelection({ type: 'trace', uid: __perfboard.state.traces[0].uid })`);
    check(g, '走线网络输入有候选', await p.ev(`document.getElementById('traceNet').list?.options.length`) === 7);
    await p.ev(`__perfboard.setPadNet('0,0', 'GND'); __perfboard.setSelection({ type: 'pad', key: '0,0' })`);
    check(g, '焊盘网络输入有候选', await p.ev(`document.getElementById('padNetOne').list?.options.length`) === 7);

    for (const mode of ['front', 'back']) {
      await p.ev(`__perfboard.setViewMode('${mode}'); __perfboard.setZoom(2); (() => { const s = document.getElementById('canvasScroll'); s.scrollLeft = ${mode === 'front' ? 9999 : 0}; s.scrollTop = 9999; const b = document.querySelector('[data-net-row="CTRL"]'); if (b.getAttribute('aria-pressed') === 'true') b.click(); s.scrollLeft = ${mode === 'front' ? 9999 : 0}; s.scrollTop = 9999; })()`);
      const k = await p.ev(`Object.entries(__perfboard.state.pads).find(([, v]) => v.net === 'CTRL')[0]`);
      const vis = () => p.ev(`__h.inView(__h.hole(${k}), 8)`);
      const v0 = await vis();
      await p.ev(`document.querySelector('[data-net-row="CTRL"]').click()`);
      check(g, `${mode} 200%：点网络行后焊盘进入可视区`, !v0 && await vis(), `前 ${v0} 后 ${await vis()}`);
      const s0 = await p.ev(`document.getElementById('canvasScroll').scrollLeft`);
      await p.ev(`(() => { const b = document.querySelector('[data-net-row="CTRL"]'); b.click(); document.querySelector('[data-net-row="CTRL"]').click(); })()`);
      check(g, `${mode} 200%：已可见时不改滚动`, await p.ev(`document.getElementById('canvasScroll').scrollLeft`) === s0);
    }
  }));

  /* ------------------------------ 检查定位（T8） ------------------------------ */
  section('T8', () => withPage(1280, 800, false, async (p) => {
    const g = 'T8';
    await p.ev(`(() => { const b = __perfboard; b.testReset(30, 20); b.setPadNet('20,15', 'A'); b.setPadNet('23,12', 'B'); b.setPadNet('26,17', 'U1'); b.setPadNet('28,18', 'U1');
      b.addManualTrace('solder', [{ x: 20, y: 15 }, { x: 26, y: 15 }]); b.addManualTrace('solder', [{ x: 23, y: 12 }, { x: 23, y: 18 }]); })()`);
    await p.click('#btnCheck');
    check(g, '冲突与未连通条目各 1、文案不变', await p.ev(`[...document.querySelectorAll('.check-item')].map((e) => e.textContent.trim()).join('|')`) === '第 24 列 · 第 16 行：走线交叉|U1 · 2 个焊盘分成 2 段');
    check(g, '条目是按钮', await p.ev(`[...document.querySelectorAll('.check-item')].every((e) => e.tagName === 'BUTTON' && e.type === 'button')`));
    await p.shot('1280-check');
    await p.ev(`document.getElementById('checkDlg').close()`);
    for (const mode of ['front', 'back']) {
      await p.ev(`__perfboard.setViewMode('${mode}'); __perfboard.setZoom(2); (() => { const s = document.getElementById('canvasScroll'); s.scrollTop = 0; s.scrollLeft = ${mode === 'front' ? 0 : 9999}; })()`);
      await p.click('#btnCheck');
      await p.ev(`document.querySelector('.check-item').focus()`);
      const v0 = await p.ev(`__h.inView(__h.hole(23, 15), 24)`);
      await p.key('Enter', 'Enter', 13);
      const r = await p.ev(`(() => { const h = __h.hole(23, 15), m = __h.rect('#locateMark'); return { closed: !document.getElementById('checkDlg').open, inView: __h.inView(h, 24), off: m ? Math.hypot((m.l + m.r) / 2 - h.x, (m.t + m.b) / 2 - h.y) : -1 }; })()`);
      check(g, `${mode}：Enter 定位冲突点并居中`, !v0 && r.closed && r.inView, JSON.stringify(r));
      check(g, `${mode}：标记落在正确孔位`, r.off >= 0 && r.off < 1.5, r.off.toFixed(2) + ' px');
      if (mode === 'back') await p.shot('1280-locate-back');
      await sleep(1500);
      const still = await p.ev(`!!document.getElementById('locateMark')`);
      await sleep(1300);
      check(g, `${mode}：标记约 2.4 s 后消失`, still && !(await p.ev(`!!document.getElementById('locateMark')`)));
    }
    await p.click('#btnCheck');
    await p.click('.check-item');
    const m0 = await p.ev(`!!document.getElementById('locateMark')`);
    await p.hole(23, 13);
    check(g, '按下指针标记立即消失', m0 && !(await p.ev(`!!document.getElementById('locateMark')`)));
    await p.ev(`(() => { const s = document.getElementById('canvasScroll'); s.scrollTop = 0; s.scrollLeft = 9999; })()`);
    await p.click('#btnCheck');
    await p.ev(`document.querySelectorAll('.check-item')[1].click()`);
    check(g, '未连通网络：高亮并滚到可见', await p.ev(`document.querySelector('[data-net-row="U1"]').getAttribute('aria-pressed') === 'true' && (__h.inView(__h.hole(26, 17), 0) || __h.inView(__h.hole(28, 18), 0))`));
  }));

  /* ------------------------------ 长度（T9） ------------------------------ */
  section('T9', () => withPage(1440, 900, false, async (p) => {
    const g = 'T9';
    const sub = () => p.ev(`document.querySelector('#inspector .prop-title small').textContent`);
    await p.ev(`__h.demo()`);
    await p.click('#btnCheck');
    const txt = await p.ev(`document.getElementById('checkBody').innerText`);
    check(g, '旧工程总长：110 格 + 迁移补的 4 格', ['289.6', '76.2', '114 格', '30 格'].every((s) => txt.includes(s)), (txt.match(/焊锡总长.*/) || ['无'])[0]);
    await p.shot('1440-check-clean');
    await p.ev(`document.getElementById('checkDlg').close()`);
    const has3 = await p.ev(`(() => { const t = __perfboard.state.traces.find((t) => t.kind === 'solder' && t.pts.slice(1).reduce((n, q, i) => n + Math.abs(q.x - t.pts[i].x) + Math.abs(q.y - t.pts[i].y), 0) === 3); if (t) __perfboard.setSelection({ type: 'trace', uid: t.uid }); return !!t; })()`);
    if (!has3) await p.ev(`__perfboard.addManualTrace('solder', [{ x: 0, y: 0 }, { x: 3, y: 0 }])`);
    check(g, '3 格焊锡线显示 ≈ 7.6 mm', (await sub()).includes('3 格 · ≈ 7.6 mm'), await sub());
    await p.ev(`__perfboard.testReset(30, 20); __perfboard.addManualTrace('jumper', [{ x: 0, y: 0 }, { x: 6, y: 8 }])`);
    check(g, '斜飞线按欧氏长度', (await sub()).includes('10 格 · ≈ 25.4 mm'), await sub());
    await p.ev(`__perfboard.addManualTrace('jumper', [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 3 }])`);
    check(g, '正交飞线 5 格 12.7 mm', (await sub()).includes('5 格 · ≈ 12.7 mm'), await sub());
    await p.ev(`__perfboard.addManualTrace('jumper', [{ x: 5, y: 5 }, { x: 6, y: 6 }])`);
    check(g, '非整数格保留 1 位', (await sub()).includes('1.4 格 · ≈ 3.6 mm'), await sub());
  }));

  /* ------------------------------ 抽屉锚点（T10） ------------------------------ */
  for (const [w, h] of [[390, 844], [360, 640]]) {
    section(`T10 ${w}`, () => withPage(w, h, true, async (p) => {
      const g = `T10 ${w}`;
      await p.ev(`__h.demo()`);
      check(g, '入口显示「属性 / 文件」', await p.ev(`document.getElementById('btnOpenInspector').textContent.trim()`) === '属性 / 文件' && await p.ev(`__h.hit('#btnOpenInspector')`));
      await p.click('#btnOpenInspector');
      await sleep(400);
      check(g, '4 个锚点可点且高 ≥ 32', await p.ev(`(() => { const b = [...document.querySelectorAll('.drawer-nav button')]; return b.length === 4 && b.every((e, i) => e.getBoundingClientRect().height >= 32 && __h.hit('.drawer-nav button:nth-child(' + (i + 1) + ')')); })()`));
      await p.shot(`${w}-drawer`);
      for (const [i, sel, name] of [[4, '#btnExportJson', '文件'], [3, '#dropzone', '底图'], [2, '#netList', '网络'], [1, '#inspector', '属性']]) {
        await p.click(`.drawer-nav button:nth-child(${i})`);
        await sleep(120);
        const t = await p.ev(`__h.rect('${sel}').t`);
        check(g, `锚点「${name}」到位且导航仍可见`, t >= 0 && t <= (i === 1 ? 180 : 80.5) && await p.ev(`__h.hit('.drawer-nav button:nth-child(${i})')`), t.toFixed(0) + ' px');
        if (i === 4) { check(g, '导出 PNG 可直接点', await p.ev(`__h.hit('#btnExportPng')`)); await p.shot(`${w}-drawer-file`); }
      }
      check(g, '抽屉无横向溢出', await p.ev(`(() => { const e = document.getElementById('panelRight'); return e.scrollWidth <= e.clientWidth; })()`));
    }));
  }
  section('T10 桌面', () => withPage(1280, 800, false, async (p) => {
    check('T10 桌面', '不显示锚点条', await p.ev(`(() => { const e = document.querySelector('.drawer-nav'); return !!e && getComputedStyle(e).display === 'none'; })()`));
  }));

  /* ------------------------------ 焊锡线三档配色 ------------------------------ */
  section('配色', () => withPage(1440, 900, false, async (p) => {
    const g = '配色';
    const base = () => p.ev(`[...document.querySelectorAll('.trace-solder')].map((e) => e.querySelectorAll('path')[1].getAttribute('stroke'))`);
    const mini = () => p.ev(`[...document.querySelectorAll('#miniRoot path')].map((e) => e.getAttribute('stroke'))`);
    await p.ev(`document.activeElement.blur()`);
    await p.key('r', 'KeyR', 82);
    for (let i = 0; i < 3; i++) { await p.hole(2, 3 + i * 3); await p.hole(12, 3 + i * 3); await p.key('Enter', 'Enter', 13); }
    const three = await base();
    check(g, '3 条没网络的焊锡线颜色各不相同', new Set(three).size === 3 && !three.includes('#b87333'), three.join(' '));
    await p.ev(`for (let i = 0; i < 9; i++) __perfboard.addManualTrace('solder', [{ x: 15, y: i * 2 }, { x: 20, y: i * 2 }])`);
    check(g, '12 条仍各不相同', new Set(await base()).size === 12);
    await p.ev(`__perfboard.setPadNet('25,2', 'GND'); __perfboard.addManualTrace('solder', [{ x: 25, y: 2 }, { x: 28, y: 2 }])`);
    const multi = await base();
    check(g, '缩略图与主画布同色', JSON.stringify(await mini()) === JSON.stringify(multi));
    await sleep(400); await p.load();
    check(g, '刷新后颜色不变', JSON.stringify(await base()) === JSON.stringify(multi));
    await p.click('[data-solder="net"]');
    const net = await base();
    check(g, '按网络：没网络的为铜色，GND 保持原色', net.filter((c) => c === '#b87333').length === 12 && net.at(-1) === multi.at(-1) && JSON.stringify(await mini()) === JSON.stringify(net));
    await p.click('[data-solder="copper"]');
    check(g, '铜色：全部铜色', (await base()).every((c) => c === '#b87333') && (await mini()).every((c) => c === '#b87333'));
    await sleep(400); await p.load();
    check(g, '档位随存档保存', await p.ev(`document.querySelector('[data-solder="copper"]').getAttribute('aria-pressed')`) === 'true');
    await p.click('[data-solder="multi"]');
    check(g, '切回多彩', JSON.stringify(await base()) === JSON.stringify(multi));
    await p.ev(`__perfboard.addManualTrace('jumper', [{ x: 1, y: 1 }, { x: 5, y: 1 }])`);
    check(g, '飞线仍是蓝色虚线', await p.ev(`(() => { const e = document.querySelectorAll('.trace-jumper path')[1]; return e.getAttribute('stroke') === '#2563eb' && !!e.getAttribute('stroke-dasharray'); })()`));
  }));

  /* ------------------------------ 元件库 ------------------------------ */
  section('元件库', () => withPage(1440, 900, false, async (p) => {
    const g = '元件库';
    const want = { resistor: '5,1,2', dip4: '2,4,4', dip6: '3,4,6', dip14: '7,4,14', dip18: '9,4,18', dip28: '14,4,28', dip40: '20,7,40', to92: '3,1,3', to220: '3,3,3', diode: '4,1,2', led: '2,1,2', led2: '3,1,3', ledrgb: '4,1,4', ecap: '2,1,2', cap: '2,1,2', trimmer: '3,2,3', pot: '3,3,3', buzzer: '2,1,2', header2x4: '2,4,8', dipsw4: '4,4,8', term2: '3,2,2' };
    const got = await p.ev(`Object.fromEntries([...document.querySelectorAll('[data-lib]')].map((e) => { const d = __perfboard.makeLib(e.dataset.lib); return [d.id, [d.w, d.h, d.pins.length].join()]; }))`);
    const bad = Object.entries(want).filter(([k, v]) => got[k] !== v).map(([k]) => k + ' ' + got[k]);
    check(g, '规格与任务书一致', !bad.length, bad.join('；') || Object.keys(got).length + ' 种');
    check(g, '电阻两脚在第 1、5 格，卡片文案正确', await p.ev(`__perfboard.makeLib('resistor').pins.map((q) => q.dx).join() === '0,4' && document.querySelector('[data-lib="resistor"] em').textContent === '5 格 · 2 脚 · 中间空 3 格'`));
    check(g, '按 5 组显示且可跳转', await p.ev(`(() => { const n = [...document.querySelectorAll('#libNav button')]; if (n.map((b) => b.textContent).join() !== '基础,半导体,芯片,显示,接插件') return false; n[4].click(); const a = document.querySelector('.lib-group[data-group="接插件"]').getBoundingClientRect(), s = document.querySelector('.lib-scroll').getBoundingClientRect(); return a.top < s.bottom - 100; })()`));
    const r = await p.ev(`(() => { const b = __perfboard, out = []; for (const id of ${JSON.stringify(Object.keys(got))}) for (const rot of [0, 90, 180, 270]) { b.testReset(60, 60); const d = b.makeLib(id); const c = b.placeComponent(d, 10, 10, rot); const w = rot % 180 ? d.h : d.w, h = rot % 180 ? d.w : d.h;
      const el = document.querySelector('#layerComp .comp'); const keys = Object.keys(b.state.pads).map((k) => k.split(',').map(Number));
      if (!c || keys.length !== d.pins.length || keys.some(([x, y]) => x < 10 || y < 10 || x >= 10 + w || y >= 10 + h)) out.push(id + rot + ' 焊盘');
      if (/NaN|undefined|Infinity/.test(el.outerHTML)) out.push(id + rot + ' 画法');
      const f = el.querySelector('.comp-frame').getBoundingClientRect(), art = el.querySelector('g').getBoundingClientRect(), tol = f.width / w * 0.55; if (art.left < f.left - tol || art.right > f.right + tol || art.top < f.top - tol || art.bottom > f.bottom + tol) out.push(id + rot + ' 外观超出占格');
      const z = { dip: 1, trimmer: 1, pot: 1, header2: 1, dipsw: 1, term: 1 }; const tags = document.querySelectorAll('#layerPinNum text').length; if ((z[d.kind] || d.pins.some((q) => q.label)) && tags !== d.pins.length) out.push(id + rot + ' 编号'); } return out; })()`);
    check(g, '全部元件 4 个方向：焊盘、外观、编号正确', !r.length, r.slice(0, 8).join('；'));
    const gen = await p.ev(`(() => { const b = __perfboard, out = []; for (const id of ${JSON.stringify(Object.keys(got))}) { b.testReset(60, 60); b.placeComponent(b.makeLib(id), 1, 1, 0); if (id !== 'twopin' && document.querySelector('#layerComp').innerHTML.includes('mModule')) out.push(id); } return out; })()`);
    check(g, '除通用两脚元件外都有专属外观', !gen.length, gen.join());
    await p.ev(`__perfboard.testReset(30, 20); __perfboard.placeComponent(__perfboard.makeLib('to220'), 5, 5, 90); __perfboard.setSelection(null); __perfboard.setCompOpacity(25)`);
    await p.hole(6, 6);
    check(g, '旋转 + 半透明时点击仍命中', await p.ev(`(__perfboard.selection || {}).type`) === 'component');
  }));

  /* ------------------------------ 元件编辑器 ------------------------------ */
  section('编辑器', () => withPage(1440, 900, false, async (p) => {
    const g = '编辑器';
    const set = (id, v) => p.ev(`(() => { const e = document.getElementById('${id}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const js = (sel) => p.ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const open = () => p.ev(`document.getElementById('customDlg').open`);
    const err = () => p.ev(`document.getElementById('cError').hidden ? '' : document.getElementById('cError').textContent`);
    const comp = (i) => p.ev(`(() => { const c = __perfboard.state.components[${i}]; const n = Object.entries(__perfboard.state.pads).filter(([, v]) => v.owner === c.uid).sort((a, b) => a[1].pin - b[1].pin).map(([k, v]) => v.pin + '@' + k + '=' + v.net); return [c.baseW + 'x' + c.baseH, c.x + ',' + c.y, c.rot, ...n].join(' '); })()`);
    const place = (id, x, y, rot = 0) => p.ev(`(() => { const c = __perfboard.placeComponent(__perfboard.makeLib('${id}'), ${x}, ${y}, ${rot}); return c && c.uid; })()`);
    const nets = (i, m) => p.ev(`(() => { const c = __perfboard.state.components[${i}], m = ${JSON.stringify(m)}; Object.values(__perfboard.state.pads).forEach((v) => { if (v.owner === c.uid) v.net = m[v.pin] || ''; }); __perfboard.renderAll(); })()`);

    // 单个实例：电阻改长（含旋转）
    await place('resistor', 2, 2); await nets(0, { 1: 'A', 2: 'B' });
    await place('resistor', 12, 2, 180); await nets(1, { 1: 'C', 2: 'D' });
    await p.ev(`__perfboard.setSelection({ type: 'component', uid: __perfboard.state.components[0].uid })`);
    await js('[data-act="edit"]');
    check(g, '属性面板打开编辑器并预填', await open() && await p.ev(`['customTitle'].map((i) => document.getElementById(i).textContent)[0] === '编辑元件' && document.getElementById('cName').value === '电阻' && document.getElementById('cW').value === '5' && document.querySelectorAll('.mini-cell[aria-pressed="true"]').length === 2`));
    await set('cW', '8');
    await p.shot('1440-editor');
    const before = await comp(0);
    await p.click('#btnCustomCreate');
    check(g, '电阻改长：网络保留、只改这一个', await comp(0) === '8x1 2,2 0 1@2,2=A 2@9,2=B' && (await comp(1)).startsWith('5x1'), await comp(0));
    await p.click('#btnUndo');
    check(g, '一次撤销还原', await comp(0) === before);
    // 从元件库改：两个同款一起变，旋转的按本体方向换算
    await js('[data-edit-def="resistor"]'); await set('cW', '7'); await p.click('#btnCustomCreate');
    check(g, '元件库编辑：板上同款全部更新', await comp(0) === '7x1 2,2 0 1@2,2=A 2@8,2=B' && await comp(1) === '7x1 12,2 180 1@18,2=C 2@12,2=D', await comp(1));
    check(g, '写入 libOverrides', await p.ev(`__perfboard.state.libOverrides.resistor.w`) === 7);
    await sleep(400); await p.load();
    check(g, '刷新后仍是新规格，不被迁移回去', (await comp(0)).startsWith('7x1') && await p.ev(`document.querySelector('[data-lib="resistor"] em').textContent`) === '7 格 · 2 脚 · 中间空 5 格');
    const round = await p.ev(`(async () => { const j = JSON.stringify(__perfboard.state); __perfboard.testReset(30, 20); await __perfboard.importJSONFile(new File([j], 'a.json')); return JSON.stringify(__perfboard.state) === j; })()`);
    check(g, '工程文件带上修改', round);
    // 越界 / 重叠
    await js('[data-edit-def="resistor"]'); await set('cW', '11'); await p.click('#btnCustomCreate');
    check(g, '重叠被拦截并指出位号', await open() && /R1 第 3 列第 3 行被 R2 挡住.*请先挪开或改小/.test(await err()) && (await comp(0)).startsWith('7x1'), await err());
    await set('cW', '40'); await p.click('#btnCustomCreate');
    check(g, '越界被拦截', /R1 第 3 列第 3 行放不下（超出板边）/.test(await err()), await err());
    await p.click('#btnCustomDefault');
    check(g, '恢复默认一键还原', !(await open()) && await comp(0) === '5x1 2,2 0 1@2,2=A 2@6,2=B' && await p.ev(`!__perfboard.state.libOverrides.resistor`), await comp(0));

    // DIP：每排针数、改高
    await p.ev(`__perfboard.testReset(30, 20)`);
    await place('dip8', 4, 4); await nets(0, { 1: 'P1', 4: 'P4', 5: 'P5', 8: 'P8' });
    await js('[data-act="edit"]'); await set('cQuick', '7'); await set('cH', '7'); await p.click('#btnCustomCreate');
    const d = await comp(0);
    check(g, 'DIP-8 改成 7×7：按编号保留网络', d.startsWith('7x7') && ['1@4,10=P1', '4@7,10=P4', '5@8,10=P5', '8@10,4=P8'].every((x) => d.includes(x)), d);
    await js('[data-act="edit"]'); await set('cQuick', '3'); await p.click('#btnCustomCreate');
    check(g, '减少引脚后多余焊盘清掉', await p.ev(`Object.keys(__perfboard.state.pads).length`) === 6);
    // 自由增减引脚 + 至少 1 脚
    await p.ev(`__perfboard.testReset(30, 20)`);
    await place('to92', 4, 4); await nets(0, { 1: 'E', 2: 'B', 3: 'C' });
    await js('[data-act="edit"]'); await p.click('[data-cell="1,0"]'); await p.click('#btnCustomCreate');
    check(g, '去掉中间脚，其余编号不变', await comp(0) === '3x1 4,4 0 1@4,4=E 3@6,4=C', await comp(0));
    await js('[data-act="edit"]'); await p.click('[data-cell="0,0"]'); await p.click('[data-cell="2,0"]'); await p.click('#btnCustomCreate');
    check(g, '至少保留 1 个引脚', await open() && /至少保留 1 个引脚/.test(await err()));
    await p.click('#btnCustomCancel');
    // 排针：针数；同款全部应用
    await p.ev(`__perfboard.testReset(60, 20)`);
    await place('header4', 2, 2); await place('header4', 2, 6);
    await js('[data-act="edit"]'); await set('cQuick', '50'); await p.ev(`document.getElementById('cAll').checked = true`); await p.click('#btnCustomCreate');
    check(g, '排针填 50 针并应用到所有同款', (await comp(0)).startsWith('50x1') && (await comp(1)).startsWith('50x1') && await p.ev(`Object.keys(__perfboard.state.pads).length === 100 && __perfboard.makeLib('header4').w === 50`));
    // 自定义元件：新建 → 放两个 → 改定义 → 刷新
    await p.ev(`__perfboard.testReset(30, 20)`);
    await p.ev(`document.getElementById('btnCustom').click()`);
    check(g, '新建时标题为「自定义元件」', await p.ev(`document.getElementById('customTitle').textContent`) === '自定义元件');
    await p.ev(`document.getElementById('cName').value = '继电器'`); await p.click('[data-cell="0,0"]'); await p.click('[data-cell="3,3"]'); await p.click('#btnCustomCreate');
    await p.hole(2, 2); await p.hole(10, 2); await p.key('Escape', 'Escape', 27);
    const n2 = await p.ev(`__perfboard.state.components.length`);
    await nets(0, { 1: 'X', 2: 'Y' });
    await js('.lib-group[data-group="自定义"] [data-edit-def]'); await set('cW', '6'); await p.click('#btnCustomCreate');
    await sleep(400); await p.load();
    check(g, '自定义元件改宽：实例同步，刷新后仍生效', n2 === 2 && await comp(0) === '6x4 2,2 0 1@2,2=X 2@7,5=Y' && (await comp(1)).startsWith('6x4') && await p.ev(`__perfboard.state.customDefs[0].w`) === 6, await comp(0));
    await p.ev(`__perfboard.setSelection({ type: 'component', uid: __perfboard.state.components[1].uid })`);
    await js('[data-act="edit"]'); await set('cH', '5'); await p.click('#btnCustomCreate');
    check(g, '改单个自定义元件：另一个不动，定义同步', (await comp(1)).startsWith('6x5') && (await comp(0)).startsWith('6x4') && await p.ev(`__perfboard.state.customDefs[0].h`) === 5);
  }));

  /* ------------------------------ 旧存档 ------------------------------ */
  section('旧存档', () => withPage(1440, 900, false, async (p) => {
    const g = '旧存档';
    await p.ev('__h.demo()');
    const r = await p.ev(`(() => { const s = __perfboard.state, o = __fixture; const net = (st, c, n) => Object.values(st.pads).find((v) => v.owner === c.uid && v.pin === n); return o.components.filter((c) => c.kind === 'resistor').map((c) => { const n = s.components.find((x) => x.uid === c.uid); return n.baseW === 5 && n.x === c.x && n.y === c.y && [1, 2].every((k) => net(s, n, k).net === net(o, c, k).net) && !!s.pads[(n.x + 4) + ',' + n.y] && !(s.pads[(n.x + 5) + ',' + n.y]); }); })()`);
    check(g, '6 格电阻迁移到 5 格，网络保留', r.length === 3 && r.every(Boolean), r.join());
    check(g, '迁移后没有短路和断线', await p.ev(`(() => { document.getElementById('btnCheck').click(); return document.querySelector('.check-summary strong').textContent; })()`) === '布局检查通过');
    check(g, '旧档位按「多彩」打开', await p.ev(`__perfboard.state.solderColor`) === 'multi');
    const rot = await p.ev(`(async () => { const out = []; for (const rot of [0, 90, 180, 270]) { const b = __perfboard; b.testReset(30, 20); const v = rot % 180, w = v ? 1 : 6, h = v ? 6 : 1; const end = (k) => { const first = (k === 1) === (rot < 180); return first ? '5,5' : (5 + w - 1) + ',' + (5 + h - 1); };
      const o = { cols: 30, rows: 20, traces: [], customDefs: [], components: [{ uid: 'r', name: '电阻', ref: 'R1', kind: 'resistor', libId: 'resistor', baseW: 6, baseH: 1, basePins: [{ dx: 0, dy: 0, num: 1 }, { dx: 5, dy: 0, num: 2 }], x: 5, y: 5, rot }], pads: { [end(1)]: { net: 'A', source: 'pin', owner: 'r', pin: 1 }, [end(2)]: { net: 'B', source: 'pin', owner: 'r', pin: 2 } } };
      await b.importJSONFile(new File([JSON.stringify(o)], 'a.json')); out.push(Object.entries(b.state.pads).map(([k, q]) => k + q.net).sort().join(' ')); } return out.join('|'); })()`);
    check(g, '四个方向的旧电阻都正确', rot === '5,5A 9,5B|5,5A 5,9B|5,5B 9,5A|5,5B 5,9A', rot);
  }));

  /* ------------------------------ 回归（§8.2） ------------------------------ */
  section('回归', () => withPage(1440, 900, false, async (p) => {
    const g = '回归';
    await p.ev(`__h.demo()`);
    const s = await p.ev(`(() => { const s = __perfboard.state; return [s.components.length, Object.keys(s.pads).length, new Set(Object.values(s.pads).map((x) => x.net).filter(Boolean)).size, s.traces.length, s.traces.filter((t) => t.kind === 'solder').length, s.traces.filter((t) => t.kind === 'jumper').length].join('/'); })()`);
    check(g, '没有示例入口，首次打开是空板', await p.ev(`!document.querySelector('#btnDemo, #btnCoachDemo, [data-act="demo"]') && !/示例/.test(document.body.innerText) && !__perfboard.loadDemo`));
    check(g, '载入示例后「背面」按钮与视图一致', await p.ev(`document.getElementById('btnViewBack').getAttribute('aria-pressed')`) === 'true');
    check(g, '示例 7/22/7/14（11 焊锡 + 3 飞线）', s === '7/22/7/14/11/3', s);
    await p.click('#btnCheck');
    const kv = await p.ev(`[document.querySelector('.check-summary strong').textContent, ...[...document.querySelectorAll('#checkBody .kv b')].map((e) => e.textContent)].join('/')`);
    check(g, '检查结果不变', kv === '布局检查通过/11/3/0/1', kv);
    await p.click('#btnCheckOk');
    const ar = await p.ev(`(() => { const b = __perfboard; const m = b.addManualTrace('solder', [{ x: 0, y: 15 }, { x: 4, y: 15 }]); b.autoRoute(); b.autoRoute(); return [b.state.traces.some((t) => t.uid === m.uid), b.state.traces.length, !!b.lastRoute].join('/'); })()`);
    check(g, '重复自动布线保留手动走线', ar === 'true/15/true', ar);
    const view = await p.ev(`(() => { __perfboard.setViewMode('back'); const a = document.getElementById('mirrorRoot').getAttribute('transform'), m = !!document.getElementById('miniMirror'); __perfboard.setViewMode('front'); return /scale\\(-1 1\\)/.test(a) && m && !document.getElementById('mirrorRoot').hasAttribute('transform') && !document.getElementById('miniMirror'); })()`);
    check(g, '正 / 背面镜像切换（含缩略图）', view);
    await p.ev(`__perfboard.setCompOpacity(100)`);
    const op = [];
    for (let i = 0; i < 3; i++) { await p.click('#btnGhost'); op.push(await p.ev(`__perfboard.state.compOpacity`)); }
    check(g, '元件透明度循环', op.join() === '55,25,100', op.join());

    await p.ev(`__perfboard.testReset(30, 20); document.activeElement.blur()`);
    await p.key('r', 'KeyR', 82);
    await p.hole(2, 2); await p.hole(6, 2); await p.key('Enter', 'Enter', 13);
    const k1 = await p.ev(`__perfboard.state.traces.length`);
    await p.hole(2, 4); await p.hole(6, 4); await p.key('Escape', 'Escape', 27);
    const k2 = await p.ev(`__perfboard.state.traces.length`);
    await p.key('z', 'KeyZ', 90, 2); const k3 = await p.ev(`__perfboard.state.traces.length`);
    await p.key('Z', 'KeyZ', 90, 10); const k4 = await p.ev(`__perfboard.state.traces.length`);
    await p.key('z', 'KeyZ', 90, 2); await p.key('y', 'KeyY', 89, 2); const k5 = await p.ev(`__perfboard.state.traces.length`);
    check(g, 'R / Enter / Esc / Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y', [k1, k2, k3, k4, k5].join() === '1,1,0,1,1', [k1, k2, k3, k4, k5].join());
    await p.key('q', 'KeyQ', 81);
    await p.hole(4, 2); await p.key('Delete', 'Delete', 46);
    check(g, '点选走线 + Delete 删除', await p.ev(`__perfboard.state.traces.length`) === 0);
    for (const mode of ['front', 'back']) {
      await p.ev(`__perfboard.testReset(30, 20); __perfboard.setViewMode('${mode}'); __perfboard.addManualTrace('jumper', [{ x: 10, y: 10 }, { x: 16, y: 10 }])`);
      const pts = () => p.ev(`__perfboard.state.traces[0].pts.map((q) => q.x + ',' + q.y).join(' ')`);
      const len = () => p.ev(`document.querySelector('#inspector .prop-title small').textContent`);
      await p.dbl(13, 10);
      const ins = await pts();
      const from = await p.ev('__h.hole(13,10)'), to = await p.ev('__h.hole(13,14)');
      await p.drag(from, to);
      const live = await len();
      await p.drop(to);
      const moved = await pts();
      await p.dbl(13, 14);
      const del = await pts();
      check(g, `${mode}：双击增删折点、拖动折点`, ins === '10,10 13,10 16,10' && moved === '10,10 13,14 16,10' && del === '10,10 16,10', [ins, moved, del].join(' → '));
      check(g, `${mode}：拖动中长度实时更新`, live.includes('10 格 · ≈ 25.4 mm') && (await len()).includes('6 格 · ≈ 15.2 mm'), live);
    }
    await p.ev(`__perfboard.testReset(30, 20)`);
    const kp = await p.ev(`(() => { const c = __perfboard.placeComponent(__perfboard.makeLib('resistor'), 5, 5, 0); return c.uid; })()`);
    await p.key('ArrowRight', 'ArrowRight', 39); await p.key('f', 'KeyF', 70);
    check(g, '方向键微调 + F 旋转', await p.ev(`(() => { const c = __perfboard.state.components.find((x) => x.uid === '${kp}'); return c.x + ',' + c.rot; })()`) === '6,90');
    const un = await p.ev(`(() => { for (let i = 0; i < 50; i++) __perfboard.addManualTrace('jumper', [{ x: 0, y: 0 }, { x: 1, y: 1 }]); let n = 0; while (!document.getElementById('btnUndo').disabled && n < 99) { __perfboard.undo(); n++; } return n; })()`);
    check(g, '撤销上限 40 步', un === 40, un);

    await p.ev(`(async () => { await __h.demo(); __perfboard.setSolderColor('copper'); __perfboard.setCompOpacity(42); __perfboard.state.bg.data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='; __perfboard.renderAll(); })()`);
    // fallback 是自动布线的临时标记，导入时本来就不保留
    const stateText = `JSON.stringify(__perfboard.state, (k, v) => (k === 'fallback' ? undefined : v))`;
    const j0 = await p.ev(stateText);
    await p.ev(`document.getElementById('btnExportJson').scrollIntoView({ block: 'center' })`);
    await p.click('#btnExportJson');
    await p.click('#btnExportPng');
    let files = [];
    for (let i = 0; i < 40; i++) { await sleep(150); files = fs.readdirSync(downloads).filter((f) => /\.(json|png)$/.test(f)); if (files.length >= 2) break; }
    const jf = files.find((f) => f.endsWith('.json')), pf = files.find((f) => f.endsWith('.png'));
    const jt = fs.readFileSync(path.join(downloads, jf), 'utf8');
    await p.ev(`(async () => { __perfboard.clearBoard(); await __perfboard.importJSONFile(new File([${JSON.stringify(jt)}], 'a.json')); })()`);
    check(g, 'JSON 导出 → 清空 → 导入完全还原', await p.ev(stateText) === j0);
    const png = fs.readFileSync(path.join(downloads, pf));
    check(g, 'PNG 导出 2×', png.readUInt32BE(16) === (68 + 30 * 26) * 2 && png.readUInt32BE(20) === (60 + 16 * 26) * 2, `${png.readUInt32BE(16)}×${png.readUInt32BE(20)}，${(png.length / 1024).toFixed(0)} KB`);

    const big = await p.ev(`(() => { __perfboard.testReset(250, 100); const b = __perfboard; for (let i = 0; i < 1500; i++) b.state.pads[(i % 250) + ',' + ((i / 250 | 0) * 9)] = { net: 'N' + (i % 60), source: 'manual' }; const t = performance.now(); b.renderAll(); b.setZoom(1); b.fitZoom(); return Math.round(performance.now() - t); })()`);
    check(g, '250×100 大板渲染无报错', big < 3000, big + ' ms（1500 焊盘 / 60 网）');
    const nodes = await p.ev(`(() => { __perfboard.testReset(250, 100); return document.querySelectorAll('#boardSvg *').length; })()`);
    check(g, '空的 250×100 大板节点数不随孔位增长', nodes < 600, nodes);
  }));
  await runJobs();
  check('控制台', '全程无报错', !errorsLog.length, errorsLog.slice(0, 3).join(' | '));
} finally {
  await send('Browser.close').catch(() => {});
  await sleep(500);
  if (proc.exitCode === null) proc.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 临时目录由系统清理 */ }
}
process.exit(finish());
