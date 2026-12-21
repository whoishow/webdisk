'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { JsonStore } = require('../lib/store');
const { UserStore, createHash, verifyHash } = require('../lib/users');
const F = require('../lib/files');
const { normalizeOrigin, firstValue } = require('../lib/origin');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'howdisk-lib-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('resolveWithin：只允许安全的相对路径', () => {
  const root = path.resolve('C:/tmp/disk-root');
  assert.deepEqual(F.resolveWithin(root, 'docs/报告.txt'), { abs: path.join(root, 'docs', '报告.txt'), rel: 'docs/报告.txt' });
  assert.deepEqual(F.resolveWithin(root, '/docs/a.txt/'), { abs: path.join(root, 'docs', 'a.txt'), rel: 'docs/a.txt' });
  assert.equal(F.resolveWithin(root, 'docs//a.txt'), null, '空路径段视为不合法');
  assert.deepEqual(F.resolveWithin(root, ''), { abs: root, rel: '' });

  for (const bad of ['..', '../x', 'a/../../x', 'a/./b', '.env', 'a/.hidden', 'a/b\nc', 'a/b ', 'a/b.', 'a\\..\\b', 'C:/Windows']) {
    assert.equal(F.resolveWithin(root, bad), null, `应拒绝：${JSON.stringify(bad)}`);
  }
  assert.equal(F.resolveWithin(root, 'a\\..\\b'), null, '反斜杠按分隔符处理后 .. 会被拦截');
  assert.ok(F.resolveWithin(root, 'a\\b'));
});

test('disposition：ASCII 兜底 + RFC 5987 编码', () => {
  const value = F.disposition('attachment', `a "b" 'c' 报告.txt`);
  assert.ok(value.startsWith(`attachment; filename="a _b_ 'c' __.txt"`));
  assert.ok(value.includes("filename*=UTF-8''"));
  assert.ok(value.includes('%E6%8A%A5%E5%91%8A'));
  assert.ok(!/filename\*=UTF-8''[^;]*'/.test(value.split("filename*=UTF-8''")[1]), "' 在 filename* 中必须被百分号编码");
  assert.ok(value.includes('%27'));
});

test('etagMatches：支持列表、* 与弱比较', () => {
  const etag = 'W/"a-1"';
  assert.equal(F.etagMatches(etag, etag), true);
  assert.equal(F.etagMatches('"a-1"', etag), true);
  assert.equal(F.etagMatches('"other", W/"a-1"', etag), true);
  assert.equal(F.etagMatches('*', etag), true);
  assert.equal(F.etagMatches('"other"', etag), false);
  assert.equal(F.etagMatches('', etag), false);
  assert.equal(F.etagMatches(undefined, etag), false);
});

test('uniqueName：重名递增，且不会超出 180 字符的路径段上限', async (t) => {
  const dir = tempDir(t);
  await fsp.writeFile(path.join(dir, 'report.txt'), 'a');
  assert.equal(await F.uniqueName(dir, 'report.txt'), 'report (1).txt');
  await fsp.writeFile(path.join(dir, 'report (1).txt'), 'a');
  assert.equal(await F.uniqueName(dir, 'report.txt'), 'report (2).txt');

  const longName = `${'a'.repeat(176)}.txt`;
  assert.equal(longName.length, 180);
  await fsp.writeFile(path.join(dir, longName), 'a');
  const candidate = await F.uniqueName(dir, longName);
  assert.ok(candidate.length <= 180);
  assert.ok(candidate.endsWith('.txt'));
  assert.ok(F.safeSeg(candidate));
});

test('origin：归一化与 name.ini 解析', () => {
  assert.equal(normalizeOrigin('disk.example.com'), 'https://disk.example.com');
  assert.equal(normalizeOrigin('https://disk.example.com/path/'), 'https://disk.example.com');
  assert.equal(normalizeOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(normalizeOrigin('not a host'), '');
  assert.equal(normalizeOrigin(''), '');
  assert.equal(firstValue('# c\n; c\n// c\n\ndomain = https://disk.example.com/'), 'https://disk.example.com/');
  assert.equal(firstValue('domain = disk.example.com\nignored.example.com'), 'disk.example.com');
  assert.equal(firstValue('other = x\nplain.example.com'), 'x');
});

test('JsonStore：缺失文件自动创建，写入后可重新读取', async (t) => {
  const file = path.join(tempDir(t), 'nested', 'data.json');
  const store = new JsonStore(file, { n: 1 });
  await store.load();
  assert.deepEqual(store.data, { n: 1 });
  assert.deepEqual(JSON.parse(await fsp.readFile(file, 'utf8')), { n: 1 });

  store.data.n = 2;
  store.save();
  await store.flush();
  const again = new JsonStore(file, { n: 0 });
  await again.load();
  assert.deepEqual(again.data, { n: 2 });
});

test('JsonStore：损坏文件先备份再从初始值启动', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'broken.json');
  await fsp.writeFile(file, '{not json', 'utf8');
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const store = new JsonStore(file, { users: [] });
    await store.load();
    assert.deepEqual(store.data, { users: [] });
  } finally {
    console.error = originalError;
  }
  const backups = (await fsp.readdir(dir)).filter((name) => name.startsWith('broken.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(await fsp.readFile(path.join(dir, backups[0]), 'utf8'), '{not json');
  assert.ok(errors.some((line) => line.includes('无法解析')));
});

test('UserStore：并发注册同名账号只会成功一次', async (t) => {
  const dir = tempDir(t);
  const store = new UserStore(path.join(dir, 'users.json'), Buffer.alloc(48, 7));
  await store.init();

  const [a, b] = await Promise.all([
    store.create('alice', 'pass-one'),
    store.create('ALICE', 'pass-two')
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.equal(store.all.length, 1);
  assert.equal(store.findByName('alice').username === 'alice' || store.findByName('alice').username === 'ALICE', true);
  const winner = a.ok ? a : b;
  assert.notEqual(await store.checkLogin('alice', winner === a ? 'pass-one' : 'pass-two'), null);
  assert.equal(await store.checkLogin('alice', winner === a ? 'pass-two' : 'pass-one'), null);
  await store.store.flush();
});

test('UserStore：scrypt 哈希、登录校验与签名令牌', async (t) => {
  const dir = tempDir(t);
  const secret = Buffer.alloc(48, 3);
  const store = new UserStore(path.join(dir, 'users.json'), secret);
  await store.init();

  const hash = await createHash('correct horse');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(await verifyHash('correct horse', hash), true);
  assert.equal(await verifyHash('wrong horse', hash), false);
  assert.equal(await verifyHash('anything', 'garbage'), false);
  // 参数被篡改成离谱的大 N 时直接拒绝，不进入 scrypt
  assert.equal(await verifyHash('x', hash.replace('$16384$', '$999999999$')), false);

  const made = await store.create('张三', 'p@ssw0rd');
  assert.equal(made.ok, true);
  assert.notEqual(await store.checkLogin('张三', 'p@ssw0rd'), null);
  assert.equal(await store.checkLogin('张三', 'bad'), null);
  assert.equal(await store.checkLogin('不存在', 'bad'), null);

  const token = store.signToken(made.user, 60);
  assert.deepEqual(store.verifyToken(token), { uid: made.user.id });
  assert.equal(store.verifyToken(token.replace(/\.[^.]+$/, '.forged')), null);
  const expired = store.signToken(made.user, -1);
  assert.equal(store.verifyToken(expired), null);
  assert.equal(store.verifyToken('1.abc.def'), null);
  await store.store.flush();
});
