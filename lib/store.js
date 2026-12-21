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
    let raw;
    try {
      raw = await fsp.readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.data = JSON.parse(JSON.stringify(this.initial));
      await this.flush();
      return this.data;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('根节点不是对象');
      this.data = parsed;
    } catch (err) {
      // 文件损坏时不要直接覆盖：先留一份带时间戳的备份，再以初始数据继续运行
      const backup = `${this.file}.corrupt-${Date.now()}`;
      try { await fsp.rename(this.file, backup); } catch { /* 备份失败也继续，至少不静默丢原文件内容 */ }
      console.error(`[store] ${this.file} 无法解析，已备份为 ${backup}：${err.message}`);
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
      try {
        const body = JSON.stringify(this.data, null, 0);
        await fsp.mkdir(path.dirname(this.file), { recursive: true });
        await fsp.writeFile(tmp, body, 'utf8');
        await fsp.rename(tmp, this.file);
      } catch (err) {
        this._dirty = true; // 这次没写成功，保留脏标记，下次保存会重试
        throw err;
      }
    }).catch((err) => {
      console.error('[store] 写入失败', this.file, err.message);
    });
    return this._chain;
  }
}

module.exports = { JsonStore };
