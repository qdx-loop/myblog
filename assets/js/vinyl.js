/* ==========================================================
   音乐页：唱片架（点击播放 / 拖动翻唱片）+ 底部播放器
   无依赖，原生 JS
   ========================================================== */
(function () {
  "use strict";

  var dataEl = document.getElementById("vinylData");
  var ALBUMS = [];
  if (dataEl) {
    try { ALBUMS = JSON.parse(dataEl.textContent) || []; } catch (e) { ALBUMS = []; }
  }
  if (!Array.isArray(ALBUMS)) ALBUMS = [];
  var byId = {};
  ALBUMS.forEach(function (a) { byId[a.id] = a; });

  var $ = function (id) { return document.getElementById(id); };
  document.addEventListener("dragstart", function (e) {
    if (e.target && e.target.closest && e.target.closest(".bin-row")) e.preventDefault();
  });
  var audio = $("audio");
  var record = $("record");
  var recordLabel = $("recordLabel");
  var tonearm = $("tonearm");
  var playlist = $("playlist");
  var plTracks = $("plTracks");
  var plTitle = $("plTitle");
  var plArtist = $("plArtist");
  var plCover = $("plCover");
  var nowTitle = $("nowTitle");
  var nowArtist = $("nowArtist");
  var seek = $("seek");
  var vol = $("vol");
  var btnPlay = $("btnPlay");
  var btnPrev = $("btnPrev");
  var btnNext = $("btnNext");
  var btnList = $("btnList");
  var btnCloseList = $("btnCloseList");
  var btnMute = $("btnMute");
  var timeNow = $("timeNow");
  var timeTotal = $("timeTotal");
  var binRow = $("binRow");
  var appEl = $("vinylApp");
  var lyrics = $("lyrics");
  var lyBody = $("lyBody");
  var lyTitle = $("lyTitle");
  var lyArtist = $("lyArtist");
  var lyZh = $("lyZh");
  var btnLyrics = $("btnLyrics");
  var btnCloseLyrics = $("btnCloseLyrics");
  var lyricsBase = (appEl && appEl.dataset && appEl.dataset.lyricsBase) || "/lyrics/";
  var lyricsCache = {};        // albumId -> tracks[]
  var lyricsAlbum = null;
  var lyricsTrack = -1;
  var lyricsLines = [];
  var lyricsActive = -1;
  var lyricsToken = 0;
  var lyricsAutoScrollUntil = 0;

  var state = { albumId: null, index: 0, playing: false, seeking: false, muted: false };

  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  }
  function storeKey() { return "vinyl:last"; }
  function save() {
    try {
      localStorage.setItem(storeKey(), JSON.stringify({
        albumId: state.albumId, index: state.index, volume: vol.value
      }));
    } catch (e) {}
  }
  function restore() {
    try {
      var d = JSON.parse(localStorage.getItem(storeKey()) || "null");
      if (d && byId[d.albumId]) return d;
    } catch (e) {}
    return null;
  }

  /* ---------- 渲染 ---------- */
  function markPlaying() {
    document.querySelectorAll(".bin-record").forEach(function (el) {
      el.classList.toggle("is-playing", el.getAttribute("data-album") === state.albumId);
    });
  }

  function renderNow() {
    var album = byId[state.albumId];
    if (!album) {
      nowTitle.textContent = "未选择唱片";
      nowArtist.textContent = "从上面的唱片架挑一张";
      return;
    }
    var t = album.tracks[state.index];
    nowTitle.textContent = t ? t.title : album.title;
    nowArtist.textContent = album.artist + (album.note ? " · " + album.note : "");
  }

  function renderPlaylist() {
    var album = byId[state.albumId];
    plTracks.textContent = "";
    if (!album) return;
    plTitle.textContent = album.title;
    plArtist.textContent = album.artist + (album.note ? " · " + album.note : "");
    plCover.src = album.thumb || album.cover;
    plCover.alt = album.title + " 封面";
    album.tracks.forEach(function (t, i) {
      var li = document.createElement("li");
      li.className = "pl-item" + (i === state.index ? " is-current" : "");
      li.tabIndex = 0;
      li.setAttribute("role", "button");
      li.innerHTML = '<span class="pl-num">' + (i + 1) + "</span>" +
                     '<span class="pl-name"></span>' +
                     '<span class="pl-dur">' + fmt(t.duration) + "</span>";
      li.querySelector(".pl-name").textContent = t.title;
      var go = function () { playTrack(i, true); };
      li.addEventListener("click", go);
      li.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
      });
      plTracks.appendChild(li);
    });
  }

  function openList(open) {
    var on = open === undefined ? !playlist.classList.contains("is-open") : open;
    playlist.classList.toggle("is-open", on);
    if (on) {
      openLyrics(false);
      renderPlaylist();
    }
  }

  /* ---------- 歌词（原文 + 中文翻译，可关闭译文） ---------- */
  function lyricPref() {
    try { return localStorage.getItem("vinyl:lyrics-zh"); } catch (e) { return null; }
  }
  function applyZh() {
    var on = !lyZh || lyZh.checked;
    if (lyrics) lyrics.classList.toggle("no-zh", !on);
  }
  function openLyrics(open) {
    if (!lyrics) return;
    var on = open === undefined ? !lyrics.classList.contains("is-open") : open;
    lyrics.classList.toggle("is-open", on);
    if (btnLyrics) btnLyrics.setAttribute("aria-pressed", on ? "true" : "false");
    if (on) {
      openList(false);
      loadLyrics(state.albumId, state.index);
    }
  }
  function setLyricsHead(album, t) {
    if (lyTitle) lyTitle.textContent = t ? t.title : (album ? album.title : "歌词");
    if (lyArtist) lyArtist.textContent = album ? (album.artist + (t ? " · " + album.title : "")) : "";
  }
  function renderLyrics(album, t, data) {
    if (!lyBody) return;
    lyBody.textContent = "";
    lyricsLines = [];
    lyricsActive = -1;
    var lines = (data && data.lines) || [];
    if (data && data.instrumental) {
      var p = document.createElement("p");
      p.className = "ly-empty";
      p.textContent = "纯音乐 · 请欣赏";
      lyBody.appendChild(p);
      return;
    }
    if (!lines.length) {
      var p2 = document.createElement("p");
      p2.className = "ly-empty";
      p2.textContent = "暂无歌词";
      lyBody.appendChild(p2);
      return;
    }
    var frag = document.createDocumentFragment();
    lines.forEach(function (ln) {
      var row = document.createElement("div");
      row.className = "ly-line";
      row.dataset.t = String(ln[0]);
      row.title = "点击跳到这一句";
      row.addEventListener("click", function () {
        var t = Number(ln[0]) || 0;
        if (audio.readyState >= 1) audio.currentTime = t;
        syncLyrics(t, true);
        if (audio.paused) play();
      });
      var en = document.createElement("span");
      en.className = "ly-en";
      en.textContent = ln[1] || "";
      row.appendChild(en);
      if (ln[2]) {
        var zh = document.createElement("span");
        zh.className = "ly-zh";
        zh.textContent = ln[2];
        row.appendChild(zh);
      }
      frag.appendChild(row);
      lyricsLines.push(row);
    });
    lyBody.appendChild(frag);
    lyBody.scrollTop = 0;
    syncLyrics(audio.currentTime || 0, true);
  }
  function loadLyrics(albumId, index) {
    if (!lyrics || !lyBody) return;
    var album = byId[albumId];
    if (!album) {
      if (lyTitle) lyTitle.textContent = "歌词";
      if (lyArtist) lyArtist.textContent = "";
      lyricsAlbum = null;
      lyricsTrack = -1;
      lyricsLines = [];
      lyBody.innerHTML = '<p class="ly-empty">从上面的唱片架挑一张唱片开始播放</p>';
      return;
    }
    var t = album.tracks[index];
    setLyricsHead(album, t);
    if (lyricsAlbum === albumId && lyricsTrack === index && lyricsLines.length) {
      syncLyrics(audio.currentTime || 0, true);
      return;
    }
    lyricsAlbum = albumId;
    lyricsTrack = index;
    if (lyricsCache[albumId]) {
      renderLyrics(album, t, lyricsCache[albumId][index]);
      return;
    }
    var token = ++lyricsToken;
    lyBody.innerHTML = '<p class="ly-empty">歌词加载中…</p>';
    fetch(lyricsBase + encodeURIComponent(albumId) + ".json")
      .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
      .then(function (d) {
        lyricsCache[albumId] = (d && d.tracks) || [];
        if (token !== lyricsToken || state.albumId !== albumId || state.index !== index) return;
        renderLyrics(album, t, lyricsCache[albumId][index]);
      })
      .catch(function () {
        if (token !== lyricsToken) return;
        if (lyBody) lyBody.innerHTML = '<p class="ly-empty">歌词加载失败</p>';
      });
  }
  function syncLyrics(time, force) {
    if (!lyricsLines.length || !lyrics || !lyrics.classList.contains("is-open")) return;
    var idx = -1;
    for (var i = 0; i < lyricsLines.length; i++) {
      if (Number(lyricsLines[i].dataset.t || 0) <= time + 0.25) idx = i; else break;
    }
    if (!force && idx === lyricsActive) return;
    if (lyricsActive >= 0 && lyricsLines[lyricsActive]) lyricsLines[lyricsActive].classList.remove("is-current");
    lyricsActive = idx;
    if (idx < 0) return;
    var el = lyricsLines[idx];
    el.classList.add("is-current");
    if (Date.now() < lyricsAutoScrollUntil || !lyBody) return;
    var top = el.offsetTop - lyBody.clientHeight / 2 + el.offsetHeight / 2;
    if (top < 0) top = 0;
    if (lyBody.scrollTo) lyBody.scrollTo({ top: top, behavior: "smooth" });
    else lyBody.scrollTop = top;
  }

  /* ---------- 播放 ---------- */
  function loadTrack(autoplay) {
    var album = byId[state.albumId];
    if (!album) return;
    var t = album.tracks[state.index];
    if (!t) return;
    audio.src = t.src;
    recordLabel.src = album.thumb || album.cover;
    recordLabel.alt = album.title + " 封面";
    record.setAttribute("data-spin", "1");
    timeTotal.textContent = fmt(t.duration);
    renderNow();
    renderPlaylist();
    save();
    if (lyrics && lyrics.classList.contains("is-open")) loadLyrics(state.albumId, state.index);
    if (autoplay) play();
  }

  function play() {
    var p = audio.play();
    if (p && p.catch) p.catch(function () { setPlaying(false); });
  }

  function setPlaying(on) {
    state.playing = on;
    record.classList.toggle("is-spinning", on);
    tonearm.classList.toggle("is-playing", on);
    btnPlay.dataset.state = on ? "playing" : "paused";
    btnPlay.setAttribute("aria-label", on ? "暂停" : "播放");
    document.title = on ? "▶ " + (nowTitle.textContent || "音乐") + " · LS - Blog" : "音乐 | LS - Blog";
  }

  function playAlbum(albumId, startIndex) {
    if (!byId[albumId]) return;
    state.albumId = albumId;
    var n = byId[albumId].tracks ? byId[albumId].tracks.length : 0;
    state.index = Math.min(Math.max(0, startIndex || 0), Math.max(0, n - 1));
    markPlaying();
    loadTrack(true);
  }

  function playTrack(i, autoplay) {
    var album = byId[state.albumId];
    if (!album || !album.tracks[i]) return;
    state.index = i;
    loadTrack(autoplay !== false);
  }

  function step(delta) {
    var album = byId[state.albumId];
    if (!album) return;
    var n = album.tracks.length;
    playTrack((state.index + delta + n) % n, true);
  }

  /* ---------- 唱片架：点击播放 + 拖动翻页 ---------- */
  document.querySelectorAll(".bin-record").forEach(function (el) {
    el.addEventListener("click", function () {
      if (binRow.dataset.dragged === "1") { binRow.dataset.dragged = ""; return; }
      playAlbum(el.getAttribute("data-album"), 0);
    });
    el.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); playAlbum(el.getAttribute("data-album"), 0); }
    });
  });

  if (binRow) {
    var drag = null;
    binRow.addEventListener("pointerdown", function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      drag = { x: e.clientX, left: binRow.scrollLeft, moved: false };
      binRow.dataset.dragged = "";
    });
    binRow.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      if (Math.abs(dx) > 6) {
        drag.moved = true;
        binRow.classList.add("is-dragging");
        binRow.scrollLeft = drag.left - dx;
      }
    });
    function endDrag() {
      if (!drag) return;
      var moved = drag.moved;
      drag = null;
      binRow.classList.remove("is-dragging");
      if (moved) {
        binRow.dataset.dragged = "1";                 // 吞掉拖动结束时浏览器补发的这次 click
        setTimeout(function () { binRow.dataset.dragged = ""; }, 0); // 只吞这一次
      }
    }
    binRow.addEventListener("pointerup", endDrag);
    binRow.addEventListener("pointercancel", endDrag);
    binRow.addEventListener("pointerleave", function () { if (drag) endDrag(); });
    binRow.addEventListener("keydown", function (e) {
      if (e.key === "ArrowRight") { binRow.scrollBy({ left: 220, behavior: "smooth" }); e.preventDefault(); }
      if (e.key === "ArrowLeft") { binRow.scrollBy({ left: -220, behavior: "smooth" }); e.preventDefault(); }
    });
  }

  /* ---------- 控件 ---------- */
  btnPlay.addEventListener("click", function () {
    if (!audio.src) {
      var first = ALBUMS[0];
      if (first) playAlbum(first.id, 0);
      return;
    }
    if (audio.paused) play(); else audio.pause();
  });
  btnPrev.addEventListener("click", function () { step(-1); });
  btnNext.addEventListener("click", function () { step(1); });
  btnList.addEventListener("click", function () { openList(); });
  btnCloseList.addEventListener("click", function () { openList(false); });
  recordLabel.addEventListener("click", function () { if (state.albumId) openList(); });
  if (btnLyrics) btnLyrics.addEventListener("click", function () { openLyrics(); });
  if (btnCloseLyrics) btnCloseLyrics.addEventListener("click", function () { openLyrics(false); });
  if (lyZh) {
    if (lyricPref() === "0") lyZh.checked = false;
    applyZh();
    lyZh.addEventListener("change", function () {
      applyZh();
      try { localStorage.setItem("vinyl:lyrics-zh", lyZh.checked ? "1" : "0"); } catch (e) {}
    });
  }
  if (lyBody) {
    var markLyricsScroll = function () { lyricsAutoScrollUntil = Date.now() + 2500; };
    lyBody.addEventListener("wheel", markLyricsScroll, { passive: true });
    lyBody.addEventListener("touchmove", markLyricsScroll, { passive: true });
  }
  btnMute.addEventListener("click", function () {
    state.muted = !state.muted;
    audio.muted = state.muted;
    btnMute.dataset.muted = state.muted ? "1" : "0";
  });

  audio.addEventListener("play", function () { setPlaying(true); });
  audio.addEventListener("pause", function () { setPlaying(false); });
  audio.addEventListener("ended", function () { step(1); });
  audio.addEventListener("timeupdate", function () {
    if (state.seeking || !audio.duration) return;
    seek.value = String(Math.round((audio.currentTime / audio.duration) * 1000));
    timeNow.textContent = fmt(audio.currentTime);
    syncLyrics(audio.currentTime);
  });
  audio.addEventListener("loadedmetadata", function () { timeTotal.textContent = fmt(audio.duration); });
  seek.addEventListener("input", function () {
    state.seeking = true;
    if (audio.duration) timeNow.textContent = fmt((Number(seek.value) / 1000) * audio.duration);
  });
  seek.addEventListener("change", function () {
    if (audio.duration) audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
    state.seeking = false;
  });
  vol.addEventListener("input", function () {
    audio.volume = Number(vol.value) / 100;
    save();
  });
  document.addEventListener("keydown", function (e) {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    if (e.key === " " && state.albumId) { e.preventDefault(); if (audio.paused) play(); else audio.pause(); }
    if (e.key === "Escape") { openList(false); openLyrics(false); }
  });

  /* ---------- 启动 ---------- */
  var params = null;
  try { params = new URLSearchParams(location.search); } catch (e) {}
  var wanted = params ? params.get("album") : null;
  var wantedTrack = params ? params.get("track") : null;
  var wantLyrics = params ? params.get("lyrics") === "1" : false;
  var start = (wanted && byId[wanted]) ? { albumId: wanted, index: 0 } : restore();
  if (start) {
    state.albumId = start.albumId;
    state.index = start.index || 0;
    if (wanted && byId[wanted] && wantedTrack !== null && wantedTrack !== "") {
      var wi = parseInt(wantedTrack, 10);
      if (wi >= 0 && wi < byId[wanted].tracks.length) state.index = wi;
    }
    var startAlbum = byId[state.albumId];
    if (startAlbum && startAlbum.tracks && startAlbum.tracks.length) {
      state.index = Math.min(Math.max(0, state.index || 0), startAlbum.tracks.length - 1);
    } else {
      state.index = 0;
    }
    if (start.volume) { vol.value = start.volume; audio.volume = Number(start.volume) / 100; }
    markPlaying();
    loadTrack(false);       // 不自动播放（浏览器策略）
    var el = document.querySelector('.bin-record[data-album="' + state.albumId + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest", inline: "center" });
    if (wantLyrics) openLyrics(true);
  } else {
    var first = ALBUMS[0];
    if (first) { recordLabel.src = first.thumb || first.cover; recordLabel.alt = first.title + " 封面"; }
  }
})();
