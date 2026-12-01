# LS - Blog

个人博客，Hugo + [Blowfish](https://blowfish.page/) 主题，Cloudflare Pages 自动部署到 <https://lssx.de5.net/>。

## 环境要求

| 项 | 版本 | 说明 |
|---|---|---|
| Hugo | **0.170.1 extended** | Blowfish 在 `themes/blowfish/config.toml` 的 `[module.hugoVersion]` 里锁定区间（当前 `0.167.0 ≤ v ≤ 0.170.1`），超出会构建失败 |
| Python | 3.12+ | 仅本地控制台需要（Flask + PyYAML） |

Cloudflare Pages 构建环境需要在 **Settings → Environment variables** 里设置：

```
HUGO_VERSION = 0.170.1
```

否则默认 Hugo 版本大概率低于主题下限，构建会失败（线上会保持上一次成功部署）。

## 目录结构

```
config/_default/          Blowfish 配置（主题要求，替代根目录 hugo.toml）
├── hugo.toml             baseURL / theme / taxonomies / outputs(JSON 搜索索引) / related
├── params.toml           主题行为：配色、header、homepage、article、list、waline 评论
├── languages.zh-cn.toml  站点标题、作者资料（首页 profile 用）
├── menus.zh-cn.toml      主导航 [[main]]
└── markup.toml           goldmark（unsafe + hardWraps）、highlight、TOC
content/posts/            文章
layouts/
├── _default/baseof.html  主题骨架的站点级覆盖（只为插入全站通告一行）
└── partials/
    ├── comments.html     Waline 评论（Blowfish 检测到就调用）
    ├── extend-head.html  字体 + 通告首帧隐藏
    └── notice.html       全站通告横幅
assets/css/
├── custom.css            字体、通告样式、细节
└── schemes/amber.css     自定义配色（琥珀 primary / 橙色 secondary）
data/notice.toml          全站通告开关与内容
console/                  本地控制台（文章/设置/文件/预览/发布/Git）
themes/blowfish/          主题子模块
```

## 本地

```sh
hugo server -D          # 预览 http://localhost:1313
bash console/run.sh     # 控制台 http://127.0.0.1:8787
```

## 部署

推送到 `master` 后 Cloudflare Pages 自动构建。命令行发布：

```sh
bash deploy.sh          # 构建校验 → 提交 → SSH:443 推送（不再询问凭据）
```

## 主题升级注意

- `themes/blowfish` 是子模块：`git submodule update --remote --merge`
- 升级后若 Hugo 版本超出主题区间，构建会报 version warning 并失败，需要同步升级 Hugo 与 Cloudflare 的 `HUGO_VERSION`
- `layouts/_default/baseof.html` 是主题文件的拷贝（只加了一行通告调用）；主题更新 baseof 时需要手动同步
