"""
Prompt Highlighter for Stable Diffusion WebUI Forge - Neo

The colouring runs in the browser. This file only answers one question the browser can't:
where Forge splits a prompt into chunks of 75 tokens. It copies Forge's own steps
(comments, LoRA tags, AND, [from:to:when], emphasis, BREAK, comma backtracking, embeddings)
while remembering where every token came from in the text you typed, and uses the loaded
model's own tokenizer when there is one.
"""

import logging
import math
import os
import re
import threading
from collections import OrderedDict

log = logging.getLogger("prompt_highlighter")

API = "/prompt-highlighter/api"
CHUNK = 75

RE_EXTRA_NET = re.compile(r"<(\w+):([^>]+)>")  # modules/extra_networks.py
RE_AND = re.compile(r"\bAND\b")  # modules/prompt_parser.py
RE_WEIGHT = re.compile(r"^((?:\s|.)*?)(?:\s*:\s*([-+]?(?:\d+\.?|\d*\.\d+)))?\s*$")
RE_BREAK = re.compile(r"\s*\bBREAK\b\s*", re.S)  # backend/text_processing/parsing.py
RE_ATTENTION = re.compile(
    r"""
\\\(|
\\\)|
\\\[|
\\]|
\\\\|
\\|
\(|
\[|
:\s*([+-]?[.\d]+)\s*\)|
\)|
]|
[^\\()\[\]:]+|
:
""",
    re.X,
)
RE_NUMBER = re.compile(r"^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$")


# --------------------------------------------------------------------------- text that remembers where it came from


class Src:
    """A piece of text plus, for every character, its position in the prompt as typed."""

    __slots__ = ("text", "pos")

    def __init__(self, text: str, pos: list[int]):
        self.text = text
        self.pos = pos

    @classmethod
    def of(cls, text: str) -> "Src":
        return cls(text, list(range(len(text))))

    def __getitem__(self, s: slice) -> "Src":
        return Src(self.text[s], self.pos[s])

    def __add__(self, other: "Src") -> "Src":
        return Src(self.text + other.text, self.pos + other.pos)

    def __len__(self):
        return len(self.text)

    def without(self, spans: list[tuple[int, int]]) -> "Src":
        if not spans:
            return self
        keep_t, keep_p, last = [], [], 0
        for a, b in spans:
            keep_t.append(self.text[last:a])
            keep_p += self.pos[last:a]
            last = b
        keep_t.append(self.text[last:])
        keep_p += self.pos[last:]
        return Src("".join(keep_t), keep_p)

    def remove(self, rx: re.Pattern) -> "Src":
        return self.without([m.span() for m in rx.finditer(self.text)])


def empty() -> Src:
    return Src("", [])


# --------------------------------------------------------------------------- Forge's steps, keeping positions


def strip_comments(s: Src) -> Src:
    """modules/processing_scripts/comments.py: /* */, then # and // to the end of the line."""
    s = s.remove(re.compile(r"\/\*.*?\*\/", re.DOTALL))
    return s.remove(re.compile(r"[^\S\n]*(\#|\/\/).*"))


def split_and(s: Src) -> list[Src]:
    """Positive prompts: each part between AND is its own prompt (its weight `:1.2` at the end removed)."""
    parts, last = [], 0
    for m in RE_AND.finditer(s.text):
        parts.append(s[last : m.start()])
        last = m.end()
    parts.append(s[last:])
    out = []
    for p in parts:
        m = RE_WEIGHT.search(p.text)
        out.append(p[: len(m.group(1))] if m else p)
    return out


def _matching(text: str, i: int) -> int:
    """Index of the bracket closing the one at i (any of ( [ ), or -1. Backslash escapes are skipped."""
    depth, j = 0, i
    while j < len(text):
        c = text[j]
        if c == "\\":
            j += 2
            continue
        if c in "([":
            depth += 1
        elif c in ")]":
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return -1


def _top_level(text: str, sep: str) -> list[int]:
    """Positions of sep that are not inside nested brackets."""
    out, depth, j = [], 0, 0
    while j < len(text):
        c = text[j]
        if c == "\\":
            j += 2
            continue
        if c in "([":
            depth += 1
        elif c in ")]":
            depth -= 1
        elif c == sep and depth == 0:
            out.append(j)
        j += 1
    return out


def _split_at(s: Src, cuts: list[int]) -> list[Src]:
    parts, last = [], 0
    for c in cuts:
        parts.append(s[last:c])
        last = c + 1
    parts.append(s[last:])
    return parts


def resolve_schedules(s: Src) -> Src:
    """[from:to:when], [to:when], [from::when] and [a|b|c] become the longest version, like the
    token counter, which shows the longest prompt of the whole generation."""
    text, out, i = s.text, empty(), 0
    while i < len(text):
        c = text[i]
        if c == "\\":
            out = out + s[i : i + 2]
            i += 2
            continue
        if c == "[":
            j = _matching(text, i)
            if j > i:
                inner = s[i + 1 : j]
                bars = _top_level(inner.text, "|")
                colons = _top_level(inner.text, ":")
                if bars and not colons:
                    options = [resolve_schedules(p) for p in _split_at(inner, bars)]
                    out = out + max(options, key=lambda p: len(p.text.strip()))
                    i = j + 1
                    continue
                if colons and RE_NUMBER.match(inner.text[colons[-1] + 1 :]) and len(colons) <= 2:
                    parts = _split_at(inner, colons)[:-1]  # drop the number
                    options = [resolve_schedules(p) for p in parts]
                    out = out + max(options, key=lambda p: len(p.text.strip()))
                    i = j + 1
                    continue
        out = out + s[i : i + 1]
        i += 1
    return out


def parse_attention(s: Src, emphasis: str) -> list[list]:
    """backend/text_processing/parsing.py parse_prompt_attention, with positions: [[Src, weight], ...]."""
    if emphasis == "None":
        return [[s, 1.0]]
    res, round_b, square_b = [], [], []

    def multiply(start, m):
        for p in range(start, len(res)):
            res[p][1] *= m

    for m in RE_ATTENTION.finditer(s.text):
        piece = s[m.start() : m.end()]
        text, weight = m.group(0), m.group(1)
        if text.startswith("\\"):
            res.append([piece[1:], 1.0])
        elif text == "(":
            round_b.append(len(res))
        elif text == "[":
            square_b.append(len(res))
        elif weight is not None and round_b:
            multiply(round_b.pop(), float(weight))
        elif text == ")" and round_b:
            multiply(round_b.pop(), 1.1)
        elif text == "]" and square_b:
            multiply(square_b.pop(), 1 / 1.1)
        else:
            last = 0
            for bm in RE_BREAK.finditer(piece.text):
                res.append([piece[last : bm.start()], 1.0])
                res.append([Src("BREAK", piece.pos[bm.start() : bm.start() + 1] * 5), -1])
                last = bm.end()
            res.append([piece[last:], 1.0])
    for p in round_b:
        multiply(p, 1.1)
    for p in square_b:
        multiply(p, 1 / 1.1)
    if not res:
        res = [[empty(), 1.0]]
    i = 0
    while i + 1 < len(res):
        if res[i][1] == res[i + 1][1]:
            res[i][0] = res[i][0] + res[i + 1][0]
            res.pop(i + 1)
        else:
            i += 1
    return res


# --------------------------------------------------------------------------- tokenizer


class Tokens:
    """Tokenizes text word by word (CLIP never joins words into one token), so every token knows
    where in the prompt it starts. Gives the same tokens as tokenizing the whole text."""

    def __init__(self, tokenizer):
        self.tok = tokenizer
        self.pat = getattr(tokenizer, "pat", None)
        if self.pat is None:
            import regex

            self.pat = regex.compile(r"""<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+""", regex.IGNORECASE)
        self.cache: dict[str, list[tuple[int, int]]] = {}
        self.comma = tokenizer.get_vocab().get(",</w>")

    def word(self, w: str) -> list[tuple[int, int]]:
        """[(token id, offset of the token inside the word)]"""
        hit = self.cache.get(w)
        if hit is not None:
            return hit
        ids = self.tok(w, add_special_tokens=False)["input_ids"]
        offs = [0] * len(ids)
        if w.isascii() and len(ids) > 1:
            pieces = [p.replace("</w>", "") for p in self.tok.convert_ids_to_tokens(ids)]
            if sum(len(p) for p in pieces) == len(w):
                at = 0
                for k, p in enumerate(pieces):
                    offs[k] = at
                    at += len(p)
        out = list(zip(ids, offs))
        if len(self.cache) > 20000:
            self.cache.clear()
        self.cache[w] = out
        return out

    def __call__(self, s: Src) -> tuple[list[int], list[int]]:
        text = "".join(c.lower() if len(c.lower()) == 1 else c for c in s.text)
        ids, pos = [], []
        for m in self.pat.finditer(text):
            base = m.start()
            for tid, off in self.word(m.group(0)):
                ids.append(tid)
                k = min(base + off, len(s.pos) - 1)
                pos.append(s.pos[k] if s.pos else 0)
        return ids, pos


# --------------------------------------------------------------------------- chunking (backend/text_processing/sd_engine.py tokenize_line)


def chunk_line(s: Src, tokens: Tokens, emphasis: str, backtrack: int, embeddings=None) -> dict:
    parsed = parse_attention(s, emphasis)
    splits = []  # where a new chunk starts: {pos, kind, at}
    chunk_ids, chunk_pos = [], []
    n_chunks = 0
    last_comma = -1
    pending = None  # a split whose position is the next token's

    def next_chunk(kind):
        nonlocal chunk_ids, chunk_pos, last_comma, n_chunks, pending
        n_chunks += 1
        chunk_ids, chunk_pos = [], []
        last_comma = -1
        pending = {"kind": kind, "at": n_chunks * CHUNK}

    def add(tid, p):
        nonlocal pending
        if pending is not None:
            splits.append({**pending, "pos": p})
            pending = None
        chunk_ids.append(tid)
        chunk_pos.append(p)

    for src, weight in parsed:
        if weight == -1 and src.text == "BREAK":
            next_chunk("break")
            continue
        ids, pos = tokens(src)
        position = 0
        while position < len(ids):
            tid = ids[position]
            if tid == tokens.comma:
                last_comma = len(chunk_ids)
            elif backtrack and len(chunk_ids) == CHUNK and last_comma != -1 and len(chunk_ids) - last_comma <= backtrack:
                at = last_comma + 1
                moved = list(zip(chunk_ids[at:], chunk_pos[at:]))
                next_chunk("comma")
                for t, p in moved:
                    add(t, p)
            if len(chunk_ids) == CHUNK:
                next_chunk("full")
            emb, emb_tokens = (None, 0)
            if embeddings is not None:
                try:
                    emb, emb_tokens = embeddings.find_embedding_at_position(ids, position)
                except Exception:  # noqa: BLE001
                    emb = None
            if emb is None:
                add(tid, pos[position])
                position += 1
                continue
            emb_len = int(emb.vectors)
            if len(chunk_ids) + emb_len > CHUNK:
                next_chunk("embedding")
            for _ in range(emb_len):
                add(0, pos[position])
            position += max(1, emb_tokens)
    count = n_chunks * CHUNK + len(chunk_ids) if (chunk_ids or not n_chunks) else n_chunks * CHUNK
    return {"splits": splits, "count": count}


# --------------------------------------------------------------------------- model / options


def _opts() -> dict:
    try:
        from modules import shared

        o = shared.opts
        return {
            "backtrack": int(getattr(o, "comma_padding_backtrack", 16)),
            "emphasis": str(getattr(o, "emphasis", "Original")),
            "comments": bool(getattr(o, "enable_prompt_comments", True)),
        }
    except Exception:  # noqa: BLE001 - outside Forge (tests)
        return {"backtrack": 16, "emphasis": "Original", "comments": True}


class Engine:
    """The loaded model's CLIP tokenizer and embeddings, or Forge's own SDXL tokenizer files when no model is loaded."""

    def __init__(self):
        self.lock = threading.Lock()
        self._fallback = None
        self._wrapped: dict[int, Tokens] = {}

    def current(self):
        """(Tokens, embeddings, model name, chunked). chunked is False for models that don't use 75-token chunks."""
        model = None
        try:
            from modules import sd_models

            model = sd_models.model_data.sd_model
        except Exception:  # noqa: BLE001
            model = None
        engines = [a for a in dir(model) if a.startswith("text_processing_engine")] if model is not None else []
        if engines:  # a real model (before the first one is loaded Forge has a placeholder without any)
            others = [a for a in engines if a not in ("text_processing_engine", "text_processing_engine_l", "text_processing_engine_g")]
            clip = getattr(model, "text_processing_engine_l", None) or getattr(model, "text_processing_engine", None)
            name = ""
            try:
                name = os.path.basename(str(model.sd_checkpoint_info.filename))
            except Exception:  # noqa: BLE001
                pass
            if clip is None or others or not hasattr(clip, "tokenizer"):
                return None, None, name, False
            key = id(clip.tokenizer)
            if key not in self._wrapped:
                self._wrapped = {key: Tokens(clip.tokenizer)}
            return self._wrapped[key], getattr(clip, "embeddings", None), name, True
        return self.fallback(), None, "", True

    def fallback(self) -> Tokens | None:
        if self._fallback is None:
            try:
                from transformers import CLIPTokenizer

                here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
                candidates = []
                try:
                    import backend

                    candidates.append(os.path.join(os.path.dirname(backend.__file__), "huggingface", "stabilityai", "stable-diffusion-xl-base-1.0", "tokenizer"))
                except Exception:  # noqa: BLE001
                    pass
                candidates.append(os.path.join(here, "..", "..", "backend", "huggingface", "stabilityai", "stable-diffusion-xl-base-1.0", "tokenizer"))
                candidates.append(os.environ.get("PROMPT_HIGHLIGHTER_TOKENIZER", ""))
                for c in candidates:
                    if c and os.path.isfile(os.path.join(c, "vocab.json")):
                        self._fallback = Tokens(CLIPTokenizer.from_pretrained(c))
                        break
            except Exception:  # noqa: BLE001
                log.exception("Prompt Highlighter: couldn't load a tokenizer")
        return self._fallback


ENGINE = Engine()
_cache: OrderedDict = OrderedDict()


def analyze(text: str, positive: bool, engine: Engine = ENGINE) -> dict:
    """Where Forge starts each new chunk of 75 tokens in this prompt, as positions in the text."""
    o = _opts()
    with engine.lock:
        tokens, embeddings, model, chunked = engine.current()
        key = (text, positive, id(tokens), model, o["backtrack"], o["emphasis"], o["comments"])
        hit = _cache.get(key)
        if hit is not None:
            _cache.move_to_end(key)
            return hit
        if not chunked or tokens is None:
            res = {"chunked": False, "model": model, "splits": [], "count": 0, "max": 0, "parts": []}
        else:
            s = Src.of(text)
            if o["comments"]:
                s = strip_comments(s)
            if positive:  # Forge only takes <lora:...> and similar tags out of the positive prompt; in the negative they are words
                s = s.remove(RE_EXTRA_NET)
            subs = split_and(s) if positive else [s]
            parts, splits, best = [], [], 0
            for i, sub in enumerate(subs):
                sub = resolve_schedules(sub)
                r = chunk_line(sub, tokens, o["emphasis"], o["backtrack"], embeddings)
                start = sub.pos[0] if sub.pos else (s.pos[-1] if s.pos else 0)
                parts.append({"start": start, "count": r["count"]})
                splits += r["splits"]
                best = max(best, r["count"])
            res = {
                "chunked": True,
                "model": model,
                "splits": splits,
                "count": best,
                "max": math.ceil(max(best, 1) / CHUNK) * CHUNK,
                "parts": parts,
                "backtrack": o["backtrack"],
            }
        _cache[key] = res
        while len(_cache) > 200:
            _cache.popitem(last=False)
        return res


# --------------------------------------------------------------------------- api + webui hooks


def create_router():
    from fastapi import APIRouter, Body

    r = APIRouter(prefix=API)

    @r.post("/chunks")
    def chunks(body: dict = Body(...)):  # noqa: B008
        texts = body.get("texts")
        if isinstance(texts, list):  # several boxes in one call
            return {"results": [analyze(str(t.get("text", "")), bool(t.get("positive", True))) for t in texts[:12]]}
        return analyze(str(body.get("text", "")), bool(body.get("positive", True)))

    @r.get("/networks")
    def networks():
        return {"loras": lora_names()}

    return r


def lora_names() -> list[str] | None:
    """Names Forge accepts in <lora:name:...>, or None when the LoRA extension isn't loaded."""
    import sys

    mod = sys.modules.get("networks")
    if mod is None or not hasattr(mod, "available_network_aliases"):
        return None
    try:
        return sorted(set(mod.available_network_aliases) | set(getattr(mod, "available_networks", {})))
    except Exception:  # noqa: BLE001
        return None


def on_app_started(_demo, app):
    if getattr(app, "_prompt_highlighter_routes", False):
        return
    app.include_router(create_router())
    app._prompt_highlighter_routes = True
    # load the spare tokenizer now, so the first split markers don't wait for it
    threading.Thread(target=ENGINE.fallback, daemon=True, name="prompt-highlighter-tokenizer").start()


def on_ui_settings():
    from modules import shared

    section = ("prompt_highlighter", "Prompt Highlighter")
    opts = [
        ("ph_enabled", True, "Colour prompts (brackets, weights, LoRAs, BREAK, wildcards, comments)"),
        ("ph_duplicates", True, "Mark repeated tags (counted across the positive and negative prompt)"),
        ("ph_chunks", True, "Show where Forge splits the prompt into chunks of 75 tokens"),
        ("ph_bands", True, "Tint every second chunk of 75 tokens"),
        ("ph_editor_bg", False, "Code editor background for prompt boxes (VS Code dark / light)"),
        ("ph_check", True, "Underline problems: red when Forge ignores it, yellow when it works but maybe not as you meant"),
        ("ph_hover", True, "Popups when the mouse rests on special syntax ( ), [ ], <lora:...>, BREAK... and Prompt Controls tags"),
        ("ph_hover_errors_only", False, "Popups only for problems (not for syntax that is fine)"),
    ]
    for key, default, label in opts:
        shared.opts.add_option(key, shared.OptionInfo(default, label, section=section))


try:
    from modules import script_callbacks

    script_callbacks.on_app_started(on_app_started)
    script_callbacks.on_ui_settings(on_ui_settings)
except ImportError:
    pass
