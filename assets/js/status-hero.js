/* ==========================================================
   首页「状态」：播放/暂停当前状态歌曲，唱片旋转与进度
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

  btn.addEventListener("click", toggle);
  var cover = root.querySelector(".status-cover");
  if (cover) cover.addEventListener("click", toggle);

  audio.addEventListener("play", function () { setPlaying(true); });
  audio.addEventListener("pause", function () { setPlaying(false); });
  audio.addEventListener("ended", function () {
    setPlaying(false);
    if (bar) bar.value = "0";
    if (now) now.textContent = "0:00";
  });
  audio.addEventListener("loadedmetadata", function () {
    if (audio.duration && total) total.textContent = fmt(audio.duration);
  });
  audio.addEventListener("timeupdate", function () {
    if (seeking || !audio.duration || !bar) return;
    bar.value = String(Math.round((audio.currentTime / audio.duration) * 1000));
    if (now) now.textContent = fmt(audio.currentTime);
  });
  if (bar) {
    bar.addEventListener("input", function () {
      seeking = true;
      if (audio.duration && now) now.textContent = fmt((Number(bar.value) / 1000) * audio.duration);
    });
    bar.addEventListener("change", function () {
      if (audio.duration) audio.currentTime = (Number(bar.value) / 1000) * audio.duration;
      seeking = false;
    });
  }
})();
