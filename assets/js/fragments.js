/* 片语列表：从 Waline 批量读取每条片语的评论数 */
(function () {
  "use strict";

  var app = document.getElementById("fragmentsApp");
  if (!app) return;
  var links = Array.prototype.slice.call(app.querySelectorAll(".frag-comments[data-frag-url]"));
  if (!links.length) return;
  var server = (app.getAttribute("data-server") || "").replace(/\/+$/, "");
  if (!server) return;

  var urls = [];
  links.forEach(function (a) {
    var raw = a.getAttribute("data-frag-url") || "";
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
        var label = a.querySelector(".frag-comments-label");
        if (label) label.textContent = n > 0 ? n + " 条评论" : "写评论";
        if (n > 0) a.classList.add("has-comments");
      });
    })
    .catch(function () {});
})();
