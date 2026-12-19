/* ==========================================================
   首页「状态」：播放/暂停 + 唱片旋转 + 进度 + 歌词同步
   ========================================================== */
(function () {
  "use strict";

  var root = document.getElementById("statusHero");
  if (!root) return;
  var audio = document.getElementById("statusAudio");
  var btn = document.getElementById("statusPlay");
  var bar = document.getElementById("statusBar");
  var now = document.getElementById("statusNow");
  var total = document.getElementById("statusTotal");
  if (!audio || !btn) return;

  var lyrics = document.getElementById("statusLyrics");
  var lyBody = document.getElementById("statusLyBody");
  var lyZh = document.getElementById("statusLyZh");
  var lyLines = lyrics ? Array.prototype.slice.call(lyrics.querySelectorAll(".status-ly-line")) : [];
  var lyActive = -1;
  var lyAutoScrollUntil = 0;

  var seeking = false;

  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function setPlaying(on) {
    root.classList.toggle("is-playing", on);
    btn.dataset.state = on ? "playing" : "paused";
    btn.setAttribute("aria-label", on ? "暂停" : "播放");
  }

  function toggle() {
    if (audio.paused) {
      var p = audio.play();
      if (p && p.catch) p.catch(function () { setPlaying(false); });
    } else {
      audio.pause();
    }
  }

  /* ---------- 歌词：译文开关 + 当前行高亮 ---------- */
  function applyZh() {
    var on = !lyZh || lyZh.checked;
    if (lyrics) lyrics.classList.toggle("no-zh", !on);
  }
  if (lyZh) {
    try {
      if (localStorage.getItem("vinyl:lyrics-zh") === "0") lyZh.checked = false;
    } catch (e) {}
    applyZh();
    lyZh.addEventListener("change", function () {
      applyZh();
      try { localStorage.setItem("vinyl:lyrics-zh", lyZh.checked ? "1" : "0"); } catch (e) {}
    });
  }
  function syncLyrics(time, force) {
    if (!lyLines.length || !lyrics) return;
    var idx = -1;
    for (var i = 0; i < lyLines.length; i++) {
      if (Number(lyLines[i].dataset.t || 0) <= time + 0.25) idx = i; else break;
    }
    if (!force && idx === lyActive) return;
    if (lyActive >= 0 && lyLines[lyActive]) lyLines[lyActive].classList.remove("is-current");
    lyActive = idx;
    if (idx < 0) return;
    var el = lyLines[idx];
    el.classList.add("is-current");
    if (Date.now() < lyAutoScrollUntil || !lyBody) return;
    var top = el.offsetTop - lyBody.clientHeight / 2 + el.offsetHeight / 2;
    if (top < 0) top = 0;
    if (lyBody.scrollTo) lyBody.scrollTo({ top: top, behavior: "smooth" });
    else lyBody.scrollTop = top;
  }
  lyLines.forEach(function (el) {
    el.addEventListener("click", function () {
      var t = Number(el.dataset.t || 0);
      if (!isFinite(t)) return;
      audio.currentTime = t;
      syncLyrics(t, true);
      if (audio.paused) toggle();
    });
  });
  if (lyBody) {
    var markScroll = function () { lyAutoScrollUntil = Date.now() + 2500; };
    lyBody.addEventListener("wheel", markScroll, { passive: true });
    lyBody.addEventListener("touchmove", markScroll, { passive: true });
  }

  btn.addEventListener("click", toggle);
  var cover = root.querySelector(".status-cover");
  if (cover) cover.addEventListener("click", toggle);

  audio.addEventListener("play", function () { setPlaying(true); });
  audio.addEventListener("pause", function () { setPlaying(false); });
  audio.addEventListener("ended", function () {
    setPlaying(false);
    if (bar) bar.value = "0";
    if (now) now.textContent = "0:00";
    syncLyrics(0, true);
  });
  audio.addEventListener("loadedmetadata", function () {
    if (audio.duration && total) total.textContent = fmt(audio.duration);
  });
  audio.addEventListener("timeupdate", function () {
    if (seeking || !audio.duration || !bar) return;
    bar.value = String(Math.round((audio.currentTime / audio.duration) * 1000));
    if (now) now.textContent = fmt(audio.currentTime);
    syncLyrics(audio.currentTime);
  });
  if (bar) {
    bar.addEventListener("input", function () {
      seeking = true;
      if (audio.duration && now) now.textContent = fmt((Number(bar.value) / 1000) * audio.duration);
    });
    bar.addEventListener("change", function () {
      if (audio.duration) audio.currentTime = (Number(bar.value) / 1000) * audio.duration;
      seeking = false;
      syncLyrics(audio.currentTime, true);
    });
  }
})();
