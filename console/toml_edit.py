"""config/_default/*.toml 的“按表定位、只改值”行编辑器 + 校验。

设计目标：保住文件里的注释与排版。做法是绝不整体重生成，
只定位 `[table]` 范围与 `key =` 行，替换 `=` 之后的值字面量，
并保留该行的行尾注释。

支持的值：bool / int / float / str / list（可嵌套，含内联表 dict）。

已知代价：set_table_array() 会重写所有 [[table]] 块，块内部的
注释会丢失；数组语义未变化时原样返回，不产生任何 churn。
"""

from __future__ import annotations

import re
import tomllib

__all__ = [
    "find_table",
    "find_key",
    "set_value",
    "set_array",
    "set_table_array",
    "norm_value",
    "check",
    "TomlEditError",
]


class TomlEditError(Exception):
    """编辑失败（例如表/键定位不到且无法插入）。"""


_HEADER_RE = re.compile(r"^\s*\[\[?\s*(.+?)\s*\]\]?\s*(?:#.*)?$")


def _split_lines(text: str) -> list[str]:
    return text.split("\n")


def _join(lines: list[str]) -> str:
    return "\n".join(lines)


def _table_header_name(line: str) -> str | None:
    """返回表头的表名；`[[a.b]]` 也返回 'a.b'；非表头行返回 None。"""
    m = _HEADER_RE.match(line)
    if not m:
        return None
    name = m.group(1).strip()
    # 去掉可能的引号段（['a'.b] 这类罕见写法不在支持范围）
    return name


def _is_header(line: str) -> bool:
    return _table_header_name(line) is not None


def find_table(text: str, table: str) -> tuple[int, int] | None:
    """返回 (header_line, end_line_exclusive)。

    table='' 表示根表（首个 [ 或 [[ 之前）；
    'params.waline' 匹配 ^\\[\\s*params\\.waline\\s*\\]\\s*$。
    end = 下一个表头行；缺表返回 None。
    """
    lines = _split_lines(text)

    if table == "":
        end = len(lines)
        for i, ln in enumerate(lines):
            if _is_header(ln):
                end = i
                break
        return 0, end

    pat = re.compile(r"^\s*\[\s*" + re.escape(table) + r"\s*\]\s*(?:#.*)?$")
    for i, ln in enumerate(lines):
        if pat.match(ln):
            end = len(lines)
            for j in range(i + 1, len(lines)):
                if _is_header(lines[j]):
                    end = j
                    break
            return i, end
    return None


def _strip_trailing_comment(s: str) -> tuple[str, str]:
    """把 `值  # 注释` 拆成 (值, '  # 注释')，引号感知。"""
    quote = ""
    i = 0
    while i < len(s):
        ch = s[i]
        if quote:
            if ch == "\\" and quote == '"':
                i += 2
                continue
            if ch == quote:
                quote = ""
        elif ch in "\"'":
            quote = ch
        elif ch == "#":
            return s[:i].rstrip(), s[i:]
        i += 1
    return s.rstrip(), ""


def _value_span(lines: list[str], start: int) -> int:
    """逻辑值结束行（exclusive）。处理多行数组/内联表：中括号不平衡则续行。"""
    depth = 0
    quote = ""
    for i in range(start, len(lines)):
        s = lines[i]
        j = 0
        while j < len(s):
            ch = s[j]
            if quote:
                if ch == "\\" and quote == '"':
                    j += 2
                    continue
                if ch == quote:
                    quote = ""
            elif ch in "\"'":
                quote = ch
            elif ch == "#" and depth == 0:
                break
            elif ch in "[{":
                depth += 1
            elif ch in "]}":
                depth -= 1
            j += 1
        if depth <= 0 and not quote:
            return i + 1
    return len(lines)


def find_key(text: str, table: str, key: str) -> tuple[int, int] | None:
    """在表范围内匹配 ^\\s*(key|'key'|"key")\\s*=；返回 (line_idx, 值起始列)。"""
    span = find_table(text, table)
    if span is None:
        return None
    lines = _split_lines(text)
    start, end = span
    k = re.escape(key)
    pat = re.compile(r"^(\s*)(?:'" + k + r"'|\"" + k + r'"|' + k + r")\s*=\s*")
    for i in range(start, end):
        m = pat.match(lines[i])
        if m:
            return i, m.end()
    return None


_ESCAPES = {
    "\\": "\\\\",
    '"': '\\"',
    "\n": "\\n",
    "\r": "\\r",
    "\t": "\\t",
}


def _quote_str(value: str, prefer_single: bool) -> str:
    """TOML 字符串字面量。单/双引号字符串都不能跨行，含换行时必须转义。"""
    multiline = any(c in value for c in "\n\r")
    if prefer_single and "'" not in value and not multiline:
        return "'" + value + "'"
    return '"' + "".join(_ESCAPES.get(ch, ch) for ch in value) + '"' 


_BARE_KEY_RE = re.compile(r"^[A-Za-z0-9_-]+$")


def _render_key(key: str) -> str:
    """TOML 键：裸键原样，其余加双引号。"""
    k = str(key)
    return k if _BARE_KEY_RE.match(k) else _quote_str(k, False)


def _is_scalar(value) -> bool:
    return isinstance(value, (bool, int, float, str))


def _render_list(items: list, prefer_single: bool, indent: str = "") -> str:
    """标量数组写成一行；含内联表/嵌套数组时写成多行（跟随键缩进）。"""
    if not items:
        return "[]"
    parts = [_render_literal(it, prefer_single, indent) for it in items]
    if all(_is_scalar(it) for it in items):
        return "[" + ", ".join(parts) + "]"
    inner = indent + "  "
    body = ",\n".join(f"{inner}{p}" for p in parts)
    return "[\n" + body + ",\n" + indent + "]"


def _render_inline_table(value: dict, prefer_single: bool, indent: str = "") -> str:
    if not value:
        return "{}"
    parts = [
        f"{_render_key(k)} = {_render_literal(v, prefer_single, indent)}"
        for k, v in value.items()
    ]
    return "{ " + ", ".join(parts) + " }"


def _render_literal(value, prefer_single: bool, indent: str = "") -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return _quote_str(value, prefer_single)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return repr(value)
    if isinstance(value, (list, tuple)):
        return _render_list(list(value), prefer_single, indent)
    if isinstance(value, dict):
        return _render_inline_table(value, prefer_single, indent)
    raise TomlEditError(f"不支持的值类型: {type(value).__name__}")


def _original_prefers_single(original: str) -> bool:
    s = original.lstrip()
    return s.startswith("'") or s.startswith("['")


def set_value(text: str, table: str, key: str, value) -> str:
    """替换该键的值字面量，保留缩进与行尾注释。

    value 可以是 bool/int/float/str/list（list 会渲染成数组字面量，
    元素为内联表时自动多行）。
    表内无该键 → 在表内最后一个键行后插入；
    表本身不存在 → 文件末尾追加 `[<table>]` 段（嵌套表写全路径）。
    """
    lines = _split_lines(text)
    loc = find_key(text, table, key)

    if loc is not None:
        i, col = loc
        old = lines[i][col:]
        v_end = _value_span(lines, i)
        val_txt, comment = _strip_trailing_comment(old)
        prefer_single = _original_prefers_single(val_txt)
        indent = re.match(r"^\s*", lines[i]).group(0)
        literal = _render_literal(value, prefer_single, indent)
        new_line = f"{indent}{_render_key(key)} = {literal}"
        if comment:
            new_line += "  " + comment
        lines[i:v_end] = new_line.split("\n")
        return _join(lines)

    span = find_table(text, table)
    if span is None and table and _table_array_spans(_split_lines(text), table):
        raise TomlEditError(f"[{table}] 是数组表（[[{table}]]），不能按普通表写键")
    indent = "" if table == "" else "  "
    if span is not None:
        # 缩进跟随表内已有键；根表不加缩进，其余默认 2 空格
        for j in range(span[0] + 1, span[1]):
            m = re.match(r"^(\s+)\S+\s*=", lines[j])
            if m:
                indent = m.group(1)
                break
    literal = _render_literal(value, True, indent)

    if span is None:
        # 追加新表
        out = text.rstrip("\n")
        head = f"[{table}]\n{indent}" if table else indent
        k = _render_key(key)
        out += f"\n\n{head}{k} = {literal}\n" if out else f"{head}{k} = {literal}\n"
        return out

    start, end = span
    # 表内最后一个键行之后插入
    key_re = re.compile(r"^\s*[^#\s\[][^\n]*=")
    insert_at = start + 1
    i = start + 1
    while i < end:
        if key_re.match(lines[i]):
            v_end = _value_span(lines, i)
            insert_at = v_end
            i = v_end
        else:
            i += 1
    lines[insert_at:insert_at] = f"{indent}{_render_key(key)} = {literal}".split("\n")
    return _join(lines)


def set_array(text: str, table: str, key: str, items: list) -> str:
    """把键设为数组字面量；元素是内联表时渲染成多行数组。"""
    return set_value(text, table, key, list(items))


_KEY_EQ_RE = re.compile(r"^(\s*)(?:'([^']+)'|\"([^\"]+)\"|([^=\s#]+))\s*=\s*(.*)$")


def norm_value(value):
    """把 TOML 值归一成可比较的嵌套结构（忽略容器类型差异）。"""
    if isinstance(value, bool):
        return ("b", value)
    if isinstance(value, int):
        return ("i", value)
    if isinstance(value, float):
        return ("f", value)
    if isinstance(value, str):
        return ("s", value)
    if isinstance(value, (list, tuple)):
        return ("l", tuple(norm_value(v) for v in value))
    if isinstance(value, dict):
        return ("d", tuple(sorted((str(k), norm_value(v)) for k, v in value.items())))
    return ("o", repr(value))


def _dig_path(node, path: list[str]):
    for part in path:
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node


def _split_table_path(table: str) -> list[str]:
    """'a.b' → ['a','b']；引号段 'a."b.c"' 也能正确切分。"""
    out: list[str] = []
    buf = ""
    quote = ""
    for ch in table:
        if quote:
            if ch == quote:
                quote = ""
            else:
                buf += ch
        elif ch in "\"'":
            quote = ch
        elif ch == ".":
            out.append(buf)
            buf = ""
        else:
            buf += ch
    out.append(buf)
    return [p for p in out if p != ""]


def _table_array_spans(lines: list[str], table: str) -> list[tuple[int, int]]:
    """所有 [[table]] 块的 (header, end_exclusive)，块尾的空行也算进块内。"""
    spans = []
    for i, ln in enumerate(lines):
        if not ln.lstrip().startswith("[["):
            continue
        if _table_header_name(ln) != table:
            continue
        end = len(lines)
        for j in range(i + 1, len(lines)):
            if _is_header(lines[j]):
                end = j
                break
        while end > i + 1 and lines[end - 1].strip() == "":
            end -= 1
        spans.append((i, end))
    return spans


def _detect_array_style(lines: list[str], spans: list[tuple[int, int]]) -> tuple[str, str, bool]:
    """返回 (表头缩进, 键缩进, 是否偏好单引号)。"""
    head_indent = ""
    key_indent = "  "
    prefer_single = False
    for start, end in spans:
        head_indent = re.match(r"^\s*", lines[start]).group(0)
        for j in range(start + 1, end):
            m = _KEY_EQ_RE.match(lines[j])
            if not m:
                continue
            if key_indent == "  " and not prefer_single:
                key_indent = m.group(1) or "  "
            val = m.group(5) or ""
            if val.lstrip().startswith("'"):
                prefer_single = True
        break
    return head_indent, key_indent, prefer_single


def set_table_array(text: str, table: str, items: list) -> str:
    """整体重写 [[table]] 数组表：删掉旧块，在原位置写入新块。

    - 语义未变化（解析后逐项相等）时原样返回，不产生 churn；
    - 保留数组块之外的所有文本与注释，块内注释会丢失（已知代价）；
    - 缩进与引号风格跟随文件里已有的块（默认表头 0 缩进、键 2 空格、双引号）；
    - 文件里原本没有该数组时追加到末尾。
    """
    if not isinstance(items, list):
        raise TomlEditError("items 必须是数组")
    for it in items:
        if not isinstance(it, dict):
            raise TomlEditError(f"[[{table}]] 的每一项必须是对象")

    path = _split_table_path(table)
    try:
        existing = _dig_path(tomllib.loads(text), path)
    except tomllib.TOMLDecodeError as e:
        raise TomlEditError(f"当前 TOML 已损坏，无法重写 [[{table}]]: line {e.lineno}")
    if existing is None:
        existing = []
    if not isinstance(existing, list):
        raise TomlEditError(f"{table} 不是数组表，无法重写")
    want = [("d", norm_value(it)) for it in items]
    got = [("d", norm_value(it)) for it in existing]
    if want == got:
        return text

    lines = _split_lines(text)
    spans = _table_array_spans(lines, table)
    head_indent, key_indent, prefer_single = _detect_array_style(lines, spans)

    blocks = []
    for it in items:
        body = [f"{head_indent}[[{table}]]"]
        for k, v in it.items():
            body.append(f"{key_indent}{_render_key(k)} = {_render_literal(v, prefer_single, key_indent)}")
        blocks.append(body)

    insert_at = spans[0][0] if spans else len(lines)
    out: list[str] = []
    for i, ln in enumerate(lines):
        if any(s <= i < e for s, e in spans):
            continue
        out.append(ln)
    # 删块后 insert_at 之前的行数不变（块都在其后）
    if insert_at > len(out):
        insert_at = len(out)
    if insert_at > 0 and out[insert_at - 1].strip() != "":
        out.insert(insert_at, "")
        insert_at += 1
    new_lines: list[str] = []
    for bi, blk in enumerate(blocks):
        if bi:
            new_lines.append("")
        new_lines.extend(blk)
    if new_lines and insert_at < len(out) and out[insert_at].strip() != "":
        new_lines.append("")
    out[insert_at:insert_at] = new_lines
    while out and out[-1].strip() == "":
        out.pop()
    out.append("")
    return _join(out)


def check(text: str) -> dict:
    """tomllib.loads(text)；失败抛 tomllib.TOMLDecodeError。"""
    return tomllib.loads(text)
