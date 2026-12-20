'use strict';

/**
 * 终端输出工具：给控制台加一层统一的排版与配色。
 * 只在 TTY 下上色，重定向到文件 / pm2 日志时自动退化为纯文本。
 */

const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (open) => (s) => (useColor ? `\x1b[${open}m${s}\x1b[0m` : String(s));

const C = {
  bold: wrap('1'),
  dim: wrap('2'),
  gray: wrap('90'),
  red: wrap('31'),
  green: wrap('32'),
  yellow: wrap('33'),
  blue: wrap('34'),
  magenta: wrap('35'),
  cyan: wrap('36'),
  white: wrap('97')
};

/** 去掉 ANSI 后再算显示宽度，中文按 2 列计 */
function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, '');
}

function width(s) {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const cp = ch.codePointAt(0);
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0x303e) ||
      (cp >= 0x3041 && cp <= 0x33ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xa000 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f5ff) ||
      (cp >= 0x1f900 && cp <= 0x1f9ff);
    w += wide ? 2 : 1;
  }
  return w;
}

function padRight(s, len) {
  const diff = len - width(s);
  return diff > 0 ? s + ' '.repeat(diff) : s;
}

function padLeft(s, len) {
  const diff = len - width(s);
  return diff > 0 ? ' '.repeat(diff) + s : s;
}

function truncate(s, len) {
  s = String(s);
  if (width(s) <= len) return s;
  let out = '';
  for (const ch of s) {
    if (width(out + ch) > len - 1) break;
    out += ch;
  }
  return out + '…';
}

function timeStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

/* ------------------------------------------------------------ 基础输出 */

function raw(line = '') {
  process.stdout.write(line + '\n');
}

function info(msg) {
  raw(`  ${C.cyan('[信息]')} ${msg}`);
}

function ok(msg) {
  raw(`  ${C.green('[完成]')} ${msg}`);
}

function warn(msg) {
  raw(`  ${C.yellow('[注意]')} ${msg}`);
}

function fail(msg, detail) {
  raw(`  ${C.red('[错误]')} ${msg}`);
  if (detail) raw(`    ${C.dim(detail)}`);
}

/* ------------------------------------------------------------ 启动横幅 */

function banner({ title, tagline, version }) {
  const right = `v${version}`;
  const inner = Math.max(52, width(title) + width(right) + 6, width(tagline) + 2);
  const gap = ' '.repeat(Math.max(1, inner - width(title) - width(right)));
  const top = '  ' + C.gray('╭' + '─'.repeat(inner + 2) + '╮');
  const bot = '  ' + C.gray('╰' + '─'.repeat(inner + 2) + '╯');
  raw('');
  raw(top);
  raw('  ' + C.gray('│') + ' ' + C.bold(title) + gap + C.gray(right) + ' ' + C.gray('│'));
  raw('  ' + C.gray('│') + ' ' + C.dim(padRight(tagline, inner)) + ' ' + C.gray('│'));
  raw(bot);
  raw('');
}

/** 键值对齐的一组信息行（值列和备注列都对齐） */
function fields(rows) {
  const kw = rows.reduce((m, r) => Math.max(m, width(r[0])), 0);
  const vw = rows.reduce((m, r) => (r[2] ? Math.max(m, width(r[1])) : m), 0);
  for (const [k, v, note] of rows) {
    const line = `  ${C.gray(padRight(k, kw))}   ${v}`;
    if (!note) {
      raw(line);
      continue;
    }
    const gap = Math.max(1, vw - width(v)) + 3;
    raw(`${line}${' '.repeat(gap)}${C.dim(note)}`);
  }
  raw('');
}

function rule(label) {
  const total = 58;
  const left = 6;
  const tail = Math.max(4, total - 2 - left - 1 - width(label) - 1);
  raw(`  ${C.gray('─'.repeat(left) + ' ' + label + ' ' + '─'.repeat(tail))}`);
}

/* ------------------------------------------------------------ 访问日志 */

const LEVEL = (process.env.LOG || '').toLowerCase();
const quiet = LEVEL === 'quiet';
const verbose = LEVEL === 'verbose';

const SKIP = [/^\/static\//, /^\/favicon\.ico$/, /^\/healthz/, /^\/avatars\//];

function statusText(code) {
  const s = padLeft(String(code), 3);
  if (code >= 500) return C.red(s);
  if (code >= 400) return C.yellow(s);
  if (code >= 300) return C.cyan(s);
  if (code >= 200) return C.green(s);
  return C.gray(s);
}

function methodText(m) {
  const s = padRight(m, 6);
  if (m === 'GET' || m === 'HEAD') return C.cyan(s);
  if (m === 'POST') return C.magenta(s);
  return C.gray(s);
}

function access({ method, path, status, ms, bytes }) {
  if (quiet) return;
  if (!verbose && SKIP.some((re) => re.test(path))) return;

  const dur = ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
  const size = bytes != null && bytes !== '' ? fmtBytes(bytes) : '-';
  const p = padRight(truncate(path, 44), 46);
  raw(`  ${C.gray(timeStr())}  ${methodText(method)} ${p} ${statusText(status)}  ${C.dim(padLeft(dur, 6))}  ${C.dim(padLeft(size, 8))}`);
}

function error(msg, err) {
  raw(`  ${C.red('[错误]')} ${msg}`);
  if (err) {
    const text = String(err.stack || err.message || err).split('\n');
    for (const line of text.slice(0, 6)) raw(`    ${C.dim(line.trim())}`);
  }
}

function blank() {
  raw('');
}

module.exports = {
  C,
  color: useColor,
  raw,
  info,
  ok,
  warn,
  fail,
  error,
  blank,
  banner,
  fields,
  rule,
  access,
  width,
  padRight,
  padLeft,
  truncate,
  fmtBytes,
  timeStr,
  stripAnsi
};
