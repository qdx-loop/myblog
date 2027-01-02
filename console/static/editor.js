/* ============================================================
   独立文章编辑页（Vditor · 即时渲染）
   - 自动保存（1.2s 防抖）+ Ctrl+S 立即保存
   - 冲突检测：外部修改时暂停自动保存，可载入磁盘版本或覆盖
   - 图片上传走 /api/editor/upload（本地 static/images/YYYY/MM）
   ============================================================ */
"use strict";

(function () {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);

  let path = params.get("path") || "";
  let current = null;
  let baseMeta = {};
  let vditor = null;
  let ready = false;
  let suppressInput = true;
  let saving = false;
  let pendingSave = false;
  let saveTimer = null;
  let conflict = null;
  let savedSnapshot = "";
  let savedAt = "";
  let toastTimer = null;

  class ApiError extends Error {
    constructor(message, status, data) {
      super(message);
      this.status = status || 0;
      this.data = data || null;
    }
  }

  async function api(method, url, body, opts) {
    const init = Object.assign({ method, headers: {} }, opts || {});
    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(url, init);
    } catch (err) {
      throw new ApiError("无法连接控制台：" + err.message, 0, null);
    }
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json")
      ? await res.json().catch(() => null)
      : await res.text().catch(() => "");
    if (!res.ok) {
      const msg = data && typeof data === "object" ? data.error || data.msg : "";
      throw new ApiError(msg || `请求失败（${res.status}）`, res.status, data);
    }
    return data;
  }

  /* ---------- 工具 ---------- */
  function pad2(n) { return String(n).padStart(2, "0"); }

  function toLocalInput(value) {
    if (!value) return "";
    const s = String(value)
      .trim()
      .replace(" ", "T")
      .replace(/ ([+-]\d{2}):?(\d{2})$/, "$1:$2")
      .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T` +
      `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function fromLocalInput(value) {
    if (!value) return "";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? "+" : "-";
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T` +
      `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
      `${sign}${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)}`;
  }

  function splitList(value) {
    return String(value || "")
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function clockNow() {
    const d = new Date();
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function toast(message, isError) {
    const el = $("ed-toast");
    el.textContent = message;
    el.classList.toggle("is-error", !!isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 5000 : 2800);
  }

  function setStatus(text, state) {
    const el = $("ed-status");
    el.textContent = text;
    el.dataset.state = state || "idle";
  }

  /* ---------- 表单状态 ---------- */
  function isDirty() {
    return !!ready && savedSnapshot !== "" && snapshotString() !== savedSnapshot;
  }

  function snapshotString() {
    const f = [
      $("ed-title").value,
      $("em-date").value,
      $("em-draft").checked,
      $("em-weight").value,
      $("em-author").value,
      $("em-tags").value,
      $("em-categories").value,
      $("em-description").value,
      vditor ? vditor.getValue() : "",
    ];
    return JSON.stringify(f);
  }

  function collectMeta() {
    const meta = Object.assign({}, baseMeta);
    const title = $("ed-title").value.trim();
    if (title) meta.title = title;
    const date = fromLocalInput($("em-date").value) || baseMeta.date || "";
    if (date) meta.date = date;
    meta.draft = $("em-draft").checked;
    const w = $("em-weight").value.trim();
    if (w !== "" && Number.isFinite(Number(w))) meta.weight = Math.trunc(Number(w));
    else delete meta.weight;
    const author = $("em-author").value.trim();
    if (author) meta.author = author;
    else delete meta.author;
    meta.tags = splitList($("em-tags").value);
    meta.categories = splitList($("em-categories").value);
    const desc = $("em-description").value.trim();
    if (desc) meta.description = desc;
    else delete meta.description;
    return meta;
  }

  function syncChrome() {
    const title = $("ed-title").value.trim();
    document.title = (title || "未命名") + " · 编辑 · 博客控制台";
    $("ed-draft").hidden = !$("em-draft").checked;
  }

  function fillForm(data) {
    const meta = data.meta || {};
    baseMeta = Object.assign({}, meta);
    $("ed-title").value = meta.title ?? "";
    $("em-date").value = toLocalInput(meta.date);
    $("em-draft").checked = !!meta.draft;
    $("em-weight").value = meta.weight === undefined || meta.weight === null ? "" : String(meta.weight);
    $("em-author").value = meta.author ?? "";
    $("em-tags").value = Array.isArray(meta.tags) ? meta.tags.join(", ") : String(meta.tags ?? "");
    $("em-categories").value = Array.isArray(meta.categories)
      ? meta.categories.join(", ")
      : String(meta.categories ?? "");
    $("em-description").value = meta.description ?? "";
    $("ed-path").textContent = data.path;
    $("em-path").textContent = data.path;
    syncChrome();
  }

  function updateDirtyUi() {
    if (!ready) return;
    const dirty = isDirty();
    $("ed-dirty").hidden = !dirty;
    $("ed-dirty").textContent = dirty ? "未保存" : "";
    if (conflict) {
      setStatus("保存冲突", "conflict");
    } else if (saving) {
      setStatus("正在保存…", "saving");
    } else if (dirty) {
      setStatus("有未保存更改", "dirty");
    } else if (savedAt) {
      setStatus("已保存 " + savedAt, "saved");
    } else {
      setStatus("就绪", "idle");
    }
  }

  function onChanged() {
    if (!ready || suppressInput) return;
    syncChrome();
    updateDirtyUi();
    if (isDirty() && !conflict) scheduleSave();
  }

  /* ---------- 保存 ---------- */
  function scheduleSave(delay) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveNow(false);
    }, delay === undefined ? 1200 : delay);
  }

  async function saveNow(manual) {
    if (!current || !ready) {
      if (manual) toast("还没有打开文章", true);
      return;
    }
    if (conflict) {
      if (manual) toast("保存冲突未解决：请先选择载入磁盘版本或覆盖磁盘", true);
      return;
    }
    if (saving) {
      pendingSave = true;
      return;
    }
    const title = $("ed-title").value.trim();
    if (!title) {
      setStatus("请先填写标题", "error");
      if (manual) toast("标题不能为空", true);
      return;
    }
    const snap = snapshotString();
    if (!manual && snap === savedSnapshot) return;

    saving = true;
    clearTimeout(saveTimer);
    saveTimer = null;
    updateDirtyUi();
    setStatus("正在保存…", "saving");

    const meta = collectMeta();
    const body = vditor.getValue();
    const etag = current.etag;
    try {
      const res = await api("PUT", "/api/post", { path, meta, body, etag });
      current.etag = res.etag;
      current.mtime = res.mtime;
      baseMeta = meta;
      savedSnapshot = snap;
      savedAt = clockNow();
      $("ed-dirty").hidden = true;
      saving = false;
      updateDirtyUi();
      setStatus("已保存 " + savedAt, "saved");
      if (snapshotString() !== savedSnapshot) scheduleSave(600);
    } catch (err) {
      saving = false;
      if (err instanceof ApiError && err.status === 409) {
        enterConflict(err.data || {});
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus("保存失败：" + msg, "error");
        if (manual) toast("保存失败：" + msg, true);
        // 自动保存失败后保留 dirty 状态，下次输入或手动 Ctrl+S 可重试
      }
    } finally {
      if (pendingSave && !conflict) {
        pendingSave = false;
        scheduleSave(400);
      }
    }
  }

  /* ---------- 冲突处理 ---------- */
  function enterConflict(info) {
    conflict = {
      etag: (info && info.current_etag) || null,
      mtime: (info && info.current_mtime) || 0,
    };
    clearTimeout(saveTimer);
    saveTimer = null;
    $("ed-conflict").hidden = false;
    updateDirtyUi();
    setStatus("保存冲突", "conflict");
  }

  function clearConflict() {
    conflict = null;
    $("ed-conflict").hidden = true;
  }

  function applyLoaded(data) {
    const body = data.body ?? "";
    fillForm(data);
    suppressInput = true;
    try {
      if (vditor) vditor.setValue(body, true);
    } finally {
      // Vditor 的 input 回调若异步触发，也会因 snapshot 相同而被忽略
      setTimeout(() => { suppressInput = false; }, 0);
    }
    current = data;
    savedSnapshot = snapshotString();
    savedAt = "";
    $("ed-dirty").hidden = true;
    setStatus("就绪", "idle");
  }

  async function reloadFromDisk(silent) {
    try {
      const data = await api("GET", `/api/post?path=${encodeURIComponent(path)}`);
      clearConflict();
      applyLoaded(data);
      if (silent) toast("检测到外部修改，已载入磁盘最新内容");
      else toast("已载入磁盘上的版本");
    } catch (err) {
      toast("载入失败：" + err.message, true);
    }
  }

  async function overwriteDisk() {
    if (!current || saving) return;
    if (!vditor) return;
    saving = true;
    setStatus("正在覆盖保存…", "saving");
    try {
      const head = await api("GET", `/api/post/etag?path=${encodeURIComponent(path)}`);
      const meta = collectMeta();
      const body = vditor.getValue();
      const res = await api("PUT", "/api/post", {
        path,
        meta,
        body,
        etag: head && head.etag,
        force: true,
      });
      current.etag = res.etag;
      current.mtime = res.mtime;
      baseMeta = meta;
      savedSnapshot = snapshotString();
      savedAt = clockNow();
      saving = false;
      clearConflict();
      updateDirtyUi();
      setStatus("已保存 " + savedAt, "saved");
      toast(res && res.backup ? `已覆盖保存；磁盘旧版本已备份为 ${res.backup}` : "已覆盖保存");
    } catch (err) {
      saving = false;
      setStatus("覆盖失败：" + err.message, "error");
      toast("覆盖失败：" + err.message, true);
    }
  }

  async function checkExternal() {
    if (!current || !ready || conflict || saving) return;
    if (document.visibilityState !== "visible") return;
    try {
      const head = await api("GET", `/api/post/etag?path=${encodeURIComponent(path)}`);
      if (!head || !head.etag || head.etag === current.etag) return;
      if (saving || conflict || !current) return;
      if (!isDirty()) {
        await reloadFromDisk(true);
      } else {
        enterConflict({ current_etag: head.etag, current_mtime: head.mtime });
        toast("文件已在外部被修改；自动保存已暂停，请选择载入磁盘版本或覆盖磁盘", true);
      }
    } catch (err) {
      // 网络抖动或文件被删：不打断编辑
    }
  }

  /* ---------- Vditor ---------- */
  function createVditor(initialValue) {
    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        // Vditor 的 lute 脚本加载完成后才会初始化完成；未就绪时不能调用 getValue/setValue
        if (!vditor || !vditor.vditor || !vditor.vditor.lute) return;
        done = true;
        clearTimeout(timer);
        resolve(vditor);
      };
      vditor = new Vditor("vditor", {
        cdn: "/static/vendor/vditor",
        mode: "ir",
        theme: "dark",
        icon: "ant",
        height: "100%",
        value: initialValue || "",
        placeholder: "开始写作…（Markdown / 即时渲染，支持拖入或粘贴图片，Ctrl+S 保存）",
        cache: { enable: false },
        outline: { enable: false, position: "left" },
        toolbar: [
          "headings",
          "bold",
          "italic",
          "strike",
          "link",
          "|",
          "list",
          "ordered-list",
          "check",
          "outdent",
          "indent",
          "|",
          "quote",
          "line",
          "code",
          "inline-code",
          "|",
          "upload",
          "table",
          "|",
          "undo",
          "redo",
          "|",
          "outline",
          "edit-mode",
          "fullscreen",
          "preview",
        ],
        toolbarConfig: { hide: false, pin: true },
        counter: { enable: true, type: "markdown" },
        preview: {
          delay: 500,
          maxWidth: 900,
          mode: "both",
          theme: { current: "dark", path: "/static/vendor/vditor/dist/css/content-theme" },
          hljs: { style: "github-dark", lineNumber: true },
          markdown: { toc: true, codeBlockPreview: true, mathBlockPreview: true },
        },
        upload: {
          url: "/api/editor/upload",
          fieldName: "file[]",
          multiple: true,
          accept: "image/*",
          max: 15 * 1024 * 1024,
          error: (msg) => toast("图片上传失败：" + (msg || "未知错误"), true),
        },
        input: () => {
          onChanged();
        },
        after: () => {
          finish();
        },
      });
      // 只做超时报错，不能在未初始化时 resolve，否则后续 getValue() 会报 lute undefined
      timer = setTimeout(() => {
        if (done) return;
        if (vditor && vditor.vditor && vditor.vditor.lute) {
          finish();
          return;
        }
        done = true;
        reject(new Error("编辑器资源加载超时，请检查网络后刷新重试"));
      }, 30000);
    });
  }

  async function loadPostData() {
    const data = await api("GET", `/api/post?path=${encodeURIComponent(path)}`);
    current = data;
    fillForm(data);
    const instance = await createVditor(data.body ?? "");
    if (!instance) throw new Error("编辑器加载失败");
    // 等 Vditor 完成首次渲染
    await new Promise((r) => setTimeout(r, 60));
    ready = true;
    suppressInput = false;
    savedSnapshot = snapshotString();
    savedAt = "";
    $("ed-loading").hidden = true;
    $("ed-title").disabled = false;
    $("ed-save").disabled = false;
    $("ed-meta-toggle").disabled = false;
    $("ed-dirty").hidden = true;
    setStatus("就绪", "idle");
    try { vditor.focus(); } catch (err) {}
    window.setInterval(checkExternal, 6000);
  }

  /* ---------- 文章信息抽屉 ---------- */
  function openMeta() {
    $("ed-meta").hidden = false;
    $("ed-backdrop").hidden = false;
    $("ed-meta-toggle").setAttribute("aria-expanded", "true");
  }
  function closeMeta() {
    $("ed-meta").hidden = true;
    $("ed-backdrop").hidden = true;
    $("ed-meta-toggle").setAttribute("aria-expanded", "false");
  }

  /* ---------- 选择文章 / 新建 ---------- */
  async function loadMetaLists() {
    try {
      const meta = await api("GET", "/api/meta");
      const fill = (id, values) => {
        const dl = $(id);
        while (dl.firstChild) dl.removeChild(dl.firstChild);
        for (const v of values || []) {
          const opt = document.createElement("option");
          opt.value = String(v);
          dl.appendChild(opt);
        }
      };
      fill("dl-tags", meta.tags || []);
      fill("dl-categories", meta.categories || []);
    } catch (err) {}
  }

  async function showStart(message) {
    $("ed-loading").hidden = true;
    $("ed-start").hidden = false;
    $("ed-title").disabled = true;
    $("ed-save").disabled = true;
    $("ed-meta-toggle").disabled = true;
    if (message) $("ed-start-title").textContent = message;

    const ul = $("ed-post-list");
    const renderEmpty = (text) => {
      while (ul.firstChild) ul.removeChild(ul.firstChild);
      const li = document.createElement("li");
      const div = document.createElement("div");
      div.className = "ed-post-empty";
      div.textContent = text;
      li.appendChild(div);
      ul.appendChild(li);
    };
    try {
      const posts = await api("GET", "/api/posts");
      while (ul.firstChild) ul.removeChild(ul.firstChild);
      if (!posts || !posts.length) {
        renderEmpty("还没有文章，先在上方输入标题新建一篇。");
      } else {
        for (const p of posts) {
          const li = document.createElement("li");
          const a = document.createElement("a");
          a.href = "/editor?path=" + encodeURIComponent(p.path);
          const title = document.createElement("span");
          title.className = "ed-post-title";
          title.textContent = p.title || p.path;
          const date = document.createElement("span");
          date.className = "ed-post-date";
          date.textContent = (p.draft ? "草稿 · " : "") + (String(p.date || "").slice(0, 10) || "无日期");
          a.appendChild(title);
          a.appendChild(date);
          li.appendChild(a);
          ul.appendChild(li);
        }
      }
    } catch (err) {
      renderEmpty("读取文章列表失败：" + err.message);
    }
  }

  async function createNewFromStart() {
    const input = $("ed-new-title");
    const title = input.value.trim();
    if (!title) {
      toast("标题不能为空", true);
      input.focus();
      return;
    }
    const btn = $("ed-new-create");
    btn.disabled = true;
    try {
      const created = await api("POST", "/api/post/new", {
        title,
        tags: [],
        categories: [],
        description: "",
        draft: false,
        filename: "",
      });
      location.href = "/editor?path=" + encodeURIComponent(created.path);
    } catch (err) {
      btn.disabled = false;
      toast("创建失败：" + err.message, true);
    }
  }

  /* ---------- 删除 ---------- */
  async function deletePost() {
    if (!current) return;
    if (!confirm(`确定删除 ${path} 吗？\n文件会移入回收站，不会永久删除。`)) return;
    try {
      const out = await api("POST", "/api/file/delete", { path });
      toast("已移入回收站：" + ((out && out.trashed) || path));
      setTimeout(() => { location.href = "/#/posts"; }, 600);
    } catch (err) {
      toast("删除失败：" + err.message, true);
    }
  }

  /* ---------- 事件绑定 ---------- */
  function bindEvents() {
    $("ed-title").addEventListener("input", onChanged);
    for (const id of ["em-date", "em-weight", "em-author", "em-tags", "em-categories", "em-description"]) {
      $(id).addEventListener("input", onChanged);
    }
    $("em-draft").addEventListener("change", onChanged);

    $("ed-save").addEventListener("click", () => { saveNow(true); });
    $("ed-meta-toggle").addEventListener("click", () => {
      if ($("ed-meta").hidden) openMeta();
      else closeMeta();
    });
    $("ed-meta-close").addEventListener("click", closeMeta);
    $("ed-backdrop").addEventListener("click", closeMeta);
    $("ed-conflict-reload").addEventListener("click", () => reloadFromDisk(false));
    $("ed-conflict-overwrite").addEventListener("click", overwriteDisk);
    $("ed-delete").addEventListener("click", deletePost);

    $("ed-new-create").addEventListener("click", createNewFromStart);
    $("ed-new-title").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        createNewFromStart();
      }
    });

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        saveNow(true);
        return;
      }
      if (e.key === "Escape" && !$("ed-meta").hidden) {
        e.preventDefault();
        closeMeta();
      }
    }, true);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        if (ready && isDirty() && !conflict && !saving) {
          clearTimeout(saveTimer);
          saveTimer = null;
          saveNow(false);
        }
      } else {
        checkExternal();
      }
    });
    window.addEventListener("focus", checkExternal);

    window.addEventListener("beforeunload", (e) => {
      if (ready && isDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
    window.addEventListener("pagehide", () => {
      if (!ready || !current || conflict || saving || !isDirty()) return;
      try {
        fetch("/api/post", {
          method: "PUT",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path,
            meta: collectMeta(),
            body: vditor.getValue(),
            etag: current.etag,
          }),
        });
      } catch (err) {}
    });
  }

  async function init() {
    bindEvents();
    loadMetaLists();
    if (!path) {
      await showStart();
      return;
    }
    try {
      await loadPostData();
    } catch (err) {
      const msg = err instanceof ApiError && err.status === 404 ? "文章不存在或已被删除" : "载入失败：" + err.message;
      await showStart(msg);
    }
  }

  init();
})();
