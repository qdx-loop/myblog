#!/usr/bin/env python3
"""扫描 ~/音乐 → 转码 → 封面 → 生成 Hugo data/albums.yaml + static 资源。

用法：
  python3 build_music.py                 # 默认 64k
  MUSIC_BITRATE=128k python3 build_music.py
已存在的 mp3 会跳过，可反复运行（只补缺失）。
"""
import hashlib
import json
import os
import re
import subprocess
import urllib.parse
from html import escape
from pathlib import Path

import yaml

SRC = Path("/home/qdx/音乐")
SITE = Path("/home/qdx/myblog")
AUDIO_OUT = SITE / "static/music"
COVER_OUT = SITE / "assets/covers"   # 走 Hugo 资源管道，换图自动换 URL
DATA_OUT = SITE / "data/albums.yaml"
BITRATE = os.environ.get("MUSIC_BITRATE", "64k")
SPLIT_FULL = os.environ.get("MUSIC_SPLIT", "1") != "0"   # 整轨专辑按 iTunes 曲目表切分

# 目录 → 专辑（标题, 艺术家, 备注, 年份）；同一张专辑可以分散在多个目录
FOLDER_MAP = {
    "收藏夹": ("Sgt. Pepper's Lonely Hearts Club Band", "The Beatles", "2017 Mix", 1967),
    "收藏夹(1)": ("Revolver", "The Beatles", "2022 Mix", 1966),
    "搜索结果(3)": ("The Beatles (White Album)", "The Beatles", "2018 Mix", 1968),
    "搜索结果(4)": ("The Beatles (White Album)", "The Beatles", "2018 Mix", 1968),
}
SKIP_DIRS = {"搜索结果(1)", "搜索结果(2)"}          # 与 收藏夹 / 收藏夹(1) 重复
FULL_ALBUM_KEEP = {"Abbey Road", "Help!", "Magical Mystery Tour", "Rubber Soul"}
FULL_ALBUM_SKIP = {
    "Sgt. Pepper's Lonely Hearts Club Band",
    "Revolver",
    "The Beatles (The White Album)",
}
# iTunes 有时会把重复曲目/附赠曲算进来；这里固定每张合并专辑的真实曲目数
FULL_ALBUM_TRACKS = {
    "Help!": 14,
    "Magical Mystery Tour": 11,
    "Rubber Soul": 14,
    "Abbey Road": 17,
}

PALETTE = [
    ("#1f2937", "#0b1020"), ("#3b2f2f", "#14100f"), ("#1e3a5f", "#0a1626"),
    ("#3d1f3a", "#160a14"), ("#20343a", "#0a1416"), ("#3a3320", "#141208"),
]


def slug(s):
    s = s.lower().replace("&", " and ")
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s or "album"


def probe(p):
    out = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(p)],
        capture_output=True, text=True).stdout
    return json.loads(out)


def extract_cover(src, dst):
    r = subprocess.run(
        ["ffmpeg", "-y", "-v", "quiet", "-i", str(src), "-map", "0:v:0", "-frames:v", "1", str(dst)],
        capture_output=True)
    return r.returncode == 0 and dst.exists() and dst.stat().st_size > 2000


# 某些专辑在 Deezer 上要用别的搜索词
COVER_QUERY = {
    "The Beatles (White Album)": "The White Album",
    "21 Ungarische Tänze": "Ungarische Tänze Abbado",
}


def _curl_json(url):
    r = subprocess.run(
        ["curl", "-sSL", "--max-time", "25", "--retry", "1",
         "-A", "Mozilla/5.0 (X11; Linux x86_64)", url],
        capture_output=True, text=True)
    if r.returncode != 0:
        return None
    body = r.stdout.lstrip()
    if not body.startswith(("{", "[")):
        return None
    try:
        return json.loads(body)
    except Exception:
        return None


def _download_image(url, dst):
    r = subprocess.run(
        ["curl", "-sSL", "--max-time", "60", "--retry", "2", "-A", "Mozilla/5.0", "-o", str(dst), url],
        capture_output=True)
    if r.returncode != 0 or not dst.exists() or dst.stat().st_size < 3000:
        if dst.exists():
            dst.unlink()
        return False
    head = dst.open("rb").read(8)
    if not (head.startswith(b"\xff\xd8\xff") or head.startswith(b"\x89PNG\r\n\x1a\n")):
        dst.unlink()
        return False
    # 尺寸校验（纯白封面文件很小，不能用体积判断）
    dim = subprocess.run(["identify", "-format", "%w %h", str(dst)],
                         capture_output=True, text=True).stdout.split()
    if len(dim) != 2 or min(int(dim[0]), int(dim[1])) < 300:
        dst.unlink()
        return False
    return True


def _norm(v):
    return re.sub(r"\s*\(.*?\)\s*", " ", v or "").strip().lower()


def _score(name, base):
    n = _norm(name)
    if n == base:
        return (0, len(name))
    if base and (n.startswith(base) or base in n):
        return (100 + abs(len(n) - len(base)), len(name))
    return None


def _from_deezer(title, artist):
    q = urllib.parse.quote(f"{artist} {COVER_QUERY.get(title, title)}")
    data = _curl_json(f"https://api.deezer.com/search/album?q={q}&limit=10")
    if not data:
        return None
    base = _norm(title)
    best = None
    for a in data.get("data", []):
        name = a.get("title") or ""
        who = ((a.get("artist") or {}).get("name") or "").lower()
        if artist.lower() not in who:
            continue
        sc = _score(name, base)
        if sc is None:
            continue
        sc = sc + (a.get("nb_tracks") or 0,)
        if best is None or sc < best[0]:
            best = (sc, a.get("cover_xl") or a.get("cover_big"))
    return best[1] if best else None


def _from_itunes(title, artist):
    q = urllib.parse.quote(f"{artist} {COVER_QUERY.get(title, title)}")
    data = _curl_json(f"https://itunes.apple.com/search?term={q}&entity=album&limit=25&country=us")
    if not data:
        return None
    base = _norm(title)
    best = None
    for a in data.get("results", []):
        name = a.get("collectionName") or ""
        who = (a.get("artistName") or "").lower()
        if artist.lower() not in who:
            continue
        sc = _score(name, base)
        if sc is None:
            continue
        if best is None or sc < best[0]:
            best = (sc, a.get("artworkUrl100"))
    if not best or not best[1]:
        return None
    return best[1].replace("100x100bb", "600x600bb")


def fetch_cover(title, artist, dst):
    """网上下载专辑封面：Deezer → iTunes → 失败返回 False。

    用 curl 而不是 urllib：两家都会对 python-urllib 的默认 UA 返回 403。
    """
    artist_key = artist.split(" · ")[0].split(" / ")[0].strip()
    for provider in (_from_deezer, _from_itunes):
        url = provider(title, artist_key)
        if url and _download_image(url, dst):
            return True
    return False


def gen_cover(dst, title, artist):
    """SVG → PNG：圆环 + 渐层 + 居中标题（对长标题/中文更稳）。"""
    h = int(hashlib.sha1((title + artist).encode()).hexdigest()[:8], 16)
    a, b = PALETTE[h % len(PALETTE)]

    words, lines, cur = title.split(), [], ""
    for w in words:
        if len(cur) + len(w) + 1 <= 20:
            cur = (cur + " " + w).strip()
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    lines = (lines or [title[:20]])[:3]
    fs = 46 if len(lines) < 3 else 38
    y0 = 300 - (len(lines) - 1) * (fs + 8) / 2 - 26

    titles = "".join(
        '<text x="300" y="{y}" text-anchor="middle" font-family="DejaVu Sans" '
        'font-size="{fs}" font-weight="bold" fill="#f5f5f5" letter-spacing="-0.5">{t}</text>'.format(
            y=int(y0 + i * (fs + 8)), fs=fs, t=escape(ln))
        for i, ln in enumerate(lines))
    artist_y = int(y0 + len(lines) * (fs + 8) + 16)

    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">'
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
        f'<stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/>'
        '</linearGradient></defs>'
        '<rect width="600" height="600" fill="url(#g)"/>'
        '<circle cx="300" cy="300" r="250" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="2"/>'
        '<circle cx="300" cy="300" r="180" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="2"/>'
        '<circle cx="300" cy="300" r="112" fill="rgba(255,255,255,0.05)"/>'
        + titles +
        f'<text x="300" y="{artist_y}" text-anchor="middle" font-family="DejaVu Sans" '
        f'font-size="24" fill="rgba(255,255,255,0.72)">{escape(artist[:40])}</text>'
        '<text x="300" y="558" text-anchor="middle" font-family="DejaVu Sans" font-size="15" '
        'letter-spacing="3" fill="rgba(255,255,255,0.4)">VINYL EDITION</text>'
        '</svg>'
    )
    svg_path = Path("/tmp/mus/_cv.svg")
    svg_path.write_text(svg, encoding="utf-8")
    subprocess.run(["magick", str(svg_path), "-resize", "600x600", "-quality", "88", str(dst)], check=True)
    svg_path.unlink(missing_ok=True)


def itunes_tracks(title, artist):
    """用 iTunes 查专辑曲目表：[(序号, 曲名, 毫秒)]，失败返回 None。"""
    q = urllib.parse.quote(f"{artist} {COVER_QUERY.get(title, title)}")
    data = _curl_json(f"https://itunes.apple.com/search?term={q}&entity=album&limit=25&country=us")
    if not data:
        return None
    base = _norm(title)
    best = None
    for a in data.get("results", []):
        name = a.get("collectionName") or ""
        who = (a.get("artistName") or "").lower()
        if artist.lower() not in who:
            continue
        sc = _score(name, base)
        if sc is None:
            continue
        if best is None or sc < best[0]:
            best = (sc, a)
    if not best:
        return None
    cid = best[1].get("collectionId")
    if not cid:
        return None
    look = _curl_json(f"https://itunes.apple.com/lookup?id={cid}&entity=song&limit=300")
    if not look:
        return None
    songs = [x for x in look.get("results", []) if x.get("wrapperType") == "track" and x.get("trackTimeMillis")]
    if len(songs) < 2:
        return None
    songs.sort(key=lambda x: x.get("trackNumber") or 0)
    out = []
    for i, x in enumerate(songs, 1):
        name = re.sub(r"\s*\((?:\d{4} )?(?:Remix|Remaster(?:ed)?|Mix|Mono|Stereo|Super Deluxe)[^)]*\)\s*$", "", x.get("trackName") or "").strip()
        out.append((i, name or f"Track {i}", int(x["trackTimeMillis"])))
    return out


def _detect_gaps(src, src_duration):
    """返回音频中的静音区间 [(start, end)]，阈值 -35dB、最短 0.8 秒。"""
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", str(src),
         "-af", "silencedetect=noise=-35dB:d=0.8", "-f", "null", "-"],
        capture_output=True, text=True)
    events = []
    for line in proc.stderr.splitlines():
        m = re.search(r"silence_start: ([\d.]+)", line)
        if m:
            events.append([float(m.group(1)), None])
            continue
        m = re.search(r"silence_end: ([\d.]+)", line)
        if m and events:
            events[-1][1] = float(m.group(1))
    gaps = []
    for a, b in events:
        b = src_duration if b is None else b
        if gaps and a - gaps[-1][1] < 0.35:
            gaps[-1] = (gaps[-1][0], b)
        else:
            gaps.append((a, b))
    return gaps


def split_by_tracks(src, outdir, tracks, src_duration):
    """切点按官方曲目时长推进，并且只落在实际静音间隙内。

    对 Abbey Road 那种连续串烧（没有静音）直接按官方时长连续切；
    如果源专辑某首比官方版本短，切点会被推到静音结束处，避免切进下一首。
    """
    total_ms = sum(t[2] for t in tracks)
    if total_ms <= 0 or not src_duration or not tracks:
        return None
    n = len(tracks)
    official = [t[2] / 1000.0 for t in tracks]
    gaps = _detect_gaps(src, src_duration)
    # 边界优先落在静音里：official 时长是标准曲目长度，缺口允许 ±4.5s 的源差异
    SNAP_TOL = 4.5

    def snap(t):
        nearest = None
        nearest_d = 1e9
        for ga, gb in gaps:
            if ga <= t <= gb:
                return round(t, 3)
            d = ga - t if t < ga else t - gb
            if d < nearest_d:
                nearest_d, nearest = d, (ga, gb)
        if nearest and nearest_d <= SNAP_TOL:
            # 目标在静音前：不能切到还在发声的音乐里，推到静音开始；
            # 目标在静音后：源比官方短，推到静音结束（下一首开始处）。
            return round(nearest[1] if t > nearest[1] else nearest[0], 3)
        return round(t, 3)

    bounds = [0.0]
    for i in range(1, n):
        desired = bounds[-1] + official[i - 1]
        bounds.append(snap(desired))
    desired_end = bounds[-1] + official[-1]
    if desired_end >= src_duration:
        bounds.append(round(src_duration, 3))
    else:
        bounds.append(snap(desired_end))

    outdir.mkdir(parents=True, exist_ok=True)
    made = []
    for i, (num, name, ms) in enumerate(tracks, 1):
        start, end = bounds[i - 1], bounds[i]
        if end - start < 1:
            continue
        out = outdir / f"{i:02d}.mp3"
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src),
             "-t", f"{end - start:.3f}", "-vn", "-map_metadata", "-1",
             "-c:a", "libmp3lame", "-b:a", BITRATE, "-ar", "44100", str(out)], check=True)
        digest = hashlib.sha1(out.read_bytes()).hexdigest()[:10]
        made.append({"title": name, "src": f"/music/{outdir.name}/{out.name}?v={digest}", "duration": round(end - start, 2)})
    if made:
        for stale in outdir.glob("[0-9][0-9].mp3"):
            if int(stale.stem) > len(made):
                stale.unlink()
    return made or None


def to_mp3(src, dst):
    subprocess.run(
        ["ffmpeg", "-y", "-v", "quiet", "-i", str(src), "-vn", "-map_metadata", "-1",
         "-c:a", "libmp3lame", "-b:a", BITRATE, "-ar", "44100", str(dst)],
        check=True)


def track_title(stem, artist):
    t = re.sub(r"^\d+[\.\-\s]+", "", stem)
    if artist and t.startswith(artist + " - "):
        t = t[len(artist) + 3:]
    t = re.sub(r"\s*\((Remastered|2017 Mix|2018 Mix|2022 Mix)\)\s*$", "", t)
    t = re.sub(r"\s*\(Full Album\)\s*$", "", t)
    return t.strip() or stem


def main():
    AUDIO_OUT.mkdir(parents=True, exist_ok=True)
    COVER_OUT.mkdir(parents=True, exist_ok=True)
    albums = []

    groups = {}
    for folder, (title, artist, note, year) in FOLDER_MAP.items():
        d = SRC / folder
        if not d.is_dir():
            continue
        files = sorted(p for p in d.iterdir() if p.suffix.lower() in (".mp3", ".m4a", ".flac"))
        if not files:
            continue
        aid = slug(title + ("" if not note else "-" + note))
        g = groups.setdefault(aid, {"title": title, "artist": artist, "note": note,
                                    "year": year, "files": []})
        g["files"].extend(files)

    def track_key(f):
        m = re.match(r"^(\d+)", f.name)
        return (int(m.group(1)) if m else 10 ** 6, f.name)

    for aid, g in groups.items():
        g["files"].sort(key=track_key)
        outdir = AUDIO_OUT / aid
        outdir.mkdir(parents=True, exist_ok=True)
        cover = COVER_OUT / f"{aid}.jpg"
        tracks = []
        for i, f in enumerate(g["files"], 1):
            info = probe(f)
            dur = float(info["format"].get("duration") or 0)
            out = outdir / f"{i:02d}.mp3"
            if not out.exists():
                to_mp3(f, out)
            if i == 1 and not cover.exists():
                extract_cover(f, cover)
            tracks.append({
                "title": track_title(f.stem, g["artist"].split(" · ")[0]),
                "src": f"/music/{aid}/{out.name}",
                "duration": round(dur),
            })
        if not cover.exists():
            if not fetch_cover(g["title"], g["artist"], cover):
                gen_cover(cover, g["title"], g["artist"])
                print(f"       (封面未找到，已生成) {g['title']}")
        albums.append({"id": aid, "title": g["title"], "artist": g["artist"], "note": g["note"],
                       "year": g["year"], "cover": f"/covers/{cover.name}", "tracks": tracks})
        print(f"[album] {g['title']} ({len(tracks)} tracks)")

    fa = SRC / "合并专辑"
    if fa.is_dir():
        for f in sorted(fa.iterdir()):
            if f.suffix.lower() not in (".mp3", ".m4a", ".flac"):
                continue
            base = re.sub(r"\s*\(Full Album\)\s*$", "", f.stem)
            if base in FULL_ALBUM_SKIP:
                continue
            if FULL_ALBUM_KEEP and base not in FULL_ALBUM_KEEP:
                continue
            info = probe(f)
            dur = float(info["format"].get("duration") or 0)
            aid = slug(base)
            outdir = AUDIO_OUT / aid
            outdir.mkdir(parents=True, exist_ok=True)

            tracks = None
            if SPLIT_FULL:
                meta = itunes_tracks(base, "The Beatles")
                if meta:
                    want = FULL_ALBUM_TRACKS.get(base)
                    if want:
                        meta = meta[:want]
                    tracks = split_by_tracks(f, outdir, meta, dur)
                    if tracks:
                        print(f"[split] {base} → {len(tracks)} 首 (静音边界)")
            if not tracks:
                single = outdir / "01.mp3"
                to_mp3(f, single)
                tracks = [{"title": f"{base}（整轨）", "src": f"/music/{aid}/01.mp3", "duration": round(dur)}]

            # 清理旧的中间产物
            for junk in (outdir / "_source.mp3", AUDIO_OUT / f"{aid}-full", AUDIO_OUT / f"{aid}-full2"):
                if junk.exists():
                    if junk.is_dir():
                        import shutil as _sh
                        _sh.rmtree(junk, ignore_errors=True)
                    else:
                        junk.unlink(missing_ok=True)

            cover = COVER_OUT / f"{aid}.jpg"
            if not cover.exists():
                old_cover = COVER_OUT / f"{aid}-full.jpg"
                if old_cover.exists():
                    cover.write_bytes(old_cover.read_bytes())
                    old_cover.unlink(missing_ok=True)
            if not cover.exists() and not extract_cover(f, cover):
                if not fetch_cover(base, "The Beatles", cover):
                    gen_cover(cover, base, "The Beatles")
                    print(f"       (封面未找到，已生成) {base}")
            albums.append({
                "id": aid, "title": base, "artist": "The Beatles",
                "note": "" if len(tracks) > 1 else "整轨", "year": 0,
                "cover": f"/covers/{cover.name}", "tracks": tracks,
            })

    DATA_OUT.parent.mkdir(parents=True, exist_ok=True)
    DATA_OUT.write_text(yaml.safe_dump(albums, allow_unicode=True, sort_keys=False, width=4096),
                        encoding="utf-8")
    total = sum(t["duration"] for a in albums for t in a["tracks"])
    size = sum(p.stat().st_size for p in AUDIO_OUT.rglob("*.mp3"))
    print(f"\n专辑 {len(albums)}，曲目 {sum(len(a['tracks']) for a in albums)}，"
          f"总时长 {total / 60:.0f} 分钟，音频 {size / 1e6:.0f} MB（{BITRATE}）")


if __name__ == "__main__":
    main()
