# myblog-waline

Waline 评论后端（Cloudflare Workers + D1，`@waline/worker` 0.2.0）。

- 线上地址：<https://waline.lssx.de5.net>（自定义域）
- 管理后台：<https://waline.lssx.de5.net/ui/>
- D1 数据库：`myblog-waline`（`database_id` 见 `wrangler.toml`）
- 必需密钥：`JWT_TOKEN`（`npx wrangler secret put JWT_TOKEN`）

部署：

```sh
npm install
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```
