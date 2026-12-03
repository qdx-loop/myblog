/* 为维基条目正文生成目录（无 JS 时目录保持隐藏） */
(function () {
  "use strict";
  var art = document.querySelector(".wiki-article");
  var nav = document.querySelector(".wiki-toc");
  if (!art || !nav) return;

  var heads = art.querySelectorAll("h2, h3");
  if (heads.length < 4) return;

  var list = document.createElement("ol");
  heads.forEach(function (h, i) {
    if (!h.id) h.id = "sec-" + i;
    var li = document.createElement("li");
    li.className = "toc-" + h.tagName.toLowerCase();
    // PaperMod 的 anchored_headings 会给每个标题插入 <a class="anchor">#</a>，去掉再取文字
    var clone = h.cloneNode(true);
    clone.querySelectorAll(".anchor").forEach(function (n) { n.remove(); });
    var a = document.createElement("a");
    a.href = "#" + h.id;
    a.textContent = clone.textContent.replace(/\s+/g, " ").trim();
    li.appendChild(a);
    list.appendChild(li);
  });
  nav.querySelector(".wiki-toc-body").appendChild(list);
  nav.hidden = false;

  // 滚动时高亮当前章节（轻量 IntersectionObserver）
  if (!("IntersectionObserver" in window)) return;
  var links = {};
  nav.querySelectorAll("a").forEach(function (a) { links[a.getAttribute("href").slice(1)] = a; });
  var current = null;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      var a = links[e.target.id];
      if (!a || a === current) return;
      if (current) current.classList.remove("is-active");
      current = a;
      a.classList.add("is-active");
    });
  }, { rootMargin: "-72px 0px -70% 0px" });
  heads.forEach(function (h) { io.observe(h); });
})();
