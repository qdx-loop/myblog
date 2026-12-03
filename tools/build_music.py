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
from html import escape
from pathlib import Path

import yaml

SRC = Path("/home/qdx/音乐")
SITE = Path("/home/qdx/myblog")
AUDIO_OUT = SITE / "static/music"
COVER_OUT = SITE / "static/covers"
DATA_OUT = SITE / "data/albums.yaml"
BITRATE = os.environ.get("MUSIC_BITRATE", "64k")

# 目录 → 专辑（标题, 艺术家, 备注, 年份）；同一张专辑可以分散在多个目录
FOLDER_MAP = {
    "收藏夹": ("Sgt. Pepper's Lonely Hearts Club Band", "The Beatles", "2017 Mix", 1967),
    "收藏夹(1)": ("Revolver", "The Beatles", "2022 Mix", 1966),
    "搜索结果(3)": ("The Beatles (White Album)", "The Beatles", "2018 Mix", 1968),
    "搜索结果(4)": ("The Beatles (White Album)", "The Beatles", "2018 Mix", 1968),
    "mu": ("21 Ungarische Tänze", "Brahms · Abbado / Wiener Philharmoniker", "", 1982),
}
SKIP_DIRS = {"搜索结果(1)", "搜索结果(2)"}          # 与 收藏夹 / 收藏夹(1) 重复
FULL_ALBUM_KEEP = {"Abbey Road", "Help!", "Magical Mystery Tour", "Rubber Soul"}
FULL_ALBUM_SKIP = {
    "Sgt. Pepper's Lonely Hearts Club Band",
    "Revolver",
    "The Beatles (The White Album)",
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
            gen_cover(cover, g["title"], g["artist"])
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
            aid = slug(base) + "-full"
            outdir = AUDIO_OUT / aid
            outdir.mkdir(parents=True, exist_ok=True)
            out = outdir / "01.mp3"
            if not out.exists():
                to_mp3(f, out)
            cover = COVER_OUT / f"{aid}.jpg"
            if not cover.exists() and not extract_cover(f, cover):
                gen_cover(cover, base, "The Beatles")
            albums.append({
                "id": aid, "title": base, "artist": "The Beatles", "note": "整轨", "year": 0,
                "cover": f"/covers/{cover.name}",
                "tracks": [{"title": f"{base}（整轨）", "src": f"/music/{aid}/01.mp3",
                            "duration": round(dur)}],
            })
            print(f"[full]  {base} ({dur / 60:.0f} min)")

    DATA_OUT.parent.mkdir(parents=True, exist_ok=True)
    DATA_OUT.write_text(yaml.safe_dump(albums, allow_unicode=True, sort_keys=False, width=4096),
                        encoding="utf-8")
    total = sum(t["duration"] for a in albums for t in a["tracks"])
    size = sum(p.stat().st_size for p in AUDIO_OUT.rglob("*.mp3"))
    print(f"\n专辑 {len(albums)}，曲目 {sum(len(a['tracks']) for a in albums)}，"
          f"总时长 {total / 60:.0f} 分钟，音频 {size / 1e6:.0f} MB（{BITRATE}）")


if __name__ == "__main__":
    main()
