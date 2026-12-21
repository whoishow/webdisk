'use strict';

const crypto = require('crypto');
const fsp = require('fs/promises');
const { promisify } = require('util');
const { JsonStore } = require('./store');

const scrypt = promisify(crypto.scrypt);

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };

const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5]{2,20}$/;

/**
 * scrypt 每次约占 16MB 内存，这里限制同时最多 4 个，
 * 高并发登录时排队而不是把内存打爆。
 */
const SCRYPT_CONCURRENCY = 4;
let scryptActive = 0;
const scryptQueue = [];

async function withScryptLimit(fn) {
  if (scryptActive >= SCRYPT_CONCURRENCY) {
    await new Promise((resolve) => scryptQueue.push(resolve));
  } else {
    scryptActive++;
  }
  try {
    return await fn();
  } finally {
    scryptActive--;
    const next = scryptQueue.shift();
    if (next) {
      scryptActive++; // 名额直接移交给下一个等待者，避免新来的请求插队后超出并发上限
      next();
    }
  }
}

/** 异步 scrypt，不阻塞事件循环；存储格式自描述：scrypt$N$r$p$saltB64$keyB64 */
async function createHash(pwd) {
  const salt = crypto.randomBytes(16);
  const key = await withScryptLimit(() => scrypt(String(pwd), salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem
  }));
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyHash(pwd, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (!Number.isInteger(N) || N < 1024 || N > 1 << 20 || (N & (N - 1)) !== 0) return false;
  if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) return false;
  if (expected.length < 16 || expected.length > 128) return false;
  let key;
  try {
    key = await withScryptLimit(() => scrypt(String(pwd), salt, expected.length, { N, r, p, maxmem: SCRYPT.maxmem }));
  } catch {
    return false;
  }
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

class UserStore {
  constructor(file, secret) {
    this.file = file;
    this.secret = secret;
    this.store = new JsonStore(file, { nextId: 1, users: [] });
    this.byName = new Map();
    this.byId = new Map();
    this._pendingNames = new Set();
  }

  async init() {
    await this.store.load();
    if (!Array.isArray(this.store.data.users)) this.store.data.users = [];
    if (!this.store.data.nextId) this.store.data.nextId = this.store.data.users.length + 1;
    this._reindex();
  }

  _reindex() {
    this.byName.clear();
    this.byId.clear();
    for (const u of this.store.data.users) {
      this.byName.set(String(u.username).toLowerCase(), u);
      this.byId.set(u.id, u);
    }
  }

  get all() {
    return this.store.data.users;
  }

  findByName(name) {
    return this.byName.get(String(name || '').toLowerCase()) || null;
  }

  findById(id) {
    return this.byId.get(Number(id)) || null;
  }

  static validName(name) {
    return USERNAME_RE.test(name);
  }

  static validPassword(pwd) {
    return typeof pwd === 'string' && pwd.length >= 4 && pwd.length <= 64;
  }

  async create(name, pwd) {
    if (!UserStore.validName(name)) return { ok: false, msg: '账号仅允许 2-20 位字母、数字、下划线或中文' };
    if (!UserStore.validPassword(pwd)) return { ok: false, msg: '密码长度需在 4-64 位之间' };
    const key = String(name).toLowerCase();
    if (this.findByName(name) || this._pendingNames.has(key)) return { ok: false, msg: '账号已存在' };

    // 先占住用户名再做耗时的 scrypt，避免两个并发注册请求同时通过“账号已存在”检查
    this._pendingNames.add(key);
    try {
      const password = await createHash(pwd);
      if (this.findByName(name)) return { ok: false, msg: '账号已存在' };
      const user = {
        id: this.store.data.nextId++,
        username: name,
        password,
        role: 'user',
        avatar: '',
        createdAt: Date.now()
      };
      this.store.data.users.push(user);
      this._reindex();
      this.store.save();
      return { ok: true, user };
    } finally {
      this._pendingNames.delete(key);
    }
  }

  async checkLogin(name, pwd) {
    const user = this.findByName(name);
    if (!user) {
      // 账号不存在也走一次 scrypt，避免用响应耗时探测账号是否存在
      if (!this._dummy) this._dummy = await createHash('dummy-password-for-timing');
      await verifyHash(pwd, this._dummy);
      return null;
    }
    const ok = await verifyHash(pwd, user.password);
    return ok ? user : null;
  }

  setAvatar(user, filename) {
    user.avatar = filename || '';
    user.avatarAt = Date.now();
    this.store.save();
  }

  // ---------- 无状态会话（HMAC 签名，重启不掉线，且无内存态查询） ----------

  signToken(user, ttlSeconds) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = `${user.id}.${exp}`;
    const sig = crypto.createHmac('sha256', this.secret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyToken(token) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [uid, exp, sig] = parts;
    const payload = `${uid}.${exp}`;
    const expect = crypto.createHmac('sha256', this.secret).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const expNum = Number(exp);
    const uidNum = Number(uid);
    if (!Number.isInteger(expNum) || !Number.isInteger(uidNum)) return null;
    if (expNum * 1000 < Date.now()) return null;
    return { uid: uidNum };
  }
}

async function loadSecret(file) {
  await fsp.mkdir(require('path').dirname(file), { recursive: true });
  try {
    const s = (await fsp.readFile(file, 'utf8')).trim();
    if (s.length >= 32) return Buffer.from(s, 'base64');
  } catch { /* 文件不存在，下面生成 */ }
  const secret = crypto.randomBytes(48);
  await fsp.writeFile(file, secret.toString('base64'), { mode: 0o600 });
  return secret;
}

module.exports = { UserStore, loadSecret, createHash, verifyHash };
