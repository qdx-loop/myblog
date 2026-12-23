# myblog-waline

Waline 评论后端（Cloudflare Workers + D1，`@waline/worker` 0.2.0）。

- 线上地址：<https://waline.lssx.de5.net>（自定义域）
- 管理后台：<https://waline.lssx.de5.net/ui/>
- D1 数据库：`myblog-waline`（`database_id` 见 `wrangler.toml`）
- 必需密钥：`JWT_TOKEN`（`npx wrangler secret put JWT_TOKEN`）
- `src/index.ts` 里对 `/api/comment` 响应做了一层兼容处理：把根评论的 `rid: null` / `pid: null` 去掉，以匹配 `@waline/client` 3.17 用 `'rid' in comment` 判断回复的逻辑（否则新评论提交后不会立即显示、根评论缺少置顶按钮）。
- 站内「交流」页用的 `GET /api/interactions?type=all|post|message|fragment&page=1&pageSize=20`：把文章评论、留言板留言、片语评论合并为按时间倒序的分页流（按 `url` 前缀区分类型），只返回公开字段（不含 IP / 邮箱），输出与 Waline 一致的 `{ errno, data }`。实现依赖 `markdown-it`。

部署：

```sh
npm install
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```
