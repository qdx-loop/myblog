#!/usr/bin/env python3
"""从网易云音乐抓取每首歌的歌词（原文 + 中文翻译），写入 static/lyrics/<album>.json。

用法:
    python3 tools/fetch_lyrics.py            # 增量：已有且完整的专辑跳过
    python3 tools/fetch_lyrics.py --force    # 全部重抓

输出结构（每张专辑一个文件，音乐页按需加载）:
    {
      "album": "Abbey Road",
      "tracks": [
        {"title": "Something", "instrumental": false,
         "lines": [["Something in the way she moves", "她举手投足间的某种东西"], ...]},
        ...
      ]
    }

匹配策略：按「标题 + 艺人(The Beatles) + 专辑名」打分，时长只作参考
（本地音频有些专辑比原版短 10~15 秒）。翻译缺失时尝试下一个候选版本。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
ALBUMS_YAML = ROOT / "data" / "albums.yaml"
OUT_DIR = ROOT / "static" / "lyrics"
CACHE_PATH = Path("/tmp/mbc-lyrics-cache.json")

UA = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
    "Referer": "https://music.163.com/",
}

# 括号里的这些版本标记不属于歌名本身
_TAG_RE = re.compile(
    r"[\(\[\{]\s*(?:remaster(?:ed)?|mix|mono|stereo|deluxe|super|anniversary|take|demo|live|"
    r"version|edition|\d{4}(?:\s*(?:mix|remaster|edition))?)[^\)\]\}]*[\)\]\}]",
    re.I,
)
INSTRUMENTAL = {"Flying"}  # 纯音乐，网易云没有歌词
_META_RE = re.compile(
    r"^\s*(作词|作曲|编曲|制作人|监制|混音|母带|录音|吉他|贝斯|鼓|键盘|和声|弦乐|OP|SP|词|曲|"
    r"produced|composed|written|lyrics?|music|arranged)\s*[:：]",
    re.I,
)
_TS_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")


def norm(s: str) -> str:
    s = s.lower()
    s = s.replace("&", " and ")
    s = _TAG_RE.sub(" ", s)
    s = re.sub(r"-\s*remaster(?:ed)?.*$", " ", s)
    s = re.sub(r"[^\w\s]+", " ", s, flags=re.U)
    s = re.sub(r"\s+", " ", s).strip()
    return s


_LAST_REQ = [0.0]
MIN_GAP = 0.45  # 请求间隔，避免触发网易云的「操作频繁」限流


def http_json(url: str, tries: int = 5) -> dict:
    last = None
    for i in range(tries):
        gap = time.time() - _LAST_REQ[0]
        if gap < MIN_GAP:
            time.sleep(MIN_GAP - gap)
        _LAST_REQ[0] = time.time()
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=25) as r:
                d = json.loads(r.read().decode("utf-8"))
            if d.get("code") in (405, -460, -462):
                raise RuntimeError(d.get("message") or d.get("msg") or f"code {d.get('code')}")
            return d
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(min(15.0, 2.5 * (i + 1)))
    raise RuntimeError(f"请求失败: {url} ({last})")


def _norm_song(s: dict) -> dict:
    """cloudsearch/pc 用 ar/al/dt，老接口用 artists/album/duration，统一成一套字段。"""
    artists = s.get("artists") or s.get("ar") or []
    album = s.get("album") or s.get("al") or {}
    return {
        "id": s.get("id"),
        "name": s.get("name") or "",
        "artists": [{"name": a.get("name", "")} for a in artists],
        "album": {"name": album.get("name", "")},
        "duration": s.get("duration") or s.get("dt") or 0,
    }


def search_songs(query: str) -> list[dict]:
    q = urllib.parse.urlencode({"s": query, "type": 1, "limit": 15, "offset": 0})
    for endpoint in ("cloudsearch/pc", "search/pc"):
        try:
            d = http_json(f"https://music.163.com/api/{endpoint}?" + q)
        except Exception:  # noqa: BLE001
            continue
        songs = (d.get("result") or {}).get("songs") or []
        if songs:
            return [_norm_song(s) for s in songs]
    return []


def fetch_lyric(song_id: int) -> tuple[str, str]:
    d = http_json(f"https://music.163.com/api/song/lyric?id={song_id}&lv=1&tv=1")
    lrc = (d.get("lrc") or {}).get("lyric") or ""
    tlrc = (d.get("tlyric") or {}).get("lyric") or ""
    return lrc, tlrc


def score_candidate(track: dict, album: dict, s: dict) -> float:
    artists = " ".join(a.get("name", "") for a in s.get("artists") or []).lower()
    if "beatles" not in artists:
        return -100.0
    tn = norm(track["title"])
    name = norm(s.get("name", ""))
    if not tn or not name:
        return -100.0
    if name == tn:
        sc = 6.0
    elif tn in name or name in tn:
        sc = 4.0
    elif all(w in name.split() for w in tn.split()):
        sc = 2.5
    else:
        return -100.0

    an = norm(album["title"])
    alb = norm((s.get("album") or {}).get("name", ""))
    if alb == an:
        sc += 3.0
    elif an and (an in alb or alb in an):
        sc += 2.0

    for bad in ("karaoke", "tribute", "cover", "ukulele", "anthology", "demo", "takes", "live",
                "alternate", "love", "instrumental", "strings"):
        if bad in name or bad in alb:
            sc -= 5.0

    dur = (s.get("duration") or 0) / 1000.0
    if dur > 0:
        diff = abs(dur - float(track.get("duration") or 0))
        if diff <= 6:
            sc += 2.0
        elif diff <= 20:
            sc += 1.0
        elif diff > 45:
            sc -= 2.0
    return sc


def parse_lrc(lrc: str, tlrc: str) -> tuple[list[list[str]], bool, int]:
    """返回 ([[原文, 译文], ...], 是否纯音乐, 未翻译行数)。"""
    orig: list[tuple[float, str]] = []
    trans: list[tuple[float, str]] = []

    def collect(text: str) -> list[tuple[float, str]]:
        out: list[tuple[float, str]] = []
        for raw in text.splitlines():
            raw = raw.strip()
            if not raw:
                continue
            stamps = list(_TS_RE.finditer(raw))
            if not stamps:
                continue
            body = re.sub(r"\s{2,}", " ", raw[stamps[-1].end():]).strip()
            if not body:
                continue
            for m in stamps:
                mm, ss, frac = m.group(1), m.group(2), m.group(3) or "0"
                frac = (frac + "00")[:3] if len(frac) <= 3 else frac[:3]
                t = int(mm) * 60 + int(ss) + int(frac) / 1000.0
                out.append((t, body))
        out.sort(key=lambda x: x[0])
        return out

    orig = collect(lrc)
    trans = collect(tlrc)

    instrumental = False
    for _, body in orig:
        if "纯音乐" in body or "没有填词的纯音乐" in body or "此歌曲为没有填词" in body:
            instrumental = True
            break
    if instrumental:
        return [], True, 0

    lines: list[list] = []
    used = [False] * len(trans)
    missing = 0
    for t, body in orig:
        if _META_RE.match(body):
            continue
        # 合并同一时间戳的重复行
        if lines and lines[-1][1] == body:
            continue
        zh = ""
        best_i, best_d = -1, 1.25
        for i, (tt, tb) in enumerate(trans):
            if used[i]:
                continue
            d = abs(tt - t)
            if d < best_d:
                best_i, best_d = i, d
        if best_i >= 0:
            used[best_i] = True
            zh = trans[best_i][1]
        if not zh:
            missing += 1
        lines.append([round(t, 2), body, zh])
    return lines, False, missing


def pick_and_fetch(track: dict, album: dict, cache: dict) -> dict:
    key = f"{album['id']}::{track['title']}::{track['src']}"
    if track["title"] in INSTRUMENTAL:
        return {"title": track["title"], "instrumental": True, "lines": [], "missing": 0, "netease": None}
    if key in cache:
        rec = cache[key]
        lines = rec.get("lines") or []
        # 旧缓存只有 [en, zh]，补上时间戳后重新解析（只重抓歌词接口，不重新搜索）
        if not lines or isinstance(lines[0][0], str):
            ne = rec.get("netease") or {}
            if ne.get("id"):
                time.sleep(0.25)
                try:
                    lrc, tlrc = fetch_lyric(int(ne["id"]))
                    new_lines, instr, missing = parse_lrc(lrc, tlrc)
                    if new_lines or instr:
                        rec = dict(rec, lines=new_lines, instrumental=instr, missing=missing)
                        cache[key] = rec
                        return rec
                except Exception:  # noqa: BLE001
                    pass
        return rec

    q = f"{track['title']} The Beatles"
    songs = search_songs(q)
    if not songs:
        q = f"{norm(track['title'])} Beatles"
        songs = search_songs(q)
    ranked = sorted(((score_candidate(track, album, s), s) for s in songs), key=lambda x: -x[0])
    cands = [s for sc, s in ranked if sc >= 4.0][:4]
    if not cands:
        cands = [s for _, s in ranked[:2] if _ >= 2.0]

    best = None
    for s in cands:
        time.sleep(0.25)
        try:
            lrc, tlrc = fetch_lyric(int(s["id"]))
        except Exception:  # noqa: BLE001
            continue
        lines, instrumental, missing = parse_lrc(lrc, tlrc)
        if not lines and not instrumental:
            continue
        rec = {
            "title": track["title"],
            "instrumental": instrumental,
            "lines": lines,
            "missing": missing,
            "netease": {
                "id": s["id"],
                "name": s["name"],
                "album": (s.get("album") or {}).get("name", ""),
                "duration": round((s.get("duration") or 0) / 1000),
            },
        }
        if best is None or rec["missing"] < best["missing"]:
            best = rec
        if not instrumental and rec["missing"] == 0:
            break

    if best is None:
        best = {"title": track["title"], "instrumental": False, "lines": [], "missing": 0, "netease": None}
    elif best["lines"] or best["instrumental"]:
        cache[key] = best  # 失败/空结果不缓存，下次可重试
    return best


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="忽略已有输出，全部重抓")
    ap.add_argument("--album", help="只处理指定专辑 id")
    args = ap.parse_args()

    albums = yaml.safe_load(ALBUMS_YAML.read_text(encoding="utf-8")) or []
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    cache: dict = {}
    if CACHE_PATH.exists():
        try:
            cache = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            cache = {}

    total = ok = instr = miss_any = miss_all = 0
    for album in albums:
        if args.album and album["id"] != args.album:
            continue
        out_path = OUT_DIR / f"{album['id']}.json"
        if out_path.exists() and not args.force and not args.album:
            print(f"[skip] {album['id']} 已存在")
            continue
        tracks_out = []
        for track in album["tracks"]:
            total += 1
            rec = pick_and_fetch(track, album, cache)
            tracks_out.append({
                "title": rec["title"],
                "instrumental": rec["instrumental"],
                "lines": rec["lines"],
            })
            n = len(rec["lines"])
            m = rec.get("missing", 0)
            if rec["instrumental"]:
                instr += 1
                flag = "纯音乐"
            elif n == 0:
                miss_all += 1
                flag = "!! 无歌词"
            elif m == 0:
                ok += 1
                flag = "OK"
            else:
                miss_any += 1
                flag = f"部分翻译缺失 {m}/{n}"
            ne = rec.get("netease") or {}
            print(f"[{flag}] {album['id']}/{track['title']} -> {ne.get('name', '?')} ({ne.get('album', '?')})")
            CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
        out_path.write_text(
            json.dumps({"album": album["title"], "tracks": tracks_out}, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        print(f"  -> {out_path.relative_to(ROOT)} ({out_path.stat().st_size} bytes)")

    print(f"\n合计 {total} 首：完整双语 {ok}，纯音乐 {instr}，部分翻译缺失 {miss_any}，无歌词 {miss_all}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
