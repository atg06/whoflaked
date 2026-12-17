"""whoflaked plugin for pytest (>= 7).

Loaded with ``-p whoflaked_pytest``. Controlled by environment variables:

WHOFLAKED_OUT    path of a JSON-lines file; one record per finished test,
                 in execution order.
WHOFLAKED_ORDER  path of a JSON list of node ids; only these run, in exactly
                 this order.
WHOFLAKED_SEED   integer; shuffle the collected tests with this seed.
WHOFLAKED_FP     path of a JSON-lines file; leak fingerprint mode: around every
                 test, record what it changed (public module variables of the
                 project's own modules, os.environ names, the working
                 directory, files under the project).
"""
import json
import math
import os
import random
import re
import sys
import types

import pytest

_state = {}
_seq = [0]


def _write(rec):
    out = os.environ.get("WHOFLAKED_OUT")
    if not out:
        return
    with open(out, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(rec) + "\n")


def pytest_collection_modifyitems(session, config, items):
    order_file = os.environ.get("WHOFLAKED_ORDER")
    seed = os.environ.get("WHOFLAKED_SEED")
    if order_file:
        with open(order_file, encoding="utf-8") as fh:
            order = json.load(fh)
        by_id = {it.nodeid: it for it in items}
        keep = [by_id[i] for i in order if i in by_id]
        kept = {id(it) for it in keep}
        dropped = [it for it in items if id(it) not in kept]
        if dropped:
            config.hook.pytest_deselected(items=dropped)
        items[:] = keep
        missing = [i for i in order if i not in by_id]
        for m in missing:
            _write({"kind": "missing", "id": m})
    elif seed not in (None, ""):
        random.Random(int(seed)).shuffle(items)


pytest_collection_modifyitems.trylast = True


def _first_line(report):
    try:
        text = str(report.longrepr.reprcrash.message)
    except Exception:
        text = str(report.longrepr or "")
    lines = [ln for ln in text.splitlines() if ln.strip()]
    return (lines[0] if lines else "")[:300]


def pytest_runtest_logreport(report):
    st = _state.setdefault(report.nodeid, {"status": None, "error": None, "duration": 0.0})
    st["duration"] += getattr(report, "duration", 0.0) or 0.0
    # pytest-rerunfailures reports an attempt that will be retried as "rerun".
    if (report.failed or getattr(report, "outcome", None) == "rerun") and st["status"] != "failed":
        st["status"] = "failed"
        st["error"] = _first_line(report)
    elif report.skipped and st["status"] is None:
        st["status"] = "skipped"
    elif report.when == "call" and report.passed and st["status"] is None:
        st["status"] = "passed"
    if report.when == "teardown":
        status = st["status"] or "passed"
        _write({
            "kind": "test",
            "seq": _seq[0],
            "id": report.nodeid,
            "file": report.location[0] if report.location else None,
            "status": status,
            "duration": round(st["duration"] * 1000, 3),
            "error": st["error"] if status == "failed" else None,
        })
        _seq[0] += 1
        _state.pop(report.nodeid, None)


def pytest_sessionstart(session):
    _write({"kind": "start", "rootdir": str(session.config.rootpath)})


def pytest_sessionfinish(session, exitstatus):
    _write({"kind": "end", "exitstatus": int(exitstatus)})


def pytest_collectreport(report):
    if report.failed:
        _write({"kind": "file-error", "file": report.nodeid, "error": _first_line(report)})


# --- leak fingerprint (only active when WHOFLAKED_FP is set) -----------------

_FP_SKIP_DIRS = {
    "node_modules", ".git", ".venv", "venv", "env", "__pycache__", ".whoflaked", ".pytest_cache",
    ".mypy_cache", ".ruff_cache", ".tox", ".nox", ".hypothesis", ".idea", ".vscode", "site-packages",
    "htmlcov", ".nyc_output",
}
_FP_SKIP_ENV = {"PWD", "OLDPWD", "_", "SHLVL", "PYTEST_CURRENT_TEST"}
_FP_MAX_FILES = 30000
_IMMUTABLE = (int, float, complex, str, bytes, bool, type(None), tuple, frozenset, range)
_SKIP_TYPES = (types.ModuleType, types.FunctionType, types.BuiltinFunctionType, types.MethodType, type)


# --- redaction (equivalent of src/core/redact.js; values never leave unredacted) ---

_HIDDEN = "<hidden>"
_EXACT = {"pw", "pwd", "pass", "dsn", "jwt", "key", "keys", "auth", "oauth", "authorization", "salt", "cert", "certs", "sig"}
_SUBSTR = re.compile(r"(secret|token|passw|passwd|credential|private|cookie|session|signature|apikey|[a-z0-9]key$|authn|authz|bearer)", re.I)
_KEYWORD = r"(?:secret|token|passw[a-z]*|pwd|pw|pass|credential[a-z]*|private[_.\-]?key|api[_.\-]?key|access[_.\-]?key|[a-z0-9]*key|dsn|jwt|cookie|session[a-z_]*|salt|auth[a-z]*|cert[a-z]*|signature|sig|bearer)"
_PAIR = re.compile(r"""(['"]?)([A-Za-z0-9_.\-]*""" + _KEYWORD + r"""[A-Za-z0-9_.\-]*)\1(\s*[:=]\s*)""", re.I)
_B64 = r"[A-Za-z0-9_-]"
_JWT_EYJ = re.compile(r"\beyJ" + _B64 + r"{6,}\." + _B64 + r"{3,}(?:\." + _B64 + r"*)?")
_JWT_GEN = re.compile(r"(?<![A-Za-z0-9_.-])" + _B64 + r"{4,}\." + _B64 + r"{4,}\." + _B64 + r"{4,}(?![A-Za-z0-9_-])")
_LONG = re.compile(r"(?<![A-Za-z0-9_+=-])[A-Za-z0-9_+=-]{24,}(?![A-Za-z0-9_+=-])")
_USERINFO = re.compile(r"([A-Za-z][A-Za-z0-9+.\-]*://)[^/\s@'\"<>]+@")
_AUTH_HDR = re.compile(r"\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}", re.I)


def _name_parts(name):
    name = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", str(name))
    return [p.lower() for p in re.split(r"[^A-Za-z0-9]+", name) if p]


def _sensitive_name(name):
    return any(p in _EXACT or _SUBSTR.search(p) for p in _name_parts(name))


def _entropy(text):
    counts = {}
    for ch in text:
        counts[ch] = counts.get(ch, 0) + 1
    return -sum(c / len(text) * math.log2(c / len(text)) for c in counts.values())


def _value_end(s, i):
    if i >= len(s):
        return i
    c = s[i]
    if c in "\"'":
        j = i + 1
        while j < len(s) and s[j] != c:
            j += 2 if s[j] == "\\" else 1
        return min(j + 1, len(s))
    if c in "{[(":
        depth, q, j = 0, None, i
        while j < len(s):
            d = s[j]
            if q:
                if d == "\\":
                    j += 1
                elif d == q:
                    q = None
            elif d in "\"'":
                q = d
            elif d in "{[(":
                depth += 1
            elif d in "}])":
                depth -= 1
                if depth == 0:
                    return j + 1
            j += 1
        return len(s)
    j = i
    while j < len(s) and not re.match(r"[\s,;&}\])]", s[j]):
        j += 1
    return j


def _hide_pairs(s):
    out, last, pos = [], 0, 0
    while True:
        m = _PAIR.search(s, pos)
        if not m:
            break
        start = m.end()
        if s.startswith(_HIDDEN, start):
            pos = start
            continue
        end = _value_end(s, start)
        if end == start:
            pos = start
            continue
        out.append(s[last:start] + _HIDDEN)
        last = pos = end
    out.append(s[last:])
    return "".join(out)


def _long_repl(m):
    t = m.group(0)
    bare = re.sub(r"[-_+=]", "", t)
    if _HIDDEN in t or not re.search(r"[A-Za-z]", t) or len(bare) < 20 or not re.search(r"\d", bare):
        return t
    return _HIDDEN if _entropy(bare) >= 3.2 else t


def _redact_text(text, entropy=True):
    s = str(text)
    s = _USERINFO.sub(lambda m: m.group(1) + "***@", s)
    s = _AUTH_HDR.sub(lambda m: m.group(1) + " " + _HIDDEN, s)
    s = _hide_pairs(s)
    s = _JWT_EYJ.sub(_HIDDEN, s)
    s = _JWT_GEN.sub(lambda m: _HIDDEN if len(m.group(0)) >= 20 and (re.search(r"\d", m.group(0)) or (re.search(r"[a-z]", m.group(0)) and re.search(r"[A-Z]", m.group(0)))) else m.group(0), s)
    if entropy:
        s = _LONG.sub(_long_repl, s)
    return s


def _redact_value(name, text):
    return _HIDDEN if _sensitive_name(name) else _redact_text(text)


def _redact_name(name):
    i = name.find("[")
    return name if i < 0 else name[:i] + _redact_text(name[i:])


def _short(text, n=80):
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 1] + "\u2026"


def _repr(value, n=4000):
    try:
        return repr(value)[:n]
    except Exception:
        return "<unprintable>"


def _fp_files(root):
    files = {}
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = [d for d in dirnames if d not in _FP_SKIP_DIRS]
        for name in filenames:
            if len(files) >= _FP_MAX_FILES:
                return files
            full = os.path.join(dirpath, name)
            try:
                st = os.lstat(full)
            except OSError:
                continue
            files[os.path.relpath(full, root).replace(os.sep, "/")] = (st.st_mtime_ns, st.st_size)
    return files


def _rank(modname):
    base = modname.rsplit(".", 1)[-1]
    if base.startswith("test_") or base.endswith("_test") or base == "tests":
        return 2
    return 1 if base == "conftest" else 0


def _fp_modules(root):
    """{"module.NAME": (full repr, {key repr: value repr} or None)} for public variables."""
    prefix = os.path.realpath(root) + os.sep
    found = []
    for modname, mod in list(sys.modules.items()):
        if modname == __name__ or modname.split(".")[0] in ("pytest", "_pytest", "pluggy"):
            continue
        path = getattr(mod, "__file__", None)
        if not path:
            continue
        try:
            real = os.path.realpath(path)
        except Exception:
            continue
        if not real.startswith(prefix):
            continue
        if any(part in _FP_SKIP_DIRS for part in real[len(prefix):].split(os.sep)):
            continue
        for var, val in list(getattr(mod, "__dict__", {}).items()):
            if var.startswith("_") or isinstance(val, _SKIP_TYPES) or callable(val):
                continue
            found.append((modname, var, val))
    # `from app_state import CACHE` makes the same list reachable from test
    # modules: report a shared mutable object once, under the module that owns it.
    owner = {}
    for modname, var, val in found:
        if isinstance(val, _IMMUTABLE):
            continue
        key = id(val)
        cand = (_rank(modname), modname, var)
        if key not in owner or cand < owner[key]:
            owner[key] = cand
    snap = {}
    for modname, var, val in found:
        if not isinstance(val, _IMMUTABLE) and owner[id(val)] != (_rank(modname), modname, var):
            continue
        keys = None
        if isinstance(val, dict) and len(val) <= 50:
            keys = {}
            for k, v in list(val.items()):
                keys[_repr(k, 60)] = _repr(v, 300)
        snap[modname + "." + var] = (_repr(val), keys)
    return snap


def _fp_take(root):
    return {
        "mods": _fp_modules(root),
        "env": {k: v for k, v in os.environ.items() if k not in _FP_SKIP_ENV},
        "cwd": os.getcwd(),
        "files": _fp_files(root),
    }


def _fp_diff(a, b):
    out = []
    for name, (text, keys) in b["mods"].items():
        was = a["mods"].get(name)
        if was is None or was[0] == text:
            continue
        if was[1] is not None and keys is not None:
            per = []
            for k, v in keys.items():
                if was[1].get(k) != v:
                    full = "%s[%s]" % (name, k)
                    bef = was[1].get(k)
                    per.append({"kind": "var", "name": _short(_redact_name(full), 200), "before": "<missing>" if bef is None else _short(_redact_value(full, bef)), "after": _short(_redact_value(full, v))})
            for k, v in was[1].items():
                if k not in keys:
                    full = "%s[%s]" % (name, k)
                    per.append({"kind": "var", "name": _short(_redact_name(full), 200), "before": _short(_redact_value(full, v)), "after": "<removed>"})
            if 0 < len(per) <= 5:
                out.extend(per)
                continue
        out.append({"kind": "var", "name": name, "before": _short(_redact_value(name, was[0])), "after": _short(_redact_value(name, text))})
    for k in sorted(b["env"]):
        if k not in a["env"]:
            out.append({"kind": "env", "name": k, "change": "set"})
        elif a["env"][k] != b["env"][k]:
            out.append({"kind": "env", "name": k, "change": "changed"})
    for k in sorted(a["env"]):
        if k not in b["env"]:
            out.append({"kind": "env", "name": k, "change": "unset"})
    if a["cwd"] != b["cwd"]:
        out.append({"kind": "cwd", "before": _short(_redact_text(a["cwd"], False)), "after": _short(_redact_text(b["cwd"], False))})
    for name in sorted(b["files"]):
        if name not in a["files"]:
            out.append({"kind": "file", "change": "created", "name": name})
        elif a["files"][name] != b["files"][name]:
            out.append({"kind": "file", "change": "modified", "name": name})
    for name in sorted(a["files"]):
        if name not in b["files"]:
            out.append({"kind": "file", "change": "deleted", "name": name})
    return out


class _Fingerprint:
    def __init__(self, root, out):
        self.root = str(root)
        self.out = out

    @pytest.hookimpl(hookwrapper=True)
    def pytest_runtest_protocol(self, item, nextitem):
        try:
            before = _fp_take(self.root)
        except Exception:
            before = None
        yield
        if before is None:
            return
        try:
            changes = _fp_diff(before, _fp_take(self.root))
            with open(self.out, "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"kind": "fingerprint", "id": item.nodeid, "changes": changes}) + "\n")
        except Exception:
            pass


def pytest_configure(config):
    out = os.environ.get("WHOFLAKED_FP")
    if out:
        config.pluginmanager.register(_Fingerprint(config.rootpath, out), "whoflaked-fingerprint")
