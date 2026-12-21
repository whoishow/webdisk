'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test('HTTP 端到端：多用户网盘核心流程', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'howdisk-api-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const output = [];
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      LOG: 'quiet',
      SHARE_ORIGIN: '',
      TRUST_PROXY: '',
      CHUNK_SIZE: '4',
      MAX_CHUNK: '8'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => output.push(String(d)));
  child.stderr.on('data', (d) => output.push(String(d)));

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000))
      ]);
    }
    await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => {});
  });

  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error('服务提前退出：\n' + output.join(''));
    try {
      const res = await fetch(base + '/healthz');
      if (res.ok) { ready = true; await res.text(); break; }
    } catch { /* 还没起来 */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, '服务应在 10 秒内就绪：\n' + output.join(''));

  let cookie = '';
  function absorb(res) {
    const list = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie') || ''];
    for (const raw of list) {
      const m = /(?:^|[;,]\s*)sid=([^;]*)/.exec(raw);
      if (m) cookie = m[1] ? `sid=${m[1]}` : '';
    }
  }

  async function request(urlPath, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (!opts.anonymous && cookie && !('cookie' in headers)) headers.cookie = cookie;
    if (!('origin' in headers) && (opts.method || 'GET') === 'POST') headers.origin = base;
    const res = await fetch(base + urlPath, {
      method: opts.method || 'GET',
      headers,
      body: opts.body,
      redirect: 'manual'
    });
    if (!opts.anonymous) absorb(res);
    return res;
  }

  function jsonPost(urlPath, data, opts = {}) {
    const { headers = {}, ...rest } = opts;
    return request(urlPath, {
      method: 'POST',
      ...rest,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(data)
    });
  }

  function formPost(urlPath, data, opts = {}) {
    const { headers = {}, ...rest } = opts;
    return request(urlPath, {
      method: 'POST',
      ...rest,
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(data).toString()
    });
  }

  // 走真实的分片协议上传一个文件，返回 complete 的 JSON
  async function uploadFile(dirPath, name, content) {
    const buf = Buffer.from(content);
    const initRes = await jsonPost('/api/upload/init', { path: dirPath, name, size: buf.length });
    const info = await initRes.json();
    assert.equal(initRes.status, 200, JSON.stringify(info));
    assert.equal(info.ok, true);
    const chunk = info.chunkSize;
    const total = Math.max(1, Math.ceil(buf.length / chunk));
    for (let i = 0; i < total; i++) {
      const part = buf.subarray(i * chunk, Math.min((i + 1) * chunk, buf.length));
      const res = await request(`/api/upload/chunk?id=${info.id}&index=${i}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: part
      });
      const text = await res.text();
      assert.equal(res.status, 200, text);
    }
    const doneRes = await jsonPost('/api/upload/complete', { id: info.id });
    const done = await doneRes.json();
    assert.equal(doneRes.status, 200, JSON.stringify(done));
    return done;
  }

  await t.test('未登录页、静态资源与响应头', async () => {
    let res = await request('/healthz', { anonymous: true });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);

    res = await request('/static/style.css', { anonymous: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/css/);
    assert.match(res.headers.get('cache-control'), /max-age=600/);
    assert.equal(res.headers.get('vary'), 'Accept-Encoding');
    const etag = res.headers.get('etag');
    assert.ok(etag);
    assert.ok((await res.text()).includes('.icon-sprite'));

    res = await request('/static/style.css', { anonymous: true, headers: { 'if-none-match': `"other", ${etag}` } });
    assert.equal(res.status, 304);
    await res.text();

    res = await request('/static/style.css', { anonymous: true, headers: { 'accept-encoding': 'gzip' } });
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    assert.ok((await res.arrayBuffer()).byteLength > 100);

    res = await request('/', { anonymous: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const loginHtml = await res.text();
    assert.ok(loginHtml.includes('欢迎回来'));
    assert.ok(loginHtml.includes('<symbol id="i-cloud"'));
    assert.ok(loginHtml.includes('<use href="#i-cloud"/>'));

    res = await request('/does-not-exist', { anonymous: true });
    assert.equal(res.status, 404);
    await res.text();

    // 跨站来源的表单/JSON 写请求被拒绝
    res = await jsonPost('/api/delete', { path: 'x' }, { anonymous: true, headers: { origin: 'http://evil.example' } });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).ok, false);
    res = await jsonPost('/api/delete', { path: 'x' }, { anonymous: true, headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(res.status, 403);
    await res.text();

    res = await jsonPost('/api/delete', { path: 'x' }, { anonymous: true });
    assert.equal(res.status, 401);
    await res.text();

    // 畸形的百分号编码不应该把请求打成 500
    res = await request('/login', {
      method: 'POST',
      anonymous: true,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'user=%E0%A4%A&pwd=x'
    });
    assert.notEqual(res.status, 500);
    await res.text();
  });

  await t.test('注册、登录与会话 Cookie', async () => {
    let res = await formPost('/register', { user: 'alice', pwd: 'secret123' }, { anonymous: true });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/login?msg=registered');
    await res.text();

    res = await formPost('/register', { user: 'alice', pwd: 'secret123' }, { anonymous: true });
    assert.equal(res.status, 400);
    assert.ok((await res.text()).includes('账号已存在'));

    res = await formPost('/login', { user: 'alice', pwd: 'wrong-password' }, { anonymous: true });
    assert.equal(res.status, 401);
    assert.equal(cookie, '');
    await res.text();

    res = await formPost('/login', { user: 'alice', pwd: 'secret123' }, { anonymous: true });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/');
    assert.match(res.headers.get('set-cookie'), /HttpOnly/);
    assert.match(res.headers.get('set-cookie'), /SameSite=Lax/);
    absorb(res);
    assert.match(cookie, /^sid=.+/);
    await res.text();

    res = await request('/');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('data-user="alice"'));
    assert.ok(html.includes('id="fileInp"'));

    res = await request('/shares');
    assert.equal(res.status, 200);
    await res.text();
  });

  await t.test('新建文件夹与分片上传完整性', async () => {
    let res = await formPost('/api/mkdir', { name: 'docs', path: '' });
    assert.equal(res.status, 303);
    assert.ok(res.headers.get('location').includes('ok=mkdir'));
    await res.text();

    res = await request('/?path=docs');
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes('这个文件夹还是空的'));

    res = await jsonPost('/api/upload/init', { path: '', name: '../evil.txt', size: 1 });
    assert.equal(res.status, 400);
    await res.text();
    res = await jsonPost('/api/upload/init', { path: '', name: 'evil.exe', size: 1 });
    assert.equal(res.status, 400);
    await res.text();

    const content = '0123456789';
    res = await jsonPost('/api/upload/init', { path: '', name: 'hello.txt', size: content.length });
    assert.equal(res.status, 200);
    const init = await res.json();
    assert.equal(init.ok, true);
    assert.equal(init.chunkSize, 4);
    assert.match(init.id, /^[0-9a-f]{24}$/);

    async function chunk(index, text) {
      return request(`/api/upload/chunk?id=${init.id}&index=${index}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: text
      });
    }

    // 乱序上传：先写第 0、2 片。第 2 片会把稀疏文件扩展到完整长度，
    // 但第 1 片缺失时仍然不能通过完成校验。
    res = await chunk(0, '0123');
    assert.equal(res.status, 200);
    await res.text();
    res = await chunk(2, '89');
    assert.equal(res.status, 200);
    await res.text();

    res = await jsonPost('/api/upload/complete', { id: init.id });
    assert.equal(res.status, 400);
    let body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.missing, 1);

    res = await chunk(3, 'xx');
    assert.equal(res.status, 400);
    body = await res.json();
    assert.equal(body.fatal, true);

    res = await chunk(1, '4567');
    assert.equal(res.status, 200);
    await res.text();
    res = await jsonPost('/api/upload/complete', { id: init.id });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.name, 'hello.txt');

    res = await jsonPost('/api/upload/complete', { id: init.id });
    assert.equal(res.status, 400);
    await res.text();

    const userDir = path.join(dataDir, 'files', '1-alice');
    assert.equal(fs.readFileSync(path.join(userDir, 'hello.txt'), 'utf8'), content);

    // 下载与在线预览
    res = await request('/api/download?path=hello.txt');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.equal(res.headers.get('content-disposition'), `attachment; filename="hello.txt"; filename*=UTF-8''hello.txt`);
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    const etag = res.headers.get('etag');
    assert.ok(etag);
    assert.equal(await res.text(), content);

    res = await request('/api/raw?path=hello.txt');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/plain/);
    assert.match(res.headers.get('content-disposition'), /^inline;/);
    await res.text();

    res = await request('/api/raw?path=hello.txt', { headers: { range: 'bytes=2-5' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(res.headers.get('content-length'), '4');
    assert.equal(await res.text(), '2345');

    res = await request('/api/raw?path=hello.txt', { headers: { range: 'bytes=-3' } });
    assert.equal(res.status, 206);
    assert.equal(await res.text(), '789');

    res = await request('/api/raw?path=hello.txt', { headers: { range: 'bytes=99-' } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */10');
    await res.text();

    res = await request('/api/raw?path=hello.txt', { headers: { 'if-none-match': `"nope", ${etag}` } });
    assert.equal(res.status, 304);
    await res.text();

    res = await request('/api/raw?path=hello.txt', { method: 'HEAD' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-length'), '10');
    assert.equal(await res.text(), '');

    res = await request('/api/raw?path=..%2F..%2Flib%2Fconfig.js');
    assert.equal(res.status, 400);
    await res.text();

    // 重名自动加 (1)；空文件也能正常上传
    let done = await uploadFile('', 'hello.txt', 'again');
    assert.equal(done.name, 'hello (1).txt');
    done = await uploadFile('docs', 'empty.txt', '');
    assert.equal(done.name, 'empty.txt');
    assert.equal(fs.statSync(path.join(userDir, 'docs', 'empty.txt')).size, 0);
    await uploadFile('docs', 'note.txt', 'note-content');
  });

  await t.test('外链分享、范围下载、撤销与失效', async () => {
    let res = await jsonPost('/api/share', { path: 'hello.txt', expire: 24 });
    assert.equal(res.status, 200);
    const share = await res.json();
    assert.equal(share.ok, true);
    assert.equal(share.url, `${base}/s/${share.token}`);
    assert.ok(share.expiresAt > Date.now());

    res = await request(`/s/${share.token}`, { anonymous: true });
    assert.equal(res.status, 200);
    let page = await res.text();
    assert.ok(page.includes('hello.txt'));
    assert.ok(page.includes('在线预览'));
    assert.ok(page.includes('<symbol id="i-download"'));

    res = await request(`/s/${share.token}/raw`, { anonymous: true });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '0123456789');

    res = await request(`/s/${share.token}/download`, { anonymous: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /^attachment;/);
    await res.text();

    res = await jsonPost('/api/share', { path: 'docs', expire: 0 });
    const dirShare = await res.json();
    assert.equal(dirShare.ok, true);

    res = await request(`/s/${dirShare.token}`, { anonymous: true });
    assert.equal(res.status, 200);
    page = await res.text();
    assert.ok(page.includes('note.txt'));
    assert.ok(page.includes('empty.txt'));

    res = await request(`/s/${dirShare.token}/raw?p=note.txt`, { anonymous: true });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'note-content');

    res = await request(`/s/${dirShare.token}?p=..%2F..`, { anonymous: true });
    assert.equal(res.status, 404);
    assert.ok((await res.text()).includes('链接不可用'));

    res = await request('/s/not-a-real-token', { anonymous: true });
    assert.equal(res.status, 404);
    await res.text();

    res = await request('/shares');
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes(share.token));

    res = await jsonPost('/api/share/revoke', { token: share.token });
    assert.equal(res.status, 200);
    await res.text();
    res = await request(`/s/${share.token}`, { anonymous: true });
    assert.equal(res.status, 404);
    assert.ok((await res.text()).includes('链接不可用'));

    // 分享目标被删除后应显示"链接不可用"，而不是一个能打开的空壳页面
    await uploadFile('', 'gone.txt', 'bye');
    res = await jsonPost('/api/share', { path: 'gone.txt', expire: 0 });
    const goneShare = await res.json();
    res = await jsonPost('/api/delete', { path: 'gone.txt' });
    assert.equal(res.status, 200);
    await res.text();
    res = await request(`/s/${goneShare.token}`, { anonymous: true });
    assert.equal(res.status, 404);
    assert.ok((await res.text()).includes('链接不可用'));

    res = await jsonPost('/api/share/revoke', { token: dirShare.token });
    await res.text();
  });

  await t.test('头像上传与公开访问', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
    let res = await request('/api/avatar', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: png
    });
    assert.equal(res.status, 200);
    const info = await res.json();
    assert.equal(info.ok, true);
    assert.match(info.url, /^\/avatars\/1\/[a-z0-9]+\.png$/);

    res = await request(info.url, { anonymous: true });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.match(res.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);

    res = await request('/api/avatar', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('not an image at all')
    });
    assert.equal(res.status, 400);
    await res.text();

    res = await request('/');
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes(info.url));
  });

  await t.test('超过请求体上限返回 413，连接仍可用', async () => {
    const big = JSON.stringify({ path: 'x', pad: 'a'.repeat(300 * 1024) });
    const res = await request('/api/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big
    });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).ok, false);

    const health = await request('/healthz', { anonymous: true });
    assert.equal(health.status, 200);
    await health.text();
  });

  await t.test('登录限流：默认不信任可伪造的 X-Forwarded-For', async () => {
    let limited = false;
    for (let i = 0; i < 45; i++) {
      const res = await formPost('/login', { user: 'nobody', pwd: 'wrong-password' }, {
        anonymous: true,
        headers: { 'x-forwarded-for': `203.0.113.${i}` }
      });
      const text = await res.text();
      if (res.status === 429) { limited = true; break; }
      assert.equal(res.status, 401, text.slice(0, 120));
    }
    assert.equal(limited, true);

    const res = await formPost('/login', { user: 'alice', pwd: 'secret123' }, {
      anonymous: true,
      headers: { 'x-forwarded-for': '198.51.100.77' }
    });
    assert.equal(res.status, 429);
    await res.text();
  });
});
