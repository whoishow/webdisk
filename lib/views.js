'use strict';

const F = require('./files');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function fmtTime(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ------------------------------------------------------------ 图标 */

// 图标只存路径，页面里定义一次 <symbol> 精灵图，列表每行用 <use> 引用，
// 避免每个按钮都重复内联一整段 SVG 路径（条目多时页面体积可以小一个量级）。
const ICON_BODY = {
  cloud: '<path d="M17.4 18.5a4.3 4.3 0 0 0 .36-8.58A5.9 5.9 0 0 0 6.3 9.1 3.7 3.7 0 0 0 6.6 18.5h10.8Z"/>',
  folder: '<path d="M3.2 7.6A2.4 2.4 0 0 1 5.6 5.2h3.1c.6 0 1.2.24 1.6.68l1.5 1.62h6.6a2.4 2.4 0 0 1 2.4 2.4v6.5a2.4 2.4 0 0 1-2.4 2.4H5.6a2.4 2.4 0 0 1-2.4-2.4V7.6Z"/>',
  upload: '<path d="M12 16V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  search: '<circle cx="11" cy="11" r="6.2"/><path d="m16 16 3.6 3.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  link: '<path d="M10 13.6a3.6 3.6 0 0 0 5.1 0l2.9-2.9a3.6 3.6 0 0 0-5.1-5.1l-1.1 1.1"/><path d="M14 10.4a3.6 3.6 0 0 0-5.1 0l-2.9 2.9a3.6 3.6 0 0 0 5.1 5.1l1.1-1.1"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.4"/><path d="M6.5 15H5.4A1.4 1.4 0 0 1 4 13.6V5.4A1.4 1.4 0 0 1 5.4 4h8.2A1.4 1.4 0 0 1 15 5.4v1.1"/>',
  download: '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4 19h16"/>',
  eye: '<path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.6"/>',
  trash: '<path d="M4 7h16"/><path d="M9.5 7V5.4A1.4 1.4 0 0 1 10.9 4h2.2a1.4 1.4 0 0 1 1.4 1.4V7"/><path d="M6.5 7l.8 11.2A1.8 1.8 0 0 0 9.1 20h5.8a1.8 1.8 0 0 0 1.8-1.8L17.5 7"/>',
  logout: '<path d="M15 5.5V4.8A1.8 1.8 0 0 0 13.2 3H5.8A1.8 1.8 0 0 0 4 4.8v14.4A1.8 1.8 0 0 0 5.8 21h7.4a1.8 1.8 0 0 0 1.8-1.8v-.7"/><path d="M10 12h10"/><path d="m17 8.6 3.4 3.4-3.4 3.4"/>',
  arrow: '<path d="M14.5 6 8.5 12l6 6"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.6"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
  clock: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.6V12l3 1.8"/>',

  // 文件类型图标（统一 24 格、1.7 描边）
  file: '<path d="M6.6 3.6h6.9l4.4 4.4v11.5c0 .9-.7 1.6-1.6 1.6H6.6c-.9 0-1.6-.7-1.6-1.6V5.2c0-.9.7-1.6 1.6-1.6Z"/><path d="M13.5 3.6v4.4h4.4"/>',
  doc: '<path d="M6.6 3.6h6.9l4.4 4.4v11.5c0 .9-.7 1.6-1.6 1.6H6.6c-.9 0-1.6-.7-1.6-1.6V5.2c0-.9.7-1.6 1.6-1.6Z"/><path d="M13.5 3.6v4.4h4.4"/><path d="M8.7 12.7h6.6M8.7 16.2h4.4"/>',
  pdf: '<path d="M6.6 3.6h6.9l4.4 4.4v11.5c0 .9-.7 1.6-1.6 1.6H6.6c-.9 0-1.6-.7-1.6-1.6V5.2c0-.9.7-1.6 1.6-1.6Z"/><path d="M13.5 3.6v4.4h4.4"/><path d="M8.6 16.6c2.4-3 4.8-3 7.2 0"/><path d="M8.6 12.7h4.2"/>',
  img: '<rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2.4"/><circle cx="8.9" cy="9.7" r="1.5"/><path d="m4.6 17.4 4.5-4.5 3.1 3.1 2.5-2.5 4.7 4.7"/>',
  vid: '<rect x="3.6" y="5.2" width="16.8" height="13.6" rx="2.4"/><path d="M10.7 9.4 15 12l-4.3 2.6Z" fill="currentColor" stroke="none"/>',
  aud: '<path d="M9.4 17.1V6.5l8.3-1.6v10.7"/><circle cx="7" cy="17.5" r="2.4"/><circle cx="15.3" cy="15.9" r="2.4"/>',
  xls: '<rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2"/><path d="M3.6 9.5h16.8M3.6 14.4h16.8M9.2 4.6v14.8M14.8 4.6v14.8"/>',
  ppt: '<rect x="3.6" y="4.4" width="16.8" height="11.2" rx="1.8"/><path d="M12 15.6v3.6M8.4 19.6h7.2"/><path d="m7.4 12 2.8-2.9 2.3 2.2 3.7-3.4"/>',
  zip: '<path d="M6 3.6h12A1.4 1.4 0 0 1 19.4 5v14a1.4 1.4 0 0 1-1.4 1.4H6A1.4 1.4 0 0 1 4.6 19V5A1.4 1.4 0 0 1 6 3.6Z"/><path d="M10.4 3.6v2.1M10.4 7.8v2.1M10.4 12v2.1"/><rect x="9" y="15.8" width="2.9" height="3.4" rx=".8"/>',
  code: '<path d="m8.4 8.7-3.9 3.3 3.9 3.3M15.6 8.7l3.9 3.3-3.9 3.3"/><path d="m13.3 6.4-2.6 11.2"/>',
  txt: '<path d="M5 7h14M5 11.6h14M5 16.2h9.4M5 20.8h5.2"/>',
  book: '<path d="M4.6 5.8a2 2 0 0 1 2-2H11v15.4H6.6a2 2 0 0 0-2 2Z"/><path d="M19.4 5.8a2 2 0 0 0-2-2H13v15.4h4.4a2 2 0 0 1 2 2Z"/>',
  apk: '<path d="m12 3.8 7.5 4.3v7.8L12 20.2 4.5 15.9V8.1Z"/><path d="m4.5 8.1 7.5 4.3 7.5-4.3M12 12.4v7.8"/>'
};
ICON_BODY.epub = ICON_BODY.book;

const ICON = Object.fromEntries(Object.keys(ICON_BODY).map((name) => [
  name,
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="#i-${name}"/></svg>`
]));

const SPRITE = `<svg class="icon-sprite" aria-hidden="true" focusable="false">${Object.entries(ICON_BODY)
  .map(([name, body]) => `<symbol id="i-${name}" viewBox="0 0 24 24">${body}</symbol>`).join('')}</svg>`;

/* 文件类型徽标：确定性的色块 + 后缀，比 emoji 在各种设备上更整齐 */
const TYPE_MAP = {
  jpg: 'img', jpeg: 'img', png: 'img', gif: 'img', webp: 'img', bmp: 'img', ico: 'img', svg: 'img',
  mp4: 'vid', mkv: 'vid', mov: 'vid', webm: 'vid', avi: 'vid',
  mp3: 'aud', wav: 'aud', flac: 'aud', m4a: 'aud', ogg: 'aud',
  pdf: 'pdf',
  doc: 'doc', docx: 'doc',
  txt: 'txt', md: 'txt', log: 'txt', ini: 'txt',
  csv: 'xls', xls: 'xls', xlsx: 'xls',
  ppt: 'ppt', pptx: 'ppt',
  zip: 'zip', rar: 'zip', '7z': 'zip', tar: 'zip', gz: 'zip',
  json: 'code', xml: 'code', yml: 'code', yaml: 'code', js: 'code', html: 'code', css: 'code',
  apk: 'apk', epub: 'epub'
};

const KIND_LABEL = {
  img: '图片', vid: '视频', aud: '音频', pdf: 'PDF', doc: '文档',
  txt: '文本', xls: '表格', ppt: '演示文稿', zip: '压缩包',
  code: '代码', apk: '安装包', epub: '电子书', file: '文件'
};

function badge(entry) {
  if (entry.isDir) {
    return `<span class="ft ft-dir">${ICON.folder}</span>`;
  }
  const cat = TYPE_MAP[F.extOf(entry.name)] || 'file';
  return `<span class="ft ft-${cat}">${ICON[cat] || ICON.file}</span>`;
}

function kindText(name) {
  const cat = TYPE_MAP[F.extOf(name)] || 'file';
  return KIND_LABEL[cat] || '文件';
}

/* ------------------------------------------------------------ 骨架 */

function head(title) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#f4f6f9">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/static/style.css">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%235b87c5'/%3E%3Cpath d='M9 21.5h13a4 4 0 0 0-.7-7.9 5.4 5.4 0 0 0-10.2-1A3.6 3.6 0 0 0 9 21.5Z' fill='none' stroke='%23fff' stroke-width='1.8' stroke-linejoin='round'/%3E%3C/svg%3E">
</head>`;
}

const REPO_URL = 'https://github.com/whoishow/webdisk';

const LOGO = `<span class="logo-mark">${ICON.cloud}</span>`;

const SERVER_LINK = `<a class="gh-link" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">${ICON.download}<span>下载服务端</span></a>`;

function topbar(user, opts = {}) {
  return `<header class="topbar">
    <a class="brand" href="/">
      ${LOGO}
      <span class="brand-text"><strong>howdisk</strong></span>
    </a>
    <nav class="topnav">
      ${opts.back ? `<a class="nav-link" href="${esc(opts.back)}">${opts.backLabel || '返回网盘'}</a>` : `<a class="nav-link" href="/shares">我的分享</a>`}
      ${user ? `<span class="nav-sep"></span>
      <label class="avatar" title="点击更换头像">
        <img id="avatarImg" src="${esc(avatarUrl(user))}" alt="头像">
        <span class="avatar-mask">更换</span>
        <input type="file" id="avatarInput" accept="image/*" hidden>
      </label>
      <span class="uname">${esc(user.username)}</span>
      <a class="nav-link nav-quiet" href="/logout" title="退出登录">${ICON.logout}<span>退出</span></a>` : ''}
    </nav>
  </header>`;
}

/* ------------------------------------------------------------ 登录 / 注册 */

function loginPage({ tip = '', tab = 'login' } = {}) {
  const isReg = tab === 'reg';
  const tipHtml = tip
    ? `<div class="note ${tip.type === 'ok' ? 'note-ok' : 'note-err'}">${esc(tip.text)}</div>`
    : '';

  return `${head(isReg ? '注册 - howdisk' : '登录 - howdisk')}
<body class="auth">
${SPRITE}
<div class="auth-card">
    <div class="auth-head">
        ${LOGO}
        <span class="auth-word">howdisk</span>
        <h1>${isReg ? '创建账号' : '欢迎回来'}</h1>
        <p>${isReg ? '注册后即可拥有自己的私有空间' : '登录后管理你的文件和分享'}</p>
    </div>
    ${tipHtml}
    ${isReg ? `
    <form class="auth-form" method="post" action="/register">
        <label class="field"><span>账号</span><input name="user" required maxlength="20" placeholder="2-20 位字母、数字或中文" autocomplete="username"></label>
        <label class="field"><span>密码</span><input type="password" name="pwd" required minlength="4" maxlength="64" placeholder="4-64 位" autocomplete="new-password"></label>
        <button class="btn btn-primary btn-block" name="register" value="1">注册</button>
    </form>
    <div class="auth-foot">已有账号？<a href="/login">去登录</a></div>` : `
    <form class="auth-form" method="post" action="/login">
        <label class="field"><span>账号</span><input name="user" required maxlength="20" placeholder="请输入账号" autocomplete="username"></label>
        <label class="field"><span>密码</span><input type="password" name="pwd" required maxlength="64" placeholder="请输入密码" autocomplete="current-password"></label>
        <button class="btn btn-primary btn-block" name="login" value="1">登录</button>
    </form>
    <div class="auth-foot">还没有账号？<a href="/register">立即注册</a></div>`}
    <div class="auth-repo">${SERVER_LINK}</div>
</div>
</body>
</html>`;
}

/* ------------------------------------------------------------ 主界面 */

function avatarUrl(user) {
  return user && user.avatar ? `/avatars/${user.id}/${encodeURIComponent(user.avatar)}` : '/static/avatar-default.svg';
}

function crumbs(rel, rootLabel, baseHref) {
  const parts = rel ? rel.split('/') : [];
  const out = [`<a href="${baseHref}">${esc(rootLabel)}</a>`];
  let acc = '';
  parts.forEach((p, i) => {
    acc = acc ? `${acc}/${p}` : p;
    const q = acc.split('/').map(encodeURIComponent).join('/');
    const href = baseHref === '/' ? `/?path=${q}` : `${baseHref}?p=${q}`;
    out.push(i === parts.length - 1
      ? `<span class="crumb-current">${esc(p)}</span>`
      : `<a href="${href}">${esc(p)}</a>`);
  });
  return out.join('<span class="crumb-sep">/</span>');
}

function itemRow(e, curPath) {
  const nextPath = curPath ? `${curPath}/${e.name}` : e.name;
  const q = nextPath.split('/').map(encodeURIComponent).join('/');
  const name = esc(e.name);
  const p = esc(nextPath);
  const kind = e.isDir ? '文件夹' : kindText(e.name);

  const nameCell = e.isDir
    ? `<a class="name name-dir" href="/?path=${q}">${name}</a>`
    : `<span class="name">${name}</span>`;

  const actions = e.isDir
    ? `<button class="act" data-act="share" data-path="${p}" data-name="${name}" data-dir="1" aria-label="分享 ${name}">${ICON.link}<span>分享</span></button>
       <button class="act act-danger" data-act="del" data-path="${p}" data-name="${name}" data-dir="1" aria-label="删除 ${name}">${ICON.trash}<span>删除</span></button>`
    : `${F.canInline(e.name) ? `<a class="act" href="/api/raw?path=${q}" target="_blank" rel="noopener" aria-label="预览 ${name}">${ICON.eye}<span>预览</span></a>` : ''}
       <a class="act" href="/api/download?path=${q}" aria-label="下载 ${name}">${ICON.download}<span>下载</span></a>
       <button class="act" data-act="share" data-path="${p}" data-name="${name}" aria-label="分享 ${name}">${ICON.link}<span>分享</span></button>
       <button class="act act-danger" data-act="del" data-path="${p}" data-name="${name}" aria-label="删除 ${name}">${ICON.trash}<span>删除</span></button>`;

  return `<div class="row" data-name="${esc(e.name.toLowerCase())}">
    <div class="cell-name">
      ${badge(e)}
      <div class="name-wrap">
        ${nameCell}
        <span class="meta">${esc(kind)}</span>
      </div>
    </div>
    <div class="cell-size">${e.isDir ? '—' : F.fmtSize(e.size)}</div>
    <div class="cell-actions">${actions}</div>
  </div>`;
}

function appPage({ user, curPath, entries, chunkSize, flash = '' }) {
  const listHtml = entries.length
    ? entries.map((e) => itemRow(e, curPath)).join('\n')
    : '';

  return `${head((curPath ? `/${curPath}` : '全部文件') + ' - howdisk')}
<body class="app" data-path="${esc(curPath)}" data-user="${esc(user.username)}" data-chunk="${chunkSize}">
${SPRITE}
<div class="shell">
    ${topbar(user)}
    ${flash ? `<div class="note note-ok">${esc(flash)}</div>` : ''}

    <main class="panel">
        <div class="panel-head">
            <nav class="crumbs">${crumbs(curPath, '全部文件', '/')}</nav>
            <span class="count">${entries.length} 项</span>
        </div>

        <section class="drop" id="dropZone">
            <div class="drop-main">
                <span class="drop-ico">${ICON.upload}</span>
                <div class="drop-text">
                    <strong>拖拽文件到这里上传</strong>
                    <span>图片、文档、压缩包、音视频均可，单文件建议 ≤ 500MB</span>
                </div>
            </div>
            <div class="drop-actions">
                <input type="file" id="fileInp" multiple hidden>
                <label for="fileInp" class="btn btn-ghost">选择文件</label>
                <button class="btn btn-primary" id="upBtn">开始上传</button>
            </div>
            <div class="upload-status" id="tip" hidden></div>
            <div class="progress" id="prog"><div class="bar" id="progBar"></div></div>
        </section>

        <div class="toolbar">
            <details class="newfolder">
                <summary class="btn btn-ghost">${ICON.plus}<span>新建文件夹</span></summary>
                <form method="post" action="/api/mkdir">
                    <input type="hidden" name="path" value="${esc(curPath)}">
                    <input name="name" required maxlength="180" placeholder="文件夹名称" autocomplete="off" aria-label="文件夹名称">
                    <button class="btn btn-primary">创建</button>
                </form>
            </details>
            <div class="search">
                ${ICON.search}
                <input id="searchInp" type="search" placeholder="在当前目录搜索" autocomplete="off" aria-label="在当前目录搜索">
            </div>
        </div>

        <div class="list">
            ${entries.length ? `<div class="list-head">
                <span>名称</span><span>大小</span><span>操作</span>
            </div>` : ''}
            <div id="fileList">${listHtml}</div>
            <div class="empty" id="emptyTip" ${entries.length ? 'hidden' : ''}>
                <span class="empty-ico">${ICON.folder}</span>
                <strong>${curPath ? '这个文件夹还是空的' : '还没有文件'}</strong>
                <span>把文件拖到上方虚线框，或点「选择文件」开始上传</span>
            </div>
            <div class="empty" id="searchEmpty" hidden>
                <span class="empty-ico">${ICON.search}</span>
                <strong>没有匹配的文件</strong>
                <span>换个关键词试试</span>
            </div>
        </div>
    </main>
</div>

<div class="modal-mask" id="shareModal" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="shareTitle" aria-describedby="shareHint">
        <div class="modal-head">
            <h3 id="shareTitle">创建分享链接</h3>
            <p id="shareName" class="modal-file"></p>
        </div>
        <div class="modal-body">
            <div class="modal-label">有效期</div>
            <div class="chips" id="shareExpire">
                <label><input type="radio" name="expire" value="24"><span>1 天</span></label>
                <label><input type="radio" name="expire" value="168" checked><span>7 天</span></label>
                <label><input type="radio" name="expire" value="720"><span>30 天</span></label>
                <label><input type="radio" name="expire" value="0"><span>永久</span></label>
            </div>
            <div class="share-result" id="shareResult" hidden>
                <input id="shareUrl" readonly aria-label="分享链接">
                <button class="btn btn-ghost" id="shareCopy">复制</button>
            </div>
            <div class="modal-hint" id="shareHint">生成后把链接发给别人，对方无需登录即可预览和下载。</div>
        </div>
        <div class="modal-foot">
            <button class="btn btn-ghost" id="shareClose">关闭</button>
            <button class="btn btn-primary" id="shareCreate">生成链接</button>
        </div>
    </div>
</div>

<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script src="/static/app.js"></script>
</body>
</html>`;
}

/* ------------------------------------------------------------ 我的分享 */

function sharesPage({ user, list, origin = '' }) {
  const rows = list.length ? list.map((s) => {
    const url = `${origin}/s/${s.token}`;
    return `<div class="row">
    <div class="cell-name">
      ${badge({ name: s.name, isDir: s.isDir })}
      <div class="name-wrap">
        <span class="name">${esc(s.name)}</span>
        <span class="meta">${s.isDir ? '文件夹' : kindText(s.name)}</span>
      </div>
    </div>
    <div class="cell-size"><span class="pill">${s.expiresAt ? '至 ' + esc(fmtTime(s.expiresAt)) : '永久'}</span></div>
    <div class="cell-actions">
      <a class="act" href="/s/${esc(s.token)}" target="_blank" rel="noopener" aria-label="打开分享 ${esc(s.name)}">${ICON.eye}<span>打开</span></a>
      <button class="act" data-act="copy" data-url="${esc(url)}" aria-label="复制链接 ${esc(s.name)}">${ICON.copy}<span>复制链接</span></button>
      <button class="act act-danger" data-act="revoke" data-token="${esc(s.token)}" aria-label="取消分享 ${esc(s.name)}">${ICON.trash}<span>取消</span></button>
    </div>
  </div>`;
  }).join('\n') : '';

  return `${head('我的分享 - howdisk')}
<body class="app" data-page="shares">
${SPRITE}
<div class="shell">
    ${topbar(user, { back: '/', backLabel: '返回网盘' })}
    <main class="panel">
        <div class="panel-head">
            <h1 class="panel-title">我的分享</h1>
            <span class="count">${list.length} 条有效链接</span>
        </div>
        <div class="list">
            <div class="list-head"><span>名称</span><span>有效期</span><span>操作</span></div>
            <div id="fileList">${rows}</div>
            ${list.length ? '' : `<div class="empty">
                <span class="empty-ico">${ICON.link}</span>
                <strong>还没有分享</strong>
                <span>在文件列表点「分享」，就能生成一条免登录访问的链接</span>
            </div>`}
        </div>
    </main>
    <footer class="foot">链接随时可以在这里取消，取消后立即失效</footer>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script src="/static/app.js"></script>
</body>
</html>`;
}

/* ------------------------------------------------------------ 公开分享页 */

function sharePage({ share, entries, rel, expired = false, notFound = false, origin }) {
  if (notFound || expired) {
    return `${head('分享不可用')}
<body class="auth">
${SPRITE}
<div class="auth-card auth-card-sm">
    <div class="auth-head">
        ${LOGO}
        <span class="auth-word">howdisk</span>
        <h1>链接不可用</h1>
        <p>${notFound ? '分享不存在或已被取消' : '分享链接已过期'}</p>
    </div>
    <a class="btn btn-primary btn-block" href="/">前往网盘</a>
    <div class="auth-meta">${ICON.lock}<span>如有疑问，请联系分享者重新生成</span></div>
</div>
</body>
</html>`;
  }

  const parentRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  const base = `/s/${encodeURIComponent(share.token)}`;
  let body;

  if (share.isDir) {
    const rows = entries.map((e) => {
      const p = rel ? `${rel}/${e.name}` : e.name;
      const q = p.split('/').map(encodeURIComponent).join('/');
      if (e.isDir) {
        return `<div class="row">
      <div class="cell-name">
        ${badge(e)}
        <div class="name-wrap"><a class="name name-dir" href="${base}?p=${q}">${esc(e.name)}</a><span class="meta">文件夹</span></div>
      </div>
      <div class="cell-size">—</div>
      <div class="cell-actions"><a class="act" href="${base}?p=${q}" aria-label="进入 ${esc(e.name)}">${ICON.arrow}<span>进入</span></a></div>
    </div>`;
      }
      return `<div class="row">
      <div class="cell-name">
        ${badge(e)}
        <div class="name-wrap"><span class="name">${esc(e.name)}</span><span class="meta">${esc(kindText(e.name))}</span></div>
      </div>
      <div class="cell-size">${F.fmtSize(e.size)}</div>
      <div class="cell-actions">
        ${F.canInline(e.name) ? `<a class="act" href="${base}/raw?p=${q}" target="_blank" rel="noopener" aria-label="预览 ${esc(e.name)}">${ICON.eye}<span>预览</span></a>` : ''}
        <a class="act" href="${base}/download?p=${q}" aria-label="下载 ${esc(e.name)}">${ICON.download}<span>下载</span></a>
      </div>
    </div>`;
    }).join('\n');

    body = `<div class="panel share-panel">
      ${rel ? `<a class="back" href="${base}?p=${encodeURIComponent(parentRel)}">${ICON.arrow}<span>返回上级</span></a>` : ''}
      <div class="panel-head">
        <nav class="crumbs">${crumbs(rel, share.name, base)}</nav>
        <span class="count">${entries.length} 项</span>
      </div>
      <div class="list">
        <div class="list-head"><span>名称</span><span>大小</span><span>操作</span></div>
        ${rows || `<div class="empty"><span class="empty-ico">${ICON.folder}</span><strong>这个文件夹是空的</strong><span>分享者还没有放入文件</span></div>`}
      </div>
    </div>`;
  } else {
    const isImg = /^(jpg|jpeg|png|gif|webp|bmp)$/i.test(F.extOf(share.name));
    body = `<div class="panel share-file">
      <div class="share-file-top">
        ${badge({ name: share.name })}
        <div class="share-file-name">${esc(share.name)}</div>
        <div class="share-file-meta">
          <span>${F.fmtSize(share.size)}</span><span class="sep">/</span>
          <span>${share.expiresAt ? '有效期至 ' + esc(fmtTime(share.expiresAt)) : '长期有效'}</span>
        </div>
        <div class="share-file-actions">
          <a class="btn btn-primary" href="${base}/download">${ICON.download}<span>下载文件</span></a>
          ${F.canInline(share.name) ? `<a class="btn btn-ghost" href="${base}/raw" target="_blank" rel="noopener">${ICON.eye}<span>在线预览</span></a>` : ''}
        </div>
      </div>
      ${isImg ? `<div class="share-preview"><img src="${base}/raw" alt="${esc(share.name)}" loading="lazy"></div>` : ''}
    </div>`;
  }

  return `${head(share.name + ' - 文件分享')}
<body class="share-body">
${SPRITE}
<div class="shell shell-narrow">
    <header class="share-head">
        <a class="brand" href="/">
            ${LOGO}
            <span class="brand-text"><strong>howdisk</strong></span>
        </a>
        <div class="share-head-actions">
            <span class="share-badge">${ICON.lock}<span>只读链接</span></span>
            ${SERVER_LINK}
        </div>
    </header>
    ${body}
    <footer class="foot"><a href="/">howdisk</a></footer>
</div>
</body>
</html>`;
}

/* ------------------------------------------------------------ 错误页 */

function errorPage(code, message) {
  return `${head('出错了')}
<body class="auth">
${SPRITE}
<div class="auth-card auth-card-sm">
    <div class="auth-head">
        ${LOGO}
        <span class="auth-word">howdisk</span>
        <h1>${esc(code)}</h1>
        <p>${esc(message || '页面出错了')}</p>
    </div>
    <a class="btn btn-primary btn-block" href="/">返回首页</a>
</div>
</body>
</html>`;
}

module.exports = { loginPage, appPage, sharesPage, sharePage, errorPage, avatarUrl, esc, fmtTime };
