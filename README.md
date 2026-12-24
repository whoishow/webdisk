# howdisk

基于 Node.js 的文件网盘，零第三方依赖，克隆下来 `node server.js` 就能用。

支持多用户、分片上传、在线预览、头像、外链分享，界面在桌面与手机上都可用。

![界面预览](docs/preview.png)

![node](https://img.shields.io/badge/node-%E2%89%A5%2018-3c873a)
![dependencies](https://img.shields.io/badge/dependencies-0-blue)
![license](https://img.shields.io/badge/license-MIT-black)

仓库：https://github.com/whoishow/webdisk

## 特性

**文件**

- 分片上传，单文件 3 路并发、失败退避重试，中断后不产生半成品
- 在线预览：图片、文本、PDF、音视频直接内嵌，其余走下载
- 拖拽上传、当前目录搜索（`/` 聚焦、`Esc` 清空）、新建文件夹、删除
- 文件类型用图形图标区分，13 种类型各有自己的形状与颜色

**分享**

- 一键生成只读链接，可选 1 天、7 天、30 天、永久
- 链接域名由 `name.ini` 固定，例如 `https://disk.example.com/s/xxxxxxxxxxxx`
- 分享页只显示文件名与下载按钮，不带来源、昵称、平台信息
- 登录页与分享页右上角有「下载服务端」入口，直接跳转本仓库
- 「我的分享」里可查看与撤销，撤销即刻失效

**界面与终端**

- 粘性顶栏、面包屑、三列列表，桌面与移动端两套布局
- 纯色实心设计，无模糊、无渐变，滚动不掉帧
- 启动横幅与请求日志带对齐与配色，非 TTY 环境自动退化为纯文本

## 快速开始

```bash
git clone https://github.com/whoishow/webdisk.git
cd webdisk
node server.js
```

打开 `http://127.0.0.1:3000`，首次进入点「注册」，注册完自动回到登录页。

数据都写在项目目录下：`data/` 存文件与账号，`name.ini` 存分享域名。

## 配置

### name.ini：固定分享链接的域名

复制示例文件后填自己的域名：

```bash
cp name.ini.example name.ini
```

```ini
disk.example.com
```

几种写法都认，取第一个有效值，`#`、`;`、`//` 开头为注释：

```ini
disk.example.com
domain = disk.example.com
https://disk.example.com/
```

改完保存即时生效，不用重启。留空或文件不存在时，分享链接退回用请求头里的访问地址。

### 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | `3000` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | `./data` | 数据目录，文件、账号、分享都放这里 |
| `SHARE_ORIGIN` | 空 | 强制指定分享域名，优先级高于 `name.ini` |
| `TRUST_PROXY` | 空 | 设为 `1` 时信任反代传来的 `X-Forwarded-For` 第一段作为限流来源 IP；直连公网时不要开启 |
| `CHUNK_SIZE` | `2MB` | 分片大小，前后端共用这个值 |
| `MAX_CHUNK` | `8MB` | 单次请求体上限 |
| `MAX_AVATAR` | `3MB` | 头像大小上限 |
| `SESSION_TTL` | `7 天` | 登录有效期，单位秒 |
| `LOG` | 空 | 设为 `quiet` 只打错误，设为 `verbose` 打全部请求 |

```bash
PORT=8080 DATA_DIR=/srv/howdisk/data node server.js
```

### 常驻运行

```ini
# /etc/systemd/system/howdisk.service
[Unit]
Description=howdisk
After=network.target

[Service]
WorkingDirectory=/srv/howdisk
ExecStart=/usr/bin/node server.js
Restart=always
Environment=PORT=3000

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now howdisk
```

也可以直接用 `pm2 start server.js --name howdisk`。

## 目录结构

```
howdisk/
├─ server.js            HTTP 服务与路由
├─ lib/
│  ├─ config.js         常量与环境变量
│  ├─ origin.js         name.ini 解析与分享域名
│  ├─ log.js            终端输出、请求日志
│  ├─ views.js          页面模板与图标
│  ├─ files.js          路径安全、文件列表、分片落盘
│  ├─ users.js          账号、scrypt 哈希、会话签名
│  └─ store.js          JSON 存储与合并写盘
├─ public/
│  ├─ style.css         样式表
│  ├─ app.js            前端交互
│  └─ avatar-default.svg
├─ test/
│  ├─ lib.test.js       工具模块单元测试
│  └─ api.test.js       HTTP 接口端到端测试
├─ name.ini.example
└─ data/                运行时生成，不提交到仓库
```

## 终端输出

```
  ╭──────────────────────────────────────────────────────╮
  │ howdisk                                       v2.6.1 │
  │ Node.js 零依赖 / 分片上传 / 在线预览 / 外链分享      │
  ╰──────────────────────────────────────────────────────╯

  访问地址   http://127.0.0.1:3000      监听 0.0.0.0
  分享域名   https://disk.example.com    name.ini
  数据目录   /srv/howdisk/data
  分片大小   2 MB                       单文件 3 路并发
  运行环境   Node v22.23.4 linux x64    PID 12810
  数据概况   2 个账号，3 条分享

  [完成] 服务已就绪，Ctrl+C 退出
  ────── 请求日志 ────────────────────────────────────────
  14:10:19  GET    /                              200     4ms         -
  14:10:21  POST   /login                         303    41ms         -
  14:10:26  POST   /api/upload/chunk?id=5f3c…     200    38ms      11 B
  14:10:33  GET    /nope                          404     1ms      2.1 KB
```

状态码分色：2xx 绿、3xx 青、4xx 黄、5xx 红；重定向到文件或 pm2 日志时自动去掉颜色。

## 界面

- **登录页**：沙漠插画背景（蓝天、太阳、沙丘、仙人掌）配白色卡片，账号密码，注册与登录一键切换

![登录页](docs/login.png)
- **文件列表**：粘性顶栏，面包屑路径，名称下方标注类型，悬停行高亮
- **上传区**：整块虚线区域，拖拽或选择文件，上传时显示「文件名（2/3）42% 3.1 MB/s」
- **分享弹窗**：有效期胶囊选择，生成后自动复制并选中链接
- **公开分享页**：文件卡片、类型图标、下载与在线预览按钮，图片自动带预览

## 头像

点击右上角头像选择图片。前端用 Canvas 居中裁成正方形并压到 256×256 JPEG，手机拍的大图也不会撑爆流量。

- 服务端限制 3MB，校验文件头魔数，只接受 JPG、PNG、GIF、WEBP
- 头像按 `用户ID-时间戳.后缀` 命名，换头像后旧文件自动删除
- 头像地址带一年 `immutable` 缓存

## 实现与性能

**关键实现**

- 分片落盘：先写 `data/.uploads/` 下的隐藏临时文件，校验总长度后原子重命名；中断不留半成品，重名自动加 `(1)` 而不覆盖
- 写入即校验：每片按 `content-length` 与预期长度比对，序号、归属、类型逐项校验
- 路径安全：逐段白名单校验加根目录前缀二次确认，杜绝目录穿越
- 预览分级：只有图片、文本、PDF、音视频允许 inline，其余强制 `attachment` 加 `nosniff`
- 会话：HMAC 签名令牌，HttpOnly 加 SameSite=Lax；写操作校验 Origin 与 Sec-Fetch-Site
- 登录防爆破：同 IP 10 分钟 30 次上限（注册同样限流），账号不存在也跑一次 scrypt，耗时一致
- 页面安全：HTML 响应带 CSP 与 `X-Frame-Options: DENY`，图标用 SVG 精灵图避免重复内联

**性能**

- 全部 `fs/promises` 加流式处理，`scrypt` 异步化并限 4 并发
- 分片直写目标偏移，不经过内存拼接
- 每片写完才计入位图，缺少任意一片都不能合并（稀疏文件大小相等也不会误判）；合并按目录串行，避免并发重名互相覆盖
- 文件列表 `readdir` 后并发 `stat`，目录优先排序
- 静态资源首次读入内存并 gzip，带 ETag，支持弱比较的 `If-None-Match` 协商缓存
- 账号数据常驻内存 Map，鉴权 O(1)；写入 50ms 合并后原子落盘

## 测试

需要 Node.js 18 及以上。测试使用临时数据目录并随机端口启动服务，不会改动 `data/`：

```bash
npm test
```

## 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/login`、`/register` | 登录、注册（表单） |
| GET | `/?path=` | 文件列表 |
| POST | `/api/mkdir` | 新建文件夹 |
| POST | `/api/delete` | 删除文件或文件夹 |
| POST | `/api/upload/init` | 初始化上传，返回 `id` 与 `chunkSize` |
| POST | `/api/upload/chunk?id=&index=` | 上传单片，body 为原始二进制 |
| POST | `/api/upload/complete` | 校验大小并合并为最终文件 |
| GET | `/api/raw?path=` | 在线预览，支持 Range |
| GET | `/api/download?path=` | 下载 |
| POST | `/api/avatar` | 上传头像 |
| POST | `/api/share` | 创建分享，返回带配置域名的链接 |
| POST | `/api/share/revoke` | 取消分享 |
| GET | `/shares` | 我的分享 |
| GET | `/s/:token` | 公开分享页 |
| GET | `/s/:token/raw`、`/s/:token/download` | 分享预览、下载 |

## 常见问题

**分享链接的域名不对**

确认 `name.ini` 与 `server.js` 同目录，第一行有效内容是不是域名。启动日志里「分享域名」一行会显示实际生效的值和来源文件。

**上传大文件提示分片不完整**

服务端会校验每片长度。检查反向代理的请求体上限，Nginx 需要 `client_max_body_size 16m;` 以上。

**反代后登录提示非法的请求来源**

转发时保留 `Host` 头：`proxy_set_header Host $host;`，或补上 `proxy_set_header X-Forwarded-Host $host;`。

**反代后所有请求都被算成同一个 IP，容易触发登录限流**

设置环境变量 `TRUST_PROXY=1`，服务会采信反代写入的 `X-Forwarded-For` 第一段作为来源 IP。只有确认反代会覆盖这个头时才开启，直连公网时保持默认关闭，防止客户端伪造。

**忘记密码**

删掉 `data/users.json` 里对应用户后重新注册，或者直接替换该用户的 `password` 字段：

```bash
node -e "require('./lib/users').createHash('新密码').then(console.log)"
```

**想调整允许上传的类型**

改 `lib/config.js` 里的 `ALLOW_EXT`，重启生效。

## 部署提醒

默认是自用强度：有登录、有路径校验、有 CSRF 防护，但没有细粒度权限。放到公网时建议全程 HTTPS、定期备份 `data/`、不要把 `data/secret.key` 提交到仓库。

## 许可

[MIT](LICENSE)
