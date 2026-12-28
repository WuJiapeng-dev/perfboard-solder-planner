import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 产物里不带整行注释和 CSS 缩进，源码以 src/ 为准
const dropComments = (s) => s.replace(/\r\n/g, '\n').replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*\n/gm, '').replace(/^[ \t]*\/\/.*\n/gm, '').replace(/\n{2,}/g, '\n');

const template = read('src/template.html').replace(/\r\n/g, '\n');
const css = dropComments(read('src/styles.css')).replace(/^[ \t]+/gm, '');
const jsFiles = ['00-core.js', '05-theme.js', '10-render.js', '20-actions.js', '25-edit.js', '27-export.js', '30-ui.js', '40-init.js'];

let js = jsFiles.map((f) => `/* ---------- ${f} ---------- */\n${dropComments(read('src/' + f))}`).join('\n');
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
