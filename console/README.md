# myblog-console — 本地博客控制台

给 `/home/qdx/myblog`（Hugo + Blowfish）用的本机浏览器控制台：写文章、可视化改设置、一键构建校验并提交推送、管理文件、查看 Git、实时预览。

- 默认监听 `0.0.0.0:8787`，无登录：本机与局域网设备均可访问（仅放行回环/私有网段来源，公网来源与非法 Host 头返回 403）。
- 零外部依赖安装：优先用系统 `python3`（本机已装 Flask + PyYAML），缺失时 `run.sh` 自建 `.venv` 兜底。前端原生 HTML/CSS/JS，无 CDN、无 npm、无构建步骤。
- 不含任何凭据。GitHub token（可选）只存在仓库外的 `~/.config/myblog-console/config.json`（权限 0600）。

## 启动

```sh
bash console/run.sh            # 启动并自动打开浏览器
bash console/run.sh --no-open  # 只启动，不打开浏览器
PORT=9000 bash console/run.sh  # 换端口
```

然后浏览器访问 `http://127.0.0.1:8787`；同一局域网内的其它设备访问 `http://<本机局域网IP>:8787`（启动日志会打印局域网地址）。停止：终端按 `Ctrl-C`（会顺带关掉预览用的 `hugo server`）。

`--host 127.0.0.1` 可改回仅本机监听。环境变量 `MYBLOG_ROOT` 可覆盖仓库根（默认 `/home/qdx/myblog`）。

## 七个标签页

| 标签 | 作用 |
|---|---|
| 仪表盘 | 站点信息（标题、baseURL、文章/草稿数、Hugo 版本、分支、最近提交）+ 快捷按钮（新建文章 / 构建校验 / 启动预览） |
| 文章 | 左侧列表（搜索、仅草稿、按日期倒序）；点击文章或「新建文章」进入独立大页面编辑器 `/editor`（Vditor 即时渲染，自动保存、`Ctrl+S`、图片上传、文章信息抽屉、冲突处理） |
| 设置 | 通用 TOML 配置编辑器：左侧列出磁盘上存在的配置文件（根 `hugo.toml`，或 Blowfish 的 `config/_default/*.toml`），右侧表单模式按 `[table]` 分组可视化改值（保留注释），或原文模式整文件编辑 + 校验；**全站通告**面板；每个文件独立的备份列表可恢复 |
| 文件 | 全仓库目录树、按后缀高亮的编辑器、二进制下载、新建/重命名/删除（回收站）、全文搜索（命中行自动定位高亮） |
| 预览 | 启停 `hugo server`（`0.0.0.0:1313`，局域网可访问），内嵌 iframe 看真实站点 |
| 发布 | 提交信息、范围（仅 posts / 全部）、构建校验选项、演练模式；开始发布 / 连通性测试 / 拉取合并 / 强制推送，带实时日志 |
| Git | `git status` 变更列表（看 diff、单文件回滚）、最近提交（看 `git show`）、领先/落后计数 |

## 编辑器

**文章编辑页 `/editor`** 是独立的大页面，使用 **Vditor 4.0.1**（MIT，即时渲染 / IR 模式，Typora 式所见即所得），已随仓库放在 `console/static/vendor/vditor/`，**不依赖 CDN/npm**。

- 从控制台文章列表点击任意文章，或点击「新建文章」进入编辑页；也可直接打开 `http://<本机IP>:8787/editor` 选择文章。
- 工具栏：标题、粗体、斜体、删除线、链接、列表、任务列表、缩进、引用、分隔线、代码、行内代码、上传图片、表格、撤销重做、大纲、模式切换、全屏、预览。
- 文章信息抽屉：日期、权重、作者、草稿、标签、分类、摘要、文件路径；标题直接在顶栏修改。
- 图片上传走 `/api/editor/upload`（存到 `static/images/YYYY/MM`，站点发布路径 `/images/...`，控制台通过 `/images/<path>` 直接预览）；支持拖入/粘贴图片。
- 自动保存（约 1.2 秒防抖）、`Ctrl+S` 立即保存、外部修改检测与冲突横幅（载入磁盘版本 / 覆盖磁盘）、离开未保存提示、字数统计。
- 单换行即换行：`markup.goldmark.renderer.hardWraps = true`（PaperMod 在根 `hugo.toml`，Blowfish 在 `config/_default/markup.toml`），控制台预览与站点渲染一致。

**文件页编辑器**仍用 **CodeMirror 5.65.16**（MIT，`console/static/vendor/codemirror/`）：

- 按文件后缀自动选高亮：Markdown 用 `gfm`，`toml`、`yaml`、`json`、`js`、`css`、`html`、`xml`、`sh` 同理。
- 行号、当前行高亮、括号匹配、自动闭合括号、`Ctrl+S` 保存、`Ctrl+F` 查找、`Shift+Ctrl+F` 替换、`Ctrl+/` 切换注释。
- 文件页搜索命中行会自动选中并短暂高亮；二进制文件显示「不可编辑」+ 下载链接。

## 全站通告

设置页底部的「全站通告」面板编辑 `data/notice.toml`，保存后即写入文件（保留文件里的说明注释）：

| 字段 | 说明 |
|---|---|
| `enabled` | 开关。`false` 时站点不输出任何通告 HTML |
| `level` | `info`（琥珀）/ `warn`（橙）/ `danger`（红） |
| `title` | 可选，加粗标题 |
| `text` | 正文，支持 Markdown |
| `link` / `linkText` | 可选跳转链接与文字 |
| `id` | 通告标识；换新 id 可让已点过「关闭」的访客重新看到 |
| `dismissible` | 是否允许访客关闭（记在浏览器 localStorage，不追踪） |

显示位置是每个页面导航栏下方（`layouts/partials/notice.html` 由 `baseof.html` 调用，样式在 `assets/css/extended/custom.css`）。
本地预览会立即重建；线上需「发布」后由 Cloudflare Pages 生效。

## 通用配置编辑器

配置文件按磁盘上实际存在的列出：PaperMod 用根 `hugo.toml`；若换回 Blowfish，则是 `config/_default/*.toml`（多个片段）。
设置页不再维护固定键表，而是**按文件内容动态生成表单**：

- 左栏固定列出 `hugo.toml`、`params.toml`、`languages.zh-cn.toml`、`menus.zh-cn.toml`、
  `markup.toml`、`module.toml`（旧版 `hugo.toml` 仅在磁盘上存在时追加），点击切换。
- 表单模式把解析结果按 `[table]` 分组（根表标签为「根配置」），每个键按值类型生成控件：
  布尔 → 复选框；整数/小数 → 数字框；字符串 → 文本框（含换行或超长自动换 textarea）；
  标量数组 → 逗号分隔文本；`[[table]]` 数组表与行内对象数组 → 可增删行的表格；
  内联表/嵌套数组 → JSON 文本框。
- 保存只提交**与当前值不同**的键（`values` 数组）与改动的数组表（`arrays`），
  后端按表定位只替换值字面量，**保留文件里的注释与缩进**；无变化时不写盘、不备份。
- 原文模式整文件编辑，「校验」只解析不写盘；保存带 `etag`，外部改动导致 409 时会显示行级差异，可选「载入磁盘版本」或「覆盖磁盘」。
- 每个文件的备份独立列出（`backups/<文件名>.<时间戳>`），恢复前会先备份当前内容；每个文件只保留最近 10 份，超出自动淘汰最旧的。

站点标题读 `config/_default/languages.zh-cn.toml` 的 `title`（`/api/status.site_title`），
`baseURL` 读 `config/_default/hugo.toml`。

## 运行期数据（都在仓库外：`~/.config/myblog-console/`）

```
config.json   # {"port":8787,"root":"/home/qdx/myblog","github_token":"","trash_keep_days":30}  权限 0600
backups/      # <配置文件名>.<YYYYmmdd-HHMMSS>[-n]  每次配置保存前的原文备份（每文件最多保留 10 份）
              # overwrite-<路径hash>-<文件名>      冲突「覆盖磁盘」时被覆盖的磁盘版本（单槽，每路径 1 份）
trash/        # <UTC时间戳>/<原相对路径>      删除的文件（非永久删除，默认保留 30 天，最多 50 条）
askpass.sh    # 仅当配置了 github_token 时生成，供 HTTPS 推送鉴权
```

删除的文件不会进系统回收站，而是移到 `trash/`；按 `trash_keep_days`（默认 30 天）和 50 条上限自动清理，确认无误后可手动清空该目录。

## 编辑器防丢机制（文章页）

- **自动保存**：正文或元信息改动后约 1.2 秒写入磁盘（所有保存串行排队）；切文章、切导航页、点发布前会强制落盘，失败则不跳走。
- **本机草稿**：改动后 250ms 把未保存内容写入浏览器 `localStorage`；刷新、崩溃或后端不可用时重开该文章自动恢复并提示。空间有上限：单篇 ≤10 万字符、最多 8 篇、7 天过期，文章被删除/改名/保存成功后自动清理。
- **状态徽标**：`未保存 · 即将自动保存` → `保存中…` → 消失；失败显示 `保存失败 · 下次编辑重试`，冲突显示 `保存冲突 · 点击处理`，标题为空显示 `标题为空，无法保存`（不写盘）。
- **外部修改检测（文章页）**：每 5 秒以及窗口重新聚焦/切回标签页时用轻量接口探测当前文章的 etag。磁盘变了且本地没改动 → 自动载入最新内容并提示；本地有改动 → 暂停自动保存、弹出红色横幅（不打断输入，也不再反复撞 409），草稿带基准 etag 写入 `localStorage`。
- **冲突处理**：横幅/保存时弹出「保存冲突」对话框，显示行级 diff 与文首信息差异，可选
  「载入磁盘版本」（放弃本地改动）、「另存为副本」（本地内容另存新文章，原文件不动）、
  「覆盖磁盘」（服务端先把被覆盖的磁盘版本存一份单槽备份 `overwrite-<hash>-<文件名>`，每个路径只保留最近一份）。
  冲突未解决时也允许切换文章/导航，本地改动保留为草稿，回来会重新进入冲突态（旧版本写入的、无 etag 的草稿同样按冲突处理）。
- 正文为空的文章在发布前会弹出确认提醒。

## 发布与传输链

发布 job 顺序：`git status` → （可选）`pull --rebase` → 构建校验 → 暂存 → `commit` → 推送。

推送默认走 **SSH**，且**不会弹出任何凭据输入框**：

1. **SSH:443** `ssh://git@ssh.github.com:443/...` —— 默认首选（22 端口常被网络阻断）
2. **SSH:22** `git@github.com:...` —— 443 失败时的回退
3. **HTTPS** —— 只在配置了 `github_token`（PAT）时才尝试

> **GitHub 账户密码不能用于 Git 推送**：GitHub 自 2021 年起只接受 PAT。
> 没有 token 时 HTTPS 尝试必然失败，还可能触发用户名/密码弹框，所以默认完全跳过。

仓库已配置 `url.<ssh443>.insteadOf`，把 `https://github.com/qdx-loop/myblog.git`
与 `git@github.com:qdx-loop/myblog.git` 都重写到 443：手工 `git push`、
`git push origin`、`deploy.sh`、IDE 推送都不会再问账号密码。

```sh
git config --local --get-all url."ssh://git@ssh.github.com:443/qdx-loop/myblog.git".insteadOf
```

`deploy.sh` 同样跳过无凭据的 HTTPS，并 `export GIT_TERMINAL_PROMPT=0`（永不在终端等待输入）。

确实需要 HTTPS（某些只支持 HTTPS 的工具）时，配置 PAT：

```sh
python3 -c "import json,pathlib;p=pathlib.Path.home()/'.config/myblog-console/config.json';c=json.loads(p.read_text());c['github_token']='ghp_xxx';p.write_text(json.dumps(c,ensure_ascii=False,indent=2))"
```

> 「演练模式」用 `git push --dry-run`，走同一鉴权路径但不改远端。
> 推送成功后由 **Cloudflare Pages** 自动构建部署，通常 1–2 分钟，站点 `https://lssx.de5.net/`。

## 配置编辑器注意事项

- 表单模式「按表定位、只改值」，**保留文件里的注释**；值未变化的键不写盘（幂等，无 churn）。
- 保存前自动备份原文；解析失败一律 400 且**不写盘**。
- **数组表**（`[[main]]`、`[[related.indices]]` 等）保存时整体重写，块**内部的注释会丢失**；
  语义未变时不重写。行内对象数组（如 `params.author.links`）作为键值写回，保留多行排版。
- 搜索索引依赖 `config/_default/hugo.toml` 的 `outputs.home` 里的 `JSON`，请勿删除。

## API 一览

所有路径都是仓库相对路径（如 `content/posts/start.md`）。改动类接口需要 GET 返回的 `etag`；etag 过期返回 409 `{"error":"conflict","current_etag":...,"current_mtime":...,"current_content":...}`。冲突后显式覆盖时在 PUT 体里加 `"force":true` 并带上最新 `etag`，服务端会先备份被覆盖的内容（返回 `backup`）。

```
GET  /api/status                         站点/分支/变更/领先落后/预览状态
GET  /api/tree?dir=&depth=1              目录列表
GET  /api/file?path=                     读文件（含 etag/binary）
GET  /api/file/download?path=            下载
PUT  /api/file      {path,content,etag,force?}  保存（409 冲突检测；force 覆盖前备份）
POST /api/file/new  {path,content}       新建（存在则 409）
POST /api/file/rename {from,to}          重命名/移动
POST /api/file/delete {path}             移入回收站
GET  /api/search?q=&limit=50             全文搜索
GET  /api/posts                          文章列表
GET  /api/post?path=                     读文章（meta/body/etag）
GET  /api/post/etag?path=                只返回 etag/mtime（外部修改探测）
PUT  /api/post      {path,meta,body,etag,force?}保存文章（force 覆盖前备份）
POST /api/post/new  {title,tags,...}     新建文章（自动 slug；不写 weight，站点按日期倒序）
GET  /api/meta                           tags/categories/weights 补全
POST /api/upload    (multipart file,dir) 上传图片，返回 markdown 语法
GET  /api/notice                         全站通告当前值（含 etag）
PUT  /api/notice    {data,etag}          保存通告（写 data/notice.toml，保留注释）
GET  /api/config/list                    配置文件清单（path/label/exists/size/mtime）
GET  /api/config?path=                   读配置（raw/parsed/etag/mtime/exists）
PUT  /api/config    {path,values?,arrays?,raw?,etag?}  保存配置（409 冲突检测）
POST /api/config/validate {raw}          试解析 TOML（不写盘）
GET  /api/config/backups?file=           某配置文件的备份列表
POST /api/config/restore {name,path}     恢复备份（先备份当前）
POST /api/hugo/check {raw}               试解析 TOML（不写盘）
GET  /api/git/log?limit=                 提交历史
GET  /api/git/diff?path=&staged=         diff
GET  /api/git/show?rev=                  单提交详情
POST /api/git/restore {path}             回滚单文件
POST /api/job/publish {...}              发布任务，返回 {id}
POST /api/job/test-remote                连通性测试任务，返回 {id}
GET  /api/job/<id>?offset=               轮询任务日志与状态
POST /api/job/<id>/cancel                取消任务
POST /api/preview/start|stop             启停 hugo server
GET  /api/preview/status                 预览状态 + 日志尾巴
```

### curl 示例

```sh
B=http://127.0.0.1:8787

# 看站点状态
curl -s $B/api/status | jq '{branch,posts,drafts,hugo}'

# 改站点标题（表单模式，保留注释，自动备份）
ETAG=$(curl -s "$B/api/config?path=config/_default/languages.zh-cn.toml" | jq -r .etag)
curl -s -X PUT $B/api/config -H 'Content-Type: application/json' -d "{
  \"path\":\"config/_default/languages.zh-cn.toml\",
  \"etag\":\"$ETAG\",
  \"values\":[{\"table\":\"\",\"key\":\"title\",\"value\":\"我的博客\"}]
}" | jq '.ok'

# 跑一次发布演练（不改远端），然后轮询日志
JID=$(curl -s -X POST $B/api/job/publish -H 'Content-Type: application/json' \
  -d '{"message":"演练","scope":"posts","skip_build":false,"dry_run":true}' | jq -r .id)
watch -n1 "curl -s $B/api/job/$JID?offset=0 | jq -r '.state, (.lines[-5:][]|tostring)'"
```

## 目录结构

```
console/
├── app.py            Flask 应用：路由、校验、任务运行器、预览进程管理
├── gitops.py         git 子进程封装 + 传输回退链
├── frontmatter.py    YAML front matter 解析/生成（date 保持字符串）
├── toml_edit.py      TOML 按表定位改值（保留注释）+ 数组表重写 + 校验
├── run.sh            启动器
├── README.md         本文件
└── static/
    ├── index.html / app.js / style.css   控制台前端
    ├── editor.html / editor.js / editor.css   独立文章编辑页（Vditor）
    ├── vendor/codemirror/                CodeMirror 5.65.16（MIT，本地，文件页）
    └── vendor/vditor/                    Vditor 4.0.1（MIT，本地，文章编辑页）

```
