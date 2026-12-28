"""myblog-console — 本地/LAN 博客控制台 Flask 应用。

默认监听 0.0.0.0（仅允许私有网段与回环地址访问，无登录）。
唯一写盘入口是 resolve()+atomic_write()。
运行期数据（配置/备份/回收站/askpass）全部放在 ~/.config/myblog-console/。
"""

from __future__ import annotations

import argparse
import atexit
import base64
import collections
import hashlib
import hmac
import ipaddress
import json
import mimetypes
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import tomllib
import uuid
import webbrowser
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from flask import (
    Flask,
    Response,
    jsonify,
    request,
    send_file,
    send_from_directory,
)

import frontmatter as fm
import gitops as g
import toml_edit as te

# ---------------------------------------------------------------------------
# 常量与路径
# ---------------------------------------------------------------------------
ROOT = Path(os.environ.get("MYBLOG_ROOT", "/home/qdx/myblog")).resolve()
HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"

CONFIG_DIR = Path(os.path.expanduser("~/.config/myblog-console"))
CONFIG_FILE = CONFIG_DIR / "config.json"
PUBLIC_AUTH_FILE = CONFIG_DIR / "public-auth.json"
PUBLIC_HOST = os.environ.get("MYBLOG_PUBLIC_HOST", "console.lssx.de5.net").strip().lower()
BACKUP_DIR = CONFIG_DIR / "backups"
TRASH_DIR = CONFIG_DIR / "trash"
BACKUP_KEEP = 10      # 每个配置文件最多保留的备份份数
TRASH_KEEP_MAX = 50   # 回收站最多保留的条目数

SITE_URL = g.SITE_URL

MAX_EDIT_BYTES = 2 * 1024 * 1024  # >2 MiB 视为二进制，不内联编辑
SEARCH_SKIP_DIRS = {".git", "themes", "public", "resources", "node_modules", ".obsidian", ".trae"}

DEFAULT_CONFIG = {
    "port": 8787,
    "root": str(ROOT),
    "github_token": "",
    "trash_keep_days": 30,
}


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    try:
        if CONFIG_FILE.exists():
            data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                cfg.update(data)
    except Exception:
        pass
    return cfg


def ensure_config() -> dict:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    TRASH_DIR.mkdir(parents=True, exist_ok=True)
    if not CONFIG_FILE.exists():
        CONFIG_FILE.write_text(
            json.dumps(DEFAULT_CONFIG, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        os.chmod(CONFIG_FILE, 0o600)
    return load_config()


CONFIG = ensure_config()


# ---------------------------------------------------------------------------
# 异常
# ---------------------------------------------------------------------------
class BadPath(Exception):
    pass


class Conflict(Exception):
    def __init__(self, current_etag: str, current_content: str, current_mtime: int = 0):
        super().__init__("conflict")
        self.current_etag = current_etag
        self.current_content = current_content
        self.current_mtime = int(current_mtime or 0)


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


# ---------------------------------------------------------------------------
# 路径解析（唯一入口）
# ---------------------------------------------------------------------------
def resolve(rel: str) -> Path:
    if not rel or rel.startswith("/") or "\x00" in rel or "\\" in rel:
        raise BadPath("非法路径")
    p = (ROOT / rel).resolve()
    if p != ROOT and ROOT not in p.parents:
        raise BadPath("越界路径")
    if p == ROOT or p.relative_to(ROOT).parts[0] == ".git":
        raise BadPath("禁止访问 .git")
    return p


def rel_of(p: Path) -> str:
    return p.relative_to(ROOT).as_posix()


def atomic_write(p: Path, data: bytes) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.parent / (p.name + ".mbc-tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, p)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def etag_of(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()[:16]


def _overwrite_backup(rel: str, data: bytes) -> str | None:
    """冲突覆盖前给被丢弃的磁盘内容留一份单槽备份（每个路径只保留最近一份，不随次数增长）。"""
    try:
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha1(rel.encode("utf-8")).hexdigest()[:10]
        target = BACKUP_DIR / f"overwrite-{digest}-{Path(rel).name}"
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, target)
        return target.name
    except OSError:
        return None


def is_binary(data: bytes) -> bool:
    return b"\x00" in data[:8192]


# ---------------------------------------------------------------------------
# Job 运行器
# ---------------------------------------------------------------------------
class Job:
    __slots__ = ("id", "kind", "state", "rc", "lines", "created", "proc", "_lock")

    def __init__(self, jid: str, kind: str):
        self.id = jid
        self.kind = kind
        self.state = "running"
        self.rc = 0
        self.lines: list[str] = []
        self.created = time.time()
        self.proc = None
        self._lock = threading.Lock()

    def log(self, line: str) -> None:
        with self._lock:
            self.lines.append(line)

    def snapshot(self, offset: int) -> dict:
        with self._lock:
            new = self.lines[offset:]
            return {
                "id": self.id,
                "kind": self.kind,
                "state": self.state,
                "rc": self.rc,
                "lines": new,
                "next_offset": offset + len(new),
            }


JOBS: dict[str, Job] = {}
_JOBS_LOCK = threading.Lock()


def start_job(kind: str, fn: Callable[[Job], tuple[str, int] | None]) -> Job:
    jid = uuid.uuid4().hex[:12]
    job = Job(jid, kind)
    with _JOBS_LOCK:
        JOBS[jid] = job
        # 简易回收：超过 50 个的旧 job 删掉
        if len(JOBS) > 50:
            oldest = sorted(JOBS.values(), key=lambda j: j.created)
            for j in oldest[: len(JOBS) - 50]:
                JOBS.pop(j.id, None)

    def runner():
        result = None
        try:
            result = fn(job)
        except Exception as e:  # noqa: BLE001
            job.log(f"[ERROR] {e}")
            job.state = "failed"
            job.rc = 1
            return
        state, rc = result if isinstance(result, tuple) else ("done", 0)
        if job.state != "canceled":
            job.state = state
        job.rc = rc

    t = threading.Thread(target=runner, daemon=True)
    t.start()
    return job


# ---------------------------------------------------------------------------
# Flask 应用
# ---------------------------------------------------------------------------
app = Flask(__name__, static_folder=str(STATIC), static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 20 * 1024 * 1024
# 本地控制台每次都取最新的 app.js / 样式，避免改了前端却跑在旧缓存上
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
app.config["JSON_AS_ASCII"] = False
# 不排序 JSON 键：/api/config 的 parsed 要保持 TOML 文件里的书写顺序，
# 前端表单按此顺序渲染分组与字段。
app.json.sort_keys = False


def _is_lan_ip(value: str) -> bool:
    """回环 / RFC1918 私有网段 / 链路本地地址。"""
    try:
        addr = ipaddress.ip_address(str(value or "").strip())
    except ValueError:
        return False
    return bool(addr.is_private or addr.is_loopback or addr.is_link_local)


def _lan_ip() -> str:
    """取本机在局域网中的 IPv4 地址（优先真实局域网网卡，避开 tun/198.18 测试网段）。"""
    exclude = (
        ipaddress.ip_network("198.18.0.0/15"),
        ipaddress.ip_network("169.254.0.0/16"),
    )
    candidates: list[str] = []
    try:
        out = subprocess.run(
            ["hostname", "-I"], capture_output=True, text=True, timeout=2
        ).stdout
        candidates.extend(out.split())
    except Exception:
        pass
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("10.255.255.255", 1))
            candidates.append(s.getsockname()[0])
        finally:
            s.close()
    except OSError:
        pass
    for cand in candidates:
        try:
            ip = ipaddress.ip_address(cand)
        except ValueError:
            continue
        if ip.version != 4 or ip.is_loopback or ip.is_link_local:
            continue
        if any(ip in net for net in exclude):
            continue
        return str(ip)
    return ""


def _request_host() -> str:
    raw = (request.host or "").strip().lower()
    if raw.startswith("["):
        return raw[1:].split("]", 1)[0]
    return raw.split(":", 1)[0]


def _public_auth_ok() -> bool:
    """校验 Cloudflare Tunnel 公网入口的 HTTP Basic 凭据。"""
    raw = request.headers.get("Authorization", "")
    if not raw.startswith("Basic "):
        return False
    try:
        decoded = base64.b64decode(raw[6:]).decode("utf-8")
        user, password = decoded.split(":", 1)
        auth = json.loads(PUBLIC_AUTH_FILE.read_text(encoding="utf-8"))
        salt = bytes.fromhex(auth["salt"])
        expected = bytes.fromhex(auth["hash"])
        iterations = int(auth.get("iterations", 200000))
    except Exception:
        return False
    if user != auth.get("username"):
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return hmac.compare_digest(actual, expected)


@app.before_request
def _guard():
    host = _request_host()
    # Cloudflare Tunnel 来的请求:host 是公网子域,或带有 Cloudflare 的客户端 IP 头。
    # 公网入口必须 Basic 认证;局域网/本机仍然免密。
    is_tunnel = host == PUBLIC_HOST or request.headers.get("Cf-Connecting-Ip") is not None
    if is_tunnel:
        if _public_auth_ok():
            return None
        resp = jsonify({"error": "需要登录"})
        resp.status_code = 401
        resp.headers["WWW-Authenticate"] = 'Basic realm="myblog console", charset="UTF-8"'
        return resp

    # 允许本机与局域网设备访问（无密码）；其他来源一律拒绝
    if not _is_lan_ip(request.remote_addr or ""):
        return jsonify({"error": "仅允许本机或局域网访问"}), 403
    # 防 DNS rebinding：只接受 localhost / 局域网 IP / 本机名 / .local 等内网域名
    if (
        host in {"localhost", "::1"}
        or host == socket.gethostname().lower()
        or host.endswith((".local", ".lan", ".home.arpa", ".internal"))
        or _is_lan_ip(host)
    ):
        return None
    return jsonify({"error": "非法 Host 头"}), 403


@app.errorhandler(BadPath)
def _bad_path(e):
    return jsonify({"error": str(e)}), 400


@app.errorhandler(Conflict)
def _conflict(e: Conflict):
    return (
        jsonify(
            {
                "error": "conflict",
                "current_etag": e.current_etag,
                "current_mtime": e.current_mtime,
                "current_content": e.current_content,
                "current_raw": e.current_content,
            }
        ),
        409,
    )


@app.errorhandler(ApiError)
def _api_error(e: ApiError):
    return jsonify({"error": e.message}), e.status


@app.errorhandler(400)
def _e400(e):
    return jsonify({"error": "请求无效"}), 400


@app.errorhandler(403)
def _e403(e):
    return jsonify({"error": "禁止访问"}), 403


@app.errorhandler(404)
def _e404(e):
    return jsonify({"error": "未找到"}), 404


@app.errorhandler(409)
def _e409(e):
    return jsonify({"error": "conflict"}), 409


@app.errorhandler(413)
def _e413(e):
    return jsonify({"error": "内容超过 20 MiB 限制"}), 413


@app.errorhandler(500)
def _e500(e):
    return jsonify({"error": "服务器内部错误"}), 500


def _json() -> dict:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("请求体必须是 JSON 对象")
    return data


def _arg(name: str, default=None):
    v = request.args.get(name)
    return default if v is None else v


def _int_arg(name: str, default: int, lo: int, hi: int) -> int:
    raw = _arg(name)
    if raw is None or raw == "":
        return default
    try:
        v = int(raw)
    except (TypeError, ValueError):
        raise ApiError(f"{name} 必须是整数")
    return max(lo, min(hi, v))


# ---------------------------------------------------------------------------
# 静态外壳
# ---------------------------------------------------------------------------
@app.get("/")
def index():
    return send_from_directory(STATIC, "index.html")


@app.get("/editor")
@app.get("/editor/")
def editor_page():
    return send_from_directory(STATIC, "editor.html")


@app.get("/images/<path:filename>")
def site_images(filename):
    """让控制台/编辑页预览仓库 static/images 下已上传的图片（站点发布路径同为 /images/...）。"""
    return send_from_directory(ROOT / "static" / "images", filename)


# ---------------------------------------------------------------------------
# 步骤 2 — 通用文件 API
# ---------------------------------------------------------------------------
@app.get("/api/tree")
def api_tree():
    rel = _arg("dir", "") or ""
    base = resolve(rel) if rel else ROOT
    if not base.is_dir():
        raise ApiError("不是目录")
    entries = []
    try:
        children = sorted(base.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
    except PermissionError:
        children = []
    for p in children:
        name = p.name
        if rel == "" and name == ".git":
            continue
        if name == ".git":
            continue
        try:
            st = p.stat()
        except OSError:
            continue
        is_dir = p.is_dir()
        binary = False
        if not is_dir:
            binary = _looks_binary(p)
        entries.append(
            {
                "name": name,
                "path": rel_of(p),
                "is_dir": is_dir,
                "size": 0 if is_dir else st.st_size,
                "mtime": int(st.st_mtime),
                "binary": binary,
            }
        )
    return jsonify({"dir": rel, "entries": entries})


def _looks_binary(p: Path) -> bool:
    try:
        with p.open("rb") as f:
            return is_binary(f.read(8192))
    except OSError:
        return True


@app.get("/api/file")
def api_file_get():
    rel = _arg("path", "")
    p = resolve(rel)
    if not p.is_file():
        raise ApiError("文件不存在", 404)
    data = p.read_bytes()
    st = p.stat()
    binary = len(data) > MAX_EDIT_BYTES or is_binary(data)
    content = "" if binary else data.decode("utf-8", errors="replace")
    return jsonify(
        {
            "path": rel,
            "content": content,
            "size": st.st_size,
            "mtime": int(st.st_mtime),
            "etag": etag_of(data),
            "binary": binary,
        }
    )


@app.get("/api/file/download")
def api_file_download():
    rel = _arg("path", "")
    p = resolve(rel)
    if not p.is_file():
        raise ApiError("文件不存在", 404)
    mime = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
    return send_file(p, mimetype=mime, as_attachment=True, download_name=p.name)


@app.put("/api/file")
def api_file_put():
    body = _json()
    rel = body.get("path", "")
    p = resolve(rel)
    if not p.is_file():
        raise ApiError("文件不存在", 404)
    current = p.read_bytes()
    want = body.get("etag")
    if want is not None and want != etag_of(current):
        raise Conflict(
            etag_of(current),
            current.decode("utf-8", errors="replace"),
            int(p.stat().st_mtime),
        )
    content = body.get("content", "")
    if not isinstance(content, str):
        raise ApiError("content 必须是字符串")
    new = content.encode("utf-8")
    backup = _overwrite_backup(rel, current) if body.get("force") is True else None
    atomic_write(p, new)
    return jsonify(
        {
            "ok": True,
            "etag": etag_of(new),
            "mtime": int(p.stat().st_mtime),
            "backup": backup,
        }
    )


@app.post("/api/file/new")
def api_file_new():
    body = _json()
    rel = body.get("path", "")
    p = resolve(rel)
    if p.exists():
        raise ApiError("目标已存在", 409)
    content = body.get("content", "")
    atomic_write(p, (content or "").encode("utf-8"))
    return jsonify({"ok": True, "path": rel})


@app.post("/api/file/rename")
def api_file_rename():
    body = _json()
    src = resolve(body.get("from", ""))
    dst = resolve(body.get("to", ""))
    if not src.exists():
        raise ApiError("源不存在", 404)
    if dst.exists():
        raise ApiError("目标已存在", 409)
    if src.is_dir() and src in dst.parents:
        raise ApiError("不能把目录移动到自身内部")
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        src.rename(dst)
    except OSError as e:
        raise ApiError(f"重命名失败：{e}")
    return jsonify({"ok": True, "to": rel_of(dst)})


@app.post("/api/file/delete")
def api_file_delete():
    body = _json()
    rel = body.get("path", "")
    p = resolve(rel)
    if not p.exists():
        raise ApiError("路径不存在", 404)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dest = TRASH_DIR / ts / rel
    n = 2
    while dest.exists():
        dest = TRASH_DIR / f"{ts}-{n}" / rel
        n += 1
    dest.parent.mkdir(parents=True, exist_ok=True)
    # 目录或文件整体移入回收站
    os.replace(p, dest) if p.is_file() else _move_tree(p, dest)
    _prune_trash()
    return jsonify({"ok": True, "trashed": str(dest)})


def _move_tree(src: Path, dest: Path) -> None:
    import shutil

    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dest))


def _prune_trash() -> None:
    """回收站按天数 + 条数双重上限清理，避免长期占用空间。"""
    keep = int(CONFIG.get("trash_keep_days", 30) or 0)
    cutoff = time.time() - keep * 86400 if keep > 0 else None
    try:
        dirs = [d for d in TRASH_DIR.iterdir() if d.is_dir()]
        dirs.sort(key=lambda d: d.name)  # 目录名是 UTC 时间戳，天然有序
        drop = set()
        if cutoff is not None:
            drop.update(d for d in dirs if d.stat().st_mtime < cutoff)
        remain = [d for d in dirs if d not in drop]
        if len(remain) > TRASH_KEEP_MAX:
            drop.update(remain[: len(remain) - TRASH_KEEP_MAX])
        if drop:
            import shutil

            for d in drop:
                shutil.rmtree(d, ignore_errors=True)
    except OSError:
        pass


@app.get("/api/search")
def api_search():
    q = (_arg("q", "") or "").strip()
    limit = _int_arg("limit", 50, 1, 500)
    if not q:
        return jsonify({"hits": []})
    ql = q.lower()
    hits = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in SEARCH_SKIP_DIRS]
        for fn in filenames:
            if len(hits) >= limit:
                break
            p = Path(dirpath) / fn
            try:
                if p.stat().st_size > 1024 * 1024:
                    continue
                with p.open("rb") as f:
                    raw = f.read()
                if is_binary(raw):
                    continue
                text = raw.decode("utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            rel = rel_of(p)
            for i, line in enumerate(text.split("\n"), 1):
                if ql in line.lower():
                    hits.append({"path": rel, "line": i, "text": line[:400]})
                    if len(hits) >= limit:
                        break
    return jsonify({"hits": hits[:limit]})


# ---------------------------------------------------------------------------
# 步骤 3 — 文章管理
# ---------------------------------------------------------------------------
POSTS_DIR = ROOT / "content" / "posts"


def _post_files() -> list[Path]:
    if not POSTS_DIR.is_dir():
        return []
    # _index.md 是 Hugo 的栏目元数据（section 首页），不是文章，控制台不列出/不计数
    return sorted(p for p in POSTS_DIR.rglob("*.md") if p.name != "_index.md")


def _post_file(rel: str) -> Path:
    """文章接口只允许 content/posts 下的 .md 文件。"""
    p = resolve(rel)
    if not p.is_relative_to(POSTS_DIR) or p.suffix.lower() != ".md":
        raise BadPath("只能操作 content/posts 下的 .md 文章")
    return p


def _date_ts(raw) -> float:
    """front matter 的 date → 时间戳；解析不了返回 0（排到最后）。"""
    s = str(raw or "").strip()
    if not s:
        return 0.0
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(s).timestamp()
    except ValueError:
        pass
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).timestamp()
        except ValueError:
            pass
    return 0.0


def _wordcount(body: str) -> int:
    # 中日韩按字计，英文按词计
    cjk = len(re.findall(r"[\u4e00-\u9fff]", body))
    latin = len(re.findall(r"[A-Za-z0-9]+", body))
    return cjk + latin


@app.get("/api/posts")
def api_posts():
    out = []
    for p in _post_files():
        rel = rel_of(p)
        try:
            raw = p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        meta, body, has = fm.parse(raw)
        st = p.stat()
        title = str(meta.get("title") or p.stem)
        date = meta.get("date") or ""
        out.append(
            {
                "path": rel,
                "title": title,
                "date": str(date),
                "date_ts": _date_ts(date),
                "draft": bool(meta.get("draft", False)),
                "tags": meta.get("tags") or [],
                "categories": meta.get("categories") or [],
                "weight": meta.get("weight", 0),
                "summary": (meta.get("description") or body.strip()[:120]).strip(),
                "wordcount": _wordcount(body),
                "size": st.st_size,
                "mtime": int(st.st_mtime),
            }
        )
    out.sort(key=lambda i: (i["date_ts"], i["mtime"]), reverse=True)
    return jsonify(out)


@app.get("/api/post")
def api_post_get():
    rel = _arg("path", "")
    p = _post_file(rel)
    if not p.is_file():
        raise ApiError("文章不存在", 404)
    raw_bytes = p.read_bytes()
    raw = raw_bytes.decode("utf-8", errors="replace")
    meta, body, _ = fm.parse(raw)
    return jsonify(
        {
            "path": rel,
            "meta": meta,
            "body": body,
            "raw": raw,
            "etag": etag_of(raw_bytes),
            "mtime": int(p.stat().st_mtime),
        }
    )


@app.get("/api/post/etag")
def api_post_etag():
    """轻量探测：只返回当前 etag/mtime，用于发现外部修改。"""
    rel = _arg("path", "")
    p = _post_file(rel)
    if not p.is_file():
        raise ApiError("文章不存在", 404)
    data = p.read_bytes()
    return jsonify({"etag": etag_of(data), "mtime": int(p.stat().st_mtime)})


@app.put("/api/post")
def api_post_put():
    body = _json()
    rel = body.get("path", "")
    p = _post_file(rel)
    if not p.is_file():
        raise ApiError("文章不存在", 404)
    current = p.read_bytes()
    want = body.get("etag")
    if want is not None and want != etag_of(current):
        raise Conflict(
            etag_of(current),
            current.decode("utf-8", errors="replace"),
            int(p.stat().st_mtime),
        )
    meta = body.get("meta")
    if not isinstance(meta, dict):
        raise ApiError("meta 必须是对象")
    if "title" in meta and (not isinstance(meta["title"], str) or not meta["title"].strip()):
        raise ApiError("标题不能为空")
    for _k in ("tags", "categories"):
        if _k in meta and not (
            isinstance(meta[_k], list)
            and all(isinstance(x, (str, int, float)) for x in meta[_k])
        ):
            raise ApiError(f"{_k} 必须是数组")
    if "weight" in meta and not isinstance(meta["weight"], int):
        raise ApiError("weight 必须是整数")
    content = body.get("body", "")
    if not isinstance(content, str):
        raise ApiError("body 必须是字符串")
    text = fm.emit(meta, content)
    data = text.encode("utf-8")
    backup = _overwrite_backup(rel, current) if body.get("force") is True else None
    atomic_write(p, data)
    return jsonify(
        {
            "ok": True,
            "etag": etag_of(data),
            "mtime": int(p.stat().st_mtime),
            "backup": backup,
        }
    )


@app.post("/api/post/new")
def api_post_new():
    body = _json()
    title = str(body.get("title", "") or "").strip()
    if not title:
        raise ApiError("标题不能为空")
    tags = body.get("tags") or []
    categories = body.get("categories") or []
    if not isinstance(tags, list) or not isinstance(categories, list):
        raise ApiError("tags / categories 必须是数组")
    description = str(body.get("description", "") or "")
    draft = bool(body.get("draft", False))
    filename = str(body.get("filename", "") or "").strip()

    slug = fm.slugify(filename) if filename else fm.slugify(title)
    if not slug:
        slug = "post-" + datetime.now().strftime("%Y%m%d%H%M%S")

    posts_dir = ROOT / "content" / "posts"
    posts_dir.mkdir(parents=True, exist_ok=True)

    # 冲突追加 -2, -3 ...
    target = posts_dir / f"{slug}.md"
    n = 2
    while target.exists():
        target = posts_dir / f"{slug}-{n}.md"
        n += 1

    meta = fm.new_meta(title, tags, categories, description, draft)
    atomic_write(target, fm.emit(meta, "").encode("utf-8"))
    return jsonify({"ok": True, "path": rel_of(target)})


@app.get("/api/meta")
def api_meta():
    tags, cats, weights = set(), set(), set()
    for p in _post_files():
        try:
            meta, _, has = fm.parse(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not has:
            continue
        for t in meta.get("tags") or []:
            if t:
                tags.add(str(t))
        for c in meta.get("categories") or []:
            if c:
                cats.add(str(c))
        if isinstance(meta.get("weight"), int):
            weights.add(meta["weight"])
    return jsonify(
        {
            "tags": sorted(tags),
            "categories": sorted(cats),
            "weights": sorted(weights),
        }
    )


# ---------------------------------------------------------------------------
# 片语：不是正式文章，只是 content/fragments/ 下的几句话
# ---------------------------------------------------------------------------
FRAGMENTS_DIR = ROOT / "content" / "fragments"
FRAGMENT_MAX_CHARS = 5000


def _fragment_files() -> list[Path]:
    if not FRAGMENTS_DIR.is_dir():
        return []
    return sorted(p for p in FRAGMENTS_DIR.glob("*.md") if p.name != "_index.md")


def _fragment_file(rel: str) -> Path:
    """片语接口只允许 content/fragments 下的 .md 文件（不含 _index.md）。"""
    p = resolve(rel)
    if (
        not p.is_relative_to(FRAGMENTS_DIR)
        or p.suffix.lower() != ".md"
        or p.name == "_index.md"
    ):
        raise BadPath("只能操作 content/fragments 下的片语 .md 文件")
    return p


def _fragment_date(raw) -> str:
    """规范化为带时区的 ISO 字符串；留空用当前时间。"""
    s = str(raw or "").strip()
    if not s:
        return datetime.now().astimezone().isoformat(timespec="seconds")
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        raise ApiError("日期格式不正确（示例：2026-12-23T22:10:00+08:00）")
    if dt.tzinfo is None:
        dt = dt.astimezone()
    return dt.isoformat(timespec="seconds")


def _fragment_title(text: str) -> str:
    """取第一行做页面标题（浏览器标签 / RSS 用），去掉 Markdown 记号。"""
    line = ""
    for raw in text.splitlines():
        cand = raw.strip()
        if cand:
            line = cand
            break
    line = re.sub(r"[#>*_`~\[\]()!|]+", " ", line)
    line = re.sub(r"\s+", " ", line).strip()
    if len(line) > 36:
        line = line[:36].rstrip() + "…"
    return line or "片语"


def _fragment_text(raw) -> str:
    text = str(raw or "").strip()
    if not text:
        raise ApiError("片语内容不能为空")
    if len(text) > FRAGMENT_MAX_CHARS:
        raise ApiError(f"片语最多 {FRAGMENT_MAX_CHARS} 字（当前 {len(text)} 字）")
    return text


def _fragment_payload(text: str, date: str) -> bytes:
    meta = {"title": _fragment_title(text), "date": date}
    return fm.emit(meta, text).encode("utf-8")


@app.get("/api/fragments")
def api_fragments():
    out = []
    for p in _fragment_files():
        rel = rel_of(p)
        try:
            raw = p.read_bytes()
            st = p.stat()
        except OSError:
            continue
        text = raw.decode("utf-8", errors="replace")
        meta, body, _ = fm.parse(text)
        date = str(meta.get("date") or "")
        out.append(
            {
                "path": rel,
                "title": str(meta.get("title") or ""),
                "date": date,
                "date_ts": _date_ts(date),
                "text": body.strip("\n"),
                "etag": etag_of(raw),
                "mtime": int(st.st_mtime),
            }
        )
    out.sort(key=lambda i: (i["date_ts"], i["mtime"]), reverse=True)
    return jsonify(out)


@app.post("/api/fragments")
def api_fragment_new():
    body = _json()
    text = _fragment_text(body.get("text"))
    date = _fragment_date(body.get("date"))
    FRAGMENTS_DIR.mkdir(parents=True, exist_ok=True)
    try:
        dt = datetime.fromisoformat(date).astimezone()
    except ValueError:
        dt = datetime.now()
    base = dt.strftime("%Y%m%d-%H%M%S")
    target = FRAGMENTS_DIR / f"{base}.md"
    n = 2
    while target.exists():
        target = FRAGMENTS_DIR / f"{base}-{n}.md"
        n += 1
    data = _fragment_payload(text, date)
    atomic_write(target, data)
    return jsonify(
        {
            "ok": True,
            "path": rel_of(target),
            "date": date,
            "etag": etag_of(data),
            "mtime": int(target.stat().st_mtime),
        }
    )


@app.put("/api/fragments")
def api_fragment_put():
    body = _json()
    rel = body.get("path", "")
    p = _fragment_file(rel)
    if not p.is_file():
        raise ApiError("片语不存在", 404)
    current = p.read_bytes()
    want = body.get("etag")
    if want is not None and want != etag_of(current):
        raise Conflict(
            etag_of(current),
            current.decode("utf-8", errors="replace"),
            int(p.stat().st_mtime),
        )
    text = _fragment_text(body.get("text"))
    date = _fragment_date(body.get("date"))
    data = _fragment_payload(text, date)
    backup = _overwrite_backup(rel, current) if body.get("force") is True else None
    atomic_write(p, data)
    return jsonify(
        {
            "ok": True,
            "path": rel,
            "date": date,
            "etag": etag_of(data),
            "mtime": int(p.stat().st_mtime),
            "backup": backup,
        }
    )


# ---------------------------------------------------------------------------
# 步骤 4 — 图片上传
# ---------------------------------------------------------------------------
_SAFE_NAME = re.compile(r"[^A-Za-z0-9._\u4e00-\u9fff-]")


def _store_upload(f, custom_dir: str = "") -> dict:
    """保存一个上传文件到 static/images/ 或指定目录，返回路径与站点 URL。"""
    if not f or not f.filename:
        raise ApiError("空文件")
    now = datetime.now()
    reldir = custom_dir.strip("/") if custom_dir else f"static/images/{now:%Y}/{now:%m}"
    dest_dir = resolve(reldir) if reldir else ROOT
    dest_dir.mkdir(parents=True, exist_ok=True)

    name = f.filename.replace("\\", "/").split("/")[-1]
    stem, ext = os.path.splitext(name)
    stem = _SAFE_NAME.sub("_", stem) or "image"
    ext = ext.lower() or ".png"
    if not ext.startswith("."):
        ext = "." + ext
    base = stem + ext
    target = dest_dir / base
    n = 2
    while target.exists():
        target = dest_dir / f"{stem}-{n}{ext}"
        n += 1

    f.save(str(target))
    rel = rel_of(target)
    # static/ 下的文件按站点根发布
    if rel.startswith("static/"):
        url = "/" + rel[len("static/") :]
    else:
        url = "/" + rel
    md = f"![{stem}]({url})"
    return {"path": rel, "url": url, "markdown": md, "stem": stem}


@app.post("/api/upload")
def api_upload():
    if "file" not in request.files:
        raise ApiError("缺少 file 字段")
    info = _store_upload(request.files["file"], (request.form.get("dir") or "").strip())
    return jsonify({"ok": True, "path": info["path"], "url": info["url"], "markdown": info["markdown"]})


@app.post("/api/editor/upload")
def api_editor_upload():
    """Vditor 图片上传：支持多文件字段 file[]，返回 Vditor 约定的 JSON。"""
    files = request.files.getlist("file[]") or request.files.getlist("file")
    files = [f for f in files if f and f.filename]
    if not files:
        return jsonify({"msg": "缺少文件", "code": 1, "data": {"errFiles": [], "succMap": {}}})
    custom_dir = (request.form.get("dir") or "").strip()
    succ: dict[str, str] = {}
    errs: list[str] = []
    for f in files:
        try:
            info = _store_upload(f, custom_dir)
            succ[f.filename] = info["url"]
        except Exception:
            errs.append(f.filename)
    return jsonify(
        {
            "msg": "" if not errs else "部分文件上传失败",
            "code": 0,
            "data": {"errFiles": errs, "succMap": succ},
        }
    )


# ---------------------------------------------------------------------------
# 步骤 5 — 站点配置编辑器（config/_default/*.toml，通用 schema 驱动）
# ---------------------------------------------------------------------------
# 固定顺序；不存在的文件也会列出（exists=false），只有旧版 hugo.toml 例外。
CONFIG_FILES: list[tuple[str, str]] = [
    ("config/_default/hugo.toml", "站点基础 hugo.toml"),
    ("config/_default/params.toml", "主题参数 params.toml"),
    ("config/_default/languages.zh-cn.toml", "语言与作者 languages.zh-cn.toml"),
    ("config/_default/menus.zh-cn.toml", "导航菜单 menus.zh-cn.toml"),
    ("config/_default/markup.toml", "Markdown 渲染 markup.toml"),
    ("config/_default/module.toml", "模块 module.toml"),
]
LEGACY_CONFIG_FILE = ("hugo.toml", "hugo.toml（站点配置）")
LANGUAGE_FILE = "config/_default/languages.zh-cn.toml"
_BACKUP_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def _dig(parsed: dict, table: str, key: str):
    node = parsed
    if table:
        for part in table.split("."):
            if not isinstance(node, dict) or part not in node:
                return None
            node = node[part]
    if isinstance(node, dict):
        return node.get(key)
    return None


def _config_entries() -> list[tuple[str, str]]:
    """只列出磁盘上真实存在的配置文件（换/退主题后不会出现空洞条目）。"""
    entries: list[tuple[str, str]] = []
    for rel, label in CONFIG_FILES:
        try:
            if resolve(rel).is_file():
                entries.append((rel, label))
        except BadPath:
            continue
    rel = LEGACY_CONFIG_FILE[0]
    try:
        if resolve(rel).is_file():
            entries.append(LEGACY_CONFIG_FILE)
    except BadPath:
        pass
    return entries


def _config_rel(path) -> str:
    """把请求里的 path 校验成允许编辑的配置文件相对路径。"""
    if not isinstance(path, str):
        raise ApiError("path 必须是字符串")
    rel = path.strip().replace("\\", "/").lstrip("/")
    allowed = {p for p, _ in _config_entries()}
    if rel not in allowed:
        raise ApiError("只能编辑配置文件：" + "、".join(sorted(allowed)))
    resolve(rel)  # 再过一遍唯一路径入口
    return rel


def _config_parse(rel: str, raw: str) -> dict:
    try:
        parsed = tomllib.loads(raw)
    except tomllib.TOMLDecodeError as e:
        raise ApiError(f"{rel} 解析失败: line {e.lineno} col {e.colno}: {e.msg}")
    if not isinstance(parsed, dict):
        raise ApiError(f"{rel} 的顶层不是表")
    return parsed


def _config_read(rel: str) -> tuple[str, dict, str | None, int]:
    """返回 (raw, parsed, etag, mtime)；文件不存在时 raw='' etag=None。"""
    p = resolve(rel)
    if not p.is_file():
        return "", {}, None, 0
    data = p.read_bytes()
    return (
        data.decode("utf-8", errors="replace"),
        _config_parse(rel, data.decode("utf-8", errors="replace")),
        etag_of(data),
        int(p.stat().st_mtime),
    )


def _config_backup(rel: str, data: bytes) -> str | None:
    """把旧文件存到 ~/.config/myblog-console/backups/<basename>.<时间戳>。"""
    if not data:
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    base = rel.rsplit("/", 1)[-1]
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = BACKUP_DIR / f"{base}.{stamp}"
    n = 1
    while target.exists():  # 同一秒多次保存：加序号，绝不覆盖旧备份
        target = BACKUP_DIR / f"{base}.{stamp}-{n}"
        n += 1
    target.write_bytes(data)
    _prune_backups(base)
    return target.name


def _prune_backups(base: str) -> None:
    """每个配置文件只保留最近 BACKUP_KEEP 份备份，避免无限增长。"""
    try:
        items = [p for p in BACKUP_DIR.glob(base + ".*") if p.is_file()]
        items.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        for p in items[BACKUP_KEEP:]:
            try:
                p.unlink()
            except OSError:
                pass
    except OSError:
        pass


@app.get("/api/config/list")
def api_config_list():
    out = []
    for rel, label in _config_entries():
        p = resolve(rel)
        st = p.stat() if p.is_file() else None
        out.append(
            {
                "path": rel,
                "label": label,
                "exists": st is not None,
                "size": int(st.st_size) if st else 0,
                "mtime": int(st.st_mtime) if st else 0,
            }
        )
    return jsonify({"files": out})


@app.get("/api/config")
def api_config_get():
    rel = _config_rel(_arg("path", ""))
    raw, parsed, etag, mtime = _config_read(rel)
    return jsonify(
        {
            "path": rel,
            "raw": raw,
            "parsed": parsed,
            "etag": etag,
            "mtime": mtime,
            "exists": etag is not None,
        }
    )


def _apply_values(rel: str, text: str, values) -> str:
    """values = [{"table","key","value"}]；只写入与当前解析值不同的项。"""
    if not isinstance(values, list):
        raise ApiError('values 必须是 {"table","key","value"} 数组')
    current = _config_parse(rel, text)
    for item in values:
        if not isinstance(item, dict):
            raise ApiError("values 的每一项必须是对象")
        key = item.get("key")
        if not isinstance(key, str) or not key or "." in key:
            raise ApiError(f"values 项的 key 非法：{key!r}")
        table = item.get("table")
        table = "" if table is None else str(table)
        if "value" not in item:
            raise ApiError(f"values 项 {key} 缺少 value")
        value = item["value"]
        got = _dig(current, table, key)
        if got is not None and te.norm_value(got) == te.norm_value(value):
            continue  # 值未变：不写盘、不搬动键、不产生 churn
        try:
            text = te.set_value(text, table, key, value)
        except te.TomlEditError as e:
            raise ApiError(f"{('[' + table + '] ') if table else ''}{key} 写入失败：{e}")
        except (ValueError, TypeError) as e:
            raise ApiError(f"{key} 的值非法：{e}")
        current = _config_parse(rel, text)
    return text


def _apply_arrays(rel: str, text: str, arrays) -> str:
    """arrays = {"main": [{...}, ...]} → 整体重写 [[main]] 数组表。"""
    if not isinstance(arrays, dict):
        raise ApiError("arrays 必须是 {表名: [对象]} 对象")
    for table, items in arrays.items():
        if not isinstance(table, str) or not table.strip():
            raise ApiError("arrays 的键必须是非空表名")
        if not isinstance(items, list) or any(not isinstance(it, dict) for it in items):
            raise ApiError(f"arrays[{table}] 必须是对象数组")
        try:
            text = te.set_table_array(text, table.strip(), items)
        except te.TomlEditError as e:
            raise ApiError(f"[[{table}]] 写入失败：{e}")
    return text


@app.put("/api/config")
def api_config_put():
    body = _json()
    rel = _config_rel(body.get("path"))
    p = resolve(rel)

    exists = p.is_file()
    old_bytes = p.read_bytes() if exists else b""
    raw = old_bytes.decode("utf-8", errors="replace")
    want = body.get("etag")
    if want is not None and exists and want != etag_of(old_bytes):
        raise Conflict(etag_of(old_bytes), raw, int(p.stat().st_mtime))

    values = body.get("values")
    arrays = body.get("arrays")
    new_raw = body.get("raw")
    if values is None and arrays is None and new_raw is None:
        raise ApiError("至少提供 values / arrays / raw 之一")
    if new_raw is not None and (values is not None or arrays is not None):
        raise ApiError("raw 不能与 values/arrays 同时提交")
    if new_raw is not None and not isinstance(new_raw, str):
        raise ApiError("raw 必须是字符串")

    text = new_raw if new_raw is not None else raw
    if new_raw is None:
        if values is not None:
            text = _apply_values(rel, text, values)
        if arrays is not None:
            text = _apply_arrays(rel, text, arrays)

    parsed = _config_parse(rel, text)  # 解析失败 → 400，且不写盘

    new_bytes = text.encode("utf-8")
    if new_bytes == old_bytes:
        # 完全无变化：不备份、不写盘
        return jsonify(
            {
                "ok": True,
                "path": rel,
                "raw": raw,
                "parsed": parsed,
                "etag": etag_of(old_bytes) if exists else None,
                "backup": None,
            }
        )

    backup = _config_backup(rel, old_bytes)
    atomic_write(p, new_bytes)
    return jsonify(
        {
            "ok": True,
            "path": rel,
            "raw": text,
            "parsed": parsed,
            "etag": etag_of(new_bytes),
            "backup": backup,
        }
    )


@app.post("/api/config/validate")
def api_config_validate():
    body = _json()
    raw = body.get("raw", "")
    if not isinstance(raw, str):
        raise ApiError("raw 必须是字符串")
    try:
        tomllib.loads(raw)
        return jsonify({"ok": True, "error": ""})
    except tomllib.TOMLDecodeError as e:
        return jsonify({"ok": False, "error": f"line {e.lineno} col {e.colno}: {e.msg}"})


# ---------------------------------------------------------------------------
# 步骤 5b — 全站通告（data/notice.toml）
# ---------------------------------------------------------------------------
NOTICE_REL = "data/notice.toml"
NOTICE_DEFAULTS = {
    "enabled": False,
    "id": "default",
    "level": "info",
    "title": "",
    "text": "",
    "link": "",
    "linkText": "查看详情",
    "dismissible": True,
}
# 键 → 类型（顺序即写回顺序，与模板文件一致）
NOTICE_KEYS = [
    ("enabled", "bool"),
    ("id", "str"),
    ("level", "str"),
    ("title", "str"),
    ("text", "str"),
    ("link", "str"),
    ("linkText", "str"),
    ("dismissible", "bool"),
]
NOTICE_LEVELS = ("info", "warn", "danger")


def _notice_path() -> Path:
    return resolve(NOTICE_REL)


def _notice_read() -> tuple[str, dict, str | None]:
    """返回 (raw, data, etag)；文件不存在时 raw='' data=默认值 etag=None。"""
    p = _notice_path()
    if not p.is_file():
        return "", dict(NOTICE_DEFAULTS), None
    raw_bytes = p.read_bytes()
    raw = raw_bytes.decode("utf-8", errors="replace")
    try:
        parsed = tomllib.loads(raw)
    except tomllib.TOMLDecodeError as e:
        raise ApiError(f"data/notice.toml 解析失败: line {e.lineno}: {e.msg}")
    data = dict(NOTICE_DEFAULTS)
    data.update({k: parsed[k] for k in NOTICE_DEFAULTS if k in parsed})
    return raw, data, etag_of(raw_bytes)


@app.get("/api/notice")
def api_notice_get():
    raw, data, etag = _notice_read()
    return jsonify({"exists": etag is not None, "data": data, "raw": raw, "etag": etag})


@app.put("/api/notice")
def api_notice_put():
    body = _json()
    data = body.get("data")
    if not isinstance(data, dict):
        raise ApiError("data 必须是对象")
    raw, current, etag = _notice_read()
    want = body.get("etag")
    if want is not None and etag is not None and want != etag:
        raise Conflict(etag, raw)

    merged = dict(NOTICE_DEFAULTS)
    merged.update(current)
    for key, kind in NOTICE_KEYS:
        if key not in data:
            continue
        v = data[key]
        if kind == "bool":
            merged[key] = bool(v)
        else:
            merged[key] = "" if v is None else str(v)
    merged["id"] = merged["id"].strip() or "default"
    if merged["level"] not in NOTICE_LEVELS:
        raise ApiError(f"level 只能是 {'/'.join(NOTICE_LEVELS)}")
    if len(merged["text"]) > 2000:
        raise ApiError("通告正文过长（上限 2000 字）")

    # 已有文件按“表+键”改值以保留注释；没有文件则新建一份带说明的模板
    if raw:
        t = raw
        for key, kind in NOTICE_KEYS:
            t = te.set_value(t, "", key, merged[key])
    else:
        t = _NOTICE_TEMPLATE
        for key, kind in NOTICE_KEYS:
            t = te.set_value(t, "", key, merged[key])

    try:
        parsed = te.check(t)
    except tomllib.TOMLDecodeError as e:
        raise ApiError(f"写回后的 TOML 无效: line {e.lineno}: {e.msg}")

    p = _notice_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    new_bytes = t.encode("utf-8")
    atomic_write(p, new_bytes)
    return jsonify(
        {"ok": True, "data": merged, "raw": t, "parsed": parsed, "etag": etag_of(new_bytes)}
    )


_NOTICE_TEMPLATE = """# 全站通告（站内横幅）
# enabled=false 时整段代码不输出任何 HTML，站点外观完全不变。
enabled = false
id = "default"
level = "info"
title = ""
text = ""
link = ""
linkText = "查看详情"
dismissible = true
"""


@app.get("/api/config/backups")
def api_config_backups():
    base = _arg("file", "")
    if not isinstance(base, str) or not base.strip():
        raise ApiError("file 必须是配置文件名（如 params.toml）")
    base = base.strip().rsplit("/", 1)[-1]
    if not _BACKUP_NAME_RE.match(base) or base in {".", ".."} or not base.endswith(".toml"):
        raise BadPath("非法文件名")
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    out = []
    for p in sorted(BACKUP_DIR.glob(base + ".*"), reverse=True):
        if not p.is_file():
            continue
        st = p.stat()
        out.append({"name": p.name, "size": st.st_size, "mtime": int(st.st_mtime)})
    return jsonify(out)


@app.post("/api/config/restore")
def api_config_restore():
    body = _json()
    name = body.get("name", "")
    if not isinstance(name, str) or not _BACKUP_NAME_RE.match(name) or name in {".", ".."}:
        raise BadPath("非法备份名")
    rel = _config_rel(body.get("path"))
    src = BACKUP_DIR / name
    if not src.is_file():
        raise ApiError("备份不存在", 404)
    if not name.startswith(rel.rsplit("/", 1)[-1] + "."):
        raise ApiError("备份与该配置文件不匹配")
    data = src.read_bytes()
    parsed = _config_parse(rel, data.decode("utf-8", errors="replace"))  # 备份损坏 → 400
    p = resolve(rel)
    old = p.read_bytes() if p.is_file() else b""
    if data == old:
        return jsonify(
            {
                "ok": True,
                "path": rel,
                "raw": data.decode("utf-8", errors="replace"),
                "parsed": parsed,
                "etag": etag_of(old) if old else None,
                "backup": None,
            }
        )
    backup = _config_backup(rel, old)  # 先备份当前
    atomic_write(p, data)
    return jsonify(
        {
            "ok": True,
            "path": rel,
            "raw": data.decode("utf-8", errors="replace"),
            "parsed": parsed,
            "etag": etag_of(data),
            "backup": backup,
        }
    )


@app.post("/api/hugo/check")
def api_hugo_check():
    body = _json()
    raw = body.get("raw", "")
    if not isinstance(raw, str):
        raise ApiError("raw 必须是字符串")
    try:
        tomllib.loads(raw)
        return jsonify({"ok": True, "error": ""})
    except tomllib.TOMLDecodeError as e:
        return jsonify({"ok": False, "error": f"line {e.lineno} col {e.colno}: {e.msg}"})


# ---------------------------------------------------------------------------
# 步骤 6 — Git / 发布
# ---------------------------------------------------------------------------
@app.get("/api/status")
def api_status():
    posts = _post_files()
    drafts = 0
    for p in posts:
        try:
            meta, _, has = fm.parse(p.read_text(encoding="utf-8"))
            if has and meta.get("draft"):
                drafts += 1
        except Exception:
            pass
    ab = g.ahead_behind()
    lc = g.log_recent(1)
    title = ""
    base_url = ""
    # Blowfish：标题在 languages.<lang>.toml；PaperMod：都在根 hugo.toml
    for rel in (LANGUAGE_FILE, "hugo.toml"):
        try:
            _, parsed, _, _ = _config_read(rel)
        except Exception:
            continue
        t = parsed.get("title", "")
        if isinstance(t, str) and t and not title:
            title = t
        b = parsed.get("baseURL", "")
        if isinstance(b, str) and b and not base_url:
            base_url = b
    return jsonify(
        {
            "branch": g.branch(),
            "dirty": g.status_porcelain(),
            "ahead": ab.get("ahead"),
            "behind": ab.get("behind"),
            "ref": ab.get("ref"),
            "last_commit": lc[0] if lc else None,
            "hugo": g.hugo_version(),
            "posts": len(posts),
            "drafts": drafts,
            "site_url": base_url or SITE_URL,
            "site_title": title,
            "preview": {
                "running": PREVIEW["proc"] is not None,
                "url": PREVIEW["url"],
            },
            "root": str(ROOT),
        }
    )


@app.get("/api/git/log")
def api_git_log():
    limit = _int_arg("limit", 20, 1, 200)
    return jsonify(g.log_recent(limit))


@app.get("/api/git/diff")
def api_git_diff():
    path = _arg("path") or None
    staged = _arg("staged", "0") in ("1", "true", "yes")
    return jsonify({"diff": g.diff_text(path, staged)})


@app.get("/api/git/show")
def api_git_show():
    rev = _arg("rev", "")
    if not rev:
        raise ApiError("缺少 rev")
    return jsonify({"text": g.show_commit(rev)})


@app.post("/api/git/restore")
def api_git_restore():
    body = _json()
    rel = body.get("path", "")
    resolve(rel)  # 越界校验
    rc, out = g.restore_file(rel)
    if rc != 0:
        raise ApiError(out or "回滚失败")
    return jsonify({"ok": True, "message": out})


@app.post("/api/job/test-remote")
def api_job_test_remote():
    token = CONFIG.get("github_token") or None

    def fn(job: Job):
        job.log("[TEST] 开始连通性测试（仅 --dry-run，不改远端）")
        ok, code = g.fetch_test(job.log, token)
        if ok:
            job.log("[OK] 至少一条传输可用")
            return "done", 0
        job.log("[ERROR] 所有传输均不可用")
        return "failed", code

    job = start_job("test-remote", fn)
    return jsonify({"id": job.id})


@app.post("/api/job/publish")
def api_job_publish():
    body = _json()
    message = str(body.get("message") or "Update")
    scope = body.get("scope", "posts")
    if scope not in {"posts", "all"}:
        raise ApiError("scope 必须是 posts 或 all")
    skip_build = bool(body.get("skip_build", False))
    force_build = bool(body.get("force_build", False))
    include_sub = bool(body.get("include_submodule", False))
    dry_run = bool(body.get("dry_run", False))
    mode = body.get("mode", "normal")
    if mode not in {"normal", "pull-rebase", "force"}:
        raise ApiError("mode 非法")
    token = CONFIG.get("github_token") or None

    def fn(job: Job):
        def on_proc(p):
            job.proc = p

        # 1) status
        job.log("[STATUS] git status")
        dirty = g.status_porcelain()
        if not dirty:
            job.log("    (工作区干净)")
        for it in dirty:
            job.log(f"    {it['xy']} {it['path']}")
        sub_changed = any("themes/PaperMod" in it["path"] for it in dirty)
        if sub_changed and not include_sub:
            job.log("[WARN] 检测到主题子模块指针变更，将不纳入本次提交")

        # 2) pull-rebase
        if mode == "pull-rebase":
            job.log("[PULL] git pull --rebase")
            ok, rc, out = g.pull_rebase(job.log, token)
            if not ok:
                job.log("[ERROR] 拉取合并失败")
                if "CONFLICT" in out:
                    job.log("[HINT] 存在冲突，请手动解决后执行 git rebase --continue，或 git rebase --abort 放弃")
                return "failed", rc

        if job.state == "canceled":
            return "canceled", 0
        # 3) build check
        if mode == "normal" and not skip_build:
            if g.build_check(job.log, force_build) != 0:
                return "failed", 1
        if job.state == "canceled":
            return "canceled", 0

        # 4) stage
        if scope == "posts":
            job.log("[ADD] git add -A -- content/posts")
            rc, out = g.run(["git", "add", "-A", "--", "content/posts"])
        else:
            job.log("[ADD] git add -A")
            rc, out = g.run(["git", "add", "-A"])
            if not include_sub:
                job.log("[ADD] git restore --staged themes/PaperMod")
                g.run(["git", "restore", "--staged", "themes/PaperMod"])
        if rc != 0:
            job.log(f"[ERROR] 暂存失败: {out}")
            return "failed", rc

        # 5) commit
        rc, staged = g.run(["git", "diff", "--cached", "--name-only"])
        staged_files = [l for l in staged.split("\n") if l.strip()]
        if not staged_files:
            job.log("[INFO] 无待提交变更，跳到推送步骤（只推已有本地提交）")
        else:
            job.log(f"[COMMIT] {len(staged_files)} 个文件: {message}")
            rc, out = g.run(["git", "commit", "-m", message])
            for line in out.split("\n"):
                job.log("    " + line)
            if rc != 0:
                job.log("[ERROR] 提交失败")
                return "failed", rc
            rc, out = g.run(["git", "show", "--stat", "--oneline", "HEAD"])
            for line in out.split("\n")[:20]:
                job.log("    " + line)

        if job.state == "canceled":
            return "canceled", 0
        # 7) push
        if mode == "force":
            job.log("[PUSH] 强制推送 (force)")
            ok, code = g.push(job.log, dry_run=False, force=True, token=token, on_proc=on_proc)
        else:
            job.log(f"[PUSH] {'演练 (dry-run) ' if dry_run else ''}推送 master")
            ok, code = g.push(job.log, dry_run=dry_run, force=False, token=token, on_proc=on_proc)

        # 8) result
        if ok:
            if dry_run and mode != "force":
                job.log("[INFO] 演练模式：未改动远端")
            else:
                job.log("[INFO] Cloudflare Pages 构建中，通常 1-2 分钟")
                job.log(f"[URL] {SITE_URL}")
            return "done", 0
        if code == 130 or job.state == "canceled":
            job.log("[INFO] 任务已取消")
            return "canceled", 0
        if code == 2:
            job.log("[HINT] 非快进冲突：可点击「拉取合并」或「强制推送」")
            return "conflict", code
        job.log("[ERROR] 推送失败")
        return "failed", code

    job = start_job("publish", fn)
    return jsonify({"id": job.id})


@app.get("/api/job/<jid>")
def api_job_get(jid):
    job = JOBS.get(jid)
    if not job:
        raise ApiError("任务不存在", 404)
    offset = _int_arg("offset", 0, 0, 10_000_000)
    return jsonify(job.snapshot(offset))


@app.post("/api/job/<jid>/cancel")
def api_job_cancel(jid):
    job = JOBS.get(jid)
    if not job:
        raise ApiError("任务不存在", 404)
    if job.state != "running":
        return jsonify({"ok": True, "state": job.state})
    job.state = "canceled"
    proc = job.proc
    if proc is not None:
        try:
            proc.terminate()
            threading.Timer(2.0, lambda: _force_kill(proc)).start()
        except Exception:
            pass
    return jsonify({"ok": True, "state": "canceled"})


def _force_kill(proc):
    try:
        if proc.poll() is None:
            proc.kill()
    except Exception:
        pass


# ---------------------------------------------------------------------------
# 步骤 7 — 实时预览（hugo server 进程管理）
# ---------------------------------------------------------------------------
PREVIEW = {
    "proc": None,
    "url": f"http://{_lan_ip() or '127.0.0.1'}:1313/",
    "log": collections.deque(maxlen=400),
    "lock": threading.Lock(),
}
PREVIEW_PID_FILE = CONFIG_DIR / "preview.pid"


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _preview_pid() -> int | None:
    """当前预览进程 PID：优先内存句柄；控制台重启后靠 pid 文件接管孤儿 hugo。"""
    proc = PREVIEW["proc"]
    if proc is not None and proc.poll() is None:
        return proc.pid
    try:
        pid = int(PREVIEW_PID_FILE.read_text().strip())
    except (OSError, ValueError):
        return None
    if pid <= 0 or not _pid_alive(pid):
        return None
    try:
        cmd = Path(f"/proc/{pid}/cmdline").read_bytes().decode("utf-8", "replace")
        cwd = Path(f"/proc/{pid}/cwd").resolve()
    except OSError:
        return None
    if "hugo" in cmd and "server" in cmd and cwd == ROOT:
        return pid
    return None


def _write_preview_pid(pid: int | None) -> None:
    try:
        if pid is None:
            PREVIEW_PID_FILE.unlink(missing_ok=True)
        else:
            PREVIEW_PID_FILE.write_text(str(pid))
    except OSError:
        pass


def _preview_reader(proc):
    try:
        for line in proc.stdout:
            PREVIEW["log"].append(line.rstrip("\n"))
    except Exception:
        pass


def _start_preview() -> dict:
    with PREVIEW["lock"]:
        if _preview_pid() is not None:
            return {"running": True, "url": PREVIEW["url"]}
        PREVIEW["log"].clear()
        try:
            proc = subprocess.Popen(
                [
                    "hugo",
                    "server",
                    "-D",
                    "--bind",
                    "0.0.0.0",
                    "--port",
                    "1313",
                    "--disableFastRender",
                    "--navigateToChanged",
                ],
                cwd=str(ROOT),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                start_new_session=True,
                errors="replace",
            )
        except FileNotFoundError:
            PREVIEW["log"].append("[ERROR] hugo 不可用")
            return {"running": False, "url": PREVIEW["url"], "error": "hugo 不可用"}
        PREVIEW["proc"] = proc
        threading.Thread(target=_preview_reader, args=(proc,), daemon=True).start()
        # 等一小会儿确认没有立即退出（端口被占、配置错误等）
        for _ in range(12):
            if proc.poll() is not None:
                break
            time.sleep(0.1)
        if proc.poll() is not None:
            PREVIEW["proc"] = None
            _write_preview_pid(None)
            err = "\n".join(list(PREVIEW["log"])[-8:])
            return {"running": False, "url": PREVIEW["url"], "error": err or "hugo 启动失败"}
        _write_preview_pid(proc.pid)
        return {"running": True, "url": PREVIEW["url"]}


def _stop_preview() -> dict:
    with PREVIEW["lock"]:
        proc = PREVIEW["proc"]
        pid = _preview_pid()
        if pid is None:
            PREVIEW["proc"] = None
            _write_preview_pid(None)
            return {"running": False, "url": PREVIEW["url"]}
        try:
            os.killpg(os.getpgid(pid), signal.SIGTERM)
        except Exception:
            try:
                os.kill(pid, signal.SIGTERM)
            except Exception:
                pass

        def _kill():
            try:
                if _pid_alive(pid):
                    try:
                        os.killpg(os.getpgid(pid), signal.SIGKILL)
                    except Exception:
                        os.kill(pid, signal.SIGKILL)
            except Exception:
                pass

        threading.Timer(3.0, _kill).start()
        PREVIEW["proc"] = None
        _write_preview_pid(None)
        return {"running": False, "url": PREVIEW["url"]}


@app.post("/api/preview/start")
def api_preview_start():
    return jsonify(_start_preview())


@app.get("/api/preview/status")
def api_preview_status():
    running = _preview_pid() is not None
    return jsonify(
        {
            "running": running,
            "url": PREVIEW["url"],
            "log": list(PREVIEW["log"])[-50:],
        }
    )


@app.post("/api/preview/stop")
def api_preview_stop():
    return jsonify(_stop_preview())


@atexit.register
def _cleanup():
    try:
        _stop_preview()
    except Exception:
        pass


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------
def main():
    if not (ROOT / ".git").exists():
        print(f"[ERROR] 不是 git 仓库: {ROOT}", file=sys.stderr)
        sys.exit(2)

    ap = argparse.ArgumentParser(description="myblog 本地/局域网控制台")
    ap.add_argument("--host", default=os.environ.get("HOST", "0.0.0.0"), help="监听地址（默认 0.0.0.0，允许局域网访问）")
    ap.add_argument("--port", type=int, default=int(CONFIG.get("port", 8787)))
    ap.add_argument("--no-open", action="store_true", help="启动后不自动打开浏览器")
    args = ap.parse_args()

    url = f"http://127.0.0.1:{args.port}"
    lan = _lan_ip()
    print(f"控制台（本机）: {url}")
    if lan:
        print(f"控制台（局域网）: http://{lan}:{args.port}")
    print(f"监听地址: {args.host}:{args.port}")
    print(f"仓库根: {ROOT}")
    if not args.no_open:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()

    app.run(host=args.host, port=args.port, debug=False, threaded=True)


if __name__ == "__main__":
    main()
