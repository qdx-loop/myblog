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
    if (on) renderPlaylist();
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
    state.index = startIndex || 0;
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
    if (e.key === "Escape") openList(false);
  });

  /* ---------- 启动 ---------- */
  var wanted = null;
  try { wanted = new URLSearchParams(location.search).get("album"); } catch (e) {}
  var start = (wanted && byId[wanted]) ? { albumId: wanted, index: 0 } : restore();
  if (start) {
    state.albumId = start.albumId;
    state.index = start.index || 0;
    if (start.volume) { vol.value = start.volume; audio.volume = Number(start.volume) / 100; }
    markPlaying();
    loadTrack(false);       // 不自动播放（浏览器策略）
    var el = document.querySelector('.bin-record[data-album="' + state.albumId + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest", inline: "center" });
  } else {
    var first = ALBUMS[0];
    if (first) { recordLabel.src = first.thumb || first.cover; recordLabel.alt = first.title + " 封面"; }
  }
})();
