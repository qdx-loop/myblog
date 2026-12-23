/* 文章列表：从 Waline 批量读取每篇文章的评论数（和 szhshp 列表上的评论数呼应） */
(function () {
  "use strict";

  var boxes = Array.prototype.slice.call(document.querySelectorAll(".post-rows[data-waline]"));
  boxes.forEach(function (box) {
    var server = (box.getAttribute("data-waline") || "").replace(/\/+$/, "");
    var links = Array.prototype.slice.call(box.querySelectorAll("[data-post-url]"));
    if (!server || !links.length) return;

    var urls = [];
    links.forEach(function (a) {
      var raw = a.getAttribute("data-post-url") || "";
      var decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch (err) {}
      a.__countKey = decoded;
      if (decoded && urls.indexOf(decoded) < 0) urls.push(decoded);
    });
    if (!urls.length) return;

    var q = new URLSearchParams();
    q.set("type", "count");
    urls.forEach(function (u) {
      q.append("url", u);
    });

    fetch(server + "/api/comment?" + q.toString(), { cache: "no-store" })
      .then(function (res) {
        return res.json();
      })
      .then(function (json) {
        if (!json || json.errno !== 0 || !Array.isArray(json.data)) return;
        var counts = {};
        urls.forEach(function (u, i) {
          counts[u] = Number(json.data[i]) || 0;
        });
        links.forEach(function (a) {
          var n = counts[a.__countKey] || 0;
          var label = a.querySelector(".pc-count");
          if (label) label.textContent = String(n);
        });
      })
      .catch(function () {});
  });
})();
