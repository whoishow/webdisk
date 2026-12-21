'use strict';

const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');

const MB = 1024 * 1024;

module.exports = {
  VERSION: require('../package.json').version,

  ROOT,
  DATA_DIR,
  FILES_DIR: path.join(DATA_DIR, 'files'),
  AVATAR_DIR: path.join(DATA_DIR, 'avatars'),
  UPLOAD_DIR: path.join(DATA_DIR, '.uploads'),
  USERS_FILE: path.join(DATA_DIR, 'users.json'),
  SHARES_FILE: path.join(DATA_DIR, 'shares.json'),
  SECRET_FILE: path.join(DATA_DIR, 'secret.key'),

  // 分享域名配置：优先 name.ini，旧的 hostname.ini 仍然兼容
  NAME_FILE: path.join(ROOT, 'name.ini'),
  HOSTNAME_FILE: path.join(ROOT, 'hostname.ini'),
  SHARE_ORIGIN: process.env.SHARE_ORIGIN || '',

  PUBLIC_DIR: path.join(ROOT, 'public'),

  HOST: process.env.HOST || '0.0.0.0',
  PORT: Number(process.env.PORT) || 3000,

  // 只有显式声明时才信任反向代理传来的 X-Forwarded-* 头（用于限流来源 IP 与分享域名兜底）。
  // 直接暴露在公网时保持关闭，避免客户端伪造 X-Forwarded-For 绕过登录限流。
  TRUST_PROXY: /^(1|true|yes|on)$/i.test(String(process.env.TRUST_PROXY || '').trim()),

  // 单块大小：2MB。前后端共用，前端由服务端注入，不会失配。
  CHUNK_SIZE: Number(process.env.CHUNK_SIZE) || 2 * MB,
  MAX_CHUNK: Number(process.env.MAX_CHUNK) || 8 * MB,
  MAX_AVATAR: Number(process.env.MAX_AVATAR) || 3 * MB,
  MAX_FORM: 64 * 1024,
  MAX_JSON: 256 * 1024,

  SESSION_TTL: Number(process.env.SESSION_TTL) || 7 * 24 * 3600,
  UPLOAD_IDLE_MS: 60 * 60 * 1000,

  ALLOW_EXT: [
    'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'ico', 'svg',
    'txt', 'md', 'log', 'json', 'xml', 'csv', 'ini', 'yml', 'yaml',
    'pdf', 'zip', 'rar', '7z', 'tar', 'gz',
    'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
    'mp4', 'mkv', 'mov', 'webm', 'avi',
    'mp3', 'wav', 'flac', 'm4a', 'ogg',
    'apk', 'epub'
  ]
};
