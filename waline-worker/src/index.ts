import { createWalineWorker } from "@waline/worker";
import type { D1Database } from "@waline/worker";
import MarkdownIt from "markdown-it";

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

/* ---------------------------------------------------------------------------
 * 站内互动聚合接口（GET /api/interactions）
 * 把文章评论、留言板留言、片语评论合并成一条按时间倒序的分页流。
 * 只读公开字段（不含 IP / 邮箱），输出与 Waline 一致的 { errno, data }。
 * ------------------------------------------------------------------------- */
const md = new MarkdownIt({ html: false, breaks: true, linkify: true });
const renderLinkOpen = md.renderer.rules.link_open;
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet("target", "_blank");
  tokens[idx].attrSet("rel", "nofollow ugc noopener noreferrer");
  if (renderLinkOpen) return renderLinkOpen(tokens, idx, options, env, self);
  return self.renderToken(tokens, idx, options);
};

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "Content-Type",
};

const feedJson = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...CORS_HEADERS,
    },
  });

const clampInt = (raw: string | null, fallback: number, min: number, max: number): number => {
  if (raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
};

// url 前缀决定互动类型：/guestbook/ 是留言，/fragments/ 是片语评论，其余算文章评论
const KIND_EXPR = `CASE
  WHEN c.url LIKE '/fragments/%' THEN 'fragment'
  WHEN c.url LIKE '/guestbook%' THEN 'message'
  ELSE 'post'
END`;

const RESULT_KINDS: Record<string, true> = { post: true, message: true, fragment: true };

type FeedRow = {
  id: number;
  nick: string | null;
  link: string | null;
  comment: string | null;
  url: string | null;
  insertedAt: string;
  parent_nick: string | null;
  kind: string;
};

const handleInteractions = async (request: Request, env: Env): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "GET") {
    return feedJson({ errno: 405, errmsg: "METHOD_NOT_ALLOWED" }, 405);
  }
  if (!env.DB) {
    return feedJson({ errno: 500, errmsg: "DB_NOT_CONFIGURED" }, 500);
  }

  const params = new URL(request.url).searchParams;
  const typeRaw = params.get("type") ?? "all";
  const type = typeRaw === "all" || Object.hasOwn(RESULT_KINDS, typeRaw) ? typeRaw : "all";
  const page = clampInt(params.get("page"), 1, 1, 999999);
  const pageSize = clampInt(params.get("pageSize"), 20, 1, 50);

  try {
    const [totalRow, countRes, rowsRes] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS n FROM wl_Comment c
         WHERE c.status NOT IN ('waiting', 'spam') AND (? = 'all' OR ${KIND_EXPR} = ?)`,
      )
        .bind(type, type)
        .first<{ n: number }>(),
      env.DB.prepare(
        `SELECT ${KIND_EXPR} AS kind, COUNT(*) AS n FROM wl_Comment c
         WHERE c.status NOT IN ('waiting', 'spam') GROUP BY 1`,
      ).all<{ kind: string; n: number }>(),
      env.DB.prepare(
        `SELECT c.id, c.nick, c.link, c.comment, c.url, c.insertedAt,
                p.nick AS parent_nick, ${KIND_EXPR} AS kind
         FROM wl_Comment c
         LEFT JOIN wl_Comment p ON CAST(p.id AS TEXT) = c.pid
         WHERE c.status NOT IN ('waiting', 'spam') AND (? = 'all' OR ${KIND_EXPR} = ?)
         ORDER BY c.insertedAt DESC, c.id DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(type, type, pageSize, (page - 1) * pageSize)
        .all<FeedRow>(),
    ]);

    const counts = { all: 0, post: 0, message: 0, fragment: 0 };
    for (const row of countRes.results ?? []) {
      const n = Number(row.n) || 0;
      counts.all += n;
      if (Object.hasOwn(RESULT_KINDS, row.kind)) {
        counts[row.kind as keyof typeof counts] = n;
      }
    }

    const items = (rowsRes.results ?? []).map((row) => ({
      id: row.id,
      kind: row.kind,
      nick: String(row.nick ?? "").trim() || "访客",
      link: row.link ?? "",
      url: row.url ?? "/",
      html: md.render(String(row.comment ?? "")),
      insertedAt: row.insertedAt,
      time: Date.parse(row.insertedAt) || 0,
      replyTo: row.parent_nick ?? "",
    }));

    const total = Number(totalRow?.n ?? 0);
    return feedJson({
      errno: 0,
      data: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
        counts,
        items,
      },
    });
  } catch (err) {
    console.error("interactions feed failed", err);
    return feedJson({ errno: 500, errmsg: "INTERNAL_ERROR" }, 500);
  }
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/interactions") {
      return handleInteractions(request, env);
    }

    const response = await waline.fetch(request, env, ctx);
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
