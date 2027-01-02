# LS - Blog

个人博客：Hugo + PaperMod，部署在 Cloudflare Pages（<https://lssx.de5.net/>）。

## 环境

| 项 | 版本 |
|---|---|
| Hugo | 0.146+（当前 0.170.1，普通版即可；本仓库不依赖 extended） |
| Python | 3.12+（本地控制台、音乐脚本需要） |

Cloudflare Pages 构建：命令 `hugo`，输出目录 `public`。

## 目录

```
content/posts/            文章（YAML front matter）
content/music.md          音乐页入口（layout: music）
layouts/_default/music.html   音乐页模板
assets/js/vinyl.js        音乐页：唱片架 + 播放器 + 歌词面板（原生 JS）
assets/css/vinyl.css      音乐页：唱片架 + 播放器 + 歌词样式
layouts/partials/status-hero.html   首页「状态」卡片（专辑封面背景 + 单曲）
assets/css/status-hero.css          首页「状态」：毛玻璃云母样式
assets/js/status-hero.js            首页「状态」：播放与进度
assets/css/extended/custom.css      全站「云母 + 液态玻璃」主题（顶栏/卡片/文章/评论/归档/搜索等）
assets/css/wiki.css / wiki-toc.css  维基条目页与目录（玻璃卡片版本）
layouts/404.html                    404 页面（玻璃卡片 + 回到首页）
layouts/partials/comments.html      Waline 评论（只显示昵称输入框）
data/albums.yaml          专辑与曲目数据（脚本生成）
data/status.yaml          首页「状态」：专辑/曲目/简介
data/notice.toml          全站通告开关
static/music/<id>/NN.mp3  音频
static/covers/<id>.jpg    专辑封面
static/lyrics/<id>.json   每张专辑的歌词（原文 + 中文翻译 + 时间戳）
hugo.toml                 站点配置（含 menu、params、favicon）
console/                  本地控制台（文章/设置/文件/预览/发布/Git）
waline-worker/            Waline 服务（Cloudflare Workers + D1）
tools/build_music.py      扫描本地音乐库 → 转码 + 封面 + 生成 albums.yaml
tools/fetch_lyrics.py     抓取歌词（网易云，原文 + 中文翻译）
```

## 本地

```sh
hugo server -D          # 预览 http://localhost:1313
bash console/run.sh     # 控制台 http://127.0.0.1:8787
```

## 视觉风格与评论

全站统一为「云母（Mica）+ 液态玻璃（Liquid Glass）」：

- 底色是一层柔和的多色环境光 + 细颗粒；面板是半透明玻璃（模糊、高光边、细描边），悬浮胶囊顶栏、胶囊导航与按钮。
- 亮/暗两套令牌都在 `assets/css/extended/custom.css` 顶部定义；首页继续用专辑封面作为云母背景层（`status-hero.css`）。
- 正文阅读区保持高对比度：深色玻璃代码块、玻璃引用块、圆角表格与标签胶囊。
- 评论（Waline）只保留**昵称**一个输入框：`hugo.toml` 里 `params.waline.meta = ["nick"]`、`requiredMeta = ["nick"]`，同时样式里兜底隐藏邮箱/网址输入项；上传与表情仍可用。

## 评论服务（Waline on Cloudflare）

评论后端从 Netlify 迁移到 Cloudflare Workers + D1：

- 地址：`https://waline.lssx.de5.net`（自定义域，绑定在 Worker `myblog-waline` 上）
- 管理后台：<https://waline.lssx.de5.net/ui/>（管理员账号 `qdx19qdx@126.com`，密码保存在本机 `/home/qdx/waline-cf/.admin_pass`，未入库）
- 数据库：D1 `myblog-waline`（APAC），表结构在 `waline-worker/migrations/`
- Worker 源码：`waline-worker/`（`wrangler.toml` 里的 `database_id` 为生产库）

重新部署（需要 Cloudflare 登录，`wrangler login`）：

```sh
cd waline-worker && npm install
npx wrangler d1 migrations apply DB --remote   # 有迁移时
npx wrangler secret put JWT_TOKEN              # 首次或轮换密钥
npx wrangler deploy
```

## 音乐页（/music/）

音乐页做成唱片店货架：专辑封面一张张立着（略微倾斜、边缘互相压住），左右可拖动翻看；点一张即开始播放，底部是悬浮的液态玻璃播放条（旋转小唱片与唱臂），点 ☰ 看曲目列表，点「词」看歌词（曲目列表与歌词面板同样是玻璃浮层）。

- 数据：`data/albums.yaml`（7 张披头士专辑 / 113 首），由 `tools/build_music.py` 生成
- 整轨专辑按官方曲目时长切分，切点只落在真实静音间隙内（无缝串烧按官方时长连续切分；`MUSIC_SPLIT=0` 可关闭）
- 歌词：`static/lyrics/<专辑 id>.json`，每行 `[时间, 原文, 中文翻译]`；播放时自动高亮当前行并滚动，面板右上角可关闭译文（偏好记在 `localStorage: vinyl:lyrics-zh`）
- 歌词抓取：`python3 tools/fetch_lyrics.py`（增量）或 `--force` 全部重抓；来源网易云音乐，纯音乐（如 Flying）与无歌词曲目显示对应提示
- 音频：`static/music/<专辑 id>/NN.mp3`（默认 64 kbps，单文件需 < 25 MB —— Cloudflare Pages 上限）
- 封面：优先从音频内嵌图提取；没有则从 Deezer / iTunes 公共接口下载（1000/600px）；都失败才生成本地风格封面

## 首页「状态」

首页用专辑封面做背景（模糊 + 云母颗粒 + 毛玻璃卡片），单独展示一首歌作为「此刻状态」：可试听、显示歌词（与音乐页同一份 `static/lyrics/`，随播放高亮当前行、点歌词跳转、可关闭译文），也可跳到音乐页。改 `data/status.yaml` 即可：

```yaml
enabled: true
label: 此刻状态
album: abbey-road     # data/albums.yaml 里的 id
track: 2              # 从 1 开始；Abbey Road 第 2 首 = Something
note: |               # 支持 Markdown：歌曲简介 + 为什么选它
  ...
```

重新扫描本地音乐库（跳过已存在的 mp3，只补新增/缺失）：

```sh
python3 tools/build_music.py                      # 64k
MUSIC_BITRATE=128k python3 tools/build_music.py   # 更高音质
```

`tools/build_music.py` 顶部的 `FOLDER_MAP` 决定「哪个目录算哪张专辑」，新增专辑加一行即可；曲目按文件名数字前缀排序。

> 仓库与站点都是公开的，发布音频前请自行确认版权。

## 全站通告

`data/notice.toml` 的 `enabled` 控制是否显示（关闭状态不输出任何 HTML），`text` 支持 Markdown。
控制台「设置」页底部有可视化面板。

## 部署

```sh
bash deploy.sh          # 构建校验 → 提交 → SSH:443 推送
```

推送到 `master` 后 Cloudflare Pages 自动构建；`deploy.sh` 与控制台都走 SSH:443，不会弹凭据框。
Waline Worker 与博客分开发布：改 `waline-worker/` 后在 `waline-worker/` 里执行 `npx wrangler deploy`。
