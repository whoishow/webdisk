'use strict';

/**
 * howdisk - 基于 Node.js 的文件网盘（零依赖）
 * 零第三方依赖，只用到 Node 内置模块。
 */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const cfg = require('./lib/config');
const { JsonStore } = require('./lib/store');
const { UserStore, loadSecret } = require('./lib/users');
const { OriginResolver, normalizeOrigin } = require('./lib/origin');
const log = require('./lib/log');
const F = require('./lib/files');
const V = require('./lib/views');

const MAX_LIST = 200;          // 单人分享上限
const LOGIN_WINDOW = 10 * 60 * 1000;
const LOGIN_MAX = 30;

let users = null;
let shares = null;
const uploads = new Map();      // id -> meta（仅内存，重启即失效，前端会重新 init）
const staticCache = new Map();  // 路径 -> { mtime, raw, gz }
const loginHits = new Map();    // ip -> { count, resetAt }

const originResolver = new OriginResolver([cfg.NAME_FILE, cfg.HOSTNAME_FILE]);
let boundPort = cfg.PORT;

/* ---------------------------------------------------------------- 启动 */

async function boot() {
  await fsp.mkdir(cfg.FILES_DIR, { recursive: true });
  await fsp.mkdir(cfg.AVATAR_DIR, { recursive: true });
  await fsp.mkdir(cfg.UPLOAD_DIR, { recursive: true });

  const secret = await loadSecret(cfg.SECRET_FILE);
  users = new UserStore(cfg.USERS_FILE, secret);
  await users.init();

  shares = new JsonStore(cfg.SHARES_FILE, { shares: [] });
  await shares.load();
  if (!Array.isArray(shares.data.shares)) shares.data.shares = [];

  await cleanupUploads();
  setInterval(cleanupUploads, 10 * 60 * 1000).unref();
  setInterval(pruneShares, 30 * 60 * 1000).unref();
  pruneShares();
}

async function cleanupUploads() {
  const now = Date.now();
  for (const [id, meta] of uploads) {
    if (now - meta.at > cfg.UPLOAD_IDLE_MS) {
      uploads.delete(id);
      fsp.unlink(meta.part).catch(() => {});
    }
  }
  let dirs = [];
  try { dirs = await fsp.readdir(cfg.UPLOAD_DIR); } catch { return; }
  for (const d of dirs) {
    const dir = path.join(cfg.UPLOAD_DIR, d);
    let files = [];
    try { files = await fsp.readdir(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.part')) continue;
      const full = path.join(dir, f);
      try {
        const st = await fsp.stat(full);
        if (now - st.mtimeMs > cfg.UPLOAD_IDLE_MS) await fsp.unlink(full);
      } catch { /* ignore */ }
    }
  }
}

function pruneShares() {
  const now = Date.now();
  const before = shares.data.shares.length;
  shares.data.shares = shares.data.shares.filter((s) => !s.expiresAt || s.expiresAt > now);
  if (shares.data.shares.length !== before) shares.save();
}

/* ---------------------------------------------------------------- 工具 */

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

function isSecureReq(req) {
  return req.socket.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function setSession(req, res, user) {
  const token = users.signToken(user, cfg.SESSION_TTL);
  const bits = [`sid=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${cfg.SESSION_TTL}`];
  if (isSecureReq(req)) bits.push('Secure');
  res.setHeader('Set-Cookie', bits.join('; '));
}

function clearSession(res) {
  res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

function currentUser(req) {
  const c = parseCookies(req.headers.cookie);
  if (!c.sid) return null;
  const payload = users.verifyToken(c.sid);
  if (!payload) return null;
  return users.findById(payload.uid);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // 非浏览器请求（curl / 本地脚本）
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (origin === 'null') {
    // 沙箱 iframe / 部分内嵌 WebView 会给出 null，此时用 Sec-Fetch-Site 兜底
    return site === 'same-origin' || site === 'same-site' || site === 'none' || site === '';
  }
  try {
    const host = new URL(origin).host;
    const allowed = new Set([
      req.headers.host,
      String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()
    ]);
    return allowed.has(host);
  } catch {
    return false;
  }
}

function userRoot(user) {
  return path.join(cfg.FILES_DIR, `${user.id}-${user.username}`);
}

async function ensureUserRoot(user) {
  const dir = userRoot(user);
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const err = new Error('请求体过大');
        err.status = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readForm(req) {
  const buf = await readBody(req, cfg.MAX_FORM);
  const out = {};
  const text = buf.toString('utf8');
  for (const pair of text.split('&')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    const k = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, ' '));
    const v = i < 0 ? '' : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
    out[k] = v;
  }
  return out;
}

async function readJSON(req) {
  const buf = await readBody(req, cfg.MAX_JSON);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    const err = new Error('请求格式错误');
    err.status = 400;
    throw err;
  }
}

function tooManyAttempts(ip) {
  const now = Date.now();
  const hit = loginHits.get(ip);
  if (!hit || hit.resetAt < now) {
    loginHits.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW });
    return false;
  }
  hit.count++;
  return hit.count > LOGIN_MAX;
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

/* ---------------------------------------------------------------- 域名 */

/** 生成分享链接用的 origin：优先 name.ini，没有配置就用当前访问地址 */
function publicOrigin(req) {
  if (cfg.SHARE_ORIGIN) {
    const forced = normalizeOrigin(cfg.SHARE_ORIGIN);
    if (forced) return Promise.resolve(forced);
  }
  return originResolver.resolve(req);
}

/* ---------------------------------------------------------------- 静态资源 */

const STATIC_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

async function serveStatic(req, res, pathname) {
  const rel = pathname.replace(/^\/static\//, '');
  const target = F.resolveWithin(cfg.PUBLIC_DIR, rel);
  if (!target) return notFound(res);
  let st;
  try {
    st = await fsp.stat(target.abs);
    if (!st.isFile()) return notFound(res);
  } catch {
    return notFound(res);
  }
  const type = STATIC_TYPES[path.extname(target.abs).toLowerCase()] || 'application/octet-stream';
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag });
    return res.end();
  }

  let cached = staticCache.get(target.abs);
  if (!cached || cached.mtime !== st.mtimeMs) {
    const raw = await fsp.readFile(target.abs);
    cached = { mtime: st.mtimeMs, raw, gz: zlib.gzipSync(raw, { level: 6 }) };
    staticCache.set(target.abs, cached);
  }

  const gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  const body = gz ? cached.gz : cached.raw;
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'public, max-age=600, must-revalidate',
    ETag: etag,
    'Last-Modified': st.mtime.toUTCString(),
    ...(gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {})
  });
  if (req.method === 'HEAD') return res.end();
  res.end(body);
}

function notFound(res) {
  F.sendHtml(res, 404, V.errorPage(404, '页面不存在'));
}

/* ---------------------------------------------------------------- 业务 */

async function handleIndex(req, res, url, user) {
  if (!user) {
    return F.sendHtml(res, 200, V.loginPage({ tip: url.searchParams.get('msg') === 'registered' ? { type: 'ok', text: '注册成功，请登录' } : null, tab: url.searchParams.get('type') === 'reg' ? 'reg' : 'login' }));
  }
  const root = await ensureUserRoot(user);
  const target = F.resolveWithin(root, url.searchParams.get('path') || '');
  if (!target) return F.redirect(res, '/');

  const st = await fsp.stat(target.abs).catch(() => null);
  if (st && !st.isDirectory()) {
    const parentRel = target.rel.split('/').slice(0, -1).join('/');
    return F.redirect(res, `/?path=${encodeURIComponent(parentRel)}`);
  }
  const curPath = st ? target.rel : '';
  const entries = await F.dirEntries(st ? target.abs : root);
  const flash = url.searchParams.get('ok') === 'mkdir' ? '文件夹已创建' : '';
  F.sendHtml(res, 200, V.appPage({
    user,
    curPath,
    entries,
    chunkSize: cfg.CHUNK_SIZE,
    flash
  }));
}

async function handleLogin(req, res, url) {
  const body = await readForm(req);
  const name = (body.user || '').trim();
  const pwd = body.pwd || '';

  if (tooManyAttempts(clientIp(req))) {
    return F.sendHtml(res, 429, V.loginPage({ tip: { type: 'err', text: '尝试次数过多，请 10 分钟后再试' } }));
  }

  const user = await users.checkLogin(name, pwd);
  if (!user) {
    return F.sendHtml(res, 401, V.loginPage({ tip: { type: 'err', text: '账号或密码错误' } }));
  }
  await ensureUserRoot(user);
  setSession(req, res, user);
  F.redirect(res, '/');
}

async function handleRegister(req, res) {
  const body = await readForm(req);
  const name = (body.user || '').trim();
  const pwd = body.pwd || '';
  const result = await users.create(name, pwd);
  if (!result.ok) {
    return F.sendHtml(res, 400, V.loginPage({ tip: { type: 'err', text: result.msg }, tab: 'reg' }));
  }
  await ensureUserRoot(result.user);
  F.redirect(res, '/login?msg=registered');
}

async function handleMkdir(req, res, url) {
  const body = await readForm(req);
  const name = F.safeSeg(body.name || '');
  if (!name) return F.redirect(res, `/?path=${encodeURIComponent(body.path || '')}`);

  const root = await ensureUserRoot(currentUser(req));
  const target = F.resolveWithin(root, body.path || '');
  if (!target) return F.redirect(res, '/');
  try {
    await fsp.mkdir(path.join(target.abs, name), { recursive: false });
  } catch {
    return F.redirect(res, `/?path=${encodeURIComponent(target.rel)}`);
  }
  F.redirect(res, `/?path=${encodeURIComponent(target.rel)}&ok=mkdir`);
}

async function handleApi(req, res, url, user) {
  if (!sameOrigin(req)) return F.sendJson(res, 403, { ok: false, msg: '非法的请求来源' });

  const action = url.pathname.replace(/^\/api\//, '');
  const root = await ensureUserRoot(user);

  switch (action) {
    case 'delete': {
      const body = await readJSON(req);
      const target = F.resolveWithin(root, body.path || '');
      if (!target || target.rel === '') return F.sendJson(res, 400, { ok: false, msg: '路径不合法' });
      try {
        await fsp.rm(target.abs, { recursive: true, force: true });
      } catch (err) {
        return F.sendJson(res, 500, { ok: false, msg: '删除失败：' + err.message });
      }
      return F.sendJson(res, 200, { ok: true });
    }

    case 'upload/init': {
      const body = await readJSON(req);
      const name = F.safeSeg(body.name || '');
      const size = Number(body.size);
      if (!name) return F.sendJson(res, 400, { ok: false, msg: '文件名不合法（不能包含 \\ / : * ? " < > | 等字符）' });
      if (!Number.isFinite(size) || size < 0) return F.sendJson(res, 400, { ok: false, msg: '文件大小不合法' });
      if (!cfg.ALLOW_EXT.includes(F.extOf(name))) return F.sendJson(res, 400, { ok: false, msg: '禁止上传该类型文件' });

      const dir = F.resolveWithin(root, body.path || '');
      if (!dir) return F.sendJson(res, 400, { ok: false, msg: '路径不合法' });
      try {
        const st = await fsp.stat(dir.abs);
        if (!st.isDirectory()) throw new Error('not dir');
      } catch {
        return F.sendJson(res, 400, { ok: false, msg: '目标文件夹不存在' });
      }

      const id = crypto.createHash('sha1')
        .update(`${user.id}|${dir.rel}|${name}|${size}|${Date.now()}|${crypto.randomBytes(6).toString('hex')}`)
        .digest('hex')
        .slice(0, 24);

      const tmpDir = path.join(cfg.UPLOAD_DIR, String(user.id));
      await fsp.mkdir(tmpDir, { recursive: true });
      const part = path.join(tmpDir, id + '.part');
      await fsp.writeFile(part, '');

      uploads.set(id, {
        id,
        uid: user.id,
        rel: dir.rel,
        dirAbs: dir.abs,
        name,
        size,
        chunks: Math.max(1, Math.ceil(size / cfg.CHUNK_SIZE)),
        part,
        at: Date.now()
      });

      return F.sendJson(res, 200, { ok: true, id, chunkSize: cfg.CHUNK_SIZE });
    }

    case 'upload/chunk': {
      const id = url.searchParams.get('id') || '';
      const index = Number(url.searchParams.get('index'));
      const meta = uploads.get(id);
      if (!meta || meta.uid !== user.id) return F.sendJson(res, 400, { ok: false, msg: '上传会话已失效，请重新上传', fatal: true });
      if (!Number.isInteger(index) || index < 0 || index >= meta.chunks) {
        return F.sendJson(res, 400, { ok: false, msg: '分片序号不合法', fatal: true });
      }

      const start = index * cfg.CHUNK_SIZE;
      const expected = Math.min(cfg.CHUNK_SIZE, meta.size - start);
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > cfg.MAX_CHUNK) {
        return F.sendJson(res, 413, { ok: false, msg: '分片过大', fatal: true });
      }
      if (declared >= 0 && Number.isFinite(declared) && declared !== expected) {
        return F.sendJson(res, 400, { ok: false, msg: '分片长度不匹配，预期 ' + expected + ' 字节', fatal: true });
      }

      let received = 0;
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          if (received > expected) return cb(Object.assign(new Error('分片超出预期长度'), { status: 400 }));
          cb(null, chunk);
        }
      });

      // 用 fd 自己的写流：从 start 偏移写入，不覆盖其它分片
      const sink = fs.createWriteStream(meta.part, { flags: 'r+', start, autoClose: true });
      try {
        await pipeline(req, counter, sink);
      } catch (err) {
        sink.destroy();
        return F.sendJson(res, err.status || 500, { ok: false, msg: '写入失败：' + err.message });
      }

      if (received !== expected) {
        return F.sendJson(res, 400, { ok: false, msg: `分片不完整（${received}/${expected}）` });
      }
      meta.at = Date.now();
      return F.sendJson(res, 200, { ok: true });
    }

    case 'upload/complete': {
      const body = await readJSON(req);
      const meta = uploads.get(body.id);
      if (!meta || meta.uid !== user.id) return F.sendJson(res, 400, { ok: false, msg: '上传会话已失效，请重新上传' });

      let st;
      try { st = await fsp.stat(meta.part); } catch { return F.sendJson(res, 400, { ok: false, msg: '分片文件丢失，请重新上传' }); }
      if (st.size !== meta.size) {
        return F.sendJson(res, 400, { ok: false, msg: `文件不完整（${st.size}/${meta.size} 字节），请重试`, received: st.size });
      }

      const finalName = await F.uniqueName(meta.dirAbs, meta.name);
      try {
        await fsp.rename(meta.part, path.join(meta.dirAbs, finalName));
      } catch (err) {
        return F.sendJson(res, 500, { ok: false, msg: '保存失败：' + err.message });
      }
      uploads.delete(meta.id);
      return F.sendJson(res, 200, { ok: true, name: finalName, path: meta.rel });
    }

    case 'share': {
      const body = await readJSON(req);
      const target = F.resolveWithin(root, body.path || '');
      if (!target || !target.rel) return F.sendJson(res, 400, { ok: false, msg: '路径不合法' });

      let st;
      try { st = await fsp.stat(target.abs); } catch { return F.sendJson(res, 404, { ok: false, msg: '文件不存在' }); }

      if (shares.data.shares.filter((s) => s.uid === user.id).length >= MAX_LIST) {
        pruneShares();
        if (shares.data.shares.filter((s) => s.uid === user.id).length >= MAX_LIST) {
          return F.sendJson(res, 429, { ok: false, msg: '分享数量已达上限，请先取消部分分享' });
        }
      }

      const hours = Number(body.expire);
      const expiresAt = Number.isFinite(hours) && hours > 0 ? Date.now() + hours * 3600 * 1000 : 0;
      const token = crypto.randomBytes(9).toString('base64url');
      const record = {
        token,
        uid: user.id,
        username: user.username,
        rel: target.rel,
        name: path.basename(target.abs),
        isDir: st.isDirectory(),
        size: st.isDirectory() ? 0 : st.size,
        createdAt: Date.now(),
        expiresAt
      };
      shares.data.shares.push(record);
      shares.save();
      return F.sendJson(res, 200, { ok: true, token, url: `${await publicOrigin(req)}/s/${token}`, expiresAt });
    }

    case 'share/revoke': {
      const body = await readJSON(req);
      const idx = shares.data.shares.findIndex((s) => s.token === body.token && s.uid === user.id);
      if (idx < 0) return F.sendJson(res, 404, { ok: false, msg: '分享不存在' });
      shares.data.shares.splice(idx, 1);
      shares.save();
      return F.sendJson(res, 200, { ok: true });
    }

    case 'avatar': {
      const buf = await readBody(req, cfg.MAX_AVATAR);
      const ext = sniffImage(buf);
      if (!ext) return F.sendJson(res, 400, { ok: false, msg: '只支持 JPG / PNG / GIF / WEBP 图片' });

      const filename = `${Date.now().toString(36)}.${ext}`;
      await fsp.writeFile(path.join(cfg.AVATAR_DIR, `${user.id}-${filename}`), buf);
      if (user.avatar) {
        fsp.unlink(path.join(cfg.AVATAR_DIR, `${user.id}-${user.avatar}`)).catch(() => {});
      }
      users.setAvatar(user, filename);
      return F.sendJson(res, 200, { ok: true, url: `/avatars/${user.id}/${filename}` });
    }

    default:
      return F.sendJson(res, 404, { ok: false, msg: '接口不存在' });
  }
}

function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a') return 'gif';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

async function handleAvatar(req, res, url) {
  const m = /^\/avatars\/(\d+)\/([\w.-]+)$/.exec(url.pathname);
  if (!m) return notFound(res);
  const user = users.findById(Number(m[1]));
  if (!user || !user.avatar || user.avatar !== m[2]) return notFound(res);
  const abs = path.join(cfg.AVATAR_DIR, `${user.id}-${user.avatar}`);
  const ext = F.extOf(user.avatar);
  const type = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  try {
    const st = await fsp.stat(abs);
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': st.size,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(abs).pipe(res);
  } catch {
    notFound(res);
  }
}

async function handleSharesPage(req, res, user) {
  const now = Date.now();
  const list = shares.data.shares
    .filter((s) => s.uid === user.id && (!s.expiresAt || s.expiresAt > now))
    .sort((a, b) => b.createdAt - a.createdAt);
  F.sendHtml(res, 200, V.sharesPage({ user, list, origin: await publicOrigin(req) }));
}

async function handleSharePage(req, res, url) {
  const m = /^\/s\/([\w-]+)(\/(raw|download))?$/.exec(url.pathname);
  if (!m) return notFound(res);
  const token = m[1];
  const mode = m[3] || '';
  const record = shares.data.shares.find((s) => s.token === token);
  const origin = await publicOrigin(req);

  if (!record) {
    return F.sendHtml(res, 404, V.sharePage({ notFound: true, origin }));
  }
  if (record.expiresAt && record.expiresAt < Date.now()) {
    return F.sendHtml(res, 410, V.sharePage({ expired: true, origin }));
  }

  const owner = users.findById(record.uid);
  if (!owner) return F.sendHtml(res, 404, V.sharePage({ notFound: true, origin }));

  const root = userRoot(owner);
  const shareRoot = F.resolveWithin(root, record.rel);
  if (!shareRoot) return F.sendHtml(res, 404, V.sharePage({ notFound: true, origin }));

  const sub = url.searchParams.get('p') || '';
  if (mode) {
    if (record.isDir) {
      const target = F.resolveWithin(shareRoot.abs, sub);
      if (!target) return F.sendJson(res, 400, { ok: false, msg: '路径不合法' });
      const st = await fsp.stat(target.abs).catch(() => null);
      if (!st || !st.isFile()) return F.sendJson(res, 404, { ok: false, msg: '文件不存在' });
      return F.sendFile(req, res, target.abs, path.basename(target.abs), { inline: mode === 'raw' });
    }
    const st = await fsp.stat(shareRoot.abs).catch(() => null);
    if (!st || !st.isFile()) return F.sendJson(res, 404, { ok: false, msg: '文件不存在' });
    return F.sendFile(req, res, shareRoot.abs, record.name, { inline: mode === 'raw' });
  }

  if (!record.isDir) {
    return F.sendHtml(res, 200, V.sharePage({
      share: { ...record, size: (await fsp.stat(shareRoot.abs).catch(() => ({ size: record.size }))).size },
      entries: [],
      rel: '',
      origin
    }));
  }

  const subTarget = F.resolveWithin(shareRoot.abs, sub);
  if (!subTarget) return F.sendHtml(res, 404, V.sharePage({ notFound: true, origin }));
  let st = await fsp.stat(subTarget.abs).catch(() => null);
  if (!st) return F.sendHtml(res, 404, V.sharePage({ notFound: true, origin }));
  if (!st.isDirectory()) {
    const back = url.searchParams.get('p') || '';
    return F.redirect(res, `/s/${token}?p=${encodeURIComponent(back.split('/').slice(0, -1).join('/'))}`);
  }
  const entries = await F.dirEntries(subTarget.abs);
  F.sendHtml(res, 200, V.sharePage({
    share: record,
    entries,
    rel: subTarget.rel,
    origin
  }));
}

async function handleFileApi(req, res, url, user, inline) {
  const rel = url.searchParams.get('path') || '';
  const root = await ensureUserRoot(user);
  const target = F.resolveWithin(root, rel);
  if (!target || !target.rel) return F.sendJson(res, 400, { ok: false, msg: '路径不合法' });
  let st;
  try {
    st = await fsp.stat(target.abs);
  } catch {
    return F.sendJson(res, 404, { ok: false, msg: '文件不存在' });
  }
  if (!st.isFile()) return F.sendJson(res, 400, { ok: false, msg: '不是文件' });
  return F.sendFile(req, res, target.abs, path.basename(target.abs), { inline });
}

/* ---------------------------------------------------------------- 入口 */

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponentSafe(url.pathname);
  const user = currentUser(req);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    if (pathname === '/healthz') return F.sendJson(res, 200, { ok: true, uptime: process.uptime() });

    if (pathname.startsWith('/static/')) return serveStatic(req, res, pathname);
    if (pathname.startsWith('/avatars/')) return handleAvatar(req, res, url);

    if (pathname === '/login') {
      if (user) return F.redirect(res, '/');
      return F.sendHtml(res, 200, V.loginPage({ tab: 'login' }));
    }
    if (pathname === '/register') {
      if (user) return F.redirect(res, '/');
      return F.sendHtml(res, 200, V.loginPage({ tab: 'reg' }));
    }
    if (pathname === '/logout') {
      clearSession(res);
      return F.redirect(res, '/login');
    }
    if (pathname === '/shares') {
      if (!user) return F.redirect(res, '/login');
      return handleSharesPage(req, res, user);
    }
    if (pathname.startsWith('/s/')) return handleSharePage(req, res, url);

    if (pathname === '/api/download' || pathname === '/api/raw') {
      if (!user) return F.sendJson(res, 401, { ok: false, msg: '请先登录' });
      return handleFileApi(req, res, url, user, pathname === '/api/raw');
    }

    if (pathname === '/') return handleIndex(req, res, url, user);
    return notFound(res);
  }

  if (req.method === 'POST') {
    if (!sameOrigin(req)) return F.sendJson(res, 403, { ok: false, msg: '非法的请求来源' });

    if (pathname === '/login') return handleLogin(req, res, url);
    if (pathname === '/register') return handleRegister(req, res, url);

    if (pathname === '/api/mkdir') {
      if (!user) return F.redirect(res, '/login');
      return handleMkdir(req, res, url);
    }

    if (pathname.startsWith('/api/')) {
      if (!user) return F.sendJson(res, 401, { ok: false, msg: '登录已过期，请重新登录', login: true });
      return handleApi(req, res, url, user);
    }
    return notFound(res);
  }

  res.writeHead(405, { Allow: 'GET, HEAD, POST' });
  res.end();
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

const startedAt = Date.now();
let stopping = false;

const server = http.createServer((req, res) => {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const len = res.getHeader('Content-Length');
    log.access({
      method: req.method,
      path: req.url || '/',
      status: res.statusCode,
      ms,
      bytes: len == null ? null : Number(len)
    });
  });

  route(req, res).catch((err) => {
    log.error(`${req.method} ${req.url} 处理失败`, err);
    if (res.headersSent) return res.destroy();
    const status = err.status || 500;
    if (req.url && req.url.startsWith('/api/')) {
      F.sendJson(res, status, { ok: false, msg: err.expose === false ? '服务器内部错误' : (err.message || '服务器内部错误') });
    } else {
      F.sendHtml(res, status, V.errorPage(status, status === 500 ? '服务器内部错误' : err.message));
    }
  });
});

// 长连接与超时：高并发下减少握手开销，同时避免慢连接占资源
server.keepAliveTimeout = 65 * 1000;
server.headersTimeout = 66 * 1000;
server.requestTimeout = 0;
server.timeout = 0;

server.on('clientError', (err, socket) => {
  if (err.code === 'ECONNRESET' || !socket.writable) return socket.destroy();
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

process.title = 'howdisk';

boot().then(() => {
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log.fail(`端口 ${cfg.PORT} 已被占用`, `换个端口再启动：PORT=${cfg.PORT + 1} node server.js`);
    } else if (err.code === 'EACCES') {
      log.fail(`没有权限监听端口 ${cfg.PORT}`, '1024 以下的端口需要 root，建议用 3000 / 8080 这类端口');
    } else {
      log.fail('服务启动失败', err.message);
    }
    process.exit(1);
  });

  server.listen(cfg.PORT, cfg.HOST, async () => {
    boundPort = server.address().port;
    const local = cfg.HOST === '0.0.0.0' || cfg.HOST === '::' ? '127.0.0.1' : cfg.HOST;
    const { origin: shareOrigin, file: shareFile } = await originResolver.current();

    log.banner({
      title: 'howdisk',
      tagline: 'Node.js 零依赖 / 分片上传 / 在线预览 / 外链分享',
      version: cfg.VERSION
    });

    log.fields([
      ['访问地址', `${log.C.cyan(`http://${local}:${boundPort}`)}`, cfg.HOST === '0.0.0.0' ? `监听 ${cfg.HOST}` : ''],
      ['分享域名', shareOrigin ? log.C.green(shareOrigin) : log.C.yellow('未配置（使用访问地址）'),
        shareOrigin && shareFile ? path.basename(shareFile) : '编辑 name.ini 可固定'],
      ['数据目录', cfg.DATA_DIR],
      ['分片大小', `${(cfg.CHUNK_SIZE / 1024 / 1024).toFixed(0)} MB`, `单文件 3 路并发`],
      ['运行环境', `Node ${process.version} ${process.platform} ${process.arch}`, `PID ${process.pid}`],
      ['数据概况', `${(users && users.all.length) || 0} 个账号，${(shares && shares.data.shares.length) || 0} 条分享`, '']
    ]);

    log.ok(`服务已就绪，${log.C.dim('Ctrl+C 退出')}`);
    log.rule('请求日志');
  });
}).catch((err) => {
  log.blank();
  log.fail('启动失败', err && err.message);
  if (err && err.stack) {
    for (const line of String(err.stack).split('\n').slice(1, 5)) log.raw(`    ${log.C.dim(line.trim())}`);
  }
  process.exit(1);
});

async function shutdown() {
  if (stopping) return;
  stopping = true;
  log.blank();
  log.info(`正在关闭服务，等待写入磁盘…`);
  const timer = setTimeout(() => process.exit(0), 4000);
  timer.unref();
  server.close();
  try {
    await Promise.all([users && users.store.flush(), shares && shares.flush()]);
  } catch { /* ignore */ }
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  const uptime = seconds >= 3600
    ? `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
    : seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
  log.ok(`已安全退出，本次运行 ${uptime}`);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

process.on('uncaughtException', (err) => {
  log.error('未捕获异常（进程继续运行）', err);
});

process.on('unhandledRejection', (err) => {
  log.error('未处理的 Promise 拒绝', err);
});