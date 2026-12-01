import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const template = read('src/template.html');
const css = read('src/styles.css');
const jsFiles = ['00-core.js', '10-render.js', '20-actions.js', '30-ui.js', '40-init.js'];

let js = jsFiles.map((f) => `/* ---------- ${f} ---------- */\n${read('src/' + f)}`).join('\n\n');
js = `(function () {\n'use strict';\n\n${js}\n\n})();\n`;
js = js.replace(/<\/script/gi, '<\\/script');

const tmp = path.join(root, '.build-check.js');
fs.writeFileSync(tmp, js, 'utf8');
try {
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
} finally {
  fs.rmSync(tmp, { force: true });
}

let html = template.replace('/*__STYLES__*/', () => css);
html = html.replace('/*__SCRIPT__*/', () => js);

if (/\b(src|href)=["']https?:/i.test(html)) {
  console.warn('警告：产物中出现了外部 http(s) 资源引用');
}

fs.writeFileSync(path.join(root, 'index.html'), html, 'utf8');
const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`built index.html · ${kb} KB · ${js.split('\n').length} lines JS`);
