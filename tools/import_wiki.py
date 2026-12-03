#!/usr/bin/env python3
"""把中文维基百科条目导入为站点页面（HTML 片段 + 本地图片）。

用法：
  python3 tools/import_wiki.py "披頭四樂隊" beatles

输出：
  assets/wiki/<slug>-body.html     正文片段（图片本地化、链接绝对化、页内锚点保留）
  static/wiki/<slug>/img/*         图片

要点：
  * Parsoid（REST HTML）把多语言变体文本放在 data-mw-variant 属性里，span 本身是空的，
    没有前端 JS 时必须自己迭代展开，否则英文名、地区词会整段丢失；
  * 变体文本可能是**转义后的 HTML**（模板套模板），需要先 unescape 再按片段解析。
"""
import hashlib
import json
import re
import subprocess
import sys
import urllib.parse
from html import unescape
from pathlib import Path

from bs4 import BeautifulSoup

SITE = Path(__file__).resolve().parent.parent
UA = "Mozilla/5.0 (compatible; myblog-import/1.0)"
# 维基 REST 接口按 Accept-Language 做繁简转换，zh-CN 得到简体
LANG = "zh-CN"


def curl_get(url, out=None, timeout=60):
    cmd = ["curl", "-sSL", "--max-time", str(timeout), "--retry", "2", "-A", UA]
    if out:
        cmd += ["-o", str(out)]
    cmd.append(url)
    r = subprocess.run(cmd, capture_output=True)
    return r.returncode == 0 and (out is None or Path(out).exists())


def fetch_html(title):
    url = ("https://zh.wikipedia.org/api/rest_v1/page/html/"
           + urllib.parse.quote(title.replace(" ", "_")))
    r = subprocess.run(["curl", "-sSL", "--max-time", "90", "--retry", "2",
                        "-A", UA, "-H", f"Accept-Language: {LANG}", url],
                       capture_output=True)
    if r.returncode != 0 or not r.stdout:
        raise SystemExit(f"抓取失败: {url}")
    return r.stdout.decode("utf-8", "replace")


def expand_variants(root):
    """展开 mw:LanguageVariant 占位节点（可能嵌套，最多 4 轮）。"""
    for _ in range(4):
        variants = root.find_all(attrs={"data-mw-variant": True})
        if not variants:
            break
        for span in variants:
            try:
                data = json.loads(span.get("data-mw-variant") or "")
            except Exception:
                continue
            text = None
            if isinstance(data.get("disabled"), dict):
                text = data["disabled"].get("t")
            elif isinstance(data.get("twoway"), list):
                by_lang = {v.get("l"): v.get("t") for v in data["twoway"] if isinstance(v, dict)}
                for lang in ("zh-cn", "zh-hans", "zh", "zh-tw", "zh-hk"):
                    if by_lang.get(lang):
                        text = by_lang[lang]
                        break
                if not text and data["twoway"]:
                    text = data["twoway"][0].get("t")
            elif isinstance(data.get("oneway"), dict):
                text = data["oneway"].get("t")
            # 处理过就摘掉属性，避免下一轮把刚展开的内容又清掉（会无限重置）
            span.attrs.pop("data-mw-variant", None)
            if not text:
                continue
            if "&lt;" in text or "&quot;" in text:
                text = unescape(text)
            span.clear()
            if "<" in text:
                frag = BeautifulSoup(text, "html.parser")
                for child in list(frag.children):
                    span.append(child.extract())
            else:
                span.append(text)


def main():
    if len(sys.argv) < 3:
        raise SystemExit("用法: import_wiki.py <条目名> <slug>")
    title, slug = sys.argv[1], sys.argv[2]

    soup = BeautifulSoup(fetch_html(title), "lxml")

    for tag in soup.find_all(["script", "style", "link", "meta", "base"]):
        tag.decompose()
    for sel in (".mw-editsection", ".mw-empty-elt", ".mw-indicators", ".noprint.navbox"):
        for tag in soup.select(sel):
            tag.decompose()

    root = soup.select_one("div.mw-parser-output") or soup.body
    # 新版 REST HTML 把 mw-parser-output 放在 <body> 上；不能把 <body> 塞进页面里
    if root.name == "body":
        wrapper = soup.new_tag("div")
        wrapper["class"] = "mw-parser-output"
        for child in list(root.children):
            wrapper.append(child.extract())
        root = wrapper

    expand_variants(root)

    # ---- 图片 ----
    img_dir = SITE / "static" / "wiki" / slug / "img"
    img_dir.mkdir(parents=True, exist_ok=True)

    def localize_img(img):
        src = img.get("src") or ""
        if src.startswith("//"):
            src = "https:" + src
        src = src.split("?")[0].replace("//thumb.wikimedia.org/", "//upload.wikimedia.org/")
        if not src.startswith("http"):
            img.decompose()
            return
        ext = Path(urllib.parse.urlparse(src).path).suffix.lower() or ".jpg"
        name = hashlib.sha1(src.encode()).hexdigest()[:12] + ext
        dst = img_dir / name
        if not dst.exists() and not curl_get(src, dst):
            img.decompose()
            return
        if dst.stat().st_size < 300:
            dst.unlink(missing_ok=True)
            img.decompose()
            return
        img["src"] = f"/wiki/{slug}/img/{name}"
        img["loading"] = "lazy"
        img["decoding"] = "async"
        for attr in ("srcset", "sizes", "data-file-width", "data-file-height"):
            img.attrs.pop(attr, None)

    for img in root.find_all("img"):
        localize_img(img)

    # ---- 红链外文名兜底 ----
    for ilh in root.select(".ilh-all"):
        link = ilh.select_one(".ilh-link")
        if link is None or link.get_text(strip=True):
            continue
        foreign = (ilh.get("data-foreign-title") or "").strip()
        if not foreign:
            a = link.find("a")
            foreign = re.sub(r"^[a-z-]{2,10}:", "", (a.get("title") or "") if a else "").strip()
        if foreign:
            link.append(foreign)

    # 空的链接用 title 补文字："en:Please Please Me" → "Please Please Me"
    for a in root.find_all("a"):
        if a.get_text(strip=True) or a.find("img"):
            continue
        t = re.sub(r"^[a-z-]{2,10}:", "", (a.get("title") or "")).strip()
        if t:
            a.append(t)

    # ---- 链接 ----
    for a in root.find_all("a", href=True):
        href = a["href"]
        if href.startswith("./") and "#" in href:
            a["href"] = "#" + href.split("#", 1)[1]      # 本页引用锚点
        elif href.startswith("./"):
            a["href"] = "https://zh.wikipedia.org/wiki/" + href[2:]
        elif href.startswith("/wiki/"):
            a["href"] = "https://zh.wikipedia.org" + href
        elif href.startswith("//"):
            a["href"] = "https:" + href
        if a["href"].startswith("http"):
            a["target"] = "_blank"
            a["rel"] = "noopener"

    # ---- 清理 ----
    for node in root.find_all(string=True):
        if "&amp;" in node:
            node.replace_with(node.replace("&amp;", "&"))
    for el in root.find_all(True):
        for attr in list(el.attrs):
            if attr.startswith("data-mw") or attr in ("typeof", "about", "vocab", "prefix"):
                del el.attrs[attr]

    out_dir = SITE / "assets" / "wiki"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{slug}-body.html"
    out.write_text(str(root), encoding="utf-8")

    imgs = len(list(img_dir.glob("*")))
    size = sum(p.stat().st_size for p in img_dir.glob("*"))
    print(f"正文: {out.relative_to(SITE)}  {out.stat().st_size / 1024:.0f} KB")
    print(f"图片: {imgs} 个, {size / 1024 / 1024:.1f} MB → static/wiki/{slug}/img/")


if __name__ == "__main__":
    main()
