/* ==========================================================
   黑胶唱机交互：拖唱片播放、点击唱片看曲目、切歌
   无依赖，原生 JS（Pointer Events + HTMLAudioElement）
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
  var audio = $("audio");
  var deck = $("deck");
  var record = $("record");
  var recordLabel = $("recordLabel");
  var tonearm = $("tonearm");
  var playlist = $("playlist");
  var plTracks = $("plTracks");
  var plTitle = $("plTitle");
  var plArtist = $("plArtist");
  var plCover = $("plCover");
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

  var state = { albumId: null, index: 0, playing: false, seeking: false, muted: false };

  /* ---------- 工具 ---------- */
  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  }
  function key() { return "vinyl:last"; }
  function save() {
    try {
      localStorage.setItem(key(), JSON.stringify({ albumId: state.albumId, index: state.index, volume: vol.value }));
    } catch (e) {}
  }
  function restore() {
    try {
      var raw = localStorage.getItem(key());
      if (!raw) return null;
      var d = JSON.parse(raw);
      if (d && byId[d.albumId]) return d;
    } catch (e) {}
    return null;
  }

  /* ---------- 渲染 ---------- */
  function markPlayingSleeve() {
    var sleeves = document.querySelectorAll(".sleeve");
    for (var i = 0; i < sleeves.length; i++) {
      sleeves[i].classList.toggle("is-playing", sleeves[i].getAttribute("data-album") === state.albumId);
    }
  }

  function renderPlaylist() {
    var album = byId[state.albumId];
    plTracks.textContent = "";
    if (!album) return;
    plTitle.textContent = album.title;
    plArtist.textContent = album.artist + (album.note ? " · " + album.note : "");
    plCover.src = album.cover;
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
    playlist.hidden = false; // 用 class 控制显隐，保留过渡
    if (on) renderPlaylist();
  }

  /* ---------- 播放 ---------- */
  function loadTrack(autoplay) {
    var album = byId[state.albumId];
    if (!album) return;
    var t = album.tracks[state.index];
    if (!t) return;
    audio.src = t.src;
    recordLabel.src = album.cover;
    recordLabel.alt = album.title + " 封面";
    record.setAttribute("data-spin", "1");
    deck.classList.add("has-record");
    timeTotal.textContent = fmt(t.duration);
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
    btnPlay.textContent = on ? "⏸" : "▶";
    btnPlay.setAttribute("aria-label", on ? "暂停" : "播放");
  }

  function playAlbum(albumId, startIndex) {
    if (!byId[albumId]) return;
    state.albumId = albumId;
    state.index = startIndex || 0;
    markPlayingSleeve();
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

  /* ---------- 拖拽 ---------- */
  var drag = null;

  function pointIn(el, x, y) {
    var r = el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  function startDrag(sleeve, ev) {
    var img = sleeve.querySelector("img");
    var ghost = document.createElement("div");
    ghost.className = "sleeve-ghost";
    ghost.innerHTML = '<img src="' + img.src + '" alt="">';
    ghost.style.left = ev.clientX + "px";
    ghost.style.top = ev.clientY + "px";
    document.body.appendChild(ghost);
    drag = { id: sleeve.getAttribute("data-album"), ghost: ghost, moved: false };
    sleeve.style.opacity = ".55";
  }

  function moveDrag(x, y) {
    if (!drag) return;
    drag.ghost.style.left = x + "px";
    drag.ghost.style.top = y + "px";
    var over = pointIn(deck, x, y);
    deck.classList.toggle("is-drop-target", over);
    drag.moved = true;
  }

  function endDrag(x, y) {
    if (!drag) return;
    var over = pointIn(deck, x, y);
    drag.ghost.remove();
    deck.classList.remove("is-drop-target");
    var sleeve = document.querySelector('.sleeve[data-album="' + drag.id + '"]');
    if (sleeve) sleeve.style.opacity = "";
    var id = drag.id;
    drag = null;
    if (over) playAlbum(id, 0);
  }

  document.querySelectorAll(".sleeve").forEach(function (sleeve) {
    sleeve.addEventListener("pointerdown", function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      // 触摸：按下后移动才进入拖拽，避免和滚动冲突
      var armed = true;
      var startX = ev.clientX, startY = ev.clientY;
      var isTouch = ev.pointerType === "touch";

      function onMove(e) {
        if (!armed) return;
        var dist = Math.hypot(e.clientX - startX, e.clientY - startY);
        if (!drag && dist < (isTouch ? 12 : 6)) return;
        if (!drag) {
          if (isTouch) sleeve.style.touchAction = "none";
          startDrag(sleeve, e);
        }
        moveDrag(e.clientX, e.clientY);
        e.preventDefault();
      }
      function onUp(e) {
        armed = false;
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
        sleeve.style.touchAction = "";
        if (drag) {
          endDrag(e.clientX, e.clientY);
        } else {
          // 没拖动 = 点按：直接播放（移动端主要路径）
          playAlbum(sleeve.getAttribute("data-album"), 0);
        }
      }
      document.addEventListener("pointermove", onMove, { passive: false });
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
    });

    sleeve.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        playAlbum(sleeve.getAttribute("data-album"), 0);
      }
    });
  });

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
  recordLabel.addEventListener("click", function () {
    if (state.albumId) openList();
  });
  btnMute.addEventListener("click", function () {
    state.muted = !state.muted;
    audio.muted = state.muted;
    btnMute.textContent = state.muted ? "🔇" : "🔊";
  });

  audio.addEventListener("play", function () { setPlaying(true); });
  audio.addEventListener("pause", function () { setPlaying(false); });
  audio.addEventListener("ended", function () { step(1); });
  audio.addEventListener("timeupdate", function () {
    if (state.seeking || !audio.duration) return;
    seek.value = String(Math.round((audio.currentTime / audio.duration) * 1000));
    timeNow.textContent = fmt(audio.currentTime);
  });
  audio.addEventListener("loadedmetadata", function () {
    timeTotal.textContent = fmt(audio.duration);
  });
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
    if (e.key === "ArrowRight" && e.altKey) step(1);
    if (e.key === "ArrowLeft" && e.altKey) step(-1);
    if (e.key === "Escape") openList(false);
  });

  /* ---------- 启动 ---------- */
  // 首页唱片墙跳到 ?album=<id> 时，直接装载该专辑（不自动播放）
  var wanted = null;
  try { wanted = new URLSearchParams(location.search).get("album"); } catch (e) {}
  if (wanted && byId[wanted]) {
    state.albumId = wanted;
    state.index = 0;
    markPlayingSleeve();
    loadTrack(false);
    return;
  }
  var last = restore();
  if (last) {
    state.albumId = last.albumId;
    state.index = last.index || 0;
    if (last.volume) { vol.value = last.volume; audio.volume = Number(last.volume) / 100; }
    markPlayingSleeve();
    loadTrack(false); // 不自动播放（浏览器策略）
  } else {
    var first = ALBUMS[0];
    if (first) { recordLabel.src = first.cover; recordLabel.alt = first.title + " 封面"; }
  }
  playlist.hidden = false;
})();
