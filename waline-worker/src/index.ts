import { createWalineWorker } from "@waline/worker";
import type { D1Database } from "@waline/worker";

interface Env {
  DB: D1Database;
  JWT_TOKEN: string;
  SITE_NAME: string;
  SITE_URL: string;
}

const waline = createWalineWorker<Env>();

/**
 * @waline/worker 0.2.0 的 D1 行会把未回复的 `rid`/`pid` 序列化成 null，
 * 而 @waline/client 3.17 用 `'rid' in comment` 判断是否为回复：
 * null 会被误判成回复，导致新评论提交后不立即显示、根评论不显示置顶按钮。
 * 这里按旧版服务端行为（未设置即无该键）去掉 null。
 */
const stripNullReplyIds = (value: unknown): void => {
  if (Array.isArray(value)) {
    for (const item of value) stripNullReplyIds(item);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if (record.rid === null) delete record.rid;
  if (record.pid === null) delete record.pid;
  for (const item of Object.values(record)) stripNullReplyIds(item);
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const response = await waline.fetch(request, env, ctx);
    const url = new URL(request.url);
    const contentType = response.headers.get("content-type") ?? "";
    if (!url.pathname.startsWith("/api/comment") || !contentType.includes("application/json")) {
      return response;
    }
    try {
      const payload = await response.clone().json();
      stripNullReplyIds(payload);
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      return new Response(JSON.stringify(payload), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch {
      return response;
    }
  },
};
