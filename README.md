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
assets/js/vinyl.js        音乐页：唱片架 + 播放器（原生 JS）
assets/css/vinyl.css      音乐页：唱片架 + 播放器样式
assets/js/home-vinyl.js   首页：小唱机拖放播放
assets/css/vinyl-shelf.css 首页：小唱机与竖排唱片样式
data/albums.yaml          专辑与曲目数据（脚本生成）
data/notice.toml          全站通告开关
static/music/<id>/NN.mp3  音频
static/covers/<id>.jpg    专辑封面
hugo.toml                 站点配置（含 menu、params、favicon）
console/                  本地控制台（文章/设置/文件/预览/发布/Git）
tools/build_music.py      扫描本地音乐库 → 转码 + 封面 + 生成 albums.yaml
```

## 本地

```sh
hugo server -D          # 预览 http://localhost:1313
bash console/run.sh     # 控制台 http://127.0.0.1:8787
```

## 音乐页（/music/）

音乐页做成唱片店货架：专辑封面一张张立着（略微倾斜、边缘互相压住），左右可拖动翻看；点一张即开始播放，底部播放条显示旋转的小唱片与唱臂，点 ☰ 看曲目列表。首页底部是小唱机 + 竖排唱片：把唱片拖到唱机上，或直接点按，都会开始播放。

- 数据：`data/albums.yaml`（7 张披头士专辑 / 116 首），由 `tools/build_music.py` 生成
- 整轨专辑会按 iTunes 曲目表自动切分成单曲（`MUSIC_SPLIT=0` 可关闭）
- 首页底部有「小唱机 + 竖排唱片」，拖到唱机或点按即在本页播放；点「打开唱片架 →」进 `/music/`
- 音频：`static/music/<专辑 id>/NN.mp3`（默认 64 kbps，单文件需 < 25 MB —— Cloudflare Pages 上限）
- 封面：优先从音频内嵌图提取；没有则从 Deezer / iTunes 公共接口下载（1000/600px）；都失败才生成本地风格封面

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
