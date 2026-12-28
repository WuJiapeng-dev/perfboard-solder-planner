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

async function openPage(w, h, touch = false, scheme = 'light') {
  const { browserContextId } = await send('Target.createBrowserContext');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', browserContextId, downloadPath: downloads });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  await Promise.all([s('Page.enable'), s('Runtime.enable'), s('Log.enable')]);
  const size = (nw, nh) => s('Emulation.setDeviceMetricsOverride', { width: nw, height: nh, deviceScaleFactor: 1, mobile: touch });
  await size(w, h);
  // 本机系统可能是深色，固定成指定的明暗，结果才稳定
  const setScheme = (v, media = '') => s('Emulation.setEmulatedMedia', { media, features: [{ name: 'prefers-color-scheme', value: v }] });
  await setScheme(scheme);
  await s('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (touch) await s('Emulation.setTouchEmulationEnabled', { enabled: true });
  await s('Page.addScriptToEvaluateOnNewDocument', { source: HELPERS });
  const page = {
    w, h, size, setScheme, cdp: s,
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
async function withPage(w, h, touch, fn, scheme) {
  const p = await openPage(w, h, touch, scheme);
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
    check('T6', '白字对主按钮（最浅处）≥ 4.5', tk.cta >= 4.5, tk.cta);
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

  /* ------------------------------ 走线跟随 ------------------------------ */
  // 每条走线的端点是否都还落在同网络的引脚上，焊锡线是否保持横平竖直
  const ATTACHED = `(() => { const s = __perfboard.state, bad = []; s.traces.forEach((t) => { [t.pts[0], t.pts.at(-1)].forEach((q) => { const p = s.pads[q.x + ',' + q.y]; if (!p || p.net !== t.net) bad.push(t.net + '@' + q.x + ',' + q.y); }); if (t.kind === 'solder') t.pts.slice(1).forEach((q, i) => { if (q.x !== t.pts[i].x && q.y !== t.pts[i].y) bad.push('斜线 ' + t.net); }); t.pts.forEach((q) => { if (q.x < 0 || q.y < 0 || q.x >= s.cols || q.y >= s.rows) bad.push('越界'); }); }); return bad; })()`;
  const PUT = `const put = (id, x, y, nets = {}, rot = 0) => { const b = __perfboard, c = b.placeComponent(b.makeLib(id), x, y, rot); Object.values(b.state.pads).forEach((p) => { if (p.owner === c.uid) p.net = nets[p.pin] || ''; }); return c; };`;
  section('跟随', () => withPage(1440, 900, false, async (p) => {
    const g = '跟随';
    const setup = () => p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(30, 20); const u = put('dip8', 12, 8, { 1: 'A', 2: 'B', 7: 'C', 8: 'D' }); put('resistor', 2, 3, { 2: 'A' }); put('resistor', 2, 16, { 2: 'B' }); put('resistor', 22, 3, { 1: 'C' }); put('resistor', 22, 16, { 1: 'D' }); b.autoRoute(); b.setViewMode('front'); b.setSelection(null); return u.uid; })()`);
    const uid = await setup();
    check(g, '起点：4 个网络已布通', !(await p.ev(ATTACHED)).length && await p.ev(`__perfboard.state.traces.length`) === 4);
    const before = await p.ev(`JSON.stringify(__perfboard.state)`);
    const from = await p.ev(`__h.hole(13, 9)`), to = await p.ev(`__h.hole(15, 11)`);
    await p.drag(from, to);
    check(g, '拖动过程中端点实时跟随', !(await p.ev(ATTACHED)).length && await p.ev(`__perfboard.state.components.find((c) => c.uid === '${uid}').x`) === 14, (await p.ev(ATTACHED)).join('、'));
    await p.drop(to);
    check(g, '松手后端点在新引脚、保持直角、没有冲突', !(await p.ev(ATTACHED)).length && !(await p.ev(`__perfboard.conflicts.length`)), (await p.ev(ATTACHED)).join('、'));
    await p.shot('1440-follow');
    await p.key('z', 'KeyZ', 90, 2);
    check(g, '一次撤销完整还原', await p.ev(`JSON.stringify(__perfboard.state)`) === before);
    // 拖出去再拖回来，形状不变
    const mid = await p.ev(`__h.hole(18, 12)`);
    await p.drag(from, mid); for (const k of [0.6, 0.3, 0]) await p.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (mid.x - from.x) * k, y: from.y + (mid.y - from.y) * k, button: 'left', buttons: 1 }); await p.drop(from);
    check(g, '拖出去再拖回原位，走线不变形', await p.ev(`JSON.stringify(__perfboard.state.traces)`) === JSON.stringify(JSON.parse(before).traces));
    await p.ev(`__perfboard.setSelection({ type: 'component', uid: '${uid}' }); document.activeElement.blur()`);
    for (let i = 1; i <= 4; i++) {
      await p.key('f', 'KeyF', 70);
      check(g, `旋转 ${i * 90}°：端点都在引脚上`, !(await p.ev(ATTACHED)).length && await p.ev(`__perfboard.state.components.find((c) => c.uid === '${uid}').rot`) === (i * 90) % 360, (await p.ev(ATTACHED)).join('、'));
    }
    await p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(30, 20); put('resistor', 3, 3, { 1: 'A', 2: 'B' }); b.addManualTrace('jumper', [{ x: 7, y: 3 }, { x: 20, y: 12 }]); b.addManualTrace('solder', [{ x: 3, y: 3 }, { x: 3, y: 6 }, { x: 7, y: 6 }, { x: 7, y: 3 }]); b.setSelection({ type: 'component', uid: b.state.components[0].uid }); })()`);
    await p.key('ArrowRight', 'ArrowRight', 39); await p.key('ArrowDown', 'ArrowDown', 40);
    const pts = await p.ev(`__perfboard.state.traces.map((t) => t.pts.map((q) => q.x + ',' + q.y).join(' ')).join(' | ')`);
    check(g, '飞线端点直接跟到引脚；两端都在同一元件上的线整条平移', pts === '8,4 20,12 | 4,4 4,7 8,7 8,4', pts);
    // 编辑引脚：按编号迁移，删掉的引脚端点不动并提示
    const edit = async (js) => { await p.ev(`document.querySelector('[data-act="edit"]').click()`); await p.ev(js); await p.ev(`document.getElementById('btnCustomCreate').click()`); };
    await p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(30, 20); put('resistor', 3, 3, { 1: 'A', 2: 'B' }); b.addManualTrace('solder', [{ x: 7, y: 3 }, { x: 7, y: 8 }]); b.setSelection({ type: 'component', uid: b.state.components[0].uid }); })()`);
    await edit(`(() => { const e = document.getElementById('cW'); e.value = 8; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const e1 = await p.ev(`__perfboard.state.traces[0].pts.map((q) => q.x + ',' + q.y).join(' ') + ' / ' + __toastLog.at(-1).text`);
    check(g, '改尺寸后端点按引脚编号迁移', /^10,3 .*7,8 \//.test(e1) && /1 条走线已跟到新引脚/.test(e1), e1);
    await edit(`document.querySelector('[data-cell="7,0"]').click()`);
    const e2 = await p.ev(`__perfboard.state.traces[0].pts[0].x + ' ' + __toastLog.at(-1).text`);
    check(g, '删掉引脚：端点留在原处并提示', /^10 /.test(e2) && /引脚已删除，端点留在原处/.test(e2), e2);
    // 跟随产生冲突要说出来
    await p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(30, 20); put('resistor', 3, 3, { 1: 'A', 2: 'B' }); b.addManualTrace('solder', [{ x: 7, y: 3 }, { x: 12, y: 3 }]); b.addManualTrace('solder', [{ x: 0, y: 5 }, { x: 29, y: 5 }]); __toastLog.length = 0; b.setSelection({ type: 'component', uid: b.state.components[0].uid }); })()`);
    for (let i = 0; i < 4; i++) await p.key('ArrowDown', 'ArrowDown', 40);
    check(g, '跟随后新增冲突：错误提示 + 标红', await p.ev(`__toastLog.some((t) => t.error && /新增 \\d+ 处走线冲突/.test(t.text)) && document.querySelectorAll('.conflict-bad').length > 0 && !document.getElementById('statConflict').hidden`), await p.ev(`__toastLog.map((t) => t.text).join('|')`));
    await p.ev(`__perfboard.undo()`);
  }));

  /* ------------------------------ 设计检查补漏 ------------------------------ */
  section('检查', () => withPage(1280, 800, false, async (p) => {
    const g = '检查';
    const run = (js) => p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(30, 20); const pad = (x, y, n) => b.setPadNet(x + ',' + y, n); const S = (...a) => b.addManualTrace('solder', a.map(([x, y]) => ({ x, y }))), J = (...a) => b.addManualTrace('jumper', a.map(([x, y]) => ({ x, y }))); ${js}; b.renderAll(); return b.conflicts.map((c) => c.level + ' ' + c.x + ',' + c.y + ' ' + c.reason).join('|'); })()`);
    const has = async (name, js, want) => { const r = await run(js); check(g, name, want instanceof RegExp ? want.test(r) : r === want, r || '无'); };
    await has('飞线端点压异网络焊盘报错', `pad(3, 3, 'A'); pad(9, 3, 'B'); J([3, 3], [9, 3]).net = 'A'`, /^bad 9,3 飞线端点落在其他网络焊盘（B）$/);
    await has('没设网络的飞线接通两个网络报错', `pad(3, 3, 'A'); pad(9, 3, 'B'); J([3, 3], [9, 3])`, /^bad 9,3 飞线把 A 和 B 接到了一起$/);
    await has('飞线端点碰到异网络焊锡线报错', `pad(3, 3, 'A'); pad(5, 8, 'B'); S([5, 8], [12, 8]); J([3, 3], [9, 8])`, /^bad 9,8 飞线端点碰到其他网络焊锡线（B）$/);
    await has('飞线跨过异网络、端点悬空都不报错', `pad(3, 3, 'A'); pad(6, 3, 'B'); J([3, 3], [9, 3]); J([15, 15], [20, 18])`, '');
    await has('焊锡线压到未命名手动焊盘：黄色提醒', `pad(3, 3, 'A'); pad(6, 3, ''); S([3, 3], [9, 3])`, 'warn 6,3 焊锡线压到未命名焊盘');
    check(g, '只有提醒时状态栏为黄色提醒', await p.ev(`(() => { const e = document.getElementById('statConflict'); return !e.hidden && e.classList.contains('is-warn') && e.textContent === '1 处提醒'; })()`));
    await has('没设网络的焊锡线接通两个网络报错', `pad(3, 3, 'A'); pad(6, 3, 'B'); S([3, 3], [6, 3])`, /^bad 6,3 一条线接通了 A、B$/);
    await has('焊锡线、飞线端点压禁布区报错，引脚落入为提醒', `b.addKeepout(5, 3, 2, 1); S([3, 3], [9, 3]); J([5, 3], [5, 9]); put('resistor', 6, 3)`, /^bad 5,3 焊锡线压到.*\|bad 6,3 焊锡线压到.*\|bad 5,3 飞线端点落在定位孔.*\|warn 6,3 元件引脚落在/);
    await run(`pad(3, 3, 'A'); pad(9, 3, 'B'); pad(6, 6, ''); J([3, 3], [9, 3]); S([4, 6], [8, 6])`);
    await p.click('#btnCheck');
    const items = await p.ev(`[...document.querySelectorAll('button.check-item')].map((e) => e.className + ' ' + e.closest('.prop-section').querySelector('span').textContent)`);
    check(g, '弹窗里短路与提醒分开显示', items.join('|') === 'check-item is-bad 短路 / 冲突|check-item is-warn 提醒', items.join('|'));
    await sleep(250);
    await p.shot('1280-check-levels');
    await p.click('.check-item.is-warn');
    check(g, '点提醒条目也能定位', await p.ev(`!document.getElementById('checkDlg').open && !!document.getElementById('locateMark')`));
  }));

  /* ------------------------------ 多选 / 复制粘贴 ------------------------------ */
  section('多选', () => withPage(1440, 900, false, async (p) => {
    const g = '多选';
    const sel = () => p.ev(`(() => { const s = __perfboard.selection; return !s ? '' : s.type === 'multi' ? s.items.map((i) => i.type[0]).sort().join('') : s.type; })()`);
    const box = async (a, b) => { const q = await p.ev(`__h.hole(${a})`), r = await p.ev(`__h.hole(${b})`); await p.drag(q, r); return r; };
    await p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(30, 20); put('resistor', 3, 3, { 1: 'A', 2: 'B' }); put('resistor', 3, 6, { 1: 'B', 2: 'C' }); put('led', 20, 15); b.addManualTrace('solder', [{ x: 7, y: 3 }, { x: 9, y: 3 }, { x: 9, y: 5 }, { x: 3, y: 5 }, { x: 3, y: 6 }]); b.setSelection(null); document.activeElement.blur(); })()`);
    const end = await box('1,1', '11,8');
    check(g, '拖动中显示框选范围并实时选中', await p.ev(`!!document.getElementById('areaPreview')`) && await sel() === 'cct', await sel());
    await p.shot('1440-marquee');
    await p.drop(end);
    check(g, '框选 2 个元件 + 1 条走线，面板显示数量', await sel() === 'cct' && await p.ev(`document.querySelector('.prop-title strong').textContent === '已选 2 个元件' && ['rotate', 'duplicate', 'delete'].every((a) => document.querySelector('[data-act="' + a + '"]'))`));
    const s0 = await p.ev(`JSON.stringify(__perfboard.state)`);
    await p.drop(await box('4,3', '9,8'));
    const pos = await p.ev(`__perfboard.state.components.map((c) => c.x + ',' + c.y).join(' ') + ' ' + __perfboard.state.traces[0].pts[0].x + ',' + __perfboard.state.traces[0].pts[0].y`);
    check(g, '拖动其中一个，整组连同走线一起移动', pos === '8,8 8,11 20,15 12,8' && !(await p.ev(ATTACHED)).length, pos);
    await p.key('f', 'KeyF', 70);
    check(g, '整组旋转：相对位置正确、走线仍接在引脚上', await p.ev(`__perfboard.state.components.slice(0, 2).every((c) => c.rot === 90) && __perfboard.state.components[2].rot === 0`) && !(await p.ev(ATTACHED)).length, (await p.ev(ATTACHED)).join());
    await p.ev(`__perfboard.undo(); __perfboard.undo()`);
    check(g, '移动、旋转各占一步撤销', await p.ev(`JSON.stringify(__perfboard.state)`) === s0);
    await p.hole(4, 3);
    const shift = async (x, y) => { const q = await p.ev(`__h.hole(${x},${y})`); for (const type of ['mousePressed', 'mouseReleased']) await p.cdp('Input.dispatchMouseEvent', { type, ...q, button: 'left', clickCount: 1, modifiers: 8 }); await sleep(40); };
    await shift(4, 6); await shift(20, 15);
    const a = await sel(); await shift(4, 6); const b = await sel();
    check(g, 'Shift + 点击加选、减选', a === 'ccc' && b === 'cc', `${a} → ${b}`);
    await p.hole(15, 12);
    check(g, '单击空白取消选择', await sel() === '');
    await p.drop(await box('1,1', '11,8'));
    await p.key('Delete', 'Delete', 46);
    check(g, '整组删除，一次撤销还原', await p.ev(`__perfboard.state.components.length + '/' + __perfboard.state.traces.length`) === '1/0');
    await p.ev(`__perfboard.undo()`);
    check(g, '撤销后全部回来', await p.ev(`JSON.stringify(__perfboard.state)`) === s0);

    // 复制粘贴
    const comps = () => p.ev(`__perfboard.state.components.map((c) => c.ref + '@' + c.x + ',' + c.y).join(' ')`);
    const noOverlap = `(() => { const cs = [...document.querySelectorAll('#layerComp .comp-frame')].map((e) => e.getBoundingClientRect()); return cs.every((a, i) => cs.every((b, j) => i === j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)); })()`;
    await p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(30, 20); put('resistor', 3, 3, { 1: 'A', 2: 'B' }); document.activeElement.blur(); })()`);
    await p.key('d', 'KeyD', 68); await p.key('d', 'KeyD', 68);
    check(g, 'D 复制：避开重叠、位号重编、网络保留', await p.ev(noOverlap) && /^R1@\S+ R2@\S+ R3@\S+$/.test(await comps()) && await p.ev(`Object.values(__perfboard.state.pads).filter((q) => q.net === 'A').length`) === 3, await comps());
    const keyClip = async (key, code, vk, cmd) => { await p.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers: 2, commands: [cmd] }); await p.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: 2 }); await sleep(60); };
    await keyClip('c', 'KeyC', 67, 'copy');
    const fire = (fill) => p.ev(`(() => { const d = new DataTransfer(); ${fill}; document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return __perfboard.state.components.length; })()`);
    check(g, 'Ctrl+C 有反馈，画布不变', await p.ev(`/已复制/.test(__toastLog.at(-1).text)`) && (await comps()).split(' ').length === 3);
    const text = `d.setData('text/plain', JSON.stringify({ app: 'perfboard-clip', components: [{ ...__perfboard.state.components[0], nets: { 1: 'A' } }] }))`;
    check(g, '粘贴元件内容 → 新增元件且不重叠', await fire(text) === 4 && await p.ev(noOverlap), await comps());
    check(g, '粘贴无关文本不影响画布', await fire(`d.setData('text/plain', 'hello')`) === 4 && await fire(`d.setData('text/plain', '{"app":"perfboard-clip","components":[{"uid":1}]}')`) === 4);
    await fire(`${text}; const c = document.createElement('canvas'); c.width = c.height = 2; const bin = atob(c.toDataURL('image/png').split(',')[1]); d.items.add(new File([Uint8Array.from(bin, (x) => x.charCodeAt(0))], 'a.png', { type: 'image/png' }))`);
    await sleep(200);
    check(g, '剪贴板有图片时仍走底图', await p.ev(`__perfboard.state.bg.data.startsWith('data:image/') && __perfboard.state.components.length === 4`));
    await p.ev(`(() => { ${PUT} const b = __perfboard; b.testReset(8, 4); put('dip8', 0, 0); __toastLog.length = 0; b.duplicateSelection(); b.duplicateSelection(); })()`);
    check(g, '没有空位时提示，不硬塞', await p.ev(`__perfboard.state.components.length === 2 && __toastLog.some((t) => t.error && /没有足够的空位/.test(t.text))`));
  }));

  /* ------------------------------ 触屏手势 ------------------------------ */
  for (const [w, h, name] of [[390, 844, '竖屏'], [844, 390, '横屏']]) {
    section(`触屏 ${name}`, () => withPage(w, h, true, async (p) => {
      const g = `触屏 ${name}`;
      const touch = (type, pts) => p.cdp('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
      const at = async (x, y) => { const q = await p.ev(`__h.hole(${x},${y})`); return [q.x, q.y]; };
      const zoom = () => p.ev(`__perfboard.zoom`);
      const pinch = async (c, d0, d1) => { await touch('touchStart', [[c[0] - d0, c[1]]]); await touch('touchStart', [[c[0] - d0, c[1]], [c[0] + d0, c[1]]]); for (let i = 1; i <= 5; i++) { const d = d0 + (d1 - d0) * i / 5; await touch('touchMove', [[c[0] - d, c[1]], [c[0] + d, c[1]]]); } await touch('touchEnd', []); await sleep(80); };
      check(g, '画布可视高度够用', await p.ev(`document.getElementById('canvasScroll').clientHeight`) >= 180, await p.ev(`document.getElementById('canvasScroll').clientHeight`));
      await p.ev(`(() => { ${PUT} __perfboard.testReset(30, 20); put('dip8', 12, 8); __perfboard.setSelection(null); })()`);
      const c = await at(14, 10), z0 = await zoom(), s0 = await p.ev(`JSON.stringify(__perfboard.state)`);
      await pinch(c, 30, 150);
      const z1 = await zoom(), c1 = await at(14, 10);
      check(g, '双指放大画布，两指中心不动', Math.abs(z1 / z0 - 5) < 0.2 && Math.hypot(c1[0] - c[0], c1[1] - c[1]) < 4, `${z0.toFixed(2)} → ${z1.toFixed(2)}，偏移 ${Math.hypot(c1[0] - c[0], c1[1] - c[1]).toFixed(1)} px`);
      check(g, '网页本身没有被缩放', await p.ev(`visualViewport.scale`) === 1);
      check(g, '捏合不误改布局', await p.ev(`JSON.stringify(__perfboard.state)`) === s0);
      await pinch(c, 150, 20); await pinch(c, 150, 20); await pinch(c, 150, 20);
      check(g, '缩小到 5% 为止', await zoom() === 0.05, await zoom());
      await p.ev(`__perfboard.setZoom(1.6)`);
      const scroll = () => p.ev(`(() => { const e = document.getElementById('canvasScroll'); return [e.scrollLeft, e.scrollTop]; })()`);
      const v = await p.ev(`(() => { const r = document.getElementById('canvasScroll').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
      await p.ev(`__perfboard.clearBoard()`);
      const m = [v[0] + v[2] * 0.6, v[1] + v[3] * 0.6], b0 = await scroll();
      await touch('touchStart', [m]); for (let i = 1; i <= 5; i++) await touch('touchMove', [[m[0] - i * 12, m[1] - i * 8]]);
      const b1 = await scroll(); await sleep(120); await touch('touchEnd', []); // 停住再抬手，不触发惯性
      check(g, '单指拖空白平移画布', Math.abs(b1[0] - b0[0] - 60) < 2 && Math.abs(b1[1] - b0[1] - 40) < 2, `${b1[0] - b0[0]}, ${b1[1] - b0[1]}`);
      // 触屏放置、画线、拖元件、拖折点
      await p.ev(`__perfboard.testReset(30, 20); __perfboard.setZoom(1); document.getElementById('btnCoachClose').click()`);
      const tapAt = async (x, y) => { const q = await at(x, y); await touch('touchStart', [q]); await touch('touchEnd', []); await sleep(60); };
      const slide = async (a, b) => { const q = await at(...a), r = await at(...b); await touch('touchStart', [q]); for (const k of [0.4, 0.8, 1]) await touch('touchMove', [[q[0] + (r[0] - q[0]) * k, q[1] + (r[1] - q[1]) * k]]); await touch('touchEnd', []); await sleep(60); };
      const near = await p.ev(`(() => { const r = document.getElementById('canvasScroll').getBoundingClientRect(); for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) { const h = __h.hole(x, y); if (h.x > r.left + 20 && h.y > r.top + 20) return [x, y]; } })()`);
      const [X, Y] = near;
      await p.ev(`document.querySelector('[data-lib="resistor"]').click()`);
      await tapAt(X, Y + 1);
      await p.ev(`document.querySelector('[data-ctx="cancel"]').click()`);
      check(g, '点一下放置元件', await p.ev(`__perfboard.state.components.map((c) => c.x + ',' + c.y).join()`) === `${X},${Y + 1}`);
      await slide([X + 2, Y + 1], [X + 4, Y + 3]);
      check(g, '拖动元件', await p.ev(`__perfboard.state.components.map((c) => c.x + ',' + c.y).join()`) === `${X + 2},${Y + 3}`);
      await p.ev(`__perfboard.setTool('jumper')`);
      await tapAt(X, Y); await tapAt(X + 6, Y);
      await p.ev(`document.querySelector('[data-ctx="done"]').click(); __perfboard.setTool('select'); __perfboard.setSelection({ type: 'trace', uid: __perfboard.state.traces[0].uid })`);
      await slide([X + 6, Y], [X + 6, Y + 1]);
      check(g, '点选画线、拖动折点', await p.ev(`__perfboard.state.traces[0].pts.map((q) => q.x + ',' + q.y).join(' ')`) === `${X},${Y} ${X + 6},${Y + 1}`, await p.ev(`JSON.stringify(__perfboard.state.traces[0].pts)`));
      // 第一根手指已经拖动了元件，第二根落下要还原
      const s1 = await p.ev(`JSON.stringify(__perfboard.state)`), q = await at(X + 4, Y + 3);
      await touch('touchStart', [q]); await touch('touchMove', [[q[0] + 60, q[1]]]); await touch('touchStart', [[q[0] + 60, q[1]], [q[0] + 120, q[1]]]); await touch('touchMove', [[q[0] + 50, q[1]], [q[0] + 140, q[1]]]); await touch('touchEnd', []);
      check(g, '拖动中改成捏合：元件回到原位', await p.ev(`JSON.stringify(__perfboard.state)`) === s1);
      await p.ev(`__perfboard.setZoom(0.6); __perfboard.setSelection(null)`);
      const e0 = await at(X, Y + 6), e1 = await at(X + 12, Y - 0.4);
      await touch('touchStart', [e0]); await sleep(560); await touch('touchMove', [[(e0[0] + e1[0]) / 2, (e0[1] + e1[1]) / 2]]); await touch('touchMove', [e1]); await touch('touchEnd', []);
      check(g, '长按空白再拖动为框选', await p.ev(`(__perfboard.selection || {}).type`) === 'multi', await p.ev(`JSON.stringify(__perfboard.selection)`));
      await p.shot(`touch-${name}`);
    }));
  }

  /* ------------------------------ 弱缩放标注 ------------------------------ */
  section('标注', () => withPage(1440, 900, false, async (p) => {
    const g = '标注';
    const info = () => p.ev(`(() => { const box = (e) => { const r = e.getBoundingClientRect(); return { t: e.textContent, l: r.left, r: r.right, y: r.top + r.height * 0.22, b: r.bottom - r.height * 0.22, px: parseFloat(e.getAttribute('font-size')) * __perfboard.zoom }; }; const refs = [...document.querySelectorAll('#layerRef text')].map(box), pins = [...document.querySelectorAll('#layerPinNum text')].map(box), all = [...refs, ...pins]; const hit = []; all.forEach((a, i) => all.forEach((b, j) => { if (j > i && a.l < b.r - 1 && b.l < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1) hit.push(a.t + '×' + b.t); })); return { refs: refs.length, pins: pins.length, minRef: Math.min(...refs.map((r) => r.px)), minPin: Math.min(...pins.map((r) => r.px), 99), hit }; })()`);
    await p.ev(`__h.demo()`);
    for (const view of ['front', 'back']) {
      await p.ev(`__perfboard.setViewMode('${view}')`);
      for (const z of [1, 0.5, 0.4, 0.3]) {
        await p.ev(`__perfboard.setZoom(${z})`);
        const r = await info();
        check(g, `${view} ${z * 100}%：位号全在、够大、互不重叠`, r.refs === 7 && r.minRef >= 7.4 && r.minPin >= 6.9 && !r.hit.length, `位号 ${r.refs} 个 ≥ ${r.minRef.toFixed(1)} px，编号 ${r.pins} 个；重叠 ${r.hit.join('、') || '无'}`);
        if (z === 0.4) await p.shot(`1440-label-40-${view}`);
      }
    }
    await p.ev(`(() => { const b = __perfboard; b.testReset(60, 40); for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) b.placeComponent(b.makeLib(['dip8', 'resistor', 'led', 'dip16'][(x + y) % 4]), x * 6 + 1, y * 5 + 1 > 36 ? 35 : y * 5 + 1, 0); b.setZoom(0.3); })()`);
    const dense = await info();
    check(g, '密集板 30%：不重叠成一团', !dense.hit.length, `位号 ${dense.refs}，编号 ${dense.pins}；重叠 ${dense.hit.slice(0, 5).join('、') || '无'}`);
    await p.ev(`__h.demo()`);
    await p.click('[data-label="showRefs"]'); await p.click('[data-label="showPins"]');
    const off = await info();
    await sleep(400); await p.load();
    const again = await info();
    check(g, '开关隐藏标注，刷新后保留', off.refs + off.pins === 0 && again.refs + again.pins === 0 && await p.ev(`document.querySelector('[data-label="showRefs"]').getAttribute('aria-pressed')`) === 'false');
    await p.click('[data-label="showRefs"]');
    check(g, '再点一次恢复', (await info()).refs === 7);
  }));

  /* ------------------------------ 缩略图导航 ------------------------------ */
  section('缩略图', () => withPage(1440, 900, false, async (p) => {
    const g = '缩略图';
    await p.ev(`__h.demo()`);
    const fill = await p.ev(`(() => { const r = __h.rect('#railView'), b = __h.rect('#miniRoot rect'); return Math.min(b.w / r.w, b.h / r.h); })()`);
    check(g, '缩略图填满预览区', fill > 0.9, (fill * 100).toFixed(0) + '%');
    // 视口框对应的板坐标 vs 主画布真实可视范围
    const drift = () => p.ev(`(() => { const s = document.getElementById('boardSvg').getBoundingClientRect(), c = document.getElementById('canvasScroll'), r = c.getBoundingClientRect(), W = 68 + __perfboard.state.cols * 26, H = 60 + __perfboard.state.rows * 26, v = document.getElementById('miniViewport'); const n = (k) => +v.getAttribute(k); const x0 = Math.max(26, (r.left - s.left) / s.width * W), x1 = Math.min(W - 26, (r.left + c.clientWidth - s.left) / s.width * W), y0 = Math.max(22, (r.top - s.top) / s.height * H), y1 = Math.min(H - 22, (r.top + c.clientHeight - s.top) / s.height * H); return Math.max(Math.abs(n('x') - x0), Math.abs(n('y') - y0), Math.abs(n('x') + n('width') - x1), Math.abs(n('y') + n('height') - y1)); })()`);
    for (const view of ['front', 'back']) {
      await p.ev(`__perfboard.setViewMode('${view}'); __perfboard.setZoom(2.2); (() => { const s = document.getElementById('canvasScroll'); s.scrollLeft = 120; s.scrollTop = 80; })()`);
      await sleep(80);
      check(g, `${view}：滚动、缩放后视口框准确`, await drift() < 3, (await drift()).toFixed(1));
      // 点缩略图上 24 列 13 行附近：按屏幕位置取点
      const [cx, cy] = view === 'front' ? [24, 12] : [5, 12];
      const pt = await p.ev(`(() => { const b = __h.rect('#miniRoot rect'), s = __perfboard.state; let x = (${cx} + 0.5) / s.cols; if (s.viewMode === 'back') x = 1 - x; return { x: b.l + b.w * x, y: b.t + b.h * (${cy} + 0.5) / s.rows }; })()`);
      const v0 = await p.ev(`__h.inView(__h.hole(${cx}, ${cy}), 10)`);
      await p.clickAt(pt.x, pt.y);
      check(g, `${view}：点哪里滚到哪里`, !v0 && await p.ev(`__h.inView(__h.hole(${cx}, ${cy}), 10)`));
      if (view === 'back') await p.shot('1440-mini-back');
      const v = await p.ev(`__h.rect('#miniViewport')`), from = { x: (v.l + v.r) / 2, y: (v.t + v.b) / 2 }, sx = await p.ev(`document.getElementById('canvasScroll').scrollLeft`);
      const dir = -30, to = { x: from.x + dir, y: from.y };
      await p.drag(from, to); await p.drop(to);
      const v2 = await p.ev(`__h.rect('#miniViewport')`);
      check(g, `${view}：拖动视口框平移主画布`, Math.abs(v2.l - v.l - dir) < 3 && await p.ev(`document.getElementById('canvasScroll').scrollLeft`) !== sx, `${(v2.l - v.l).toFixed(1)} px`);
    }
  }));

  /* ------------------------------ 导出 ------------------------------ */
  section('导出', () => withPage(1440, 900, false, async (p) => {
    const g = '导出';
    await p.ev(`__h.demo()`);
    await p.ev(`__perfboard.addKeepout(0, 0, 2, 2); __perfboard.setPadNet('28,14', '=1+1'); __perfboard.setViewMode('front')`);
    const saved = async (btn, ext) => { const had = new Set(fs.readdirSync(downloads)); await p.ev(`document.getElementById('${btn}').click()`); for (let i = 0; i < 40; i++) { await sleep(100); const n = fs.readdirSync(downloads).find((x) => x.endsWith(ext) && !had.has(x)); if (n) return fs.readFileSync(path.join(downloads, n), 'utf8'); } return ''; };
    const s = await saved('btnExportSvg', '.svg');
    check(g, 'SVG：实际尺寸、无外链、无脚本', /width="82\.843mm"/.test(s) && !/href="https?:|<script/.test(s), (s.match(/width="[^"]+mm" height="[^"]+"/) || [''])[0]);
    const ok = await p.ev(`(async () => { const d = new DOMParser().parseFromString(${JSON.stringify(s)}, 'image/svg+xml'); if (d.querySelector('parsererror')) return 'XML 错误'; const ids = ['layerComp', 'layerSolder', 'layerPad', 'layerRef', 'layerKeepout'].filter((i) => !d.getElementById(i).childElementCount); return ids.join() + (d.getElementById('layerOverlay') ? ' 含界面标记' : ''); })()`);
    check(g, 'SVG：合法 XML，图层齐全，不含选中标记', ok === '', ok);
    const back = await p.ev(`(async () => { const b = __perfboard, svg = b.boardDocSVG({ view: 'back' }); const d = new DOMParser().parseFromString(svg, 'image/svg+xml'); const ts = [...d.querySelectorAll('#layerRef text')]; return ts.length === 7 && ts.every((t) => /^matrix\\(-1 0 0 1/.test(t.getAttribute('transform'))) && b.state.viewMode === 'front'; })()`);
    check(g, '背面导出：文字用属性翻正，其他软件打开也正读；不影响当前视图', back);
    const csv = await saved('btnExportParts', '.csv');
    const need = ['洞洞板焊接清单', '板子规格', '元件表', 'U1,DIP-8 芯片,4×4', '走线统计', '焊锡线,11,114,289.6', '飞线,3,30,76.2', '检查摘要', '短路 / 冲突,0', '未连通网络,0', '定位孔 / 禁布区', '1,1,2×2'];
    check(g, '焊接清单内容完整', need.every((k) => csv.includes(k)) && csv.charCodeAt(0) === 0xfeff, need.filter((k) => !csv.includes(k)).join('、') + (csv.match(/短路 \/ 冲突[\s\S]{0,120}/) || [''])[0].replace(/\s+/g, ' ') || csv.split('\n').length + ' 行');
    check(g, '清单里没有公式注入', !/(^|,)=1\+1/m.test(csv));
    // 打印：两页、1:1
    const pv = await p.ev(`(async () => { const r = __perfboard.buildPrintView(); await Promise.all([...r.querySelectorAll('img')].map((i) => i.decode())); return { n: r.querySelectorAll('.print-page').length, t: [...r.querySelectorAll('h1')].map((e) => e.textContent).join('|'), txt: r.querySelector('header').textContent }; })()`);
    check(g, '打印视图：正面 + 背面两页，带日期与统计', pv.n === 2 && pv.t === '洞洞板 · 正面接线图|洞洞板 · 背面走线图' && /30 列 × 16 行.*76\.2 × 40\.6 mm.*7 个元件/s.test(pv.txt), pv.txt.replace(/\s+/g, ' '));
    await p.setScheme('light', 'print');
    const mm = await p.ev(`(() => { const i = __h.rect('.print-page img'), f = __h.rect('.print-page footer i'); return [i.w / 96 * 25.4, f.w / 96 * 25.4, getComputedStyle(document.querySelector('.appbar')).display]; })()`);
    check(g, '打印 1:1：1 格 = 2.54 mm，标尺 50 mm，界面不打印', Math.abs(mm[0] - (68 + 780) / 26 * 2.54) < 0.1 && Math.abs(mm[1] - 50) < 0.1 && mm[2] === 'none', mm.join(' / '));
    const pdf = Buffer.from((await p.cdp('Page.printToPDF', { preferCSSPageSize: true, printBackground: true })).data, 'base64');
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
    if (shotDir) fs.writeFileSync(path.join(shotDir, 'print.pdf'), pdf);
    check(g, '实际打印正好 2 页', pages === 2, pages);
    await p.setScheme('light');
    const colors = await p.ev(`(() => { const b = __perfboard, f = (o) => b.boardDocSVG(o).match(/id="pcbBoardGrad"[^>]*><stop offset="0" stop-color="([^"]+)/)[1]; const out = [f()]; b.setBoardTheme('classic'); out.push(f()); b.setExportTheme('dark'); out.push(f()); b.setExportTheme('light'); out.push(f()); b.setExportTheme('current'); b.setBoardTheme('auto'); return out.join(); })()`);
    check(g, '导出配色：默认跟当前板面，可指定浅色 / 深色', colors === '#f5f7f4,#f9f2e0,#2e363e,#f5f7f4', colors);
    check(g, '文件区按钮不超过两行', await p.ev(`new Set([...document.querySelectorAll('.file-grid button')].map((e) => Math.round(e.getBoundingClientRect().top))).size`) === 2);
  }));

  /* ------------------------------ 定位孔 / 禁布区、单网重布 ------------------------------ */
  section('禁布区', () => withPage(1440, 900, false, async (p) => {
    const g = '禁布区';
    await p.ev(`__perfboard.testReset(30, 20); document.activeElement.blur(); __perfboard.setPadNet('5,10', 'A'); __perfboard.setPadNet('20,10', 'A')`);
    await p.key('y', 'KeyY', 89);
    await p.hole(2, 2);
    const a = await p.ev(`__h.hole(12, 8)`), b = await p.ev(`__h.hole(14, 12)`);
    await p.drag(a, b); await p.drop(b);
    const ks = await p.ev(`__perfboard.state.keepouts.map((k) => [k.x, k.y, k.w, k.h].join()).join(' ')`);
    check(g, '点一下标定位孔、拖动框禁布区', ks === '2,2,1,1 12,8,3,5', ks);
    await p.hole(2, 2);
    check(g, '同一位置不重复叠加', await p.ev(`__perfboard.state.keepouts.length`) === 2);
    await p.ev(`__perfboard.autoRoute()`);
    const path1 = await p.ev(`(() => { const s = __perfboard.state, t = s.traces[0]; return s.traces.length === 1 && t.kind === 'solder' && !__perfboard.conflicts.length && t.pts.length > 2; })()`);
    check(g, '自动布线绕开禁布区', path1);
    await p.shot('1440-keepout');
    await p.key('q', 'KeyQ', 81);
    await p.hole(13, 9);
    check(g, '可选中', await p.ev(`(__perfboard.selection || {}).type === 'keepout' && document.querySelector('.prop-title strong').textContent === '禁布区 3 × 5'`));
    await p.drop(await (async () => { const f = await p.ev(`__h.hole(13, 9)`), t = await p.ev(`__h.hole(23, 5)`); await p.drag(f, t); return t; })());
    check(g, '可拖动', await p.ev(`__perfboard.state.keepouts[1].x + ',' + __perfboard.state.keepouts[1].y`) === '22,4');
    await sleep(400); await p.load();
    check(g, '刷新后保留', await p.ev(`__perfboard.state.keepouts.length`) === 2);
    check(g, '工程文件往返一致', await p.ev(`(async () => { const j = JSON.stringify(__perfboard.state); __perfboard.testReset(30, 20); await __perfboard.importJSONFile(new File([j], 'a.json')); return JSON.stringify(__perfboard.state) === j; })()`));
    await p.hole(23, 5); await p.key('Delete', 'Delete', 46);
    check(g, '可删除', await p.ev(`__perfboard.state.keepouts.length`) === 1);
    check(g, '旧存档没有新字段也能打开', await p.ev(`(async () => { await __h.demo(); const s = __perfboard.state; return s.keepouts.length === 0 && s.boardTheme === 'auto' && s.showRefs && s.showPins; })()`));
    check(g, '坏数据被过滤', await p.ev(`(async () => { __perfboard.testReset(30, 20); await __perfboard.importJSONFile(new File([JSON.stringify({ cols: 30, rows: 20, libOverrides: {}, boardTheme: 'x', keepouts: [null, 3, { x: 1, y: 1, w: 99, h: 1 }, { x: 'a', y: 1, w: 1, h: 1 }, { x: 1, y: 1, w: 1, h: 1 }] })], 'a.json')); return __perfboard.state.keepouts.length === 1 && __perfboard.state.boardTheme === 'auto'; })()`));
    // 单网重布
    await p.ev(`__h.demo()`);
    await p.ev(`__perfboard.autoRoute(); __toastLog.length = 0`);
    const others = `JSON.stringify(__perfboard.state.traces.filter((t) => t.net !== 'GND').map(({ uid, pts }) => [uid, pts]).sort())`;
    const o0 = await p.ev(others), g0 = await p.ev(`__perfboard.state.traces.filter((t) => t.net === 'GND').map((t) => t.uid).join()`);
    await p.click('[data-net-route="GND"]');
    const g1 = await p.ev(`__perfboard.state.traces.filter((t) => t.net === 'GND').map((t) => t.uid).join()`);
    check(g, '只重布一个网络，其他网络原样保留', await p.ev(others) === o0 && g1 && g1 !== g0 && !(await p.ev(`__perfboard.conflicts.length`)));
    check(g, '重布后提示条数与总长', await p.ev(`/^GND 已重布：\\d+ 条焊锡线.*总长 ≈ [\\d.]+ mm/.test(__toastLog.at(-1).text)`), await p.ev(`__toastLog.at(-1).text`));
  }));

  /* ------------------------------ 板面主题与走线对比度 ------------------------------ */
  section('板面', () => withPage(1440, 900, false, async (p) => {
    const g = '板面';
    await p.ev(`(() => { const b = __perfboard; b.testReset(30, 20); 'GND,OUT,LED_A,VCC,SCL,SDA,TX,RX,BST,IN,SW,EN,FB,3V3,X1,X2'.split(',').forEach((n, i) => { b.setPadNet('3,' + (i + 2), n); b.setPadNet('12,' + (i + 2), n); b.addManualTrace('solder', [{ x: 3, y: i + 2 }, { x: 12, y: i + 2 }]); }); b.addManualTrace('jumper', [{ x: 20, y: 3 }, { x: 26, y: 9 }]); b.setSelection(null); })()`);
    const seen = new Set();
    for (const t of ['light', 'classic', 'dark']) {
      await p.click(`[data-board-theme="${t}"]`);
      for (const view of ['front', 'back']) {
        const r = await p.ev(`(() => { const b = __perfboard; b.setViewMode('${view}'); const faces = [...document.querySelectorAll('#${view === 'front' ? 'pcbBoardGrad' : 'pcbBoardBack'} stop')].map((e) => __h.rgb(e.getAttribute('stop-color'))); const min = (c) => Math.min(...faces.map((x) => __h.ratio(__h.rgb(c), x))); const lines = [...document.querySelectorAll('.trace-solder')].map((e) => [min(e.querySelectorAll('path')[1].getAttribute('stroke')), e.querySelector('title').textContent]); const low = lines.filter((x) => x[0] < 3); const fly = min(document.querySelectorAll('.trace-jumper path')[1].getAttribute('stroke')); const hole = min(document.querySelector('#pcbHoles circle').getAttribute('fill')); b.setSolderColor('copper'); const cu = min(document.querySelector('.trace-solder').querySelectorAll('path')[1].getAttribute('stroke')); b.setSolderColor('multi'); return { n: lines.length, min: Math.min(...lines.map((x) => x[0])), low: low.map((x) => x[1]), fly, cu, hole, face: document.querySelector('#pcbBoardGrad stop').getAttribute('stop-color'), mini: document.querySelector('#miniRoot rect').getAttribute('fill') }; })()`);
        seen.add(r.face + r.mini);
        check(g, `${t} ${view}：16 色焊锡线、铜色、飞线对板面 ≥ 3:1`, r.n === 16 && !r.low.length && r.cu >= 3 && r.fly >= 3, `焊锡 ${r.min.toFixed(2)} / 铜 ${r.cu.toFixed(2)} / 飞线 ${r.fly.toFixed(2)}`);
        if (view === 'front') check(g, `${t}：孔位不抢眼（对板面 < 2）`, r.hole < 2, r.hole.toFixed(2));
      }
      await p.shot(`1440-board-${t}`);
    }
    check(g, '三套板面主画布与缩略图同步切换', seen.size === 3);
    await sleep(400); await p.load();
    check(g, '选择随布局保存', await p.ev(`__perfboard.state.boardTheme`) === 'dark');
  }));

  /* ------------------------------ 深色界面 ------------------------------ */
  // 深色下仍然大面积发亮的元素：背景合成后亮度偏高、面积大于 1500 px²
  const LEAKS = `(() => { const out = []; document.querySelectorAll('body *').forEach((e) => { if (e.closest('svg') && e.tagName !== 'svg') return; const r = e.getBoundingClientRect(); if (r.width * r.height < 1500 || getComputedStyle(e).visibility === 'hidden') return; const v = getComputedStyle(e).backgroundColor.match(/[\\d.]+/g).map(Number); if ((v[3] ?? 1) < 0.5) return; if (__h.lum(v) > 0.22) out.push((e.id || e.className || e.tagName) + ' ' + v.join()); }); return [...new Set(out)]; })()`;
  section('深色', () => withPage(1440, 900, false, async (p) => {
    const g = '深色';
    const theme = () => p.ev(`document.documentElement.dataset.theme`);
    check(g, '默认跟随系统（系统为深色）', await theme() === 'dark' && await p.ev(`document.querySelector('[data-ui-theme="system"]').getAttribute('aria-pressed')`) === 'true');
    await p.setScheme('light'); await sleep(80); const l = await theme(); await p.setScheme('dark'); await sleep(80);
    check(g, '系统切换时实时跟随', l === 'light' && await theme() === 'dark');
    check(g, '自动板面在深色界面下为深色', await p.ev(`document.querySelector('#pcbBoardGrad stop').getAttribute('stop-color')`) === '#2e363e');
    const scan = async (name) => { await sleep(260); const r = await p.ev(`__h.contrast()`), k = await p.ev(LEAKS); check(g, `对比度 AA：${name}（${r.n} 处）`, !r.bad.length, r.bad.slice(0, 8).join('；')); check(g, `没有漏白：${name}`, !k.length, k.slice(0, 6).join('；')); };
    await scan('空板');
    await p.shot('dark-empty');
    await p.click('[data-tool="pad"]'); await scan('焊盘工具');
    await p.ev(`__perfboard.setTool('select'); __h.demo()`); await sleep(350); await scan('元件属性');
    await p.shot('dark-demo-back');
    await p.ev(`__perfboard.setViewMode('front'); document.querySelector('[data-net-row="GND"]').click()`); await scan('正面 + 网络高亮');
    await p.shot('dark-demo-front');
    await p.ev(`__perfboard.setSelection({ type: 'trace', uid: __perfboard.state.traces[0].uid })`); await scan('选中走线');
    await p.ev(`__perfboard.selectAll()`); await scan('多选');
    await p.ev(`(() => { const b = __perfboard; b.addKeepout(27, 1, 2, 2); b.setPadNet('1,1', ''); b.addManualTrace('solder', [{ x: 0, y: 1 }, { x: 4, y: 1 }]); b.addManualTrace('solder', [{ x: 28, y: 0 }, { x: 28, y: 4 }]); })()`);
    await scan('禁布区选中 + 状态栏冲突');
    await p.click('#btnCheck'); await scan('设计检查弹窗'); await p.shot('dark-check');
    await p.ev(`document.getElementById('checkDlg').close(); document.getElementById('btnCustom').click()`); await scan('元件编辑弹窗');
    await p.ev(`document.getElementById('btnCustomCancel').click(); document.querySelector('[data-net-edit="THR"]').click(); document.getElementById('netNewName').value = 'OUT'; document.getElementById('btnNetSave').click()`); await scan('网络合并弹窗');
    await p.ev(`document.getElementById('netDlg').close(); document.getElementById('btnReset').click()`); await scan('确认弹窗');
    await p.ev(`document.getElementById('btnConfirmNo').click()`);
    const marks = await p.ev(`(() => { const face = __h.rgb('#2e363e'), c = (s, a) => __h.ratio(__h.rgb(document.querySelector(s).getAttribute(a)), face); return { ref: c('#layerRef text', 'fill'), ruler: __h.ratio(__h.rgb(document.querySelector('#layerRuler text').getAttribute('fill')), __h.rgb(getComputedStyle(document.querySelector('.stage')).backgroundColor)), bad: c('.conflict-bad circle', 'stroke'), warn: c('.conflict-warn circle', 'stroke') }; })()`);
    check(g, '画布标注在深色板面上清楚：位号、标尺 ≥ 4.5，冲突圈 ≥ 3', marks.ref >= 4.5 && marks.ruler >= 4.5 && marks.bad >= 3 && marks.warn >= 3, Object.entries(marks).map(([k, v]) => k + ' ' + v.toFixed(1)).join(' / '));
    await p.click('[data-ui-theme="light"]');
    check(g, '手动选浅色，板面与缩略图同步', await theme() === 'light' && await p.ev(`document.querySelector('#pcbBoardGrad stop').getAttribute('stop-color') === '#f5f7f4' && document.querySelector('#miniRoot rect').getAttribute('fill') === '#e9ede8'`));
    await p.load();
    check(g, '刷新后保留选择', await theme() === 'light');
    await p.click('[data-ui-theme="dark"]'); await p.setScheme('light'); await p.load();
    check(g, '手动选深色，系统为浅色时仍是深色', await theme() === 'dark');
  }, 'dark'));
  section('深色 手机', () => withPage(390, 844, true, async (p) => {
    const g = '深色 手机';
    await p.ev(`__h.demo()`);
    const scan = async (name) => { await sleep(400); const r = await p.ev(`__h.contrast()`), k = await p.ev(LEAKS); check(g, `${name}：对比度达标、没有漏白（${r.n} 处）`, !r.bad.length && !k.length, [...r.bad, ...k].slice(0, 8).join('；')); };
    await scan('主界面');
    await p.shot('dark-390');
    await p.click('#btnOpenInspector'); await scan('属性抽屉');
    await p.click('.drawer-nav button:nth-child(4)'); await sleep(200); await p.shot('dark-390-file');
    await p.ev(`document.getElementById('scrim').click()`); await sleep(300);
    await p.click('#btnOpenLib'); await scan('元件库抽屉');
    await p.shot('dark-390-lib');
    await p.ev(`document.getElementById('scrim').click()`); await sleep(300);
    await p.ev(`document.getElementById('btnSideRail').click()`); await scan('侧板');
    await p.shot('dark-390-rail');
    await p.ev(`document.getElementById('btnRailClose').click()`);
    const seq = [];
    for (let i = 0; i < 3; i++) { await p.click('[data-ui-theme][aria-pressed="true"]'); seq.push(await p.ev(`document.documentElement.dataset.theme`)); }
    check(g, '手机上点一下依次切换三档', seq.join() === 'light,dark,dark', seq.join());
  }, 'dark'));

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
