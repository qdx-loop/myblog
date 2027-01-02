/* ============================================================
   myblog-console 前端逻辑（原生 ES2020+，无外部依赖）
   分区：工具 / API / Toast / 对话框 / 路由 / 状态条 /
         仪表盘 / 文章 / 设置 / 文件 / 预览 / 发布 / Git
   ============================================================ */
"use strict";

/* ------------------------------------------------------------
   1. 通用工具
   ------------------------------------------------------------ */
const $ = (id) => document.getElementById(id);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 只允许安全协议的 URL（预览面板与 Markdown 渲染共用） */
function safeUrl(url) {
  const u = String(url || "").trim();
  if (/^(https?:|mailto:|\/|#|\.\/|\.\.\/)/i.test(u)) return u;
  if (/^data:image\//i.test(u)) return u;
  return "#";
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(2) + " MB";
}

function formatTime(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const d = new Date(n * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 后端时间串（ISO / "YYYY-MM-DD HH:MM:SS +0800"）→ datetime-local 输入值 */
function toLocalInput(value) {
  if (!value) return "";
  const s = String(value)
    .trim()
    .replace(" ", "T")
    .replace(/ ([+-]\d{2}):?(\d{2})$/, "$1:$2")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** datetime-local 输入值 → 带本地时区偏移的 ISO 串（后端保持字符串原样写入） */
function fromLocalInput(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (x) => String(Math.abs(x)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${sign}${p(Math.floor(off / 60))}:${p(off % 60)}`
  );
}

/** "AI, 笔记" / "AI，笔记" → ["AI","笔记"] */
function splitList(value) {
  return String(value || "")
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** 在编辑器光标处插入文本，并保持焦点与光标位置 */
function insertAtCursor(ta, text) {
  const cm = editorOf(ta);
  if (cm) {
    cm.replaceSelection(text);
    cm.focus();
    return;
  }
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  const pos = start + text.length;
  ta.setSelectionRange(pos, pos);
  ta.focus();
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}

function selectLine(ta, lineNo) {
  const cm = editorOf(ta);
  if (cm) {
    const line = Math.max(0, Math.min(Number(lineNo) - 1 || 0, cm.lineCount() - 1));
    cm.focus();
    cm.setSelection({ line, ch: 0 }, { line, ch: cm.getLine(line).length });
    cm.scrollIntoView({ line, ch: 0 }, 80);
    cm.addLineClass(line, "background", "cm-hit-line");
    setTimeout(() => cm.removeLineClass(line, "background", "cm-hit-line"), 1600);
    return;
  }
  const lines = ta.value.split("\n");
  let pos = 0;
  for (let i = 0; i < lineNo - 1 && i < lines.length; i++) pos += lines[i].length + 1;
  const len = (lines[lineNo - 1] || "").length;
  ta.focus();
  ta.setSelectionRange(pos, pos + len);
  const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
  ta.scrollTop = Math.max(0, (lineNo - 4) * lh);
}

/* ------------------------------------------------------------
   3b. 编辑器（CodeMirror 5，本地 vendor，无 CDN）
   ------------------------------------------------------------ */
const CM_OK = typeof window.CodeMirror === "function";
const CM_EDITORS = { post: null, file: null };

/** 按扩展名选高亮模式 */
function modeForPath(path) {
  const name = String(path || "").split("/").pop().toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() : name;
  const map = {
    md: "gfm",
    markdown: "gfm",
    mdx: "gfm",
    toml: "toml",
    yaml: "yaml",
    yml: "yaml",
    json: { name: "javascript", json: true },
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    css: "css",
    html: "htmlmixed",
    htm: "htmlmixed",
    xml: "xml",
    svg: "xml",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    py: null,
    txt: null,
  };
  return map[ext] ?? null;
}

function cmCommonOptions(mode, kind) {
  return {
    mode,
    lineNumbers: true,
    lineWrapping: true,
    indentUnit: 2,
    tabSize: 2,
    indentWithTabs: false,
    styleActiveLine: true,
    matchBrackets: true,
    autoCloseBrackets: true,
    continueComments: "Enter",
    extraKeys: {
      // 查找/替换（search + dialog 插件）
      "Ctrl-F": "find",
      "Cmd-F": "find",
      "Shift-Ctrl-F": "replace",
      "Shift-Cmd-F": "replace",
      "Ctrl-/": "toggleComment",
      "Cmd-/": "toggleComment",
      Tab: (cm) => {
        if (cm.somethingSelected()) cm.indentSelection("add");
        else cm.replaceSelection("  ", "end");
      },
      "Shift-Tab": (cm) => cm.indentSelection("subtract"),
      ...(kind === "post"
        ? {
            "Ctrl-B": (cm) => mdAction("bold", cm),
            "Cmd-B": (cm) => mdAction("bold", cm),
            "Ctrl-I": (cm) => mdAction("italic", cm),
            "Cmd-I": (cm) => mdAction("italic", cm),
          }
        : {}),
    },
  };
}

/** 延迟到编辑器可见后再测量尺寸，避免隐藏容器里高度为 0 */
function cmRefresh(kind) {
  const cm = CM_EDITORS[kind];
  if (cm) requestAnimationFrame(() => cm.refresh());
}

let suppressPostEvents = false;

function ensurePostEditor() {
  if (!CM_OK) return null;
  if (CM_EDITORS.post) return CM_EDITORS.post;
  const ta = $("post-body");
  if (!ta) return null;
  let cm;
  try {
    cm = CodeMirror.fromTextArea(ta, cmCommonOptions("gfm", "post"));
  } catch (err) {
    console.error("CodeMirror 初始化失败，回退纯文本输入框", err);
    return null;
  }
  cm.getWrapperElement().classList.add("cm-host", "cm-post");
  // 程序化载入（打开文章/同步外部修改）时不要触发自动保存与草稿写入
  cm.on("change", () => {
    if (!suppressPostEvents) onPostBodyEdited();
  });
  bindPostDropTarget(cm.getWrapperElement());
  CM_EDITORS.post = cm;
  updateMdStatus();
  return cm;
}

function ensureFileEditor() {
  if (!CM_OK) return null;
  if (CM_EDITORS.file) return CM_EDITORS.file;
  const ta = $("file-content");
  if (!ta) return null;
  ta.hidden = false;
  let cm;
  try {
    cm = CodeMirror.fromTextArea(ta, cmCommonOptions(null, "file"));
  } catch (err) {
    console.error("CodeMirror 初始化失败，回退纯文本输入框", err);
    return null;
  }
  cm.getWrapperElement().classList.add("cm-host", "cm-file");
  cm.on("change", () => updateFileDirty());
  CM_EDITORS.file = cm;
  return cm;
}

function showFileEditor(visible) {
  const cm = CM_EDITORS.file;
  if (cm) cm.getWrapperElement().hidden = !visible;
  const ta = $("file-content");
  if (ta) ta.hidden = !visible || !!cm;
}

function editorOf(el) {
  if (!el) return null;
  if (el.id === "post-body") return CM_EDITORS.post;
  if (el.id === "file-content") return CM_EDITORS.file;
  return null;
}

/** 读取编辑器文本（CM 优先，回退 textarea） */
function editorText(el) {
  const cm = editorOf(el);
  if (cm) return cm.getValue();
  return el ? el.value : "";
}

/** 写入编辑器文本，保留光标尽量靠后 */
function editorSetText(el, text) {
  const value = text == null ? "" : String(text);
  const cm = editorOf(el);
  if (cm) {
    if (cm.getValue() !== value) cm.setValue(value);
    cm.clearHistory();
    return;
  }
  if (el) el.value = value;
}

function editorFocus(el) {
  const cm = editorOf(el);
  if (cm) cm.focus();
  else if (el) el.focus();
}

/** 正文或元信息变化：防丢草稿 + 自动保存 + 字数/预览 */
function onPostMetaEdited() {
  if (STATE.postConflict) {
    // 冲突未解决：保持冲突状态（别让自动保存继续撞 409），只更新本机草稿
    updatePostDirty();
    scheduleDraft();
    return;
  }
  STATE.postSaveError = "";
  updatePostDirty();
  scheduleDraft();
  scheduleAutosave();
}

function onPostBodyEdited() {
  updateMdStatus();
  clearTimeout(STATE.mdPreviewTimer);
  STATE.mdPreviewTimer = setTimeout(renderPostPreview, 200);
  onPostMetaEdited();
}

function updateMdStatus() {
  const box = $("md-status");
  if (!box) return;
  const text = editorText($("post-body"));
  const lines = text ? text.split("\n").length : 0;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (text.match(/[A-Za-z0-9]+/g) || []).length;
  box.textContent = `${cjk + latin} 字 · ${lines} 行`;
}

/** 给选中行加/去前缀 */
function prefixSelectedLines(cm, prefix) {
  const sel = cm.listSelections();
  if (!sel.length) return;
  const ranges = sel.map((r) => {
    const from = Math.min(r.anchor.line, r.head.line);
    const to = Math.max(r.anchor.line, r.head.line);
    return { from, to };
  });
  // 从后往前改，避免行号漂移
  ranges.sort((a, b) => b.from - a.from);
  for (const { from, to } of ranges) {
    const lines = [];
    for (let i = from; i <= to; i++) lines.push(cm.getLine(i));
    const allPrefixed = lines.every((l) => l.startsWith(prefix) || l.trim() === "");
    const next = lines.map((l) => {
      if (allPrefixed) return l.startsWith(prefix) ? l.slice(prefix.length) : l;
      return l.trim() === "" ? l : prefix + l;
    });
    cm.replaceRange(
      next.join("\n"),
      { line: from, ch: 0 },
      { line: to, ch: cm.getLine(to).length }
    );
  }
}

function mdAction(kind, cm) {
  if (!cm) return;
  const sel = cm.getSelection();
  switch (kind) {
    case "bold":
      cm.replaceSelection(`**${sel || "粗体"}**`, "around");
      break;
    case "italic":
      cm.replaceSelection(`*${sel || "斜体"}*`, "around");
      break;
    case "code":
      cm.replaceSelection("`" + (sel || "代码") + "`", "around");
      break;
    case "codeblock": {
      const body = sel || "代码";
      cm.replaceSelection("```\n" + body + "\n```\n");
      break;
    }
    case "link":
      cm.replaceSelection(`[${sel || "链接文字"}](https://)`);
      break;
    case "image":
      cm.replaceSelection(`![${sel || "图片说明"}](/images/)`);
      break;
    case "ul":
      prefixSelectedLines(cm, "- ");
      break;
    case "ol":
      prefixSelectedLines(cm, "1. ");
      break;
    case "quote":
      prefixSelectedLines(cm, "> ");
      break;
    case "h2":
      prefixSelectedLines(cm, "## ");
      break;
    case "hr":
      cm.replaceSelection("\n---\n");
      break;
    default:
      return;
  }
  cm.focus();
}

/** 图片拖放到编辑器（CM 包装元素） */
function bindPostDropTarget(el) {
  if (!el) return;
  el.addEventListener("dragover", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
      e.preventDefault();
      el.classList.add("is-drop");
    }
  });
  el.addEventListener("dragleave", () => el.classList.remove("is-drop"));
  el.addEventListener("drop", (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      el.classList.remove("is-drop");
      guard(() => uploadFiles(e.dataTransfer.files, $("post-body")));
    }
  });
}



async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = make("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/* ------------------------------------------------------------
   2. API 封装：任何非 2xx 都抛出带后端 error 文本的异常
   ------------------------------------------------------------ */
class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = "ApiError";
    this.status = status || 0;
    this.data = data || {};
  }
  get isConflict() {
    return this.status === 409;
  }
}

async function api(method, url, body) {
  const init = { method, headers: {} };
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
    throw new ApiError(`无法连接控制台后端：${err.message}`, 0);
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text.slice(0, 400) };
    }
  }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `请求失败（HTTP ${res.status}）`;
    throw new ApiError(msg, res.status, data || {});
  }
  return data;
}

/** 统一执行 + 错误提示：出错时 toast 后端 error 文本并返回 null */
async function guard(fn, busyEl) {
  if (busyEl) busyEl.disabled = true;
  try {
    return await fn();
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `操作失败：${err.message}`);
    return null;
  } finally {
    if (busyEl) busyEl.disabled = false;
  }
}

/* ------------------------------------------------------------
   3. Toast（右下角堆栈）
   ------------------------------------------------------------ */
const toastBox = () => $("toasts");

function toast(kind, message, ms) {
  const box = toastBox();
  if (!box) return;
  const el = make("div", `toast toast-${kind}`);
  el.appendChild(make("span", "dot"));
  el.appendChild(make("span", "msg", String(message ?? "")));
  const close = make("button", "close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "关闭提示");
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add("is-out");
    setTimeout(() => el.remove(), 180);
  };
  close.addEventListener("click", remove);
  el.appendChild(close);
  box.appendChild(el);
  const life = ms ?? (kind === "error" ? 9000 : 4000);
  if (life > 0) setTimeout(remove, life);
  return el;
}

const toastOk = (msg) => toast("ok", msg);
const toastError = (msg) => toast("error", msg);
const toastInfo = (msg) => toast("info", msg);

/* ------------------------------------------------------------
   4. 对话框（基于 <dialog>，返回 Promise）
   ------------------------------------------------------------ */
const dlgEl = () => $("dlg");

/**
 * @param {{title?:string,text?:string,mono?:boolean,okText?:string,cancelText?:string,
 *          danger?:boolean,input?:{label?:string,value?:string,placeholder?:string,multiline?:boolean}}} opts
 * @returns {Promise<{ok:boolean,value:string}>}
 */
function askDialog(opts = {}) {
  return new Promise((resolve) => {
    const dlg = dlgEl();
    if (!dlg) {
      resolve({ ok: !!window.confirm(opts.text || opts.title || ""), value: "" });
      return;
    }
    clearNode(dlg);
    const body = make("div", "dlg-body");
    if (opts.title) body.appendChild(make("div", "dlg-title", opts.title));
    if (opts.text) body.appendChild(make("div", opts.mono ? "dlg-text mono" : "dlg-text", opts.text));

    let input = null;
    if (opts.input) {
      const field = make("div", "dlg-field");
      if (opts.input.label) field.appendChild(make("span", "field-label", opts.input.label));
      input = opts.input.multiline ? make("textarea", "textarea mono") : make("input", "input");
      if (!opts.input.multiline) input.type = "text";
      else input.rows = 6;
      input.value = opts.input.value || "";
      if (opts.input.placeholder) input.placeholder = opts.input.placeholder;
      field.appendChild(input);
      body.appendChild(field);
    }
    dlg.appendChild(body);

    const actions = make("div", "dlg-actions");
    const btnCancel = make("button", "btn btn-ghost", opts.cancelText || "取消");
    const btnOk = make("button", `btn ${opts.danger ? "btn-primary-danger" : "btn-primary"}`, opts.okText || "确定");
    btnCancel.type = "button";
    btnOk.type = "button";
    actions.append(btnCancel, btnOk);
    dlg.appendChild(actions);

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      dlg.removeEventListener("close", onClose);
      if (dlg.open) dlg.close();
      resolve({ ok, value: input ? input.value : "" });
    };
    const onClose = () => finish(false);
    dlg.addEventListener("close", onClose);
    btnCancel.addEventListener("click", () => finish(false));
    btnOk.addEventListener("click", () => finish(true));
    if (input) {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !opts.input.multiline) {
          e.preventDefault();
          finish(true);
        }
      });
    }
    if (!dlg.open) dlg.showModal();
    if (input) {
      input.focus();
      input.select();
    } else {
      btnOk.focus();
    }
  });
}

const confirmDialog = (title, text, opts = {}) =>
  askDialog({ title, text, okText: opts.okText || "确定", cancelText: opts.cancelText || "取消", danger: opts.danger });

/** 多选项对话框：buttons=[{id,label,kind?: "primary"|"danger"|"ghost"}]，返回所选 id；关闭返回 "cancel" */
function chooseDialog(opts = {}) {
  return new Promise((resolve) => {
    const dlg = dlgEl();
    const buttons = opts.buttons || [];
    if (!dlg) {
      const fallback = buttons.find((b) => b.kind === "primary" || b.kind === "danger");
      const ok = window.confirm(`${opts.title || ""}\n${opts.text || ""}\n[确定 = ${fallback ? fallback.label : "取消"}]`);
      resolve(ok && fallback ? fallback.id : "cancel");
      return;
    }
    clearNode(dlg);
    dlg.classList.toggle("dlg-wide", !!opts.wide);
    const body = make("div", "dlg-body");
    if (opts.title) body.appendChild(make("div", "dlg-title", opts.title));
    if (opts.text) body.appendChild(make("div", "dlg-text", opts.text));
    if (opts.node) body.appendChild(opts.node);
    dlg.appendChild(body);
    const actions = make("div", "dlg-actions");
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      dlg.removeEventListener("close", onClose);
      if (dlg.open) dlg.close();
      resolve(choice);
    };
    const onClose = () => finish("cancel");
    dlg.addEventListener("close", onClose);
    for (const b of buttons) {
      const cls =
        b.kind === "danger" ? "btn btn-primary-danger" : b.kind === "primary" ? "btn btn-primary" : "btn btn-ghost";
      const btn = make("button", cls, b.label);
      btn.type = "button";
      btn.dataset.choice = b.id;
      btn.addEventListener("click", () => finish(b.id));
      actions.appendChild(btn);
    }
    dlg.appendChild(actions);
    if (!dlg.open) dlg.showModal();
    // 默认焦点落在安全选项（主按钮 > 取消/幽灵按钮），避免回车直接触发「覆盖磁盘」
    const def =
      actions.querySelector(".btn-primary") ||
      actions.querySelector(".btn-ghost") ||
      actions.lastElementChild;
    if (def) def.focus();
  });
}

/** 逐行 diff（旧=磁盘，新=本地）：返回 {t:"="|"+"|"-", s} 序列 */
function diffLines(oldText, newText) {
  const a = String(oldText ?? "").replace(/\r\n/g, "\n").split("\n");
  const b = String(newText ?? "").replace(/\r\n/g, "\n").split("\n");
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ t: "=", s: a[i] });
  if (am.length * bm.length <= 400000) {
    const n = am.length, m = bm.length;
    const w = m + 1;
    const dp = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = am[i] === bm[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) { ops.push({ t: "=", s: am[i] }); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { ops.push({ t: "-", s: am[i] }); i++; }
      else { ops.push({ t: "+", s: bm[j] }); j++; }
    }
    while (i < n) ops.push({ t: "-", s: am[i++] });
    while (j < m) ops.push({ t: "+", s: bm[j++] });
  } else {
    for (const s of am) ops.push({ t: "-", s });
    for (const s of bm) ops.push({ t: "+", s });
  }
  for (let i = a.length - suf; i < a.length; i++) ops.push({ t: "=", s: a[i] });
  return ops;
}

/** 生成带上下文的 diff 预览节点 + 增删行数 */
function diffPreview(oldText, newText) {
  const ops = diffLines(oldText, newText);
  let added = 0, removed = 0;
  for (const o of ops) {
    if (o.t === "+") added++;
    else if (o.t === "-") removed++;
  }
  const keep = new Uint8Array(ops.length);
  ops.forEach((o, i) => {
    if (o.t !== "=") {
      const lo = Math.max(0, i - 2), hi = Math.min(ops.length - 1, i + 2);
      for (let k = lo; k <= hi; k++) keep[k] = 1;
    }
  });
  const box = make("div", "diff-box");
  let shown = 0, skipped = 0, truncated = false;
  const flushSkip = () => {
    if (!skipped) return;
    box.appendChild(make("div", "diff-skip", `… 跳过 ${skipped} 行相同内容`));
    skipped = 0;
  };
  for (let i = 0; i < ops.length; i++) {
    if (!keep[i]) { skipped++; continue; }
    flushSkip();
    if (shown >= 300) { truncated = true; break; }
    const o = ops[i];
    const cls = o.t === "+" ? "diff-add" : o.t === "-" ? "diff-del" : "diff-ctx";
    box.appendChild(make("div", `diff-line ${cls}`, `${o.t === "=" ? "  " : o.t + " "}${o.s}`));
    shown++;
  }
  flushSkip();
  if (truncated) box.appendChild(make("div", "diff-skip", "…（差异过长，仅显示前 300 行）"));
  return { node: box, added, removed, same: added === 0 && removed === 0 };
}

/**
 * 409 冲突的统一解决对话框。返回 "overwrite" | "reload" | "copy" | "cancel"。
 * localText 传 null 表示没有可对比的本地文本（如表单模式的设置页）。
 */
async function conflictChoice({
  path,
  localText = null,
  remoteText = "",
  metaNote = "",
  allowCopy = false,
  when = 0,
} = {}) {
  let node = null;
  let added = 0, removed = 0;
  if (localText !== null) {
    const diff = diffPreview(remoteText, localText);
    node = diff.node;
    added = diff.added;
    removed = diff.removed;
  }
  const lines = [];
  lines.push("文件已被外部修改（可能在 Obsidian、脚本或另一个标签页里改过）。");
  if (when) lines.push(`磁盘版本修改于：${formatTime(when)}`);
  if (localText !== null) {
    if (added || removed) {
      lines.push(`相对磁盘版本，本地改动：+${added} 行 / -${removed} 行（红色 = 磁盘有而本地没有，绿色 = 本地新增）。`);
    } else {
      lines.push("正文与磁盘版本相同（差异可能在文首信息或格式）。");
    }
  } else {
    lines.push("当前表单里的未保存改动还在页面上。");
  }
  if (metaNote) lines.push(metaNote);
  lines.push(`路径：${path}`);
  const buttons = [
    { id: "cancel", label: "取消" },
    { id: "reload", label: "载入磁盘版本" },
  ];
  if (allowCopy) buttons.push({ id: "copy", label: "另存为副本" });
  buttons.push({ id: "overwrite", label: "覆盖磁盘", kind: "danger" });
  return chooseDialog({ title: "保存冲突", text: lines.join("\n"), node, buttons, wide: true });
}

/* ------------------------------------------------------------
   5. 迷你 Markdown 渲染（先 escapeHtml 整体，再逐行变换）
   ------------------------------------------------------------ */
function renderMarkdown(src) {
  const codes = [];
  const inline = (text) => {
    let t = text.replace(/`([^`]+)`/g, (_m, c) => {
      codes.push(c);
      return `\u0000${codes.length - 1}\u0000`;
    });
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_m, alt, url) => {
      return `<img src="${safeUrl(url.replace(/&amp;/g, "&"))}" alt="${alt}">`;
    });
    t = t.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_m, label, url) => {
      return `<a href="${safeUrl(url.replace(/&amp;/g, "&"))}" target="_blank" rel="noopener">${label}</a>`;
    });
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    t = t.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    return t.replace(/\u0000(\d+)\u0000/g, (_m, n) => `<code>${codes[Number(n)]}</code>`);
  };

  const out = [];
  let listType = null;
  let quoteOpen = false;
  let para = [];
  let inCode = false;
  let codeBuf = [];

  const splitTableRow = (line) => {
    let s = String(line || "").trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
  };
  const isTableSep = (line) => {
    if (!String(line || "").includes("|")) return false;
    const cells = splitTableRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  };

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };
  const openList = (type) => {
    if (listType !== type) {
      closeList();
      out.push(`<${type}>`);
      listType = type;
    }
  };
  const closeQuote = () => {
    if (quoteOpen) {
      out.push("</blockquote>");
      quoteOpen = false;
    }
  };
  const flushPara = () => {
    if (para.length) {
      // 单换行即换行：与 hugo.toml 的 markup.goldmark.renderer.hardWraps = true 保持一致
      out.push(`<p>${para.map((l) => inline(l)).join("<br>")}</p>`);
      para = [];
    }
  };
  const flushAll = () => {
    flushPara();
    closeList();
    closeQuote();
  };

  const lines = escapeHtml(src || "").split("\n");
  for (let li = 0; li < lines.length; li++) {
    const rawLine = lines[li];
    const line = rawLine.replace(/\s+$/, "");

    if (inCode) {
      if (/^```/.test(line.trim())) {
        out.push(`<pre><code>${codeBuf.join("\n")}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        codeBuf.push(rawLine);
      }
      continue;
    }
    if (/^```/.test(line.trim())) {
      flushAll();
      inCode = true;
      continue;
    }

    if (line.includes("|") && li + 1 < lines.length && isTableSep(lines[li + 1])) {
      flushAll();
      const header = splitTableRow(line);
      const aligns = splitTableRow(lines[li + 1]).map((c) => {
        const left = c.startsWith(":");
        const right = c.endsWith(":");
        return left && right ? "center" : right ? "right" : left ? "left" : "";
      });
      const alignAttr = (i) => (aligns[i] ? ` style="text-align:${aligns[i]}"` : "");
      let table = "<table><thead><tr>" + header.map((c, i) => `<th${alignAttr(i)}>${inline(c)}</th>`).join("") + "</tr></thead><tbody>";
      li += 2;
      while (li < lines.length) {
        const rowLine = lines[li].replace(/\s+$/, "");
        if (!rowLine.trim() || !rowLine.includes("|")) { li--; break; }
        if (isTableSep(rowLine)) { li++; continue; }
        const cells = splitTableRow(rowLine);
        table += "<tr>" + header.map((_h, i) => `<td${alignAttr(i)}>${inline(cells[i] || "")}</td>`).join("") + "</tr>";
        li++;
      }
      table += "</tbody></table>";
      out.push(table);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      flushAll();
      out.push("<hr>");
      continue;
    }
    const quote = /^&gt;\s?(.*)$/.exec(line);
    if (quote) {
      flushPara();
      closeList();
      if (!quoteOpen) {
        out.push("<blockquote>");
        quoteOpen = true;
      }
      out.push(quote[1] ? `<p>${inline(quote[1])}</p>` : "<p></p>");
      continue;
    }
    closeQuote();

    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      openList(ul ? "ul" : "ol");
      out.push(`<li>${inline((ul || ol)[1])}</li>`);
      continue;
    }
    closeList();

    if (!line.trim()) {
      flushPara();
      continue;
    }
    para.push(line.trim());
  }
  if (inCode && codeBuf.length) out.push(`<pre><code>${codeBuf.join("\n")}</code></pre>`);
  flushAll();
  return out.join("\n");
}

/* ------------------------------------------------------------
   6. 路由
   ------------------------------------------------------------ */
const ROUTES = ["dashboard", "posts", "fragments", "settings", "files", "preview", "publish", "git"];
const STATE = {
  route: "dashboard",
  status: null,
  siteUrl: "",
  preview: { running: false, url: "" },
  notice: null,
  meta: { tags: [], categories: [], weights: [] },
  posts: [],
  postsLoaded: false,
  currentPost: null,
  postSnapshot: "",
  postConflict: null,
  fragments: [],
  fragmentsLoaded: false,
  fragEditing: null,
  fragEditor: null,
  fragEditorPromise: null,
  fragSnapshot: "",
  currentFile: null,
  fileSnapshot: "",
  job: null,
  previewTimer: null,
  mdPreviewTimer: null,
};

let pendingAction = null;

/** 切到某个路由，切换完成后执行 action（用于仪表盘的快捷按钮） */
async function go(route, action) {
  // 切换路由前先把正在编辑的内容存盘，避免「写了一半就点了别的页面」丢掉正文
  if (!(await flushPendingEdits())) return;
  pendingAction = action || null;
  const hash = `#/${route}`;
  if (location.hash === hash) applyRoute();
  else location.hash = hash;
}

/** 保存当前未落盘的编辑；返回 false 表示没保存成功（冲突/出错），调用方应留在原页 */
async function flushPendingEdits() {
  try {
    if (STATE.route === "posts" && STATE.currentPost && updatePostDirty()) {
      if (STATE.postConflict) {
        // 冲突未解决时不强塞覆盖，保留成本机草稿再放行（回来还能恢复）
        saveDraftNow();
        toastInfo("保存冲突未解决：本次修改已保留为本地草稿");
        return true;
      }
      await savePost(undefined, { silent: true });
      if (updatePostDirty()) return false;
    }
    if (STATE.route === "files" && STATE.currentFile && !STATE.currentFile.binary && updateFileDirty()) {
      await saveFile(undefined, { silent: true });
      if (updateFileDirty()) return false;
    }
    if (STATE.route === "fragments" && fragComposerDirty()) {
      const res = await confirmDialog(
        "片语还没发布",
        "编辑框里的片语还没发布，离开后内容会丢失。",
        { okText: "放弃并离开", cancelText: "继续编辑", danger: true }
      );
      if (!res.ok) return false;
      closeFragmentComposer();
    }
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `保存失败：${err.message}`);
    return false;
  }
  return true;
}

function currentRoute() {
  const m = /^#\/([a-z]+)/.exec(location.hash || "");
  const name = m ? m[1] : "";
  return ROUTES.includes(name) ? name : "dashboard";
}

let lastRoute = null;

async function applyRoute() {
  const route = currentRoute();
  // 侧边栏是 <a href="#/...">，跳到别的页面前先把编辑中的内容落盘
  if (lastRoute && lastRoute !== route && !(await flushPendingEdits())) {
    location.hash = `#/${lastRoute}`;   // 没保存成功：退回原页面
    return;
  }
  lastRoute = route;
  STATE.route = route;
  for (const name of ROUTES) {
    const view = $(`view-${name}`);
    if (view) view.classList.toggle("is-active", name === route);
  }
  for (const item of document.querySelectorAll(".nav-item")) {
    if (item.dataset.route === route) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  const action = pendingAction;
  pendingAction = null;
  await guard(refreshStatus);
  await guard(() => loadRoute(route));
  cmRefresh("post");
  cmRefresh("file");
  if (action) await guard(action);
}

/** 返回 Promise，调用方负责 await/catch，避免未处理的 rejection */
function loadRoute(route) {
  if (route === "dashboard") return loadDashboard();
  if (route === "posts") return loadPosts();
  if (route === "fragments") return loadFragments();
  if (route === "settings") return loadSettings();
  if (route === "files") return loadFiles();
  if (route === "preview") return loadPreview();
  if (route === "publish") return loadPublish();
  if (route === "git") return loadGit();
  return Promise.resolve();
}

/* ------------------------------------------------------------
   7. 顶部状态条
   ------------------------------------------------------------ */
let statusInFlight = null;

/** 读取仓库状态；并发调用合并为一次请求（各页共享同一份数据） */
function refreshStatus() {
  if (statusInFlight) return statusInFlight;
  statusInFlight = api("GET", "/api/status")
    .then(applyStatus)
    .finally(() => {
      statusInFlight = null;
    });
  return statusInFlight;
}

function applyStatus(st) {
  STATE.status = st;
  STATE.siteUrl = st.site_url || "";
  STATE.preview = st.preview || { running: false, url: "" };

  $("st-branch").textContent = st.branch || "—";
  const dirtyCount = Array.isArray(st.dirty) ? st.dirty.length : 0;
  $("st-dirty").textContent = String(dirtyCount);
  $("st-dirty-chip").classList.toggle("is-warn", dirtyCount > 0);
  $("st-ahead").textContent = st.ahead == null ? "未知" : String(st.ahead);
  $("st-behind").textContent = st.behind == null ? "未知" : String(st.behind);
  $("nav-root").textContent = st.root || "";

  const pv = $("st-preview");
  pv.textContent = STATE.preview.running ? "预览：运行中" : "预览：已停止";
  pv.classList.toggle("btn-primary", !STATE.preview.running);
  pv.title = STATE.preview.running ? "停止 Hugo 预览服务" : "启动 Hugo 预览服务";

  const site = $("st-site");
  if (STATE.siteUrl) {
    site.href = STATE.siteUrl;
    site.hidden = false;
    site.textContent = "打开站点";
  } else {
    site.hidden = true;
  }
  if (STATE.route === "preview") syncPreviewPane();
  return st;
}

async function togglePreviewFromBar() {
  const btn = $("st-preview");
  btn.disabled = true;
  try {
    if (STATE.preview.running) {
      const res = await api("POST", "/api/preview/stop");
      toastOk(`预览已停止${res && res.url ? `：${res.url}` : ""}`);
    } else {
      const res = await api("POST", "/api/preview/start");
      if (!res || !res.running) {
        toastError((res && res.error) || "预览启动失败");
        await refreshStatus();
        return;
      }
      toastOk(`预览已启动：${res.url || "http://127.0.0.1:1313/"}`);
    }
    await refreshStatus();
    if (STATE.route === "preview") loadPreview();
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `预览操作失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------
   8. 仪表盘
   ------------------------------------------------------------ */
function statCard(label, value, opts = {}) {
  const box = make("div", "stat");
  box.appendChild(make("span", "stat-label", label));
  const v = make("span", `stat-value ${opts.mono ? "mono" : ""} ${opts.muted ? "is-muted" : ""}`.trim());
  v.textContent = value == null || value === "" ? "—" : String(value);
  if (opts.title) v.title = opts.title;
  box.appendChild(v);
  return box;
}

async function loadDashboard() {
  const grid = $("dash-stats");
  clearNode(grid);
  grid.appendChild(statCard("加载中", "…", { muted: true }));

  const st = STATE.status || (await refreshStatus());
  const baseUrl = st.site_url || "";

  clearNode(grid);
  grid.append(
    statCard("站点标题", st.site_title || "—", { title: baseUrl }),
    statCard("站点地址", baseUrl || "—", { mono: true }),
    statCard("文章 / 草稿", `${st.posts ?? 0} / ${st.drafts ?? 0}`),
    statCard("Hugo 版本", st.hugo || "—", { mono: true }),
    statCard("分支", st.branch || "—", { mono: true }),
    statCard("未提交变更", `${Array.isArray(st.dirty) ? st.dirty.length : 0} 个文件`, {
      muted: !(st.dirty && st.dirty.length),
    }),
    statCard("预览服务", st.preview && st.preview.running ? `运行中 ${st.preview.url}` : "已停止", {
      muted: !(st.preview && st.preview.running),
    }),
    statCard("仓库路径", st.root || "—", { mono: true, muted: true })
  );

  const line = $("dash-commit");
  clearNode(line);
  const lc = st.last_commit;
  if (lc && lc.hash) {
    line.classList.remove("muted");
    line.append(
      make("span", "hash", lc.hash + " "),
      make("span", "", lc.subject || "(无提交信息)"),
      make("span", "date", " · " + (lc.date || ""))
    );
  } else {
    line.classList.add("muted");
    line.textContent = "暂无提交记录";
  }

  $("dash-sub").textContent = `仓库 ${st.root || ""} · 分支 ${st.branch || "—"} · ${st.hugo || ""}`;
}

/* ------------------------------------------------------------
   9. 文章
   ------------------------------------------------------------ */
const POST_KEY_ORDER = ["title", "date", "draft", "weight", "author", "tags", "categories", "description"];

async function loadPosts() {
  if (!STATE.postsLoaded) {
    const [posts, meta] = await Promise.all([
      api("GET", "/api/posts"),
      api("GET", "/api/meta").catch(() => ({ tags: [], categories: [], weights: [] })),
    ]);
    STATE.posts = Array.isArray(posts) ? posts : [];
    STATE.meta = meta || { tags: [], categories: [], weights: [] };
    STATE.postsLoaded = true;
    fillDataList("dl-tags", STATE.meta.tags);
    fillDataList("dl-categories", STATE.meta.categories);
    // 只保留仍存在文章的本机草稿，删掉已删/改名/过期的，别让 localStorage 越积越多
    prunePostDrafts(new Set(STATE.posts.map((p) => p.path)));
  }
  renderPostList();
}

async function reloadPosts() {
  STATE.postsLoaded = false;
  await loadPosts();
}

function fillDataList(id, values) {
  const dl = $(id);
  if (!dl) return;
  clearNode(dl);
  for (const v of values || []) {
    const opt = make("option");
    opt.value = String(v);
    dl.appendChild(opt);
  }
}

function filteredPosts() {
  const q = $("post-search").value.trim().toLowerCase();
  const draftsOnly = $("post-drafts-only").checked;
  const list = STATE.posts.filter((p) => {
    if (draftsOnly && !p.draft) return false;
    if (!q) return true;
    const hay = [p.title, p.path, (p.tags || []).join(" "), (p.categories || []).join(" ")]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
  // 最新在最上面：先比解析后的时间戳，再比原始字符串，最后比文件时间
  list.sort((a, b) => (Number(b.date_ts) || 0) - (Number(a.date_ts) || 0)
    || String(b.date || "").localeCompare(String(a.date || ""))
    || (Number(b.mtime) || 0) - (Number(a.mtime) || 0));
  return list;
}

function renderPostList() {
  const ul = $("post-list");
  clearNode(ul);
  const list = filteredPosts();
  if (!list.length) {
    const li = make("li");
    li.appendChild(make("div", "list-empty", STATE.posts.length ? "没有匹配的文章" : "还没有文章，点击「新建」创建第一篇"));
    ul.appendChild(li);
  }
  for (const p of list) {
    const li = make("li");
    const btn = make("button", "post-item");
    btn.type = "button";
    if (STATE.currentPost && STATE.currentPost.path === p.path) btn.classList.add("is-active");
    btn.appendChild(make("span", "post-title", p.title || p.path.split("/").pop()));
    const meta = make("span", "post-meta");
    meta.appendChild(make("span", "", (p.date || "").slice(0, 10) || "无日期"));
    if (p.draft) meta.appendChild(make("span", "draft", "草稿"));
    const words = Number(p.wordcount) || 0;
    meta.appendChild(make("span", "", `${words} 字`));
    if (p.tags && p.tags.length) meta.appendChild(make("span", "", "# " + p.tags.slice(0, 3).join(" ")));
    btn.appendChild(meta);
    btn.title = "在独立编辑页中打开";
    btn.addEventListener("click", () => {
      location.href = "/editor?path=" + encodeURIComponent(p.path);
    });
    li.appendChild(btn);
    ul.appendChild(li);
  }
  $("post-count").textContent = `共 ${STATE.posts.length} 篇，显示 ${list.length} 篇`;
}

/** 把服务端返回的文章对象填入表单/编辑器（不碰 snapshot 与冲突状态） */
function fillPostForm(data) {
  $("post-empty").hidden = true;
  $("post-form").hidden = false;
  $("post-path").textContent = data.path;
  const meta = data.meta || {};
  $("pm-title").value = meta.title ?? "";
  $("pm-date").value = toLocalInput(meta.date);
  $("pm-draft").checked = !!meta.draft;
  $("pm-weight").value = meta.weight === undefined || meta.weight === null ? "" : String(meta.weight);
  $("pm-author").value = meta.author ?? "";
  $("pm-tags").value = Array.isArray(meta.tags) ? meta.tags.join(", ") : String(meta.tags ?? "");
  $("pm-categories").value = Array.isArray(meta.categories)
    ? meta.categories.join(", ")
    : String(meta.categories ?? "");
  $("pm-description").value = meta.description ?? "";
  ensurePostEditor();
  suppressPostEvents = true;
  try {
    editorSetText($("post-body"), data.body ?? "");
  } finally {
    suppressPostEvents = false;
  }
  updateMdStatus();
  renderPostPreview();
}

/** 把最新数据同步进左栏列表项（标题/日期/字数等） */
function syncPostListItem(data) {
  const idx = STATE.posts.findIndex((p) => p.path === data.path);
  if (idx < 0) return;
  const meta = data.meta || {};
  const dateStr = meta.date || STATE.posts[idx].date;
  STATE.posts[idx] = {
    ...STATE.posts[idx],
    title: meta.title || STATE.posts[idx].title,
    date: dateStr,
    date_ts: parseDateTs(dateStr),
    draft: !!meta.draft,
    tags: meta.tags || [],
    categories: meta.categories || [],
    wordcount: countWords(data.body || ""),
    mtime: data.mtime || STATE.posts[idx].mtime,
  };
  renderPostList();
}

async function openPost(path, opts = {}) {
  // 切到另一篇之前先把当前编辑保存掉，别把没保存的正文冲掉
  if (!opts.skipSave && STATE.currentPost && STATE.currentPost.path !== path && updatePostDirty()) {
    if (STATE.postConflict) {
      // 冲突未解决：不强行覆盖，把修改保留为本机草稿后允许切换
      saveDraftNow();
      toastInfo("上一篇文章的保存冲突未解决：修改已保留为本地草稿");
    } else {
      await savePost(undefined, { silent: true, auto: true });
      if (updatePostDirty()) return;
    }
  }
  const data = await api("GET", `/api/post?path=${encodeURIComponent(path)}`);
  STATE.currentPost = data;
  STATE.postConflict = null;
  STATE.postSaveError = "";
  renderPostConflictBar();
  fillPostForm(data);
  STATE.postSnapshot = postSnapshot();
  // 上次没落盘的草稿（刷新 / 崩溃 / 后端断了）：和磁盘不一样就恢复进编辑器
  const draft = readPostDraft(data.path);
  if (draft && draft.snap && draft.snap !== STATE.postSnapshot && draft.form) {
    applyPostForm(draft.form);
    updateMdStatus();
    renderPostPreview();
    if (draft.etag && data.etag && draft.etag !== data.etag) {
      // 草稿基于旧磁盘版本，磁盘随后又被外部改过：直接进入冲突态，别自动覆盖
      markPostConflict({ etag: data.etag, mtime: data.mtime, baseEtag: draft.etag });
      toastError("已恢复上次草稿，但磁盘版本在此期间被外部修改了；自动保存已暂停，请选择覆盖或载入磁盘版本", 9000);
    } else if (!draft.etag) {
      // 旧版本写的草稿没记录基准 etag：无法确认磁盘期间有没有被改过，先暂停自动保存让用户确认
      markPostConflict({ etag: data.etag, mtime: data.mtime, baseEtag: "" });
      toastError("已恢复上次草稿；无法确认磁盘版本是否被外部改过，自动保存已暂停，请选择覆盖磁盘或载入磁盘版本", 9000);
    } else {
      toast("info", `已恢复上次未保存的草稿（${fmtDraftTime(draft.ts)}），会自动保存`, 8000);
    }
  } else if (draft) {
    clearPostDraft(data.path);
  }
  updatePostDirty();
  renderPostList();
}

/** 磁盘内容变了且本地没有改动：把最新内容直接载入编辑器（保留光标与滚动位置） */
async function loadPostFromServer(path, opts = {}) {
  const data = await api("GET", `/api/post?path=${encodeURIComponent(path)}`);
  const post = STATE.currentPost;
  if (!post || post.path !== data.path) return data;
  const bodyEl = $("post-body");
  const cm = editorOf(bodyEl);
  let cur = null, scroll = 0;
  if (cm && opts.keepCursor) {
    cur = cm.getCursor();
    scroll = cm.getScrollInfo().top;
  }
  STATE.currentPost = data;
  fillPostForm(data);
  if (cm && cur) {
    try {
      cm.setCursor(cur);
      cm.scrollTo(0, scroll);
    } catch (err) {}
  }
  STATE.postSnapshot = postSnapshot();
  STATE.postSaveError = "";
  STATE.postConflict = null;
  clearPostDraft(path);
  renderPostConflictBar();
  updatePostDirty();
  syncPostListItem(data);
  return data;
}

/* ---- 保存冲突：暂停自动保存、保留草稿、显示横幅，用户显式选择怎么处理 ---- */
function markPostConflict(info = {}) {
  const post = STATE.currentPost;
  if (!post) return;
  STATE.postConflict = {
    etag: info.etag || null,
    mtime: info.mtime || 0,
    // 草稿基于哪个旧版本写的：用户离开再回来时靠它重新识别出冲突
    baseEtag: info.baseEtag || post.etag || "",
  };
  STATE.postSaveError = "conflict";
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  saveDraftNow();
  renderPostConflictBar();
  updatePostDirty();
}

function clearPostConflict() {
  STATE.postConflict = null;
  if (STATE.postSaveError === "conflict") STATE.postSaveError = "";
  renderPostConflictBar();
}

function renderPostConflictBar() {
  const bar = $("post-conflict");
  if (!bar) return;
  const on = !!(STATE.postConflict && STATE.currentPost);
  bar.hidden = !on;
  if (!on) return;
  const msg = $("post-conflict-msg");
  if (msg) {
    const when = STATE.postConflict.mtime ? `（磁盘版本修改于 ${formatTime(STATE.postConflict.mtime)}）` : "";
    msg.textContent = `文件已在外部被修改${when}。自动保存已暂停，你的修改仍保留在本机草稿里，请选择如何处理：`;
  }
}

/** 比较本地表单与磁盘版本的文首信息，生成差异说明（没有差异返回空串） */
function postMetaDiffNote(localMeta, remoteMeta) {
  const labels = {
    title: "标题",
    date: "日期",
    draft: "草稿",
    weight: "权重",
    author: "作者",
    tags: "标签",
    categories: "分类",
    description: "摘要",
  };
  const norm = (k, v) => {
    if (k === "date") return parseDateTs(v);
    if (k === "weight") return Number.isInteger(v) ? v : null;
    if (k === "draft") return !!v;
    if (k === "tags" || k === "categories") return Array.isArray(v) ? v.map(String) : [];
    return v == null ? "" : String(v);
  };
  const changed = [];
  for (const k of Object.keys(labels)) {
    if (JSON.stringify(norm(k, localMeta[k])) !== JSON.stringify(norm(k, remoteMeta ? remoteMeta[k] : undefined))) {
      changed.push(labels[k]);
    }
  }
  return changed.length ? `文首信息也有差异：${changed.join("、")}。` : "";
}

/** 弹出版本对比，返回用户选择 "overwrite" | "reload" | "copy" | "cancel" */
async function promptPostConflict(post, errData) {
  let fresh = null;
  try {
    fresh = await api("GET", `/api/post?path=${encodeURIComponent(post.path)}`);
  } catch (err) {}
  let when = (errData && errData.current_mtime) || 0;
  let metaNote = "";
  if (fresh) {
    metaNote = postMetaDiffNote(collectPostMeta(), fresh.meta || {});
    if (!when) when = fresh.mtime || 0;
  }
  return conflictChoice({
    path: post.path,
    localText: editorText($("post-body")),
    remoteText: fresh ? (fresh.body ?? "") : "",
    metaNote,
    allowCopy: true,
    when,
  });
}

/** 执行用户对当前冲突的选择 */
async function resolvePostConflict(action) {
  const post = STATE.currentPost;
  if (!post || !action || action === "cancel") return false;
  if (action === "reload") {
    try {
      await loadPostFromServer(post.path);
    } catch (err) {
      toastError(err instanceof ApiError ? err.message : `载入失败：${err.message}`);
      return false;
    }
    toastOk("已载入磁盘上的版本");
    return true;
  }
  if (action === "copy") return savePostConflictCopy(post);
  if (action === "overwrite") {
    const invalid = postFormError();
    if (invalid) {
      toastError(invalid);
      return false;
    }
    let head;
    try {
      head = await api("GET", `/api/post/etag?path=${encodeURIComponent(post.path)}`);
    } catch (err) {
      toastError(err instanceof ApiError ? err.message : `读取失败：${err.message}`);
      return false;
    }
    const bodyNow = editorText($("post-body"));
    const metaNow = collectPostMeta();
    const sentSnapshot = postSnapshot();
    let res;
    try {
      res = await api("PUT", "/api/post", {
        path: post.path,
        meta: metaNow,
        body: bodyNow,
        etag: head && head.etag,
        force: true,
      });
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) {
        markPostConflict({ etag: err.data && err.data.current_etag, mtime: err.data && err.data.current_mtime });
        toastError("磁盘文件在我们操作期间又被修改了，请重新确认");
        return false;
      }
      toastError(err instanceof ApiError ? err.message : `保存失败：${err.message}`);
      return false;
    }
    post.etag = res && res.etag ? res.etag : post.etag;
    if (res && res.mtime) post.mtime = res.mtime;
    STATE.postSnapshot = sentSnapshot;
    clearPostConflict();
    clearPostDraft(post.path);
    updatePostDirty();
    const idx = STATE.posts.findIndex((p) => p.path === post.path);
    if (idx >= 0) {
      const dateStr = metaNow.date || STATE.posts[idx].date;
      STATE.posts[idx] = {
        ...STATE.posts[idx],
        title: metaNow.title || STATE.posts[idx].title,
        date: dateStr,
        date_ts: parseDateTs(dateStr),
        draft: !!metaNow.draft,
        tags: metaNow.tags || [],
        categories: metaNow.categories || [],
        wordcount: countWords(bodyNow),
        mtime: res && res.mtime ? res.mtime : STATE.posts[idx].mtime,
      };
    }
    renderPostList();
    toastOk(res && res.backup ? `已覆盖保存；被覆盖的磁盘版本已备份为 ${res.backup}` : "已覆盖保存");
    return true;
  }
  return false;
}

/** 冲突时把当前编辑内容另存成一篇新文章，原文件保持磁盘版本 */
async function savePostConflictCopy(post) {
  const meta = collectPostMeta();
  const bodyNow = editorText($("post-body"));
  const stamp = new Date().toLocaleString("zh-CN", { hour12: false }).slice(5, 16);
  const title = `${meta.title || "未命名"}（冲突副本 ${stamp}）`;
  let created;
  try {
    created = await api("POST", "/api/post/new", {
      title,
      tags: meta.tags || [],
      categories: meta.categories || [],
      description: meta.description || "",
      draft: !!meta.draft,
      filename: "",
    });
    const fresh = await api("GET", `/api/post?path=${encodeURIComponent(created.path)}`);
    await api("PUT", "/api/post", {
      path: created.path,
      meta: { ...meta, title },
      body: bodyNow,
      etag: fresh.etag,
    });
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `另存副本失败：${err.message}`);
    return false;
  }
  clearPostDraft(post.path);
  clearPostConflict();
  STATE.postSaveError = "";
  STATE.postSnapshot = postSnapshot();
  updatePostDirty();
  toastOk(`已另存为副本：${created.path}（原文件保持磁盘版本）`);
  await reloadPosts();
  await openPost(created.path, { skipSave: true });
  return true;
}

/** 冲突横幅里的「查看差异」：弹出对比并可直接处理 */
async function showPostConflictDiff() {
  const post = STATE.currentPost;
  if (!post || !STATE.postConflict) {
    toastInfo("当前没有保存冲突");
    return;
  }
  const choice = await promptPostConflict(post, {
    current_etag: STATE.postConflict.etag,
    current_mtime: STATE.postConflict.mtime,
  });
  if (choice && choice !== "cancel") await resolvePostConflict(choice);
}

let postCheckBusy = false;

/** 定期 / 窗口重新聚焦时探测磁盘上的文章是否被外部改动 */
async function checkPostExternalChange(opts = {}) {
  const post = STATE.currentPost;
  if (!post || STATE.route !== "posts" || STATE.postConflict) return;
  if (document.visibilityState === "hidden" && !opts.force) return;
  if (postCheckBusy || savingPost || postSaveInFlight > 0) return;
  const dlg = dlgEl();
  if (dlg && dlg.open && !opts.force) return;
  postCheckBusy = true;
  const path = post.path;
  try {
    const head = await api("GET", `/api/post/etag?path=${encodeURIComponent(path)}`);
    if (!STATE.currentPost || STATE.currentPost.path !== path) return;
    if (STATE.postConflict || savingPost || postSaveInFlight > 0) return;
    if (!head || !head.etag || head.etag === STATE.currentPost.etag) return;
    if (!updatePostDirty()) {
      await loadPostFromServer(path, { keepCursor: true });
      toast("info", "检测到文件在外部被修改，已自动载入最新内容");
    } else {
      markPostConflict({ etag: head.etag, mtime: head.mtime });
      toastError("文件已在外部被修改；自动保存已暂停，请选择覆盖磁盘或载入磁盘版本", 8000);
    }
  } catch (err) {
    // 网络抖动或文件被删：不打断编辑
  } finally {
    postCheckBusy = false;
  }
}

function currentPostForm() {
  return {
    title: $("pm-title").value,
    date: $("pm-date").value,
    draft: $("pm-draft").checked,
    weight: $("pm-weight").value,
    author: $("pm-author").value,
    tags: $("pm-tags").value,
    categories: $("pm-categories").value,
    description: $("pm-description").value,
    body: editorText($("post-body")),
  };
}

function formSnapshot(f) {
  return [f.title, f.date, f.draft, f.weight, f.author, f.tags, f.categories, f.description, f.body].join("\u0001");
}

function postSnapshot() {
  return formSnapshot(currentPostForm());
}

function applyPostForm(f) {
  $("pm-title").value = f.title ?? "";
  $("pm-date").value = f.date ?? "";
  $("pm-draft").checked = !!f.draft;
  $("pm-weight").value = f.weight ?? "";
  $("pm-author").value = f.author ?? "";
  $("pm-tags").value = f.tags ?? "";
  $("pm-categories").value = f.categories ?? "";
  $("pm-description").value = f.description ?? "";
  ensurePostEditor();
  editorSetText($("post-body"), f.body ?? "");
}

/* ---- 本机草稿：不依赖后端，刷新/崩溃/断网也能找回正在写的正文 ----
   空间有上限：单篇 ≤100k 字符、最多 8 篇、7 天过期，超限自动淘汰最旧的 */
const DRAFT_PREFIX = "mbc.draft.v1:";
const DRAFT_MAX_CHARS = 100000;
const DRAFT_MAX_COUNT = 8;
const DRAFT_MAX_AGE_MS = 7 * 86400000;
let draftTimer = null;
let autosaveTimer = null;
let savingPost = false;
let postSaveInFlight = 0;
let postSaveChain = Promise.resolve();

function draftKey(path) {
  return DRAFT_PREFIX + path;
}

function draftKeys() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(DRAFT_PREFIX)) out.push(k);
    }
  } catch (err) {}
  return out;
}

function readPostDraft(path) {
  try {
    const raw = localStorage.getItem(draftKey(path));
    if (!raw) return null;
    const d = JSON.parse(raw);
    return d && d.form && typeof d.form.body === "string" ? d : null;
  } catch (err) {
    return null;
  }
}

function clearPostDraft(path) {
  try {
    localStorage.removeItem(draftKey(path));
  } catch (err) {}
}

function renamePostDraft(from, to) {
  try {
    const raw = localStorage.getItem(draftKey(from));
    if (!raw) return;
    localStorage.setItem(draftKey(to), raw);
    localStorage.removeItem(draftKey(from));
  } catch (err) {}
}

/** 清理过期 / 无主 / 超量的本机草稿；validPaths 为 null 时只按时间与数量清理 */
function prunePostDrafts(validPaths) {
  const now = Date.now();
  const keep = [];
  for (const key of draftKeys()) {
    const path = key.slice(DRAFT_PREFIX.length);
    let drop = !!(validPaths && !validPaths.has(path));
    let ts = 0;
    if (!drop) {
      try {
        const d = JSON.parse(localStorage.getItem(key) || "null");
        ts = d && Number(d.ts) || 0;
        if (!d || !d.form || typeof d.form.body !== "string" || !ts || now - ts > DRAFT_MAX_AGE_MS) drop = true;
      } catch (err) {
        drop = true;
      }
    }
    if (drop) {
      try {
        localStorage.removeItem(key);
      } catch (err) {}
    } else {
      keep.push({ key, ts });
    }
  }
  if (keep.length > DRAFT_MAX_COUNT) {
    keep.sort((a, b) => a.ts - b.ts);
    for (const it of keep.slice(0, keep.length - DRAFT_MAX_COUNT)) {
      try {
        localStorage.removeItem(it.key);
      } catch (err) {}
    }
  }
}

function saveDraftNow() {
  const post = STATE.currentPost;
  if (!post) return;
  const snap = postSnapshot();
  if (snap === STATE.postSnapshot) {
    clearPostDraft(post.path);
    return;
  }
  if (snap.length > DRAFT_MAX_CHARS) {
    // 超大正文不往 localStorage 塞（配额有限），仍由后端自动保存兜底
    clearPostDraft(post.path);
    return;
  }
  // 存在未解决冲突时记「草稿基于哪个旧版本」，回来打开时才不会误把它当普通草稿自动覆盖
  const draftEtag = STATE.postConflict ? (STATE.postConflict.baseEtag || "") : (post.etag || "");
  const write = () =>
    localStorage.setItem(
      draftKey(post.path),
      JSON.stringify({ ts: Date.now(), snap, etag: draftEtag, form: currentPostForm() })
    );
  try {
    write();
    prunePostDrafts(null);
  } catch (err) {
    // 配额不足：丢掉最旧的一半再试一次
    try {
      const others = draftKeys().filter((k) => k !== draftKey(post.path));
      for (const k of others.slice(0, Math.max(1, Math.ceil(others.length / 2)))) localStorage.removeItem(k);
      write();
    } catch (err2) {}
  }
}

function scheduleDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 250);
}

function fmtDraftTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch (err) {
    return "";
  }
}

/* ---- 自动保存：改完 1.2 秒落盘，不靠点「保存」 ---- */
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (STATE.route !== "posts" || !STATE.currentPost || STATE.postConflict) return;
  if (!updatePostDirty()) return;
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    runAutosave();
  }, 1200);
}

async function runAutosave() {
  if (STATE.route !== "posts" || !STATE.currentPost || STATE.postConflict) return;
  if (!updatePostDirty()) return;
  if (postFormError()) {
    // 标题为空时不写盘，免得把 title 写没；徽标上明确提示
    STATE.postSaveError = "invalid";
    updatePostDirty();
    return;
  }
  if (savingPost) {
    scheduleAutosave();
    return;
  }
  savingPost = true;
  updatePostDirty();
  try {
    await savePost(undefined, { silent: true, auto: true });
  } finally {
    savingPost = false;
  }
  if (STATE.currentPost && updatePostDirty()) scheduleAutosave();
}

function updatePostDirty() {
  const dirty = !!STATE.currentPost && postSnapshot() !== STATE.postSnapshot;
  const el = $("post-dirty");
  if (!el) return dirty;
  if (!dirty) {
    el.hidden = true;
    el.dataset.state = "";
    return false;
  }
  el.hidden = false;
  const state = savingPost ? "saving" : STATE.postSaveError || "dirty";
  el.dataset.state = state;
  el.className =
    "badge " + (state === "conflict" || state === "error" || state === "invalid" ? "badge-danger" : "badge-warn");
  el.title = state === "conflict" ? "点击查看差异并处理" : "";
  el.textContent =
    state === "saving" ? "保存中…"
      : state === "conflict" ? "保存冲突 · 点击处理"
      : state === "invalid" ? "标题为空，无法保存"
      : state === "error" ? "保存失败 · 下次编辑重试"
      : autosaveTimer ? "未保存 · 即将自动保存"
      : "未保存";
  return true;
}

/** 保存前必填项检查；返回错误文案或空串 */
function postFormError() {
  if (!$("pm-title").value.trim()) return "标题不能为空，未保存";
  return "";
}

function countWords(text) {
  const s = String(text || "");
  return (s.match(/[\u4e00-\u9fff]/g) || []).length + (s.match(/[A-Za-z0-9]+/g) || []).length;
}

function parseDateTs(raw) {
  const t = Date.parse(String(raw || ""));
  return Number.isFinite(t) ? t / 1000 : 0;
}

function collectPostMeta() {
  const meta = {};
  const title = $("pm-title").value.trim();
  if (title) meta.title = title;
  const date =
    fromLocalInput($("pm-date").value) ||
    (STATE.currentPost && STATE.currentPost.meta && STATE.currentPost.meta.date) ||
    "";
  if (date) meta.date = date;
  meta.draft = $("pm-draft").checked;
  const weightRaw = $("pm-weight").value.trim();
  if (weightRaw !== "") {
    const w = Number(weightRaw);
    if (Number.isFinite(w)) meta.weight = Math.trunc(w);
  }
  const author = $("pm-author").value.trim();
  if (author) meta.author = author;
  meta.tags = splitList($("pm-tags").value);
  meta.categories = splitList($("pm-categories").value);
  const desc = $("pm-description").value.trim();
  if (desc) meta.description = desc;
  const ordered = {};
  for (const key of POST_KEY_ORDER) if (key in meta) ordered[key] = meta[key];
  for (const key of Object.keys(meta)) if (!(key in ordered)) ordered[key] = meta[key];
  return ordered;
}

/** 所有保存排队执行，避免自动保存和手动保存交错写同一个文件 */
function savePost(etagOverride, opts = {}) {
  const path = STATE.currentPost && STATE.currentPost.path;
  const run = async () => {
    // 排队期间已切到别的文章/删掉文章：这次保存作废，绝不写到别的文件上
    if (!path || !STATE.currentPost || STATE.currentPost.path !== path) return;
    postSaveInFlight++;
    try {
      await savePostNow(etagOverride, opts);
    } finally {
      postSaveInFlight--;
    }
  };
  postSaveChain = postSaveChain.then(run, run);
  return postSaveChain;
}

async function savePostNow(etagOverride, opts = {}) {
  const post = STATE.currentPost;
  if (!post) {
    if (!opts.auto) toastInfo("请先选择或新建一篇文章");
    return;
  }
  if (opts.auto && postSnapshot() === STATE.postSnapshot) return; // 排队的自动保存：内容已落盘就跳过
  const invalid = postFormError();
  if (invalid) {
    STATE.postSaveError = "invalid";
    updatePostDirty();
    if (!opts.auto) toastError(invalid);
    return;
  }
  const bodyNow = editorText($("post-body"));
  const metaNow = collectPostMeta();
  const sentSnapshot = postSnapshot();
  const etag = etagOverride || post.etag;
  let res;
  try {
    res = await api("PUT", "/api/post", {
      path: post.path,
      meta: metaNow,
      body: bodyNow,
      etag,
    });
  } catch (err) {
    if (err instanceof ApiError && err.isConflict) {
      markPostConflict({
        etag: err.data && err.data.current_etag,
        mtime: err.data && err.data.current_mtime,
      });
      if (opts.auto) return; // 自动保存撞上冲突：不弹窗打断输入，横幅提示，用户显式处理
      const choice = await promptPostConflict(post, err.data);
      if (choice && choice !== "cancel") await resolvePostConflict(choice);
      return;
    }
    STATE.postSaveError = "error";
    updatePostDirty();
    if (!opts.auto) toastError(err instanceof ApiError ? err.message : `保存失败：${err.message}`);
    return;
  }
  post.etag = res && res.etag ? res.etag : post.etag;
  if (res && res.mtime) post.mtime = res.mtime;
  // 只把「发出去的那份」当作基准；保存期间又打的字仍算未保存
  STATE.postSnapshot = sentSnapshot;
  STATE.postSaveError = "";
  if (STATE.postConflict) {
    STATE.postConflict = null;
    renderPostConflictBar();
  }
  const draft = readPostDraft(post.path);
  if (!draft || draft.snap === sentSnapshot) clearPostDraft(post.path);
  updatePostDirty();
  if (!opts.silent) {
    if (!bodyNow.trim()) toastInfo(`已保存 ${post.path}（正文为空，发布后文章页只有标题）`);
    else toastOk(`已保存 ${post.path}`);
  }
  const idx = STATE.posts.findIndex((p) => p.path === post.path);
  if (idx >= 0) {
    const dateStr = metaNow.date || STATE.posts[idx].date;
    STATE.posts[idx] = {
      ...STATE.posts[idx],
      title: metaNow.title || STATE.posts[idx].title,
      date: dateStr,
      date_ts: parseDateTs(dateStr),
      draft: !!metaNow.draft,
      tags: metaNow.tags || [],
      categories: metaNow.categories || [],
      wordcount: countWords(bodyNow),
      mtime: res && res.mtime ? res.mtime : STATE.posts[idx].mtime,
    };
  }
  renderPostList();
}

function renderPostPreview() {
  const box = $("post-preview");
  const html = renderMarkdown(editorText($("post-body")));
  box.innerHTML = html || '<p class="md-empty">（正文为空，预览暂无内容）</p>';
}

async function newPostDialog() {
  const res = await askDialog({
    title: "新建文章",
    text: "文件名由标题自动生成，放在 content/posts/ 下。",
    input: { label: "标题", value: "", placeholder: "例如：控制台使用记录" },
    okText: "创建",
  });
  if (!res.ok) return;
  const title = res.value.trim();
  if (!title) {
    toastError("标题不能为空");
    return;
  }
  const created = await api("POST", "/api/post/new", {
    title,
    tags: [],
    categories: [],
    description: "",
    draft: false,
    filename: "",
  });
  toastOk(`已创建 ${created.path}`);
  location.href = "/editor?path=" + encodeURIComponent(created.path);
}

async function deleteCurrentPost() {
  const post = STATE.currentPost;
  if (!post) {
    toastInfo("请先选择一篇文章");
    return;
  }
  const res = await confirmDialog(
    "删除文章",
    `确定删除 ${post.path} 吗？\n文件会移入回收站，不会永久删除。`,
    { okText: "删除", danger: true }
  );
  if (!res.ok) return;
  const out = await api("POST", "/api/file/delete", { path: post.path });
  toastOk(`已移入回收站：${(out && out.trashed) || post.path}`);
  clearPostDraft(post.path);
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  clearTimeout(draftTimer);
  draftTimer = null;
  STATE.currentPost = null;
  STATE.postSaveError = "";
  STATE.postConflict = null;
  renderPostConflictBar();
  $("post-form").hidden = true;
  $("post-empty").hidden = false;
  $("post-path").textContent = "未选择文章";
  $("post-dirty").hidden = true;
  await reloadPosts();
}

/**
 * 上传文件到 /api/upload。
 * @param {FileList|File[]} files
 * @param {HTMLTextAreaElement} [ta] 传入则把返回的 markdown 插到光标处（仅图片）
 */
async function uploadFiles(files, ta) {
  let list = Array.from(files || []);
  if (ta) {
    list = list.filter(
      (f) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(f.name)
    );
    if (!list.length) {
      toastError("请选择图片文件");
      return;
    }
  }
  if (!list.length) return;

  for (const file of list) {
    const fd = new FormData();
    fd.append("file", file);
    let res;
    try {
      res = await api("POST", "/api/upload", fd);
    } catch (err) {
      toastError(`${file.name} 上传失败：${err instanceof ApiError ? err.message : err.message}`);
      continue;
    }
    if (ta && res && res.markdown) insertAtCursor(ta, `${res.markdown}\n`);
    toastOk(`已上传 ${res && res.path ? res.path : file.name}`);
  }
  if (ta) renderPostPreview();
  if (STATE.route === "files" && $("file-tree").childElementCount) await loadFiles(true);
}

async function copyCurrentPath() {
  const post = STATE.currentPost;
  if (!post) {
    toastInfo("请先选择一篇文章");
    return;
  }
  const ok = await copyText(post.path);
  if (ok) toastOk(`已复制路径：${post.path}`);
  else toastError("复制失败，请手动选择路径文本");
}

/* ------------------------------------------------------------
   9b. 片语（content/fragments/*.md）
   ------------------------------------------------------------ */
async function loadFragments(force) {
  if (!STATE.fragmentsLoaded || force) {
    const list = await api("GET", "/api/fragments");
    STATE.fragments = Array.isArray(list) ? list : [];
    STATE.fragmentsLoaded = true;
  }
  renderFragments();
}

function fragSiteHref(path) {
  const base = String(STATE.siteUrl || "").replace(/\/+$/, "");
  const slug = String(path || "").split("/").pop().replace(/\.md$/i, "");
  if (!base || !slug) return "";
  return `${base}/fragments/${encodeURIComponent(slug)}/`;
}

function renderFragments() {
  const host = $("fr-list");
  clearNode(host);
  const list = STATE.fragments;
  if (!list.length) {
    const empty = make("div", "fr-empty", "还没有片语。点「新建片语」写第一句吧。");
    host.appendChild(empty);
    $("fr-count").textContent = "共 0 条片语";
    return;
  }
  for (const f of list) {
    const item = make("article", "fr-item");
    if (STATE.fragEditing && STATE.fragEditing.path === f.path) item.classList.add("is-editing");
    const head = make("header", "fr-item-head");
    const timeEl = make("span", "fr-item-time", formatTime(f.date_ts));
    timeEl.title = f.path || "";
    head.appendChild(timeEl);
    const actions = make("div", "fr-item-actions");
    const href = fragSiteHref(f.path);
    if (href) {
      const view = make("a", "btn btn-sm btn-ghost", "查看");
      view.href = href;
      view.target = "_blank";
      view.rel = "noopener";
      actions.appendChild(view);
    }
    const edit = make("button", "btn btn-sm btn-ghost", "编辑");
    edit.type = "button";
    edit.addEventListener("click", () => guard(() => promptOpenFragment(f)));
    actions.appendChild(edit);
    const del = make("button", "btn btn-sm btn-ghost", "删除");
    del.type = "button";
    del.addEventListener("click", () => guard(() => deleteFragment(f)));
    actions.appendChild(del);
    head.appendChild(actions);
    item.appendChild(head);
    const body = make("div", "fr-item-body");
    body.innerHTML = renderMarkdown(f.text || "");
    item.appendChild(body);
    host.appendChild(item);
  }
  $("fr-count").textContent = `共 ${list.length} 条片语`;
}

/** 片语编辑器的 Vditor 实例（懒加载；Vditor 不可用时退回 textarea） */
function ensureFragEditor() {
  if (STATE.fragEditor) return Promise.resolve(STATE.fragEditor);
  if (STATE.fragEditorPromise) return STATE.fragEditorPromise;
  STATE.fragEditorPromise = new Promise((resolve) => {
    const host = $("fr-editor");
    if (!host) {
      resolve(null);
      return;
    }
    if (typeof window.Vditor !== "function") {
      const ta = document.createElement("textarea");
      ta.id = "fr-text";
      ta.className = "textarea fr-textarea";
      ta.rows = 5;
      ta.maxLength = 5000;
      ta.placeholder = "写点什么…（Markdown，Ctrl+Enter 发布）";
      host.appendChild(ta);
      ta.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          guard(submitFragment);
        }
      });
      STATE.fragEditor = {
        getValue: () => ta.value,
        setValue: (v) => { ta.value = v || ""; },
        focus: () => ta.focus(),
      };
      resolve(STATE.fragEditor);
      return;
    }
    let vd = null;
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      if (!vd || !vd.vditor || !vd.vditor.lute) return;
      done = true;
      clearTimeout(timer);
      STATE.fragEditor = vd;
      resolve(vd);
    };
    vd = new Vditor("fr-editor", {
      cdn: "/static/vendor/vditor",
      mode: "ir",
      theme: "dark",
      icon: "ant",
      height: 300,
      value: "",
      placeholder: "写点什么…（支持 Markdown，Ctrl+Enter 发布，可拖入图片）",
      cache: { enable: false },
      outline: { enable: false },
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
        "preview",
        "fullscreen",
      ],
      toolbarConfig: { hide: false, pin: true },
      counter: { enable: true, type: "markdown" },
      preview: {
        delay: 300,
        maxWidth: 900,
        mode: "both",
        theme: { current: "dark", path: "/static/vendor/vditor/dist/css/content-theme" },
        hljs: { style: "github-dark", lineNumber: true },
        markdown: { toc: false, codeBlockPreview: true, mathBlockPreview: true },
      },
      upload: {
        url: "/api/editor/upload",
        fieldName: "file[]",
        multiple: true,
        accept: "image/*",
        max: 15 * 1024 * 1024,
        error: (msg) => toastError("图片上传失败：" + (msg || "未知错误")),
      },
      after: () => finish(),
    });
    // 只做超时兜底；不能在 lute 未加载完成时 resolve，否则 getValue/setValue 会报错
    timer = setTimeout(() => {
      if (done) return;
      if (vd && vd.vditor && vd.vditor.lute) {
        finish();
        return;
      }
      done = true;
      STATE.fragEditorPromise = null;
      toastError("片语编辑器加载超时，请刷新后重试");
      resolve(null);
    }, 30000);
  });
  return STATE.fragEditorPromise;
}

function fragFormValues() {
  let text = "";
  if (STATE.fragEditor) {
    try { text = STATE.fragEditor.getValue(); } catch (err) { text = ""; }
  } else if ($("fr-text")) {
    text = $("fr-text").value;
  }
  return { text: String(text || ""), date: $("fr-date").value };
}

function fragFormSnapshot() {
  const v = fragFormValues();
  return v.text + "\u0001" + v.date;
}

function fragComposerDirty() {
  if ($("fr-composer").hidden) return false;
  return fragFormSnapshot() !== STATE.fragSnapshot;
}

async function promptOpenFragment(frag) {
  if (fragComposerDirty()) {
    const res = await confirmDialog(
      "放弃当前编辑？",
      "编辑框里的片语还没发布，继续会覆盖它。",
      { okText: "放弃并继续", cancelText: "取消", danger: true }
    );
    if (!res.ok) return;
  }
  await openFragmentComposer(frag);
}

async function openFragmentComposer(frag) {
  const isEdit = !!(frag && frag.path);
  STATE.fragEditing = isEdit ? { ...frag } : null;
  $("fr-composer").hidden = false;
  $("fr-composer-title").textContent = isEdit ? "编辑片语" : "新建片语";
  $("fr-composer-badge").hidden = !isEdit;
  $("fr-submit").textContent = isEdit ? "保存修改" : "发布";
  $("fr-date").value = isEdit ? toLocalInput(frag.date) : "";
  const editor = await ensureFragEditor();
  if ($("fr-composer").hidden) return;
  if (editor) editor.setValue(isEdit ? frag.text || "" : "", true);
  STATE.fragSnapshot = fragFormSnapshot();
  renderFragments();
  $("fr-composer").scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (editor) {
    try { editor.focus(); } catch (err) {}
  }
}

function closeFragmentComposer() {
  STATE.fragEditing = null;
  STATE.fragSnapshot = "";
  $("fr-composer").hidden = true;
  if (STATE.fragEditor) {
    try { STATE.fragEditor.setValue("", true); } catch (err) {}
  } else if ($("fr-text")) {
    $("fr-text").value = "";
  }
  $("fr-date").value = "";
  renderFragments();
}

let savingFragment = false;

async function submitFragment() {
  if (savingFragment) return;
  const text = fragFormValues().text.trim();
  if (!text) {
    toastError("片语内容不能为空");
    if (STATE.fragEditor) {
      try { STATE.fragEditor.focus(); } catch (err) {}
    } else if ($("fr-text")) {
      $("fr-text").focus();
    }
    return;
  }
  if (text.length > 5000) {
    toastError(`片语最多 5000 字（当前 ${text.length} 字）`);
    return;
  }
  const dateRaw = $("fr-date").value;
  const editing = STATE.fragEditing;
  const payload = { text };
  if (dateRaw) payload.date = fromLocalInput(dateRaw);

  savingFragment = true;
  $("fr-submit").disabled = true;
  try {
    if (editing && editing.path) {
      payload.path = editing.path;
      payload.etag = editing.etag;
      if (!payload.date) payload.date = editing.date || "";
      let res;
      try {
        res = await api("PUT", "/api/fragments", payload);
      } catch (err) {
        if (!(err instanceof ApiError && err.isConflict)) throw err;
        const c = await confirmDialog(
          "片语文件已在外部被修改",
          `${editing.path} 在磁盘上被改动过。覆盖磁盘上的版本吗？\n（取消会保留编辑框里的内容）`,
          { okText: "覆盖磁盘", cancelText: "取消", danger: true }
        );
        if (!c.ok) return;
        res = await api("PUT", "/api/fragments", {
          ...payload,
          force: true,
          etag: err.data.current_etag,
        });
      }
      toastOk(`已保存片语${res && res.backup ? "（已备份原文件）" : ""}`);
    } else {
      const res = await api("POST", "/api/fragments", payload);
      toastOk(`已发布片语：${res && res.path ? res.path : ""}`);
    }
    closeFragmentComposer();
    await loadFragments(true);
  } finally {
    savingFragment = false;
    $("fr-submit").disabled = false;
  }
}

async function deleteFragment(frag) {
  if (!frag || !frag.path) return;
  const flat = String(frag.text || "").replace(/\s+/g, " ").trim();
  const preview = flat.slice(0, 48) + (flat.length > 48 ? "…" : "");
  const res = await confirmDialog(
    "删除片语",
    `确定删除这条片语吗？\n「${preview}」\n文件会移入回收站，不会永久删除。`,
    { okText: "删除", danger: true }
  );
  if (!res.ok) return;
  const out = await api("POST", "/api/file/delete", { path: frag.path });
  toastOk(`已移入回收站：${(out && out.trashed) || frag.path}`);
  if (STATE.fragEditing && STATE.fragEditing.path === frag.path) closeFragmentComposer();
  await loadFragments(true);
}

/* ------------------------------------------------------------
   10. 设置 — 通用 TOML 配置编辑器（config/_default/*.toml 或根 hugo.toml）
   ------------------------------------------------------------ */
const ROOT_TABLE_LABEL = "根配置";
const KIND_LABEL = {
  bool: "布尔",
  int: "整数",
  float: "小数",
  str: "字符串",
  list: "数组（逗号分隔）",
  rows: "对象数组",
  json: "JSON",
};

/** 当前渲染出的字段：{mode,table,key,kind,model,read(),snap()} */
let cfgFields = [];

/** 值类型：bool / int / float / str / list（标量数组）/ rows（对象数组）/ json / table */
function valueKind(value) {
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  if (typeof value === "string") return "str";
  if (Array.isArray(value)) {
    if (!value.length) return "list";
    if (value.every((v) => v !== null && typeof v === "object" && !Array.isArray(v))) return "rows";
    if (value.every((v) => v === null || ["boolean", "number", "string"].includes(typeof v))) return "list";
    return "json";
  }
  if (value !== null && typeof value === "object") return "table";
  return "json";
}

/** 扫出原文里的 [table] 与 [[array]] 名，用来区分真表 / 内联表 */
function rawTableNames(raw) {
  const tables = new Set();
  const arrays = new Set();
  for (const line of String(raw || "").split("\n")) {
    const a = /^\s*\[\[\s*(.+?)\s*\]\]\s*(?:#.*)?$/.exec(line);
    if (a) {
      arrays.add(a[1].replace(/\s+/g, ""));
      continue;
    }
    const t = /^\s*\[\s*([^\[\]]+?)\s*\]\s*(?:#.*)?$/.exec(line);
    if (t) tables.add(t[1].replace(/\s+/g, ""));
  }
  return { tables, arrays };
}

/** 按文件书写顺序把解析结果摊平成条目流 */
function flattenConfig(node, prefix, names, out) {
  for (const [key, value] of Object.entries(node || {})) {
    const path = prefix ? `${prefix}.${key}` : key;
    const kind = valueKind(value);
    if (kind === "table" && names.tables.has(path)) {
      out.push({ type: "table", table: path });
      flattenConfig(value, path, names, out);
    } else if (kind === "rows") {
      // [[table]] 数组表整体重写；行内对象数组（如 params.author.links）作为键值写回
      out.push(
        names.arrays.has(path)
          ? { type: "block", mode: "arrays", table: path, key: null, items: value }
          : { type: "block", mode: "values", table: prefix, key, items: value }
      );
    } else if (kind === "table") {
      // 内联表：整体当 JSON 值编辑，写回时仍是 `key = { ... }`
      out.push({ type: "value", table: prefix, key, value, kind: "json" });
    } else {
      out.push({ type: "value", table: prefix, key, value, kind });
    }
  }
  return out;
}

/** 条目流 → 面板：每个真表一个面板（根表在前），空面板丢弃 */
function configPanels(entries) {
  const panels = [];
  let cur = { table: "", title: ROOT_TABLE_LABEL, rows: [], blocks: [] };
  panels.push(cur);
  for (const e of entries) {
    if (e.type === "table") {
      cur = { table: e.table, title: e.table, rows: [], blocks: [] };
      panels.push(cur);
    } else if (e.type === "block") cur.blocks.push(e);
    else cur.rows.push(e);
  }
  return panels.filter((p) => p.rows.length || p.blocks.length);
}

/** TOML 值深比较（数字不区分 int/float，与后端 norm_value 一致） */
function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => sameValue(a[k], b[k]));
  }
  return a === b;
}


/** 配置文件列表 + 当前文件的表单/原文编辑状态 */
const CFG = {
  files: [],
  path: "",
  data: null,
  snapshot: "",
  mode: "form",
  loaded: false,
};

function cfgBaseName(path) {
  return String(path || "").split("/").pop() || "";
}

function renderConfigFiles() {
  const ul = $("set-files");
  clearNode(ul);
  if (!CFG.files.length) {
    ul.appendChild(make("li", "list-empty", "没有找到配置文件"));
    return;
  }
  for (const f of CFG.files) {
    const li = make("li");
    const btn = make("button", "cfg-file" + (f.path === CFG.path ? " is-active" : ""));
    btn.type = "button";
    btn.appendChild(make("span", "cfg-file-label", f.label));
    btn.appendChild(make("span", "cfg-file-path mono", f.path));
    btn.appendChild(
      make(
        "span",
        "cfg-file-size",
        f.exists ? formatSize(f.size) : "不存在"
      )
    );
    if (!f.exists) btn.classList.add("is-missing");
    btn.addEventListener("click", () => {
      if (f.path === CFG.path) return;
      if (updateConfigDirty()) {
        switchConfigFile(f.path);
        return;
      }
      guard(() => openConfigFile(f.path));
    });
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

/** 有未保存改动时切换文件：先问一句 */
async function switchConfigFile(path) {
  const res = await confirmDialog(
    "有未保存的改动",
    `${CFG.path} 还有未保存的改动。\n丢弃改动并打开 ${path} 吗？`,
    { okText: "丢弃并打开", cancelText: "留在当前文件", danger: true }
  );
  if (!res.ok) return;
  await openConfigFile(path);
}

/** 单个值字段 → set-row（label + 控件） */
function buildValueRow(entry) {
  const row = make("div", `set-row ${entry.kind === "bool" ? "is-switch" : ""}`);
  const label = make("div", "row-label");
  label.appendChild(make("span", "", entry.key));
  label.appendChild(make("small", "", KIND_LABEL[entry.kind] || entry.kind));
  row.appendChild(label);

  const control = make("div", "control");
  const field = { mode: "values", table: entry.table, key: entry.key, kind: entry.kind, model: entry.value };

  if (entry.kind === "bool") {
    const wrap = make("label", "check");
    const input = make("input");
    input.type = "checkbox";
    input.checked = !!entry.value;
    const hint = make("span", "", entry.value ? "true" : "false");
    wrap.append(input, hint);
    control.appendChild(wrap);
    field.read = () => input.checked;
    input.addEventListener("change", () => {
      hint.textContent = input.checked ? "true" : "false";
    });
  } else if (entry.kind === "int" || entry.kind === "float") {
    const input = make("input", "input mono cfg-num");
    input.type = "number";
    input.step = entry.kind === "int" ? "1" : "any";
    input.value = String(entry.value ?? "");
    control.appendChild(input);
    field.read = () => {
      const raw = input.value.trim();
      if (raw === "") return null;
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`${entry.key} 不是合法数字`);
      return entry.kind === "int" ? Math.trunc(n) : n;
    };
  } else if (entry.kind === "list") {
    const input = make("input", "input");
    input.type = "text";
    input.value = (entry.value || []).join(", ");
    input.placeholder = "逗号分隔，如 HTML, RSS, JSON";
    control.appendChild(input);
    field.read = () => splitList(input.value);
    control.appendChild(make("span", "muted", "逗号分隔"));
  } else if (entry.kind === "json") {
    const input = make("textarea", "textarea textarea-sm mono");
    input.rows = 3;
    input.value = JSON.stringify(entry.value ?? null, null, 2);
    control.appendChild(input);
    field.read = () => {
      const raw = input.value.trim();
      if (raw === "") return null;
      try {
        return JSON.parse(raw);
      } catch (err) {
        throw new Error(`${entry.key} 不是合法 JSON：${err.message}`);
      }
    };
  } else {
    const text = entry.value == null ? "" : String(entry.value);
    let input;
    if (text.includes("\n") || text.length > 80) {
      input = make("textarea", "textarea textarea-sm");
      input.rows = Math.min(8, Math.max(2, text.split("\n").length + 1));
    } else {
      input = make("input", "input");
      input.type = "text";
    }
    input.value = text;
    control.appendChild(input);
    field.read = () => input.value;
  }

  field.snap = () => {
    try {
      return JSON.stringify(field.read());
    } catch {
      return "\u0000invalid";
    }
  };
  for (const el of control.querySelectorAll("input, textarea")) {
    el.addEventListener("input", updateConfigDirty);
    el.addEventListener("change", updateConfigDirty);
  }
  row.appendChild(control);
  return { row, field };
}

/** 对象数组 → 可增删行的表格。
 *  entry.mode === "arrays"：顶层 [[table]]，整体重写；
 *  entry.mode === "values"：某个键的行内对象数组，作为键值写回。
 *  单元格为空且原本不存在该键 → 写回时省略，保证未改动的行原样往返。 */
function buildRowsBlock(entry) {
  const items = Array.isArray(entry.items) ? entry.items : [];
  const isTableArray = entry.mode === "arrays";
  const cols = [];
  const seen = new Set();
  for (const it of items) {
    for (const [k, v] of Object.entries(it || {})) {
      if (seen.has(k)) continue;
      seen.add(k);
      let type = "text";
      if (typeof v === "boolean") type = "bool";
      else if (typeof v === "number") type = "num";
      else if (v !== null && typeof v === "object") type = "json";
      cols.push({ key: k, type });
    }
  }
  if (!cols.length) cols.push({ key: "name", type: "text" });

  const panel = make("div", "panel set-group");
  const head = make("div", "panel-head");
  const h2 = make("h2");
  h2.append(
    make("span", "", isTableArray ? `[[${entry.table}]]` : entry.key),
    make("small", "", `${items.length} 项`)
  );
  head.appendChild(h2);
  const addBtn = make("button", "btn btn-sm", "添加行");
  addBtn.type = "button";
  head.appendChild(addBtn);
  panel.appendChild(head);

  const scroll = make("div", "table-scroll");
  const table = make("table", "table aot-table");
  const thead = make("thead");
  const htr = make("tr");
  for (const c of cols) htr.appendChild(make("th", c.type === "num" ? "col-num" : "", c.key));
  htr.appendChild(make("th", "col-act", ""));
  thead.appendChild(htr);
  table.appendChild(thead);
  const tbody = make("tbody");
  table.appendChild(tbody);
  scroll.appendChild(table);
  panel.appendChild(scroll);
  panel.appendChild(
    make("p", "note", isTableArray ? "数组表在保存时整体重写，块内注释不会被保留。" : "留空的单元格写回时会省略该键。")
  );

  const blankRow = () => {
    const tr = make("tr");
    const td = make("td", "table-empty", "没有条目，点击「添加行」创建");
    td.colSpan = cols.length + 1;
    tr.appendChild(td);
    return tr;
  };

  const addRow = (item) => {
    const empty = tbody.querySelector("tr:not([data-row])");
    if (empty) empty.remove();
    const tr = make("tr");
    tr.dataset.row = "1";
    tr.dataset.keys = JSON.stringify(Object.keys(item || {}));
    for (const c of cols) {
      const td = make("td");
      const v = item ? item[c.key] : undefined;
      let input;
      if (c.type === "bool") {
        input = make("input");
        input.type = "checkbox";
        input.checked = !!v;
      } else if (c.type === "num") {
        input = make("input", "input mono");
        input.type = "number";
        input.step = "any";
        input.value = v === undefined || v === null ? "" : String(v);
      } else if (c.type === "json") {
        input = make("input", "input mono");
        input.type = "text";
        input.value = v === undefined ? "" : JSON.stringify(v);
      } else {
        input = make("input", "input");
        input.type = "text";
        input.value = v === undefined || v === null ? "" : String(v);
      }
      input.setAttribute("data-aot-key", c.key);
      input.setAttribute("data-aot-type", c.type);
      input.addEventListener("input", updateConfigDirty);
      input.addEventListener("change", updateConfigDirty);
      td.appendChild(input);
      tr.appendChild(td);
    }
    const tdAct = make("td", "col-act");
    const del = make("button", "btn btn-sm btn-danger", "删除");
    del.type = "button";
    del.addEventListener("click", () => {
      tr.remove();
      if (!tbody.querySelector("tr[data-row]")) tbody.appendChild(blankRow());
      updateConfigDirty();
    });
    tdAct.appendChild(del);
    tr.appendChild(tdAct);
    tbody.appendChild(tr);
    return tr;
  };

  for (const it of items) addRow(it);
  if (!items.length) tbody.appendChild(blankRow());
  addBtn.addEventListener("click", () => {
    const tr = addRow(null);
    const first = tr.querySelector("input");
    if (first) first.focus();
    updateConfigDirty();
  });

  const read = () => {
    const out = [];
    for (const tr of tbody.querySelectorAll("tr[data-row]")) {
      let orig = [];
      try {
        orig = JSON.parse(tr.dataset.keys || "[]");
      } catch {
        orig = [];
      }
      const o = {};
      for (const input of tr.querySelectorAll("[data-aot-key]")) {
        const k = input.getAttribute("data-aot-key");
        const t = input.getAttribute("data-aot-type");
        if (t === "bool") {
          if (input.checked || orig.includes(k)) o[k] = input.checked;
          continue;
        }
        const raw = String(input.value).trim();
        if (raw === "") {
          if (orig.includes(k)) o[k] = t === "num" ? 0 : t === "json" ? null : "";
          continue;
        }
        if (t === "num") {
          const n = Number(raw);
          if (!Number.isFinite(n)) throw new Error(`${k} 不是合法数字`);
          o[k] = n;
        } else if (t === "json") {
          try {
            o[k] = JSON.parse(raw);
          } catch (err) {
            throw new Error(`${k} 不是合法 JSON：${err.message}`);
          }
        } else o[k] = input.value;
      }
      out.push(o);
    }
    return out;
  };

  const field = {
    mode: isTableArray ? "arrays" : "values",
    table: isTableArray ? entry.table : entry.table,
    key: isTableArray ? null : entry.key,
    kind: "rows",
    model: items,
    read,
  };
  field.snap = () => JSON.stringify(read());
  return { panel, field };
}

/** 渲染表单：每个 [table] 一个面板，根表在最前 */
function renderConfigForm(data) {
  const wrap = $("set-groups");
  clearNode(wrap);
  cfgFields = [];
  const names = rawTableNames(data.raw);
  const entries = flattenConfig(data.parsed || {}, "", names, []);
  const panels = configPanels(entries);

  if (!panels.length) {
    wrap.appendChild(make("p", "note", "这个文件里没有可编辑的键，请用「原文」模式编辑。"));
    return;
  }

  for (const panel of panels) {
    const box = make("div", "panel set-group");
    const h2 = make("h2");
    h2.append(make("span", "", panel.title));
    if (panel.table) h2.appendChild(make("small", "", `[${panel.table}]`));
    box.appendChild(h2);
    const rows = make("div", "set-rows");
    for (const entry of panel.rows) {
      const built = buildValueRow(entry);
      rows.appendChild(built.row);
      cfgFields.push(built.field);
    }
    box.appendChild(rows);
    wrap.appendChild(box);
    for (const block of panel.blocks) {
      const built = buildRowsBlock(block);
      wrap.appendChild(built.panel);
      cfgFields.push(built.field);
    }
  }
}

/** 收集改动：只包含与当前值不同的项 */
function collectConfigPayload() {
  const values = [];
  const arrays = {};
  let hasArrays = false;
  for (const f of cfgFields) {
    const next = f.read();
    if (f.mode === "arrays") {
      if (!sameValue(next, f.model)) {
        arrays[f.table] = next;
        hasArrays = true;
      }
    } else if (!sameValue(next, f.model)) {
      values.push({ table: f.table, key: f.key, value: next });
    }
  }
  return { values, arrays: hasArrays ? arrays : undefined };
}

function cfgSnapshot() {
  const parts = [];
  for (const f of cfgFields) {
    let s;
    try {
      s = JSON.stringify(f.read());
    } catch {
      s = "\u0000invalid";
    }
    parts.push(`${f.mode}:${f.table}:${f.key}=${s}`);
  }
  return parts.join("\u0001") + "\u0002" + $("set-raw").value;
}

function updateConfigDirty() {
  const dirty = !!CFG.data && cfgSnapshot() !== CFG.snapshot;
  $("set-dirty").hidden = !dirty;
  return dirty;
}

function fillConfigEditor(data) {
  CFG.data = data;
  $("set-current").textContent = data.exists ? `${data.path}（${formatSize(data.raw.length)}）` : `${data.path}（文件不存在，保存后创建）`;
  $("set-raw").value = data.raw || "";
  renderConfigForm(data);
  CFG.snapshot = cfgSnapshot();
  updateConfigDirty();
  $("set-status").textContent = "";
  $("set-backups-file").textContent = cfgBaseName(data.path);
  renderConfigFiles();
}

async function openConfigFile(path) {
  const data = await api("GET", `/api/config?path=${encodeURIComponent(path)}`);
  CFG.path = path;
  fillConfigEditor(data);
  loadBackups().catch((err) => toastError(err.message));
}

async function loadConfigFiles(force) {
  if (force || !CFG.files.length) {
    const res = await api("GET", "/api/config/list");
    CFG.files = (res && res.files) || [];
    CFG.loaded = true;
  }
  if (!CFG.path || !CFG.files.some((f) => f.path === CFG.path)) {
    const first = CFG.files.find((f) => f.exists) || CFG.files[0];
    CFG.path = first ? first.path : "";
  }
  renderConfigFiles();
  return CFG.path;
}

async function loadSettings(force) {
  const path = await loadConfigFiles(force);
  if (force || !CFG.data || CFG.data.path !== path) await openConfigFile(path);
  else renderConfigFiles();
  $("set-status").textContent = "";
  loadBackups().catch((err) => toastError(err.message));
  loadNotice().catch((err) => toastError(`读取通告失败：${err.message}`));
}

function setSettingsMode(mode) {
  const formMode = mode === "form";
  $("set-form-wrap").hidden = !formMode;
  $("set-raw-wrap").hidden = formMode;
  $("set-mode-form").classList.toggle("is-active", formMode);
  $("set-mode-raw").classList.toggle("is-active", !formMode);
  $("set-mode-form").setAttribute("aria-pressed", String(formMode));
  $("set-mode-raw").setAttribute("aria-pressed", String(!formMode));
  CFG.mode = mode;
  updateConfigDirty();
}


/* ---------- 全站通告（data/notice.toml） ---------- */
const NOTICE_FIELDS = {
  enabled: "nt-enabled",
  id: "nt-id",
  level: "nt-level",
  title: "nt-title",
  text: "nt-text",
  link: "nt-link",
  linkText: "nt-linkText",
  dismissible: "nt-dismissible",
};

function fillNotice(data) {
  const d = data || {};
  for (const [key, id] of Object.entries(NOTICE_FIELDS)) {
    const el = $(id);
    if (!el) continue;
    if (el.type === "checkbox") el.checked = !!d[key];
    else el.value = d[key] === undefined || d[key] === null ? "" : String(d[key]);
  }
  renderNoticeState(d);
}

function renderNoticeState(d) {
  const badge = $("nt-state");
  if (!badge) return;
  const on = !!d.enabled && String(d.text || "").trim() !== "";
  badge.className = "badge " + (on ? (d.level === "danger" ? "badge-danger" : d.level === "warn" ? "badge-warn" : "badge-info") : "");
  badge.textContent = on ? "正在显示" : "未启用";
}

function collectNotice() {
  const out = {};
  for (const [key, id] of Object.entries(NOTICE_FIELDS)) {
    const el = $(id);
    if (!el) continue;
    out[key] = el.type === "checkbox" ? el.checked : el.value;
  }
  return out;
}

async function loadNotice(force) {
  if (STATE.notice && !force) {
    fillNotice(STATE.notice.data);
    return;
  }
  const res = await api("GET", "/api/notice");
  STATE.notice = res;
  fillNotice(res.data);
}

async function saveNotice() {
  const data = collectNotice();
  if (data.enabled && !String(data.text || "").trim()) {
    toastError("启用通告前请填写正文");
    $("nt-text").focus();
    return;
  }
  const body = { data };
  if (STATE.notice && STATE.notice.etag) body.etag = STATE.notice.etag;
  let res;
  try {
    res = await api("PUT", "/api/notice", body);
  } catch (err) {
    if (err instanceof ApiError && err.isConflict) {
      const choice = await conflictChoice({
        path: "data/notice.toml",
        localText: null,
        remoteText: (err.data && (err.data.current_raw || err.data.current_content)) || "",
        when: err.data && err.data.current_mtime,
      });
      if (choice === "reload") {
        await loadNotice(true);
        toastOk("已载入磁盘上的版本");
        return;
      }
      if (choice !== "overwrite") return;
      delete body.etag;
      try {
        res = await api("PUT", "/api/notice", body);
      } catch (err2) {
        toastError(err2 instanceof ApiError ? err2.message : `保存失败：${err2.message}`);
        return;
      }
    } else {
      toastError(err instanceof ApiError ? err.message : `保存失败：${err.message}`);
      return;
    }
  }
  STATE.notice = res;
  fillNotice(res.data);
  toastOk("通告已保存（本地预览会立即更新，线上需发布）");
}

async function loadBackups() {
  const tbody = $("set-backups");
  clearNode(tbody);
  const base = cfgBaseName(CFG.path);
  $("set-backups-file").textContent = base;
  if (!base) {
    tbody.appendChild(backupEmptyRow("先选择一个配置文件", 4));
    return;
  }
  const list = await api("GET", `/api/config/backups?file=${encodeURIComponent(base)}`);
  const items = Array.isArray(list) ? list : [];
  if (!items.length) {
    tbody.appendChild(backupEmptyRow("这个文件还没有备份，保存后会自动生成", 4));
    return;
  }
  items.sort((a, b) => String(b.name).localeCompare(String(a.name)));
  for (const item of items) {
    const tr = make("tr");
    tr.appendChild(make("td", "mono", item.name));
    tr.appendChild(make("td", "col-num num", formatSize(item.size)));
    tr.appendChild(make("td", "muted", formatTime(item.mtime)));
    const td = make("td", "col-act");
    const btn = make("button", "btn btn-sm", "恢复");
    btn.type = "button";
    btn.addEventListener("click", () => guard(() => restoreBackup(item.name), btn));
    td.appendChild(btn);
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

function backupEmptyRow(text, colSpan) {
  const tr = make("tr");
  const td = make("td", "table-empty", text);
  td.colSpan = colSpan;
  tr.appendChild(td);
  return tr;
}

async function restoreBackup(name) {
  const res = await confirmDialog(
    "恢复备份",
    `确定用备份 ${name} 覆盖当前 ${CFG.path} 吗？\n当前文件会先自动备份。`,
    { okText: "恢复", danger: true }
  );
  if (!res.ok) return;
  const out = await api("POST", "/api/config/restore", { name, path: CFG.path });
  toastOk(`已恢复 ${name}`);
  if (out && out.etag) CFG.data.etag = out.etag;
  const data = await api("GET", `/api/config?path=${encodeURIComponent(CFG.path)}`);
  fillConfigEditor(data);
  loadConfigFiles(true).catch(() => {});
  loadBackups().catch(() => {});
}

/** 保存当前配置文件：表单模式只提交改动的键，原文模式整文件提交。
 *  forceEtag: undefined = 用当前 etag；null = 不带 etag（覆盖外部改动）；字符串 = 用它 */
async function saveSettings(forceEtag) {
  if (!CFG.data) {
    toastInfo("请先选择一个配置文件");
    return;
  }
  const rawMode = CFG.mode === "raw";
  const payload = { path: CFG.path };
  const etag = forceEtag === undefined ? CFG.data.etag : forceEtag;
  if (etag) payload.etag = etag;
  if (rawMode) {
    payload.raw = $("set-raw").value;
    if (payload.raw === (CFG.data.raw || "")) {
      toastInfo("原文没有变化，无需保存");
      return;
    }
  } else {
    const changed = collectConfigPayload();
    if (!changed.values.length && !changed.arrays) {
      toastInfo("没有需要保存的改动");
      return;
    }
    payload.values = changed.values;
    if (changed.arrays) payload.arrays = changed.arrays;
  }

  const btn = $("set-save");
  btn.disabled = true;
  $("set-status").textContent = "保存中…";
  let res;
  try {
    res = await api("PUT", "/api/config", payload);
  } catch (err) {
    $("set-status").textContent = "";
    if (err instanceof ApiError && err.isConflict) {
      btn.disabled = false;
      const choice = await conflictChoice({
        path: CFG.path,
        localText: rawMode ? $("set-raw").value : null,
        remoteText: (err.data && (err.data.current_raw || err.data.current_content)) || "",
        when: err.data && err.data.current_mtime,
      });
      // 覆盖：不带 etag 重发，改动会应用到磁盘上的最新版本
      if (choice === "overwrite") await saveSettings(null);
      else if (choice === "reload") {
        toastOk("已载入磁盘上的版本");
        await loadSettings(true);
      }
      return;
    }
    toastError(err instanceof ApiError ? err.message : `保存失败：${err.message}`);
    return;
  } finally {
    btn.disabled = false;
  }

  if (res && res.etag) CFG.data.etag = res.etag;
  $("set-status").textContent = `已保存 ${new Date().toLocaleTimeString("zh-CN")}`;
  toastOk(res && res.backup ? `已保存 ${cfgBaseName(CFG.path)}（备份 ${res.backup}）` : `已保存 ${cfgBaseName(CFG.path)}`);
  // 用返回的 raw/parsed 重新渲染，表单与磁盘保持一致
  fillConfigEditor({
    path: CFG.path,
    raw: (res && res.raw) || "",
    parsed: (res && res.parsed) || {},
    etag: (res && res.etag) || CFG.data.etag,
    exists: true,
  });
  loadConfigFiles(true).catch(() => {});
  loadBackups().catch(() => {});
  refreshStatus().catch(() => {});
}

async function checkRawToml() {
  const raw = $("set-raw").value;
  const btn = $("set-check");
  btn.disabled = true;
  try {
    const res = await api("POST", "/api/config/validate", { raw });
    if (res && res.ok) toastOk("TOML 校验通过");
    else toastError((res && res.error) || "TOML 校验失败");
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `校验失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------
   11. 文件管理
   ------------------------------------------------------------ */
const treeLoaded = new Set();
let treeInFlight = false;

async function loadFiles(force) {
  const tree = $("file-tree");
  if (force) {
    treeLoaded.clear();
    clearNode(tree);
  }
  if (tree.childElementCount || treeInFlight) return;
  treeInFlight = true;
  const note = make("div", "tree-note", "加载中…");
  tree.appendChild(note);
  try {
    await loadDir("", tree, 0);
  } finally {
    note.remove();
    treeInFlight = false;
  }
}

async function loadDir(dir, container, depth) {
  const data = await api("GET", `/api/tree?dir=${encodeURIComponent(dir)}&depth=1`);
  treeLoaded.add(dir);
  const entries = (data && data.entries) || [];
  if (!entries.length) {
    container.appendChild(make("div", "tree-note", "（空目录）"));
    return;
  }
  for (const entry of entries) container.appendChild(treeRow(entry, depth));
}

function treeRow(entry, depth) {
  const node = make("div", "tree-node");
  const row = make("button", `tree-row ${entry.is_dir ? "is-dir" : ""}`);
  row.type = "button";
  row.title = entry.path;
  row.appendChild(make("span", "tw", entry.is_dir ? "▸" : ""));
  row.appendChild(make("span", "nm", entry.name));
  if (!entry.is_dir) row.appendChild(make("span", "sz", formatSize(entry.size)));
  node.appendChild(row);

  if (entry.is_dir) {
    const children = make("div", "tree-children");
    children.hidden = true;
    node.appendChild(children);
    row.addEventListener("click", async () => {
      const opening = children.hidden;
      children.hidden = !opening;
      row.querySelector(".tw").textContent = opening ? "▾" : "▸";
      if (opening && !treeLoaded.has(entry.path)) {
        children.appendChild(make("div", "tree-note", "加载中…"));
        try {
          clearNode(children);
          await loadDir(entry.path, children, depth + 1);
        } catch (err) {
          clearNode(children);
          children.appendChild(make("div", "tree-note", `加载失败：${err.message}`));
          toastError(err instanceof ApiError ? err.message : err.message);
        }
      }
    });
  } else {
    row.addEventListener("click", () => guard(() => openFile(entry.path)));
  }
  return node;
}

function markActiveTreeRow(path) {
  for (const row of document.querySelectorAll(".tree-row")) {
    row.classList.toggle("is-active", row.title === path);
  }
}

async function openFile(path, hit) {
  // 切到另一个文件前先把当前文件的改动存盘，避免直接丢编辑
  if (STATE.currentFile && STATE.currentFile.path !== path && updateFileDirty()) {
    await saveFile(undefined, { silent: true });
    if (updateFileDirty()) return;
  }
  const data = await api("GET", `/api/file?path=${encodeURIComponent(path)}`);
  STATE.currentFile = data;
  $("file-empty").hidden = true;
  $("file-path").textContent = data.path;
  markActiveTreeRow(path);

  const body = $("file-editor-body");
  const ta = $("file-content");
  const binaryBox = $("file-binary");

  if (data.binary) {
    showFileEditor(false);
    body.classList.remove("is-code");
    binaryBox.hidden = false;
    const link = $("file-binary-link");
    link.href = `/api/file/download?path=${encodeURIComponent(data.path)}`;
    link.textContent = `下载 ${data.path}（${formatSize(data.size)}）`;
    $("file-dirty").hidden = true;
    $("file-hit").hidden = true;
    return;
  }

  binaryBox.hidden = true;
  body.classList.add("is-code");
  const fileCm = ensureFileEditor();
  if (fileCm) fileCm.setOption("mode", modeForPath(data.path));
  editorSetText(ta, data.content || "");
  showFileEditor(true);
  STATE.fileSnapshot = editorText(ta);
  updateFileDirty();

  const banner = $("file-hit");
  if (hit && hit.line) {
    clearNode(banner);
    banner.hidden = false;
    const label = make("span", "", `搜索命中：第 ${hit.line} 行`);
    const text = make("span", "mono");
    const full = String(hit.text || "");
    const idx = full.toLowerCase().indexOf(String(hit.q || "").toLowerCase());
    if (idx >= 0 && hit.q) {
      text.append(
        document.createTextNode(full.slice(0, idx)),
        make("mark", "hl", full.slice(idx, idx + hit.q.length)),
        document.createTextNode(full.slice(idx + hit.q.length))
      );
    } else {
      text.textContent = full;
    }
    label.append(document.createTextNode(" "));
    banner.append(label, text);
    selectLine(ta, Number(hit.line));
  } else {
    banner.hidden = true;
  }
}

function updateFileDirty() {
  const ta = $("file-content");
  const dirty = !!STATE.currentFile && !STATE.currentFile.binary && editorText(ta) !== STATE.fileSnapshot;
  $("file-dirty").hidden = !dirty;
  return dirty;
}

async function saveFile(etagOverride, opts = {}) {
  const file = STATE.currentFile;
  if (!file) {
    toastInfo("请先选择一个文件");
    return;
  }
  if (file.binary) {
    toastInfo("二进制文件不可编辑");
    return;
  }
  const etag = etagOverride || file.etag;
  let res;
  try {
    res = await api("PUT", "/api/file", {
      path: file.path,
      content: editorText($("file-content")),
      etag,
      force: !!opts.force,
    });
  } catch (err) {
    if (err instanceof ApiError && err.isConflict) {
      const choice = await conflictChoice({
        path: file.path,
        localText: editorText($("file-content")),
        remoteText: (err.data && err.data.current_content) || "",
        when: err.data && err.data.current_mtime,
      });
      if (choice === "overwrite") {
        const nextEtag = err.data && err.data.current_etag;
        if (nextEtag) await saveFile(nextEtag, { ...opts, force: true });
        else {
          const fresh = await api("GET", `/api/file?path=${encodeURIComponent(file.path)}`);
          await saveFile(fresh.etag, { ...opts, force: true });
        }
      } else if (choice === "reload") {
        try {
          const fresh = await api("GET", `/api/file?path=${encodeURIComponent(file.path)}`);
          STATE.currentFile = fresh;
          editorSetText($("file-content"), fresh.content || "");
          STATE.fileSnapshot = editorText($("file-content"));
          updateFileDirty();
          toastOk("已载入磁盘上的版本");
        } catch (e2) {
          toastError(e2 instanceof ApiError ? e2.message : `载入失败：${e2.message}`);
        }
      }
      return;
    }
    toastError(err instanceof ApiError ? err.message : `保存失败：${err.message}`);
    return;
  }
  file.etag = res && res.etag ? res.etag : file.etag;
  if (res && res.mtime) file.mtime = res.mtime;
  STATE.fileSnapshot = editorText($("file-content"));
  updateFileDirty();
  if (!opts.silent) {
    toastOk(res && res.backup ? `已保存 ${file.path}（被覆盖的磁盘版本已备份为 ${res.backup}）` : `已保存 ${file.path}`);
  }
}

async function newFileDialog() {
  const res = await askDialog({
    title: "新建文件",
    text: "填写仓库相对路径，父目录会自动创建。",
    input: { label: "路径", value: "content/posts/", placeholder: "content/posts/新文章.md" },
    okText: "创建",
  });
  if (!res.ok) return;
  const path = res.value.trim().replace(/^\/+/, "");
  if (!path || path.endsWith("/")) {
    toastError("请填写完整的文件路径");
    return;
  }
  try {
    await api("POST", "/api/file/new", { path, content: "" });
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `创建失败：${err.message}`);
    return;
  }
  toastOk(`已创建 ${path}`);
  await loadFiles(true);
  await openFile(path);
}

async function renameFileDialog() {
  const file = STATE.currentFile;
  if (!file) {
    toastInfo("请先选择一个文件");
    return;
  }
  const res = await askDialog({
    title: "重命名 / 移动",
    text: `当前路径：${file.path}`,
    input: { label: "新路径", value: file.path },
    okText: "重命名",
  });
  if (!res.ok) return;
  const to = res.value.trim().replace(/^\/+/, "");
  if (!to || to === file.path) return;
  if (!file.binary && updateFileDirty()) {
    await saveFile(undefined, { silent: true });
    if (updateFileDirty()) return;
  }
  try {
    await api("POST", "/api/file/rename", { from: file.path, to });
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `重命名失败：${err.message}`);
    return;
  }
  renamePostDraft(file.path, to);
  toastOk(`已重命名为 ${to}`);
  STATE.currentFile = null;
  await loadFiles(true);
  await openFile(to);
}

async function deleteFileDialog() {
  const file = STATE.currentFile;
  if (!file) {
    toastInfo("请先选择一个文件");
    return;
  }
  const res = await confirmDialog("删除文件", `确定删除 ${file.path} 吗？\n文件会移入回收站，不会永久删除。`, {
    okText: "删除",
    danger: true,
  });
  if (!res.ok) return;
  try {
    const out = await api("POST", "/api/file/delete", { path: file.path });
    toastOk(`已移入回收站：${(out && out.trashed) || file.path}`);
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `删除失败：${err.message}`);
    return;
  }
  clearPostDraft(file.path);
  STATE.currentFile = null;
  showFileEditor(false);
  $("file-binary").hidden = true;
  $("file-empty").hidden = false;
  $("file-editor-body").classList.remove("is-code");
  $("file-path").textContent = "未选择文件";
  $("file-dirty").hidden = true;
  $("file-hit").hidden = true;
  await loadFiles(true);
}

function downloadCurrentFile() {
  const file = STATE.currentFile;
  if (!file) {
    toastInfo("请先选择一个文件");
    return;
  }
  const a = make("a");
  a.href = `/api/file/download?path=${encodeURIComponent(file.path)}`;
  a.download = file.path.split("/").pop();
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function runSearch() {
  const q = $("file-search").value.trim();
  if (!q) {
    toastInfo("请输入要搜索的文本");
    return;
  }
  const list = $("file-results-list");
  clearNode(list);
  $("file-results-count").textContent = "搜索中…";
  $("file-tree").hidden = true;
  $("file-results").hidden = false;
  let data;
  try {
    data = await api("GET", `/api/search?q=${encodeURIComponent(q)}&limit=50`);
  } catch (err) {
    $("file-results-count").textContent = "";
    toastError(err instanceof ApiError ? err.message : `搜索失败：${err.message}`);
    return;
  }
  const hits = (data && data.hits) || [];
  $("file-results-count").textContent = `命中 ${hits.length} 处${hits.length >= 50 ? "（仅显示前 50）" : ""}`;
  if (!hits.length) {
    const li = make("li");
    li.appendChild(make("div", "list-empty", `没有找到包含「${q}」的文本`));
    list.appendChild(li);
    return;
  }
  for (const hit of hits) {
    const li = make("li");
    const btn = make("button", "result-item");
    btn.type = "button";
    btn.appendChild(make("span", "result-path", `${hit.path}:${hit.line}`));
    const text = String(hit.text || "").trim();
    const lower = text.toLowerCase();
    const idx = q ? lower.indexOf(q.toLowerCase()) : -1;
    const line = make("span", "result-text");
    if (idx >= 0) {
      line.append(
        document.createTextNode(text.slice(0, idx)),
        make("mark", "hl", text.slice(idx, idx + q.length)),
        document.createTextNode(text.slice(idx + q.length))
      );
    } else {
      line.textContent = text;
    }
    btn.appendChild(line);
    btn.addEventListener("click", () => guard(() => openFile(hit.path, { line: hit.line, text, q })));
    li.appendChild(btn);
    list.appendChild(li);
  }
}

function closeSearchResults() {
  $("file-results").hidden = true;
  $("file-tree").hidden = false;
}

/* ------------------------------------------------------------
   12. 预览
   ------------------------------------------------------------ */
/* hugo server 在 running=true 后约 1 秒才真正绑端口；过早给 iframe 设 src
   会留下 chrome-error 页，且 dataset.src 守卫会阻止重设。先用 no-cors fetch
   探测端口可达，再设 src；轮询会在下一拍重试直到成功。 */
async function setPreviewFrame(url) {
  const frame = $("pv-frame");
  if (frame.dataset.src === url) return;
  let ok = false;
  try {
    await fetch(url, { method: "GET", mode: "no-cors", cache: "no-store" });
    ok = true;
  } catch (err) {
    ok = false;
  }
  if (!ok) return;
  frame.src = url;
  frame.dataset.src = url;
}

function syncPreviewPane() {
  const pv = STATE.preview || {};
  const status = $("pv-status");
  status.textContent = pv.running ? `运行中 · ${pv.url || "http://127.0.0.1:1313/"}` : "已停止";
  status.classList.toggle("muted", !pv.running);
  $("pv-start").disabled = !!pv.running;
  $("pv-stop").disabled = !pv.running;
  const open = $("pv-open");
  const frame = $("pv-frame");
  const hint = $("pv-frame-hint");
  if (pv.running && pv.url) {
    open.href = pv.url;
    open.hidden = false;
    setPreviewFrame(pv.url);
    hint.hidden = true;
  } else {
    open.hidden = true;
    if (frame.dataset.src) {
      frame.src = "about:blank";
      frame.dataset.src = "";
    }
    hint.hidden = false;
  }
}

async function loadPreview() {
  let st;
  try {
    st = await api("GET", "/api/preview/status");
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `读取预览状态失败：${err.message}`);
    return;
  }
  STATE.preview = { running: !!st.running, url: st.url || "" };
  if (STATE.status) STATE.status.preview = STATE.preview;
  renderPreviewLog(st.log || []);
  syncPreviewPane();
  startPreviewPolling();
}

function renderPreviewLog(lines) {
  const pre = $("pv-log");
  clearNode(pre);
  if (!lines.length) {
    pre.textContent = "（暂无日志）";
    return;
  }
  pre.textContent = lines.join("\n");
  pre.scrollTop = pre.scrollHeight;
}

function startPreviewPolling() {
  stopPreviewPolling();
  STATE.previewTimer = setInterval(() => {
    if (STATE.route !== "preview") {
      stopPreviewPolling();
      return;
    }
    api("GET", "/api/preview/status")
      .then((st) => {
        const wasRunning = STATE.preview.running;
        STATE.preview = { running: !!st.running, url: st.url || "" };
        renderPreviewLog(st.log || []);
        syncPreviewPane();
        if (wasRunning && !st.running) {
          const btn = $("st-preview");
          btn.textContent = "预览：已停止";
          btn.classList.add("btn-primary");
        }
      })
      .catch(() => {});
  }, 2000);
}

function stopPreviewPolling() {
  if (STATE.previewTimer) {
    clearInterval(STATE.previewTimer);
    STATE.previewTimer = null;
  }
}

async function startPreview() {
  const btn = $("pv-start");
  btn.disabled = true;
  try {
    const res = await api("POST", "/api/preview/start");
    STATE.preview = { running: !!res.running, url: (res && res.url) || "" };
    if (!res || !res.running) {
      toastError((res && res.error) || "预览启动失败");
      await loadPreview();
      refreshStatus().catch(() => {});
      return;
    }
    toastOk(`预览已启动：${STATE.preview.url}`);
    await loadPreview();
    refreshStatus().catch(() => {});
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `启动失败：${err.message}`);
    btn.disabled = false;
  }
}

async function stopPreview() {
  const btn = $("pv-stop");
  btn.disabled = true;
  try {
    const res = await api("POST", "/api/preview/stop");
    STATE.preview = { running: !!res.running, url: res.url || STATE.preview.url };
    toastOk("预览已停止");
    await loadPreview();
    refreshStatus().catch(() => {});
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `停止失败：${err.message}`);
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------
   13. 发布 / 任务轮询
   ------------------------------------------------------------ */
const JOB_STATE_TEXT = {
  running: "运行中",
  done: "完成",
  failed: "失败",
  conflict: "冲突",
  canceled: "已取消",
};
const JOB_STATE_CLASS = {
  running: "badge badge-info",
  done: "badge badge-ok",
  failed: "badge badge-danger",
  conflict: "badge badge-warn",
  canceled: "badge",
};

function logLineClass(line) {
  const m = /^\[([A-Z]+)\]/.exec(line);
  if (!m) return "l-dim";
  switch (m[1]) {
    case "STATUS":
      return "l-status";
    case "OK":
      return "l-ok";
    case "URL":
      return "l-url";
    case "WARN":
      return "l-warn";
    case "ERROR":
    case "HINT":
      return "l-err";
    case "INFO":
      return "l-info";
    default:
      return "l-dim";
  }
}

function appendLog(pre, lines) {
  const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
  for (const line of lines) {
    const span = make("span", logLineClass(line));
    span.textContent = line + "\n";
    pre.appendChild(span);
  }
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}

function setJobState(state, rc) {
  const badge = $("pub-state");
  badge.className = JOB_STATE_CLASS[state] || "badge";
  badge.textContent = state === "running" ? "运行中" : `${JOB_STATE_TEXT[state] || state}${rc === undefined || rc === null ? "" : ` · rc=${rc}`}`;
}

function publishOptions(mode) {
  const scope = document.querySelector('input[name="pub-scope"]:checked');
  return {
    message: $("pub-message").value.trim() || "Update",
    scope: scope ? scope.value : "posts",
    skip_build: $("pub-skip-build").checked,
    force_build: $("pub-force-build").checked,
    include_submodule: $("pub-submodule").checked,
    dry_run: $("pub-dry-run").checked,
    mode: mode || "normal",
  };
}

async function startPublishJob(kind, mode) {
  if (STATE.job && STATE.job.running) {
    toastInfo("已有任务在运行，请先取消或等待结束");
    return;
  }
  // 发布前：未保存的编辑先落盘，别把旧文件推上去
  if (!(await flushPendingEdits())) return;
  // 正文为空的文章发出去只会显示标题，先提醒
  if (kind === "publish") {
    const posts = await api("GET", "/api/posts");
    const empties = (Array.isArray(posts) ? posts : []).filter((p) => p && !p.draft && !Number(p.wordcount));
    if (empties.length) {
      const res = await confirmDialog(
        "有文章没有正文",
        "以下文章正文是空的，发布后文章页只显示标题：\n\n" +
          empties.map((p) => "· " + (p.title || p.path)).join("\n") +
          "\n\n确定继续发布吗？",
        { okText: "仍然发布" }
      );
      if (!res.ok) return;
    }
  }
  const pre = $("pub-log");
  clearNode(pre);
  $("pub-done").hidden = true;
  $("pub-hint").hidden = true;
  setJobState("running");
  $("pub-cancel").hidden = false;

  let res;
  try {
    res =
      kind === "test-remote"
        ? await api("POST", "/api/job/test-remote")
        : await api("POST", "/api/job/publish", publishOptions(mode));
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `启动任务失败：${err.message}`);
    setJobState("failed", null);
    $("pub-cancel").hidden = true;
    return;
  }
  const jobId = res && res.id;
  if (!jobId) {
    toastError("后端未返回任务 ID");
    setJobState("failed", null);
    $("pub-cancel").hidden = true;
    return;
  }
  STATE.job = { id: jobId, running: true };
  appendLog(pre, [`[STATUS] 任务已启动（${kind}${mode ? " / " + mode : ""}）id=${jobId}`]);

  let offset = 0;
  let final = null;
  while (STATE.job && STATE.job.id === jobId && STATE.job.running) {
    let data;
    try {
      data = await api("GET", `/api/job/${encodeURIComponent(jobId)}?offset=${offset}`);
    } catch (err) {
      appendLog(pre, [`[ERROR] 读取任务日志失败：${err.message}`]);
      break;
    }
    if (Array.isArray(data.lines) && data.lines.length) appendLog(pre, data.lines);
    offset = typeof data.next_offset === "number" ? data.next_offset : offset + (data.lines || []).length;
    if (data.state !== "running") {
      final = data;
      STATE.job.running = false;
      break;
    }
    await sleep(600);
  }

  $("pub-cancel").hidden = true;
  if (!final) {
    setJobState("failed", null);
    showDoneNote(false, "任务中断：未能读取最终状态");
    return;
  }
  setJobState(final.state, final.rc);
  STATE.job = { id: jobId, running: false };

  if (final.state === "done") {
    const dryRun = $("pub-dry-run").checked && kind === "publish" && mode !== "force";
    if (dryRun) {
      showDoneNote(true, "演练完成：没有推送任何内容到远端。取消「演练模式」即可正式发布。");
    } else {
      const note = showDoneNote(true, "Cloudflare Pages 构建中，约 1-2 分钟");
      if (STATE.siteUrl) {
        const a = make("a", "link", STATE.siteUrl);
        a.href = STATE.siteUrl;
        a.target = "_blank";
        a.rel = "noopener";
        note.appendChild(a);
      }
    }
    toastOk("任务完成");
    refreshStatus().catch(() => {});
  } else if (final.state === "conflict") {
    const hint = $("pub-hint");
    clearNode(hint);
    hint.hidden = false;
    hint.append(
      make("strong", "", "推送被拒绝：远端有本地没有的提交。"),
      make("span", "", "先点「拉取合并」把远端提交合到本地再发布；确认要丢弃远端历史时，勾选「确认强制推送」后点「强制推送」。")
    );
    showDoneNote(false, `任务结束（conflict，rc=${final.rc}）`);
    toastError("推送冲突，需要处理远端提交");
  } else if (final.state === "canceled") {
    showDoneNote(false, "任务已取消");
    toastInfo("任务已取消");
  } else {
    showDoneNote(false, `任务失败（${final.state}，rc=${final.rc}）`);
    toastError(`任务失败（rc=${final.rc}）`);
  }
}

function showDoneNote(ok, text) {
  const note = $("pub-done");
  clearNode(note);
  note.className = ok ? "done-note" : "done-note is-error";
  note.hidden = false;
  note.appendChild(make("div", "", text));
  return note;
}

async function cancelJob() {
  if (!STATE.job || !STATE.job.running) {
    toastInfo("当前没有运行中的任务");
    return;
  }
  try {
    await api("POST", `/api/job/${encodeURIComponent(STATE.job.id)}/cancel`);
    toastInfo("已发送取消请求");
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `取消失败：${err.message}`);
  }
}

async function forcePush() {
  if (!$("pub-confirm-force").checked) {
    toastError("请先勾选「确认强制推送」");
    $("pub-confirm-force").focus();
    return;
  }
  const res = await confirmDialog(
    "强制推送",
    "强制推送会用本地历史覆盖远端 master，远端上多出的提交会丢失。\n确定继续吗？",
    { okText: "强制推送", danger: true }
  );
  if (!res.ok) return;
  await startPublishJob("publish", "force");
}

function loadPublish() {
  const pre = $("pub-log");
  if (!pre.textContent.trim()) pre.textContent = "（尚未运行任务）\n";
  if (!STATE.job) {
    const badge = $("pub-state");
    badge.className = "badge";
    badge.textContent = "空闲";
  }
}

/* ------------------------------------------------------------
   14. Git
   ------------------------------------------------------------ */
function xyClass(xy) {
  const s = String(xy || "");
  if (s.includes("D")) return "xy xy-del";
  if (s.includes("?") || s.includes("A")) return "xy xy-new";
  if (s.includes("M") || s.includes("R") || s.includes("C")) return "xy xy-mod";
  return "xy";
}

function renderDiff(pre, text) {
  clearNode(pre);
  if (!text || !String(text).trim()) {
    pre.appendChild(make("span", "l-dim", "（无差异内容）\n"));
    return;
  }
  for (const line of String(text).split("\n")) {
    let cls = "";
    if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff ") || line.startsWith("index "))
      cls = "head";
    else if (line.startsWith("@@")) cls = "hunk";
    else if (line.startsWith("+")) cls = "add";
    else if (line.startsWith("-")) cls = "del";
    const span = make("span", cls);
    span.textContent = line + "\n";
    pre.appendChild(span);
  }
  pre.scrollTop = 0;
}

async function loadGit() {
  const [st, log] = await Promise.all([
    api("GET", "/api/status"),
    api("GET", "/api/git/log?limit=20").catch(() => []),
  ]);
  STATE.status = st;
  const dirty = Array.isArray(st.dirty) ? st.dirty : [];
  $("git-sub").textContent = `分支 ${st.branch || "—"} · 领先 ${
    st.ahead == null ? "未知" : st.ahead
  } · 落后 ${st.behind == null ? "未知" : st.behind}`;
  $("git-dirty-count").textContent = String(dirty.length);

  const tbody = $("git-dirty");
  clearNode(tbody);
  if (!dirty.length) {
    const tr = make("tr");
    const td = make("td", "table-empty", "工作区干净，没有未提交的变更");
    td.colSpan = 3;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
  for (const item of dirty) {
    const tr = make("tr");
    const tdXy = make("td");
    tdXy.appendChild(make("span", xyClass(item.xy), (item.xy || "").trim() || "??"));
    tr.appendChild(tdXy);
    tr.appendChild(make("td", "mono", item.path));
    const tdAct = make("td", "col-act");
    const btn = make("button", "btn btn-sm btn-danger", "回滚");
    btn.type = "button";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      guard(() => restoreFile(item.path), btn);
    });
    tdAct.appendChild(btn);
    tr.appendChild(tdAct);
    tr.addEventListener("click", () => {
      for (const other of tbody.querySelectorAll("tr")) other.classList.remove("is-selected");
      tr.classList.add("is-selected");
      guard(() => showDiff(item.path));
    });
    tbody.appendChild(tr);
  }

  const ul = $("git-commits");
  clearNode(ul);
  const commits = Array.isArray(log) ? log : [];
  if (!commits.length) {
    const li = make("li");
    li.appendChild(make("div", "table-empty", "暂无提交记录"));
    ul.appendChild(li);
  }
  for (const c of commits) {
    const li = make("li");
    const btn = make("button", "commit-btn");
    btn.type = "button";
    btn.append(
      make("span", "hash", c.hash || ""),
      make("span", "subj", c.subject || "(无提交信息)"),
      make("span", "when", (c.date || "").slice(0, 16))
    );
    btn.addEventListener("click", () => guard(() => toggleCommitShow(li, btn, c.hash)));
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

async function showDiff(path) {
  const panel = $("git-diff-panel");
  const pre = $("git-diff");
  $("git-diff-path").textContent = path;
  panel.hidden = false;
  clearNode(pre);
  pre.appendChild(make("span", "l-dim", "加载中…\n"));
  const data = await api("GET", `/api/git/diff?path=${encodeURIComponent(path)}&staged=0`);
  renderDiff(pre, data && data.diff ? data.diff : "");
  panel.scrollIntoView({ block: "nearest" });
}

async function toggleCommitShow(li, btn, rev) {
  const existing = li.querySelector(".commit-show");
  if (existing) {
    existing.remove();
    return;
  }
  const pre = make("pre", "log commit-show");
  pre.appendChild(make("span", "l-dim", "加载中…\n"));
  li.appendChild(pre);
  const data = await api("GET", `/api/git/show?rev=${encodeURIComponent(rev)}`);
  clearNode(pre);
  const text = (data && data.text) || "";
  if (!text.trim()) {
    pre.appendChild(make("span", "l-dim", "（无输出）\n"));
    return;
  }
  for (const line of text.split("\n")) {
    let cls = "";
    if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff ") || line.startsWith("index "))
      cls = "head";
    else if (line.startsWith("@@")) cls = "hunk";
    else if (line.startsWith("+")) cls = "add";
    else if (line.startsWith("-")) cls = "del";
    else if (/^commit |^Author:|^Date:/.test(line)) cls = "l-status";
    const span = make("span", cls);
    span.textContent = line + "\n";
    pre.appendChild(span);
  }
}

async function restoreFile(path) {
  const res = await confirmDialog(
    "回滚文件",
    `确定丢弃 ${path} 的本地改动吗？\n该操作不可撤销，文件会恢复到最近一次提交的状态。`,
    { okText: "回滚", danger: true }
  );
  if (!res.ok) return;
  try {
    await api("POST", "/api/git/restore", { path });
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `回滚失败：${err.message}`);
    return;
  }
  toastOk(`已回滚 ${path}`);
  $("git-diff-panel").hidden = true;
  // 回滚的是正在编辑的文件：丢掉旧草稿并重新载入，免得自动保存把回滚内容又覆盖回去
  clearPostDraft(path);
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (STATE.currentPost && STATE.currentPost.path === path) {
    STATE.currentPost = null;
    await openPost(path).catch(() => {});
  }
  if (STATE.currentFile && STATE.currentFile.path === path) {
    STATE.currentFile = null;
    await openFile(path).catch(() => {});
  }
  await loadGit();
  refreshStatus().catch(() => {});
}

/* ------------------------------------------------------------
   15. 事件绑定与启动
   ------------------------------------------------------------ */
function bindEvents() {
  window.addEventListener("hashchange", applyRoute);
  $("st-refresh").addEventListener("click", () =>
    guard(async () => {
      await refreshStatus();
      // 文章/文件列表有缓存：显式重读，否则删掉的外部文件会继续留在列表里
      if (STATE.route === "posts") await reloadPosts();
      else if (STATE.route === "fragments") await loadFragments(true);
      else if (STATE.route === "files") await loadFiles(true);
      else await loadRoute(STATE.route);
      toastOk("已刷新");
    })
  );
  $("st-preview").addEventListener("click", togglePreviewFromBar);

  /* --- 仪表盘 --- */
  $("q-new-post").addEventListener("click", () => go("posts", newPostDialog));
  $("q-build-check").addEventListener("click", () => {
    go("publish", () => {
      $("pub-dry-run").checked = true;
      $("pub-skip-build").checked = false;
      return startPublishJob("publish", "normal");
    });
  });
  $("q-preview").addEventListener("click", () =>
    go("preview", async () => {
      if (!STATE.preview.running) await startPreview();
    })
  );

  /* --- 文章 --- */
  $("post-form").addEventListener("submit", (e) => {
    e.preventDefault();
    guard(() => savePost());
  });
  $("post-search").addEventListener("input", renderPostList);
  $("post-drafts-only").addEventListener("change", renderPostList);
  $("post-new").addEventListener("click", () => guard(newPostDialog));
  $("post-save").addEventListener("click", () => guard(() => savePost()));
  $("post-delete").addEventListener("click", () => guard(deleteCurrentPost));
  $("post-copy-path").addEventListener("click", () => guard(copyCurrentPath));
  $("post-upload").addEventListener("click", () => $("post-file").click());
  $("post-dirty").addEventListener("click", () => {
    if (STATE.postConflict) guard(showPostConflictDiff);
  });
  $("pc-diff").addEventListener("click", () => guard(showPostConflictDiff));
  $("pc-reload").addEventListener("click", () => guard(() => resolvePostConflict("reload")));
  $("pc-copy").addEventListener("click", () => guard(() => resolvePostConflict("copy")));
  $("pc-overwrite").addEventListener("click", () => guard(() => resolvePostConflict("overwrite")));
  $("post-file").addEventListener("change", (e) => {
    guard(() => uploadFiles(e.target.files, $("post-body")));
    e.target.value = "";
  });

  const body = $("post-body");
  body.addEventListener("input", onPostBodyEdited);
  for (const id of ["pm-title", "pm-date", "pm-weight", "pm-author", "pm-tags", "pm-categories", "pm-description"]) {
    $(id).addEventListener("input", onPostMetaEdited);
  }
  $("pm-draft").addEventListener("change", onPostMetaEdited);

  // 切走标签页/最小化/关页面：同步写一份本机草稿，能连上后端就顺手自动保存
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      saveDraftNow();
      if (STATE.route === "posts" && STATE.currentPost && !STATE.postConflict && updatePostDirty()) {
        clearTimeout(autosaveTimer);
        autosaveTimer = null;
        runAutosave();
      }
      return;
    }
    // 切回页面：先看看磁盘上的文章有没有被外部改过
    checkPostExternalChange();
  });
  window.addEventListener("pagehide", saveDraftNow);
  window.addEventListener("focus", () => {
    if (STATE.route === "posts") checkPostExternalChange();
  });
  // 每 5 秒轻量探测一次当前文章的 etag（只读，几乎零开销）
  setInterval(() => {
    if (STATE.route === "posts") checkPostExternalChange();
  }, 5000);

  /* Markdown 工具栏：作用于 CodeMirror 选区 */
  $("md-toolbar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-md]");
    if (!btn) return;
    ensurePostEditor();
    if (CM_EDITORS.post) mdAction(btn.dataset.md, CM_EDITORS.post);
  });

  /* 图片拖放：CM 未加载时兜底到 textarea（加载后由包装元素接管） */
  bindPostDropTarget(body);

  /* --- 片语 --- */
  $("fr-new").addEventListener("click", () => guard(() => promptOpenFragment(null)));
  $("fr-cancel").addEventListener("click", () => closeFragmentComposer());
  $("fr-submit").addEventListener("click", () => guard(submitFragment));
  $("fr-editor").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      guard(submitFragment);
    }
  }, true);

  /* --- 设置 --- */
  $("set-mode-form").addEventListener("click", () => setSettingsMode("form"));
  $("set-mode-raw").addEventListener("click", () => {
    setSettingsMode("raw");
    if (CFG.data && !$("set-raw").value.trim()) $("set-raw").value = CFG.data.raw || "";
  });
  $("set-files-refresh").addEventListener("click", () => guard(() => loadConfigFiles(true)));
  $("set-check").addEventListener("click", checkRawToml);
  $("set-save").addEventListener("click", () => guard(() => saveSettings()));
  $("set-reload").addEventListener("click", () => guard(() => loadSettings(true)));
  $("set-backups-refresh").addEventListener("click", () => guard(loadBackups));
  $("set-raw").addEventListener("input", updateConfigDirty);
  $("nt-save").addEventListener("click", () => guard(saveNotice));
  $("nt-enabled").addEventListener("change", () => renderNoticeState(collectNotice()));
  $("nt-level").addEventListener("change", () => renderNoticeState(collectNotice()));
  $("nt-text").addEventListener("input", () => renderNoticeState(collectNotice()));
  $("nt-reload").addEventListener("click", () => guard(() => loadNotice(true)));
  $("nt-preview").addEventListener("click", () =>
    guard(async () => {
      if (!STATE.preview.running) await startPreview();
      window.open(STATE.preview.url || "http://127.0.0.1:1313/", "_blank", "noopener");
    })
  );

  /* --- 文件 --- */
  $("file-search-btn").addEventListener("click", () => guard(runSearch));
  $("file-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      guard(runSearch);
    }
  });
  $("file-results-close").addEventListener("click", closeSearchResults);
  $("file-save").addEventListener("click", () => guard(() => saveFile()));
  $("file-new").addEventListener("click", () => guard(newFileDialog));
  $("file-rename").addEventListener("click", () => guard(renameFileDialog));
  $("file-delete").addEventListener("click", () => guard(deleteFileDialog));
  $("file-download").addEventListener("click", downloadCurrentFile);
  $("file-upload").addEventListener("click", () => $("file-input").click());
  $("file-input").addEventListener("change", (e) => {
    guard(() => uploadFiles(e.target.files));
    e.target.value = "";
  });
  $("file-content").addEventListener("input", updateFileDirty);

  /* --- 预览 --- */
  $("pv-start").addEventListener("click", startPreview);
  $("pv-stop").addEventListener("click", stopPreview);

  /* --- 发布 --- */
  $("pub-start").addEventListener("click", () => guard(() => startPublishJob("publish", "normal")));
  $("pub-test").addEventListener("click", () => guard(() => startPublishJob("test-remote", "")));
  $("pub-pull").addEventListener("click", () => guard(() => startPublishJob("publish", "pull-rebase")));
  $("pub-force").addEventListener("click", () => guard(forcePush));
  $("pub-cancel").addEventListener("click", () => guard(cancelJob));

  /* --- Git --- */
  $("git-refresh").addEventListener("click", () => guard(loadGit));
  $("git-diff-close").addEventListener("click", () => {
    $("git-diff-panel").hidden = true;
    for (const tr of $("git-dirty").querySelectorAll("tr")) tr.classList.remove("is-selected");
  });

  /* --- 全局快捷键与离开提醒 --- */
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === "s") {
      if (STATE.route === "posts" && STATE.currentPost) {
        e.preventDefault();
        guard(() => savePost());
      } else if (STATE.route === "files" && STATE.currentFile) {
        e.preventDefault();
        guard(() => saveFile());
      } else if (STATE.route === "fragments" && !$("fr-composer").hidden) {
        e.preventDefault();
        guard(submitFragment);
      } else if (STATE.route === "settings") {
        e.preventDefault();
        guard(() => saveSettings());
      }
    }
  });

  window.addEventListener("beforeunload", (e) => {
    const cfgDirty = STATE.route === "settings" && updateConfigDirty();
    const fragDirty = STATE.route === "fragments" && fragComposerDirty();
    if (updatePostDirty() || updateFileDirty() || cfgDirty || fragDirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

async function boot() {
  bindEvents();
  if (!location.hash) location.hash = "#/dashboard";
  setSettingsMode("form");
  try {
    await refreshStatus();
  } catch (err) {
    toastError(err instanceof ApiError ? err.message : `读取状态失败：${err.message}`, 0);
    $("st-branch").textContent = "未连接";
  }
  applyRoute();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => guard(boot));
else guard(boot);
