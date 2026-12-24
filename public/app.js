/* howdisk - 前端交互（原生 JS，无依赖） */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var body = document.body;
  var PAGE = body.dataset.page || 'app';
  var CUR_PATH = body.dataset.path || '';
  var CHUNK = Number(body.dataset.chunk) || 2 * 1024 * 1024;
  var PARALLEL = 3;
  var toastTimer = null;

  function toast(msg) {
    var el = $('toast');
    if (!el) { alert(msg); return; }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function fmtBytes(n) {
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function postJSON(url, data, signal) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data || {}),
      signal: signal
    }).then(function (res) {
      if (res.status === 401) {
        location.href = '/login';
        throw new Error('登录已过期，请重新登录');
      }
      return res.text().then(function (text) {
        try { return JSON.parse(text); }
        catch (e) { throw new Error('服务器返回异常（' + res.status + '）：' + text.slice(0, 140)); }
      });
    });
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function toastCopied(ok) {
    toast(ok ? '链接已复制' : '复制失败，请手动复制');
  }

  /* --------------------------------------------------------- 分享 */

  var shareTarget = null;
  var shareOpener = null;

  function openShareModal(path, name) {
    shareOpener = document.activeElement;
    shareTarget = path;
    $('shareName').textContent = name;
    $('shareResult').hidden = true;
    $('shareHint').hidden = false;
    $('shareCopy').hidden = true;
    var btn = $('shareCreate');
    btn.disabled = false;
    btn.textContent = '生成链接';
    $('shareModal').hidden = false;
    btn.focus();
  }

  function closeShareModal() {
    $('shareModal').hidden = true;
    shareTarget = null;
    if (shareOpener && typeof shareOpener.focus === 'function') shareOpener.focus();
    shareOpener = null;
  }

  function bindShare() {
    var modal = $('shareModal');
    if (!modal) return;

    $('shareClose').addEventListener('click', closeShareModal);
    modal.addEventListener('click', function (e) { if (e.target === modal) closeShareModal(); });

    $('shareCreate').addEventListener('click', function () {
      if (!shareTarget) return;
      var btn = $('shareCreate');
      var picked = document.querySelector('input[name="expire"]:checked');
      btn.disabled = true;
      btn.textContent = '生成中…';

      postJSON('/api/share', { path: shareTarget, expire: Number(picked ? picked.value : 0) })
        .then(function (j) {
          if (!j.ok) throw new Error(j.msg || '生成失败');
          var input = $('shareUrl');
          input.value = j.url;
          $('shareResult').hidden = false;
          $('shareHint').hidden = true;
          $('shareCopy').hidden = false;
          btn.textContent = '已生成';
          input.focus();
          input.select();
          copyText(j.url).then(toastCopied);
        })
        .catch(function (err) {
          btn.disabled = false;
          btn.textContent = '生成链接';
          toast(err.message || '生成失败');
        });
    });

    $('shareCopy').addEventListener('click', function () {
      copyText($('shareUrl').value).then(toastCopied);
    });
  }

  /* --------------------------------------------------------- 删除 / 复制 / 取消 */

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.dataset.act;

    if (act === 'share') {
      openShareModal(btn.dataset.path, btn.dataset.name);
      return;
    }

    if (act === 'del') {
      if (btn.dataset.busy) return;
      var tip = btn.dataset.dir ? '确定删除该文件夹及其中全部内容吗？' : '确定删除该文件吗？';
      if (!confirm(tip)) return;
      btn.dataset.busy = '1';
      postJSON('/api/delete', { path: btn.dataset.path })
        .then(function (j) {
          if (!j.ok) throw new Error(j.msg || '删除失败');
          toast('已删除');
          setTimeout(function () { location.reload(); }, 200);
        })
        .catch(function (err) {
          delete btn.dataset.busy;
          toast(err.message || '删除失败');
        });
      return;
    }

    if (act === 'copy') {
      var url = btn.dataset.url;
      if (url && url.charAt(0) === '/') url = new URL(url, location.origin).href;
      copyText(url).then(toastCopied);
      return;
    }

    if (act === 'revoke') {
      if (btn.dataset.busy) return;
      if (!confirm('取消后该链接立即失效，确定吗？')) return;
      btn.dataset.busy = '1';
      postJSON('/api/share/revoke', { token: btn.dataset.token })
        .then(function (j) {
          if (!j.ok) throw new Error(j.msg || '取消失败');
          toast('已取消分享');
          setTimeout(function () { location.reload(); }, 200);
        })
        .catch(function (err) {
          delete btn.dataset.busy;
          toast(err.message || '取消失败');
        });
    }
  });

  /* --------------------------------------------------------- 头像上传 */

  function bindAvatar() {
    var input = $('avatarInput');
    if (!input) return;
    var label = input.closest('.avatar');
    var img = $('avatarImg');

    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      if (label.classList.contains('busy')) return;
      if (!/^image\//.test(file.type)) { toast('请选择图片文件'); return; }
      if (file.size > 12 * 1024 * 1024) { toast('图片太大了，请选择 12MB 以内的图片'); return; }
      label.classList.add('busy');
      resizeImage(file, 256).then(function (blob) {
        return fetch('/api/avatar', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: blob
        });
      }).then(function (res) {
        return res.json().catch(function () { throw new Error('头像上传失败（' + res.status + '）'); });
      })
        .then(function (j) {
          if (!j.ok) throw new Error(j.msg || '上传失败');
          img.src = j.url + '?t=' + Date.now();
          toast('头像已更新');
        })
        .catch(function (err) { toast(err.message || '头像上传失败'); })
        .finally(function () { label.classList.remove('busy'); });
    });
  }

  function resizeImage(file, size) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var image = new Image();
      image.onload = function () {
        try {
          var side = Math.min(image.width, image.height);
          var sx = (image.width - side) / 2;
          var sy = (image.height - side) / 2;
          var canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          var ctx = canvas.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(image, sx, sy, side, side, 0, 0, size, size);
          canvas.toBlob(function (blob) {
            URL.revokeObjectURL(url);
            blob ? resolve(blob) : reject(new Error('图片处理失败'));
          }, 'image/jpeg', 0.9);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      image.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('无法读取该图片'));
      };
      image.src = url;
    });
  }

  /* --------------------------------------------------------- 分片上传 */

  var uploading = false;
  var selectedFiles = [];

  function bindUpload() {
    var input = $('fileInp');
    if (!input) return;
    var btn = $('upBtn');
    var drop = $('dropZone');
    var tip = $('tip');

    function showSelection(files) {
      var total = files.reduce(function (s, f) { return s + f.size; }, 0);
      tip.hidden = false;
      tip.textContent = '已选择 ' + files.length + ' 个文件，共 ' + fmtBytes(total) + '，点「开始上传」';
      $('prog').classList.remove('show');
      $('progBar').style.width = '0%';
    }

    btn.addEventListener('click', function () {
      if (uploading) return;
      if (!selectedFiles.length) { toast('请先选择文件'); return; }
      startUpload(selectedFiles.slice());
    });

    input.addEventListener('change', function () {
      if (uploading) { input.value = ''; return; }
      selectedFiles = Array.prototype.slice.call(input.files || []);
      input.value = ''; // 清空后再次选择同一个文件也能触发 change
      if (!selectedFiles.length) return;
      showSelection(selectedFiles);
    });

    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) {
        e.preventDefault();
        drop.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) {
        e.preventDefault();
        if (ev === 'dragleave' && drop.contains(e.relatedTarget)) return;
        drop.classList.remove('dragover');
      });
    });
    drop.addEventListener('drop', function (e) {
      if (uploading) return;
      var files = Array.prototype.slice.call(e.dataTransfer.files || []);
      if (!files.length) return;
      selectedFiles = files;
      showSelection(files);
      startUpload(files.slice());
    });

    window.addEventListener('beforeunload', function (e) {
      if (!uploading) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  function startUpload(files) {
    uploading = true;
    var controller = new AbortController();
    var btn = $('upBtn');
    var tip = $('tip');
    var prog = $('prog');
    var bar = $('progBar');
    btn.disabled = true;
    tip.hidden = false;
    prog.classList.add('show');
    bar.style.width = '0%';

    var totalBytes = files.reduce(function (s, f) { return s + Math.max(f.size, 1); }, 0);
    var sentBytes = 0;
    var startedAt = Date.now();
    var lastPaint = 0;
    var currentName = '';
    var currentIndex = 0;
    var uploaded = 0;

    function paint() {
      var pct = Math.min(100, Math.round(sentBytes / totalBytes * 100));
      var elapsed = Math.max(0.2, (Date.now() - startedAt) / 1000);
      var speed = sentBytes / elapsed;
      bar.style.width = pct + '%';
      tip.textContent = '上传中：' + currentName + '（' + currentIndex + '/' + files.length + '）' 
        + pct + '%  ' + fmtBytes(speed) + '/s';
    }

    function bump(bytes) {
      if (controller.signal.aborted) return;
      sentBytes += bytes;
      var now = Date.now();
      if (now - lastPaint > 140) { lastPaint = now; paint(); }
    }

    (async function () {
      for (var k = 0; k < files.length; k++) {
        if (controller.signal.aborted) throw new Error('上传已取消');
        var f = files[k];
        currentName = f.name;
        currentIndex = k + 1;
        paint();
        await uploadOne(f, function (done) { bump(done); }, controller.signal);
        uploaded++;
        selectedFiles = selectedFiles.filter(function (item) { return item !== f; });
      }
      tip.textContent = '上传完成，正在更新列表…';
      bar.style.width = '100%';
      var listOk = true;
      try {
        await refreshFileList();
      } catch (err) {
        listOk = false;
      }
      uploading = false;
      btn.disabled = false;
      prog.classList.remove('show');
      bar.style.width = '0%';
      tip.textContent = listOk
        ? '上传完成，共 ' + uploaded + ' 个文件'
        : '上传完成，但列表更新失败，请刷新页面查看';
      toast(listOk ? '上传完成' : '上传完成，列表更新失败');
    })().catch(function (err) {
      controller.abort(); // 停掉仍在执行的其它分片请求
      uploading = false;
      btn.disabled = false;
      prog.classList.remove('show');
      bar.style.width = '0%';
      tip.textContent = '上传失败：' + (err.message || err);
      if (uploaded > 0) refreshFileList().catch(function () { /* 列表稍后手动刷新即可 */ });
    });
  }

  async function uploadOne(file, onBytes, signal) {
    var init = await postJSON('/api/upload/init', { path: CUR_PATH, name: file.name, size: file.size }, signal);
    if (!init.ok) throw new Error(init.msg || '初始化上传失败');

    var chunk = init.chunkSize || CHUNK;
    var total = Math.max(1, Math.ceil(file.size / chunk));
    var next = 0;

    async function worker() {
      for (;;) {
        if (signal && signal.aborted) return;
        var i = next++;
        if (i >= total) return;
        var start = i * chunk;
        var end = Math.min(start + chunk, file.size);
        var blob = file.slice(start, end);
        await sendChunk(init.id, i, blob, signal);
        onBytes(blob.size || 1);
      }
    }

    var workers = [];
    for (var w = 0; w < Math.min(PARALLEL, total); w++) workers.push(worker());
    await Promise.all(workers);

    var done = await postJSON('/api/upload/complete', { id: init.id }, signal);
    if (!done.ok) throw new Error(done.msg || '合并分片失败');
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function backoff(attempt) {
    return sleep(300 * Math.pow(2, attempt) + Math.random() * 200);
  }

  async function sendChunk(id, index, blob, signal) {
    var url = '/api/upload/chunk?id=' + encodeURIComponent(id) + '&index=' + index;
    var lastErr = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      if (signal && signal.aborted) throw new Error('上传已取消');
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 30000);
      var onAbort = function () { ctrl.abort(); };
      if (signal) signal.addEventListener('abort', onAbort);
      var text = null;
      try {
        var res = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: blob,
          signal: ctrl.signal
        });
        text = await res.text();
      } catch (err) {
        lastErr = err; // 网络错误或 30 秒超时，下面统一退避重试
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
      if (signal && signal.aborted) throw new Error('上传已取消');
      if (text === null) {
        if (attempt < 2) await backoff(attempt);
        continue;
      }
      var j;
      try { j = JSON.parse(text); }
      catch (e) {
        lastErr = new Error('服务器返回异常：' + text.slice(0, 120));
        if (attempt < 2) await backoff(attempt);
        continue;
      }
      if (j.ok) return;
      lastErr = new Error(j.msg || '分片上传失败');
      if (j.fatal || j.login) throw lastErr; // 会话失效、序号错误等重试也没用，立即停止
      if (attempt < 2) await backoff(attempt);
    }
    throw lastErr || new Error('分片上传失败');
  }

  /* --------------------------------------------------------- 不刷新页面更新列表 */

  var rerunSearch = null;

  function applyListHtml(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var freshList = doc.getElementById('fileList');
    var list = $('fileList');
    if (!freshList || !list) throw new Error('列表结构异常');
    var freshBox = freshList.closest('.list');
    var box = list.closest('.list');
    if (!freshBox || !box) throw new Error('列表结构异常');

    box.innerHTML = freshBox.innerHTML;
    var freshCount = doc.querySelector('.panel-head .count');
    var count = document.querySelector('.panel-head .count');
    if (freshCount && count) count.textContent = freshCount.textContent;
    if (rerunSearch) rerunSearch();
  }

  function refreshFileList() {
    return fetch(location.href, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Accept': 'text/html' }
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    }).then(applyListHtml);
  }

  /* --------------------------------------------------------- 当前目录搜索 */

  function bindSearch() {
    var input = $('searchInp');
    var list = $('fileList');
    if (!input || !list) return;

    function apply() {
      var q = input.value.trim().toLowerCase();
      var currentList = $('fileList');
      if (!currentList) return;
      var rows = currentList.querySelectorAll('.row');
      var shown = 0;
      Array.prototype.forEach.call(rows, function (row) {
        var hit = !q || (row.dataset.name || '').indexOf(q) !== -1;
        row.hidden = !hit;
        if (hit) shown++;
      });
      var empty = $('emptyTip');
      var none = $('searchEmpty');
      if (none) none.hidden = !(q && shown === 0 && rows.length > 0);
      if (empty) empty.hidden = rows.length > 0;
    }

    var frame = 0;
    function schedule() {
      if (frame) return;
      frame = requestAnimationFrame(function () { frame = 0; apply(); });
    }

    input.addEventListener('input', schedule);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { input.value = ''; schedule(); input.blur(); }
    });

    rerunSearch = apply;
    apply();
  }

  /* --------------------------------------------------------- 启动 */

  function bindKeys() {
    var modal = $('shareModal');
    if (!modal) return;
    document.addEventListener('keydown', function (e) {
      var tag = (e.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'textarea' || tag === 'select';

      if (e.key === 'Escape' && !modal.hidden) {
        closeShareModal();
        return;
      }
      if (e.key === '/' && !typing) {
        var s = $('searchInp');
        if (s) { e.preventDefault(); s.focus(); s.select(); }
      }
      if (e.key === 'Enter' && !modal.hidden && e.target === $('shareUrl')) {
        copyText($('shareUrl').value).then(toastCopied);
      }
    });
  }

  if (PAGE === 'app') {
    bindShare();
    bindAvatar();
    bindUpload();
    bindSearch();
    bindKeys();
  }

  if (PAGE === 'shares') {
    bindAvatar();
  }
})();
