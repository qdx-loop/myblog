/* ==========================================================
   交流页：文章评论 / 留言 / 片语评论 按时间混排（服务端分页）
   数据来自 Waline Worker 的 GET /api/interactions
   ========================================================== */
(function () {
  "use strict";

  var app = document.getElementById("interactApp");
  if (!app) return;

  var listEl = document.getElementById("ix-list");
  var pagerEl = document.getElementById("ix-pager");
  var totalEl = document.getElementById("ix-total");
  var tabs = Array.prototype.slice.call(app.querySelectorAll(".interact-tab"));
  var indexEl = document.getElementById("ix-index");

  var server = (app.getAttribute("data-server") || "").replace(/\/+$/, "");
  var PAGE_SIZE = 20;
  var KIND_LABEL = { post: "文章", message: "留言", fragment: "片语" };
  var TYPE_VALID = { all: true, post: true, message: true, fragment: true };
  var SOURCE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 0 1 0 10h-2"/><path d="M8 12h8"/></svg>';

  var sourceMap = {};
  try {
    var rawIndex = JSON.parse((indexEl && indexEl.textContent) || "[]");
    (rawIndex || []).forEach(function (item) {
      if (item && item.u) sourceMap[normPath(item.u)] = { t: item.t || "", k: item.k || "post" };
    });
  } catch (err) {}

  var state = { type: "all", page: 1, totalPages: 0, loading: false, seq: 0 };

  function normPath(raw) {
    var s = String(raw || "");
    try {
      s = decodeURIComponent(s);
    } catch (err) {}
    s = s.split("#")[0].split("?")[0];
    if (s.charAt(0) !== "/") s = "/" + s;
    if (s.charAt(s.length - 1) !== "/") s += "/";
    return s.replace(/\/{2,}/g, "/");
  }

  function safePath(raw) {
    var s = String(raw || "").split("#")[0];
    if (s.charAt(0) !== "/" || s.charAt(1) === "/") return "";
    return s;
  }

  function safeExternal(raw) {
    var s = String(raw || "").trim();
    return /^https?:\/\//i.test(s) ? s : "";
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function firstChar(nick) {
    var chars = Array.from(String(nick || "").trim());
    var ch = chars.length ? chars[0] : "访";
    return /^[a-z]$/i.test(ch) ? ch.toUpperCase() : ch;
  }

  function hueOf(text) {
    var h = 0;
    var s = String(text || "");
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function fullTime(ms) {
    var d = new Date(Number(ms) || 0);
    if (Number.isNaN(d.getTime()) || !ms) return "";
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function formatTime(ms) {
    var t = Number(ms) || 0;
    var d = new Date(t);
    if (!t || Number.isNaN(d.getTime())) return { label: "", iso: "", title: "" };
    var diff = Date.now() - t;
    var label;
    if (diff >= 0 && diff < 60000) label = "刚刚";
    else if (diff >= 0 && diff < 3600000) label = Math.floor(diff / 60000) + " 分钟前";
    else if (diff >= 0 && diff < 86400000) label = Math.floor(diff / 3600000) + " 小时前";
    else if (diff >= 0 && diff < 7 * 86400000) label = Math.floor(diff / 86400000) + " 天前";
    else label = fullTime(t).slice(0, 10);
    return { label: label, iso: d.toISOString(), title: fullTime(t) };
  }

  function decodePath(raw) {
    try {
      return decodeURIComponent(raw);
    } catch (err) {
      return raw;
    }
  }

  function sourceFor(item) {
    var path = safePath(item.url) || "/";
    var key = normPath(path);
    var hit = sourceMap[key];
    var kind = item.kind || "post";
    if (kind === "message") {
      return { href: path + "#waline", label: "留言板" };
    }
    if (kind === "fragment") {
      return { href: path + "#waline", label: hit && hit.t ? "评论于片语「" + hit.t + "」" : "评论于片语" };
    }
    if (hit && hit.t) {
      return { href: path + "#waline", label: "评论于《" + hit.t + "》" };
    }
    return { href: path + "#waline", label: "评论于 " + decodePath(path) };
  }

  function buildItem(item) {
    var card = el("article", "ix-card");

    var avatar = el("span", "ix-avatar", firstChar(item.nick));
    avatar.setAttribute("aria-hidden", "true");
    avatar.style.setProperty("--hue", String(hueOf(item.nick)));
    card.appendChild(avatar);

    var main = el("div", "ix-main");
    var head = el("header", "ix-head");

    var ext = safeExternal(item.link);
    var nick;
    if (ext) {
      nick = el("a", "ix-nick", item.nick);
      nick.href = ext;
      nick.target = "_blank";
      nick.rel = "nofollow ugc noopener noreferrer";
    } else {
      nick = el("b", "ix-nick", item.nick);
    }
    head.appendChild(nick);

    var kind = item.kind || "post";
    head.appendChild(el("span", "ix-kind ix-kind-" + kind, KIND_LABEL[kind] || "文章"));

    if (item.replyTo) {
      head.appendChild(el("span", "ix-reply", "回复 @" + item.replyTo));
    }

    var tm = formatTime(item.time);
    if (tm.label) {
      var time = el("time", "ix-time", tm.label);
      time.dateTime = tm.iso;
      time.title = tm.title;
      head.appendChild(time);
    }
    main.appendChild(head);

    var body = el("div", "ix-content");
    body.innerHTML = item.html || "";
    Array.prototype.forEach.call(body.querySelectorAll("img"), function (img) {
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
    });
    main.appendChild(body);

    var foot = el("footer", "ix-foot");
    var src = sourceFor(item);
    var link = el("a", "ix-source");
    link.href = src.href;
    link.innerHTML = SOURCE_ICON;
    link.appendChild(el("span", "ix-source-label", src.label));
    foot.appendChild(link);
    main.appendChild(foot);

    card.appendChild(main);
    return card;
  }

  function hrefFor(type, page) {
    var q = new URLSearchParams();
    if (type && type !== "all") q.set("type", type);
    if (page > 1) q.set("page", String(page));
    var qs = q.toString();
    return "/interact/" + (qs ? "?" + qs : "");
  }

  function setTabs() {
    tabs.forEach(function (tab) {
      var active = tab.getAttribute("data-type") === state.type;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function setCounts(counts) {
    if (!counts) return;
    Array.prototype.forEach.call(app.querySelectorAll("[data-count]"), function (node) {
      var key = node.getAttribute("data-count");
      var n = Number(counts[key]) || 0;
      node.textContent = n > 0 ? n.toLocaleString("zh-CN") : "0";
      node.hidden = false;
    });
  }

  function renderLoading() {
    listEl.setAttribute("aria-busy", "true");
    listEl.innerHTML = "";
    var status = el("p", "sr-only", "正在读取互动…");
    status.setAttribute("role", "status");
    listEl.appendChild(status);
    for (var i = 0; i < 3; i++) {
      var sk = el("div", "ix-card ix-skel");
      sk.setAttribute("aria-hidden", "true");
      sk.appendChild(el("span", "ix-skel-avatar"));
      var body = el("div", "ix-main");
      body.appendChild(el("span", "ix-skel-line ix-skel-line-sm"));
      body.appendChild(el("span", "ix-skel-line"));
      body.appendChild(el("span", "ix-skel-line ix-skel-line-md"));
      sk.appendChild(body);
      listEl.appendChild(sk);
    }
    pagerEl.hidden = true;
  }

  function renderEmpty(data) {
    listEl.innerHTML = "";
    var box = el("div", "ix-empty");
    var msg = state.type === "all" ? "还没有互动" : "这个分类里还没有互动";
    box.appendChild(el("p", "ix-empty-title", msg));
    box.appendChild(el("p", "ix-empty-sub", "想说什么就写下来，第一条由你开始。"));
    var cta = el("a", "ix-empty-link", "去写留言 →");
    cta.href = "/guestbook/";
    box.appendChild(cta);
    listEl.appendChild(box);
  }

  function renderError(msg) {
    listEl.setAttribute("aria-busy", "false");
    listEl.innerHTML = "";
    var box = el("div", "ix-empty ix-error", "读取互动失败：" + (msg || "未知错误"));
    box.setAttribute("role", "alert");
    var retry = el("button", "ix-retry", "重试");
    retry.type = "button";
    retry.addEventListener("click", function () {
      load();
    });
    box.appendChild(document.createElement("br"));
    box.appendChild(retry);
    listEl.appendChild(box);
    pagerEl.hidden = true;
  }

  function pageWindow(page, total) {
    if (total <= 7) {
      var all = [];
      for (var i = 1; i <= total; i++) all.push(i);
      return all;
    }
    var out = [1];
    var start = Math.max(2, page - 1);
    var end = Math.min(total - 1, page + 1);
    if (start > 2) out.push(0);
    for (var p = start; p <= end; p++) out.push(p);
    if (end < total - 1) out.push(0);
    out.push(total);
    return out;
  }

  function renderPager() {
    pagerEl.innerHTML = "";
    pagerEl.hidden = state.totalPages <= 1;
    if (state.totalPages <= 1) return;

    function pageLink(page, text, cls, aria) {
      var a = el("a", cls || "ix-page", text);
      a.href = hrefFor(state.type, page);
      a.dataset.page = String(page);
      a.dataset.type = state.type;
      if (aria) a.setAttribute("aria-label", aria);
      return a;
    }

    if (state.page > 1) {
      pagerEl.appendChild(pageLink(state.page - 1, "← 上一页", "ix-nav ix-prev", "上一页"));
    } else {
      var prev = el("span", "ix-nav is-disabled", "← 上一页");
      prev.setAttribute("aria-disabled", "true");
      pagerEl.appendChild(prev);
    }

    pageWindow(state.page, state.totalPages).forEach(function (n) {
      if (!n) {
        pagerEl.appendChild(el("span", "ix-ellipsis", "…"));
        return;
      }
      if (n === state.page) {
        var cur = el("span", "ix-page is-current", String(n));
        cur.setAttribute("aria-current", "page");
        pagerEl.appendChild(cur);
      } else {
        pagerEl.appendChild(pageLink(n, String(n)));
      }
    });

    if (state.page < state.totalPages) {
      pagerEl.appendChild(pageLink(state.page + 1, "下一页 →", "ix-nav ix-next", "下一页"));
    } else {
      var next = el("span", "ix-nav is-disabled", "下一页 →");
      next.setAttribute("aria-disabled", "true");
      pagerEl.appendChild(next);
    }
    pagerEl.appendChild(el("span", "ix-pageinfo", "第 " + state.page + " / " + state.totalPages + " 页"));
  }

  function render(data) {
    listEl.setAttribute("aria-busy", "false");
    state.totalPages = Number(data.totalPages) || 0;
    totalEl.textContent = (Number(data.total) || 0).toLocaleString("zh-CN");
    setCounts(data.counts);
    setTabs();

    var items = data.items || [];
    if (!items.length) {
      renderEmpty();
    } else {
      listEl.innerHTML = "";
      var frag = document.createDocumentFragment();
      items.forEach(function (item) {
        frag.appendChild(buildItem(item));
      });
      listEl.appendChild(frag);
    }
    renderPager();
  }

  function parseLocation() {
    var q = new URLSearchParams(location.search);
    var type = q.get("type") || "all";
    if (!Object.prototype.hasOwnProperty.call(TYPE_VALID, type)) type = "all";
    var page = parseInt(q.get("page") || "1", 10);
    if (!Number.isFinite(page) || page < 1) page = 1;
    state.type = type;
    state.page = page;
  }

  function navigate(type, page, push) {
    if (!Object.prototype.hasOwnProperty.call(TYPE_VALID, type)) type = "all";
    page = Math.max(1, parseInt(page, 10) || 1);
    var changedPage = page !== state.page;
    state.type = type;
    state.page = page;
    if (push) {
      history.pushState({ type: type, page: page }, "", hrefFor(type, page));
    }
    load(changedPage);
  }

  function load(scrollTop) {
    if (!server) {
      renderError("未配置评论服务地址");
      return;
    }
    var seq = ++state.seq;
    state.loading = true;
    setTabs();
    renderLoading();
    if (scrollTop) {
      try {
        app.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch (err) {}
    }
    var url = server + "/api/interactions?type=" + encodeURIComponent(state.type) + "&page=" + state.page + "&pageSize=" + PAGE_SIZE;
    fetch(url, { cache: "no-store", headers: { Accept: "application/json" } })
      .then(function (res) {
        return res.text().then(function (text) {
          var json = null;
          try {
            json = JSON.parse(text);
          } catch (err) {}
          if (!res.ok || !json || json.errno !== 0 || !json.data) {
            throw new Error((json && json.errmsg) || "HTTP " + res.status);
          }
          return json.data;
        });
      })
      .then(function (data) {
        if (seq !== state.seq) return;
        var totalPages = Number(data.totalPages) || 0;
        if (totalPages > 0 && state.page > totalPages) {
          // 分页会随新评论移动：请求的页码越界时落到最后一页
          state.page = totalPages;
          history.replaceState({ type: state.type, page: totalPages }, "", hrefFor(state.type, totalPages));
          load(false);
          return;
        }
        render(data);
      })
      .catch(function (err) {
        if (seq !== state.seq) return;
        renderError(err && err.message ? err.message : "");
      })
      .then(function () {
        state.loading = false;
      });
  }

  app.addEventListener("click", function (e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    var target = e.target;
    var tab = target.closest ? target.closest(".interact-tab") : null;
    if (tab) {
      e.preventDefault();
      navigate(tab.getAttribute("data-type") || "all", 1, true);
      return;
    }
    var link = target.closest ? target.closest("a.ix-page, a.ix-nav") : null;
    if (link) {
      e.preventDefault();
      navigate(link.dataset.type || state.type, link.dataset.page || 1, true);
    }
  });

  window.addEventListener("popstate", function () {
    var prevType = state.type;
    var prevPage = state.page;
    parseLocation();
    if (state.type !== prevType || state.page !== prevPage) load(false);
  });

  parseLocation();
  setTabs();
  load(false);
})();
