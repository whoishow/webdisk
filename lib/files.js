'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8', ini: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8', xml: 'application/xml; charset=utf-8',
  csv: 'text/csv; charset=utf-8', yml: 'text/plain; charset=utf-8', yaml: 'text/plain; charset=utf-8',
  pdf: 'application/pdf',
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar', gz: 'application/gzip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', ogg: 'audio/ogg',
  apk: 'application/vnd.android.package-archive',
  epub: 'application/epub+zip'
};

// 只有这些类型允许 inline 直接在浏览器里渲染，其余一律走下载，避免 svg / html 之类被当成页面执行
const INLINE_EXT = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'ico',
  'txt', 'md', 'log', 'ini', 'csv', 'json', 'xml', 'yml', 'yaml',
  'pdf', 'mp4', 'webm', 'mkv', 'mov', 'mp3', 'wav', 'flac', 'm4a', 'ogg'
]);

function extOf(name) {
  const i = String(name).lastIndexOf('.');
  return i < 0 ? '' : String(name).slice(i + 1).toLowerCase();
}

function mimeOf(name) {
  return MIME[extOf(name)] || 'application/octet-stream';
}

function canInline(name) {
  return INLINE_EXT.has(extOf(name));
}

/** 单个路径片段是否安全（不接受分隔符、控制字符、. 与 ..、隐藏名） */
function safeSeg(seg) {
  if (typeof seg !== 'string') return null;
  if (!seg.length || seg.length > 180) return null;
  if (seg === '.' || seg === '..') return null;
  if (seg.startsWith('.')) return null;
  if (/[\\/:*?"<>|\x00-\x1f\x7f]/.test(seg)) return null;
  if (/[. ]$/.test(seg)) return null; // Windows 下尾随点/空格会被截断，直接拒绝
  return seg;
}

/** 把相对路径解析到 root 内，逐段校验，越界返回 null */
function resolveWithin(rootReal, rel) {
  const clean = String(rel == null ? '' : rel)
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  if (clean === '') return { abs: rootReal, rel: '' };
  const parts = clean.split('/');
  for (const p of parts) {
    if (!safeSeg(p)) return null;
  }
  const abs = path.join(rootReal, ...parts);
  if (abs !== rootReal && !abs.startsWith(rootReal + path.sep)) return null;
  return { abs, rel: parts.join('/') };
}

const MAX_SEGMENT = 180;

/** 生成不会冲突的文件名：name.ext -> name (1).ext；重名后缀不能让文件名超出路径段长度上限 */
async function uniqueName(dir, name) {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let candidate = name;
  let i = 1;
  for (;;) {
    try {
      await fsp.lstat(path.join(dir, candidate));
      const suffix = ` (${i++})`;
      const room = Math.max(1, MAX_SEGMENT - suffix.length - ext.length);
      candidate = `${stem.slice(0, room)}${suffix}${ext}`;
    } catch {
      return candidate;
    }
  }
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1099511627776) return (n / 1099511627776).toFixed(1) + ' TB';
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function disposition(type, name) {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** 按 RFC 7232 的弱比较规则判断 If-None-Match（可能是列表或 *）是否命中当前 ETag */
function etagMatches(header, etag) {
  if (!header) return false;
  const strip = (v) => String(v).trim().replace(/^W\//, '');
  const target = strip(etag);
  return String(header).split(',').some((part) => {
    const tag = part.trim();
    return tag === '*' || (tag && strip(tag) === target);
  });
}

/**
 * 流式发送文件，支持 Range（视频拖动进度条必须）、ETag 弱缓存、HEAD。
 * 全程 pipe，不把文件读进内存。
 */
async function sendFile(req, res, abs, name, opts = {}) {
  const inline = !!opts.inline && canInline(name);
  let st;
  try {
    st = await fsp.stat(abs);
  } catch {
    return sendJson(res, 404, { ok: false, msg: '文件不存在' });
  }
  if (!st.isFile()) return sendJson(res, 404, { ok: false, msg: '不是文件' });

  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': inline ? mimeOf(name) : 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Last-Modified': st.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': inline ? 'private, max-age=0, must-revalidate' : 'private, no-store',
    'Content-Disposition': disposition(inline ? 'inline' : 'attachment', name)
  };
  if (inline && extOf(name) === 'xml') headers['Content-Security-Policy'] = "sandbox; default-src 'none'";

  const inm = req.headers['if-none-match'];
  if (etagMatches(inm, etag) && !req.headers.range) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': headers['Cache-Control'] });
    return res.end();
  }

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start;
      let end;
      if (m[1] === '') {
        const suffix = Number(m[2]);
        start = Math.max(0, st.size - suffix);
        end = st.size - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? st.size - 1 : Math.min(Number(m[2]), st.size - 1);
      }
      if (!(start >= 0 && start <= end && end < st.size)) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(abs, { start, end, highWaterMark: 256 * 1024 });
      stream.on('error', () => res.destroy());
      return stream.pipe(res);
    }
  }

  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(abs, { highWaterMark: 256 * 1024 });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function sendJson(res, status, obj) {
  if (res.headersSent) return res.end();
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

const HTML_CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': HTML_CSP,
    'X-Frame-Options': 'DENY',
    'Content-Length': Buffer.byteLength(html)
  });
  res.end(html);
}

function redirect(res, location, status = 303) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

async function dirEntries(absDir) {
  let list;
  try {
    list = await fsp.readdir(absDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const active = list.filter((d) => !d.name.startsWith('.'));
  const out = await Promise.all(active.map(async (d) => {
    if (d.isDirectory()) return { name: d.name, isDir: true, size: 0, mtime: 0 };
    try {
      const st = await fsp.stat(path.join(absDir, d.name));
      return {
        name: d.name,
        isDir: st.isDirectory(),
        size: st.isDirectory() ? 0 : st.size,
        mtime: st.mtimeMs
      };
    } catch {
      return null; // 并发删除等导致取不到 stat 的条目直接忽略
    }
  }));
  const visible = out.filter(Boolean);
  visible.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { sensitivity: 'base', numeric: true });
  });
  return visible;
}

module.exports = {
  MIME,
  INLINE_EXT,
  extOf,
  mimeOf,
  canInline,
  safeSeg,
  resolveWithin,
  uniqueName,
  fmtSize,
  disposition,
  etagMatches,
  sendFile,
  sendJson,
  sendHtml,
  redirect,
  dirEntries
};
