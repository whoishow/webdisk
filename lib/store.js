'use strict';

const fsp = require('fs/promises');
const path = require('path');

/**
 * 极简 JSON 存储：全量常驻内存 + 原子落盘（写 .tmp 再 rename）。
 * 写操作串行排队并自动合并，避免并发写坏文件；
 * 读操作直接走内存，O(1)，不产生 I/O。
 */
class JsonStore {
  constructor(file, initial) {
    this.file = file;
    this.initial = initial;
    this.data = null;
    this._dirty = false;
    this._chain = Promise.resolve();
    this._timer = null;
  }

  async load() {
    try {
      const raw = await fsp.readFile(this.file, 'utf8');
      this.data = JSON.parse(raw);
    } catch (err) {
      this.data = JSON.parse(JSON.stringify(this.initial));
      await this.flush();
    }
    return this.data;
  }

  /** 标记脏数据，50ms 内合并写入，避免高频小写放大 I/O */
  save() {
    this._dirty = true;
    if (this._timer) return this._chain;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush();
    }, 50);
    if (this._timer.unref) this._timer.unref();
    return this._chain;
  }

  /** 立即落盘并把结果串到写队列 */
  flush() {
    this._dirty = true;
    this._chain = this._chain.then(async () => {
      if (!this._dirty) return;
      this._dirty = false;
      const tmp = `${this.file}.${process.pid}.tmp`;
      const body = JSON.stringify(this.data, null, 0);
      await fsp.mkdir(path.dirname(this.file), { recursive: true });
      await fsp.writeFile(tmp, body, 'utf8');
      await fsp.rename(tmp, this.file);
    }).catch((err) => {
      console.error('[store] 写入失败', this.file, err.message);
    });
    return this._chain;
  }
}

module.exports = { JsonStore };