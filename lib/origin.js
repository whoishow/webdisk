'use strict';

const fsp = require('fs/promises');

/**
 * 分享域名解析：读取 name.ini，生成形如 https://disk.howserver.top 的 origin。
 *
 * name.ini 写法很宽松，下面几种都认：
 *   disk.howserver.top
 *   domain = disk.howserver.top
 *   https://disk.howserver.top/
 *
 * 只取第一个有效值；# ; // 开头为注释。文件不存在或留空时退回请求头里的地址。
 */

const KEYS = new Set(['domain', 'host', 'origin', 'url', 'site', 'base', 'link', 'share']);

function firstValue(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  let plain = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;

    const eq = line.indexOf('=');
    if (eq > 0) {
      const key = line.slice(0, eq).trim().toLowerCase();
      const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (!value) continue;
      if (KEYS.has(key)) return value;
      if (!plain) plain = value;
      continue;
    }
    if (!plain) plain = line;
  }
  return plain;
}

/** 归一成 scheme://host[:port]，非法返回空串 */
function normalizeOrigin(input) {
  let v = String(input || '').trim().replace(/\s+/g, '');
  if (!v) return '';
  v = v.replace(/^["']|["']$/g, '');
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  v = v.replace(/\/+$/, '');
  try {
    const u = new URL(v);
    if (!u.hostname) return '';
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname);
    const isHost = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(u.hostname);
    if (!isIp && !isHost && u.hostname !== 'localhost') return '';
    return `${u.protocol}//${u.hostname}${u.port ? ':' + u.port : ''}`;
  } catch {
    return '';
  }
}

function fallbackOrigin(req) {
  const proto =
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() ||
    (req.socket && req.socket.encrypted ? 'https' : 'http');
  const host =
    String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() ||
    req.headers.host ||
    '127.0.0.1';
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

class OriginResolver {
  /** @param {string[]} files 按优先级排列的配置文件，如 [name.ini, hostname.ini] */
  constructor(files) {
    this.files = files.filter(Boolean);
    this.cache = new Map();
  }

  /** 返回 { origin, file }：origin 为空表示没配域名 */
  async current() {
    for (const file of this.files) {
      let st;
      try {
        st = await fsp.stat(file);
      } catch {
        this.cache.delete(file);
        continue;
      }
      let hit = this.cache.get(file);
      if (!hit || hit.mtime !== st.mtimeMs) {
        let origin = '';
        try {
          origin = normalizeOrigin(firstValue(await fsp.readFile(file, 'utf8')));
        } catch {
          origin = '';
        }
        hit = { mtime: st.mtimeMs, origin };
        this.cache.set(file, hit);
      }
      if (hit.origin) return { origin: hit.origin, file };
    }
    return { origin: '', file: null };
  }

  async resolve(req) {
    const { origin } = await this.current();
    return origin || fallbackOrigin(req);
  }
}

module.exports = { OriginResolver, normalizeOrigin, firstValue, fallbackOrigin };
