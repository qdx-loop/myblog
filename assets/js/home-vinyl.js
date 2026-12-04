/* ==========================================================
   首页小唱机：拖唱片到唱机播放（也支持点按）
   ========================================================== */
(function () {
  "use strict";

  var dataEl = document.getElementById("hData");
  if (!dataEl) return;
  var ALBUMS = [];
  try { ALBUMS = JSON.parse(dataEl.textContent) || []; } catch (e) { return; }
  if (!ALBUMS.length) return;

  var byId = {};
  ALBUMS.forEach(function (a) { byId[a.id] = a; });

  var deck = document.getElementById("hDeck");
  var record = document.getElementById("hRecord");
  var label = document.getElementById("hLabel");
  var arm = document.getElementById("hArm");
  var now = document.getElementById("hNow");
  var audio = document.getElementById("hAudio");
  if (!deck || !audio) return;

  /* 原生图片拖拽会触发 pointercancel，掐断它 */
  document.addEventListener("dragstart", function (e) {
    if (e.target && e.target.closest && e.target.closest(".shelf-board")) e.preventDefault();
  });

  var current = null;

  function inDeck(x, y) {
    var r = deck.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  function play(albumId) {
    var a = byId[albumId];
    if (!a) return;
    current = a.id;
    label.src = a.cover;
    label.alt = a.title + " 封面";
    record.setAttribute("data-spin", "1");
    document.querySelectorAll(".stack-disc").forEach(function (el) {
      el.classList.toggle("is-playing", el.getAttribute("data-album") === a.id);
    });
    audio.src = a.src;
    audio.play().catch(function () {});
    now.textContent = "正在播放：" + a.title + " — " + a.artist;
  }

  audio.addEventListener("play", function () {
    record.classList.add("is-spinning");
    arm.classList.add("is-playing");
  });
  audio.addEventListener("pause", function () {
    record.classList.remove("is-spinning");
    arm.classList.remove("is-playing");
  });
  audio.addEventListener("ended", function () {
    record.classList.remove("is-spinning");
    arm.classList.remove("is-playing");
  });

  /* 拖拽 / 点按 */
  var drag = null;
  var suppressClick = false;

  document.querySelectorAll(".stack-disc").forEach(function (btn) {
    btn.addEventListener("pointerdown", function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      var startX = ev.clientX, startY = ev.clientY;
      var armed = true;
      var isTouch = ev.pointerType === "touch";

      function onMove(e) {
        if (!armed) return;
        var dist = Math.hypot(e.clientX - startX, e.clientY - startY);
        if (!drag && dist < (isTouch ? 14 : 6)) return;
        if (!drag) {
          var img = btn.querySelector("img");
          var ghost = document.createElement("div");
          ghost.className = "shelf-ghost";
          ghost.innerHTML = '<img src="' + img.src + '" alt="">';
          ghost.style.left = e.clientX + "px";
          ghost.style.top = e.clientY + "px";
          document.body.appendChild(ghost);
          drag = { id: btn.getAttribute("data-album"), ghost: ghost };
          if (isTouch) btn.style.touchAction = "none";
        }
        drag.ghost.style.left = e.clientX + "px";
        drag.ghost.style.top = e.clientY + "px";
        deck.classList.toggle("is-drop", inDeck(e.clientX, e.clientY));
        e.preventDefault();
      }

      function onUp(e) {
        armed = false;
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
        btn.style.touchAction = "";
        if (drag) {
          var over = inDeck(e.clientX, e.clientY);
          drag.ghost.remove();
          drag = null;
          deck.classList.remove("is-drop");
          suppressClick = true;
          setTimeout(function () { suppressClick = false; }, 0);
          if (over) play(btn.getAttribute("data-album"));
        }
      }

      document.addEventListener("pointermove", onMove, { passive: false });
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
    });

    btn.addEventListener("click", function () {
      if (suppressClick) return;
      play(btn.getAttribute("data-album"));
    });
    btn.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        play(btn.getAttribute("data-album"));
      }
    });
  });

  if (ALBUMS[0]) {
    label.src = ALBUMS[0].cover;
    label.alt = ALBUMS[0].title + " 封面";
  }
})();
