// Prompt Highlighter for Forge Neo
// Colours the prompt boxes like a code editor. The text you type stays in Forge's own box;
// a copy with colours sits exactly behind it, so typing, undo, autocomplete and Ctrl+Up/Down work as before.
(() => {
    "use strict";

    const ROOT_URL = (() => {
        try {
            const r = window.gradio_config && window.gradio_config.root;
            return r ? String(r).replace(/\/$/, "") : "";
        } catch (e) {
            return "";
        }
    })();
    const API = ROOT_URL + "/prompt-highlighter/api";

    // Forge's prompt boxes: [element id, group, positive or negative]
    const BOXES = [
        ["txt2img_prompt", "txt2img", "pos"],
        ["txt2img_neg_prompt", "txt2img", "neg"],
        ["img2img_prompt", "img2img", "pos"],
        ["img2img_neg_prompt", "img2img", "neg"],
        ["hires_prompt", "hires", "pos"],
        ["hires_neg_prompt", "hires", "neg"],
        ["txt2img_hr_prompt", "hires", "pos"],
        ["txt2img_hr_neg_prompt", "hires", "neg"],
    ];
    // Other extensions can opt in with <textarea data-ph-group="name" data-ph-kind="pos|neg">
    const OPT_IN = "textarea[data-ph-group]";

    const S = {
        on: true,
        dups: true,
        chunks: true,
        bands: true,
        editorBg: false,
        comments: true,
    };
    const boxes = new Set();
    const groups = new Map(); // name -> { pos: Box, neg: Box }
    const valueDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    const COPY = [
        "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant", "fontStretch", "fontKerning", "fontFeatureSettings", "fontVariationSettings",
        "lineHeight", "letterSpacing", "wordSpacing", "textIndent", "textTransform", "textAlign", "tabSize", "direction",
        "whiteSpace", "wordBreak", "overflowWrap", "hyphens",
        "paddingTop", "paddingLeft", "paddingBottom",
        "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
        "borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius", "boxSizing",
    ];

    // ------------------------------------------------------------------ reading the prompt

    const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

    function findComments(text) {
        // like Forge: /* ... */ first, then # or // to the end of the line
        const out = [];
        const multi = /\/\*[\s\S]*?\*\//g;
        let m;
        while ((m = multi.exec(text))) out.push([m.index, m.index + m[0].length]);
        const single = /(#|\/\/)[^\n]*/g;
        while ((m = single.exec(text))) {
            const s = m.index;
            if (out.some(([a, b]) => s >= a && s < b)) continue;
            out.push([s, s + m[0].length]);
        }
        return out.sort((a, b) => a[0] - b[0]);
    }

    // Splits the prompt into coloured pieces. Every character belongs to exactly one piece.
    function lex(text) {
        const toks = [];
        const push = (s, e, c, extra) => { if (e > s) toks.push(Object.assign({ s, e, c }, extra)); };
        const comments = S.comments ? findComments(text) : [];
        const stacks = { "(": [], "[": [], "{": [] };
        const openOf = { ")": "(", "]": "[", "}": "{" };
        const brackets = [];
        let i = 0, ci = 0, start = -1;
        const flush = () => { if (start >= 0) { push(start, i, "ph-t"); start = -1; } };
        const wordStart = (k) => k === 0 || !/[\w]/.test(text[k - 1]);
        const n = text.length;
        while (i < n) {
            while (ci < comments.length && comments[ci][1] <= i) ci++;
            if (ci < comments.length && comments[ci][0] === i) {
                flush();
                push(comments[ci][0], comments[ci][1], "ph-cm");
                i = comments[ci][1];
                ci++;
                continue;
            }
            const ch = text[i];
            if (ch === "\\" && i + 1 < n && text[i + 1] !== "\n") {
                flush();
                push(i, i + 2, "ph-esc");
                i += 2;
                continue;
            }
            if (ch === "<") {
                const m = /^<(\w+):([^>\n]+)>/.exec(text.slice(i, i + 300));
                if (m) {
                    flush();
                    let p = i;
                    push(p, p + 1, "ph-ln"); p += 1;
                    push(p, p + m[1].length, "ph-lk"); p += m[1].length;
                    push(p, p + 1, "ph-ln"); p += 1;
                    m[2].split(":").forEach((a, k) => {
                        if (k > 0) { push(p, p + 1, "ph-ln"); p += 1; }
                        push(p, p + a.length, k === 0 ? "ph-lname" : NUM.test(a.trim()) ? "ph-n" : "ph-t", k === 0 ? { net: m[1].toLowerCase(), name: a.trim().toLowerCase() } : null);
                        p += a.length;
                    });
                    push(p, p + 1, "ph-ln");
                    i = p + 1;
                    continue;
                }
            }
            if (ch === "_" && text[i + 1] === "_" && wordStart(i)) {
                const m = /^__[^\s,()[\]{}<>|_][^\s,()[\]{}<>|]*?__/.exec(text.slice(i, i + 200));
                if (m) {
                    flush();
                    push(i, i + m[0].length, "ph-wild");
                    i += m[0].length;
                    continue;
                }
            }
            if (ch === "(" || ch === "[" || ch === "{") {
                flush();
                const t = { s: i, e: i + 1, c: "", kind: ch, depth: stacks[ch].length, matched: false };
                stacks[ch].push(t);
                toks.push(t);
                brackets.push(t);
                i += 1;
                continue;
            }
            if (ch === ")" || ch === "]" || ch === "}") {
                flush();
                const kind = openOf[ch];
                const open = stacks[kind].pop();
                const t = { s: i, e: i + 1, c: "", kind, depth: open ? open.depth : 0, matched: !!open };
                if (open) open.matched = true;
                toks.push(t);
                brackets.push(t);
                i += 1;
                continue;
            }
            if (ch === ":") {
                flush();
                // a weight like (smile:1.2) or the number of [from:to:0.5]
                const m = /^:(\s*)([+-]?(?:\d+\.?\d*|\.\d+))(\s*)(?=[)\]])/.exec(text.slice(i, i + 40));
                if (m) {
                    const closer = text[i + m[0].length];
                    push(i, i + 1, closer === ")" && stacks["("].length ? "ph-wc" : "ph-op");
                    let p = i + 1;
                    push(p, p + m[1].length, "ph-t"); p += m[1].length;
                    push(p, p + m[2].length, "ph-n"); p += m[2].length;
                    push(p, p + m[3].length, "ph-t"); p += m[3].length;
                    i = p;
                    continue;
                }
                push(i, i + 1, stacks["["].length ? "ph-op" : "ph-p");
                i += 1;
                continue;
            }
            if (ch === "|") {
                flush();
                push(i, i + 1, "ph-op");
                i += 1;
                continue;
            }
            if (ch === "$" && text[i + 1] === "$" && stacks["{"].length) {
                flush();
                push(i, i + 2, "ph-op");
                i += 2;
                continue;
            }
            if (ch === ",") {
                flush();
                push(i, i + 1, "ph-c");
                i += 1;
                continue;
            }
            if ((ch === "B" || ch === "A") && wordStart(i)) {
                const m = /^(BREAK|AND)(?![\w])/.exec(text.slice(i, i + 6));
                if (m) {
                    flush();
                    push(i, i + m[1].length, "ph-kw");
                    i += m[1].length;
                    continue;
                }
            }
            if (start < 0) start = i;
            i += 1;
        }
        flush();
        const letter = { "(": "r", "[": "s", "{": "y" };
        for (const t of brackets) t.c = t.matched ? `ph-${letter[t.kind]}${t.depth % 3}` : "ph-bad";
        return toks;
    }

    const normalize = (s) => s.toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ").trim();

    // Every tag of a prompt (between commas, BREAK, AND, new lines) with the range to mark and the key to compare:
    // (smile:1.2), [smile] and smile are the same tag. LoRAs are compared by name, wildcards as they are.
    function tagsOf(text, toks) {
        const out = [];
        let pieces = []; // [s, e, text] that make the tag
        const end = () => {
            if (pieces.length) {
                const key = normalize(pieces.map((p) => p[2]).join(""));
                if (key && !NUM.test(key) && !key.includes("|")) {
                    const s = pieces.find((p) => p[2].trim()) || pieces[0];
                    const last = [...pieces].reverse().find((p) => p[2].trim()) || pieces[pieces.length - 1];
                    const lead = s[2].length - s[2].trimStart().length;
                    const trail = last[2].length - last[2].trimEnd().length;
                    out.push({ s: s[0] + lead, e: last[1] - trail, key });
                }
            }
            pieces = [];
        };
        for (const t of toks) {
            const c = t.c;
            if (c === "ph-c" || c === "ph-kw" || c === "ph-cm" || c === "ph-op") { end(); continue; }
            if (c === "ph-lname") { out.push({ s: t.s, e: t.e, key: `<${t.net}:${t.name}>` }); continue; }
            if (c === "ph-wild") { out.push({ s: t.s, e: t.e, key: text.slice(t.s, t.e).toLowerCase() }); continue; }
            if (c === "ph-t" || c === "ph-p") {
                let a = t.s;
                for (let k = t.s; k < t.e; k++) {
                    if (text[k] === "\n") {
                        if (k > a) pieces.push([a, k, text.slice(a, k)]);
                        end();
                        a = k + 1;
                    }
                }
                if (t.e > a) pieces.push([a, t.e, text.slice(a, t.e)]);
                continue;
            }
            if (c === "ph-esc") pieces.push([t.s, t.e, text[t.s + 1]]);
            // brackets, weights, LoRA punctuation: not part of the tag
        }
        end();
        return out;
    }

    // ------------------------------------------------------------------ a prompt box

    class Box {
        constructor(ta, group, kind) {
            this.ta = ta;
            this.group = group;
            this.kind = kind;
            this.toks = [];
            this.tags = [];
            this.dups = [];
            this.split = { text: null, splits: [] };
            this.reqText = null;
            this.timer = null;
            this.raf = 0;
            this.host = ta.parentElement;
            this.host.classList.add("ph-host");
            this.back = document.createElement("div");
            this.back.className = "ph-back";
            this.back.setAttribute("aria-hidden", "true");
            this.content = document.createElement("div");
            this.content.className = "ph-content";
            this.back.append(this.content);
            this.badge = document.createElement("button");
            this.badge.type = "button";
            this.badge.className = "ph-badge";
            this.badge.hidden = true;
            this.badge.addEventListener("mousedown", (e) => e.preventDefault());
            this.badge.addEventListener("click", (e) => { e.stopPropagation(); openDupMenu(this); });
            this.origBg = getComputedStyle(ta).backgroundColor;
            this.host.insertBefore(this.back, ta);
            this.host.append(this.badge);
            ta.classList.add("ph-ta");
            this.onInput = () => this.changed();
            this.onScroll = () => this.syncScroll();
            ta.addEventListener("input", this.onInput);
            ta.addEventListener("scroll", this.onScroll, { passive: true });
            // Gradio sets the box's value directly (Read generation parameters, styles, paste): notice that too
            const box = this;
            Object.defineProperty(ta, "value", {
                configurable: true,
                get() { return valueDesc.get.call(this); },
                set(v) { valueDesc.set.call(this, v); box.changed(); },
            });
            this.ro = new ResizeObserver(() => this.layout());
            this.ro.observe(ta);
            this.layout();
            this.changed(true);
        }

        destroy() {
            this.ro.disconnect();
            this.ta.removeEventListener("input", this.onInput);
            this.ta.removeEventListener("scroll", this.onScroll);
            delete this.ta.value; // back to the normal value property
            this.ta.classList.remove("ph-ta");
            this.ta.style.removeProperty("color");
            this.ta.style.removeProperty("-webkit-text-fill-color");
            this.ta.style.removeProperty("background-color");
            this.back.remove();
            this.badge.remove();
            clearTimeout(this.timer);
            boxes.delete(this);
            const g = groups.get(this.group);
            if (g && g[this.kind] === this) delete g[this.kind];
        }

        layout() {
            const ta = this.ta, cs = getComputedStyle(ta), st = this.back.style;
            if (!ta.offsetWidth) return; // tab not shown; the observer calls again when it is
            for (const k of COPY) st[k] = cs[k];
            st.borderStyle = "solid";
            st.borderColor = "transparent";
            // a scrollbar in the box makes the text narrower: same width for the copy
            const bars = ta.offsetWidth - ta.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
            st.paddingRight = `${parseFloat(cs.paddingRight) + Math.max(0, bars)}px`;
            st.left = `${ta.offsetLeft}px`;
            st.top = `${ta.offsetTop}px`;
            st.width = `${ta.offsetWidth}px`;
            st.height = `${ta.offsetHeight}px`;
            st.backgroundColor = S.editorBg ? "" : this.origBg;
            this.back.classList.toggle("ph-editor-bg", S.editorBg);
            const right = this.host.clientWidth - (ta.offsetLeft + ta.offsetWidth);
            const bottom = this.host.clientHeight - (ta.offsetTop + ta.offsetHeight);
            this.badge.style.right = `${Math.max(0, right) + 6 + Math.max(0, bars)}px`;
            this.badge.style.bottom = `${Math.max(0, bottom) + 5}px`;
            this.syncScroll();
        }

        syncScroll() {
            this.back.scrollTop = this.ta.scrollTop;
            this.back.scrollLeft = this.ta.scrollLeft;
        }

        changed(now) {
            if (now) return this.update();
            if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.update(); });
        }

        update() {
            const text = this.ta.value;
            if (text === this.text) return;
            if (this.split.text !== null && this.split.text !== text) this.split = { text, splits: shiftSplits(this.split.text, text, this.split.splits) };
            this.text = text;
            this.toks = lex(text);
            this.tags = S.dups ? tagsOf(text, this.toks) : [];
            updateGroup(this.group);
            this.askSplits();
        }

        askSplits() {
            clearTimeout(this.timer);
            if (!S.chunks) return;
            this.timer = setTimeout(async () => {
                const text = this.ta.value;
                if (this.reqText === text) return;
                this.reqText = text;
                try {
                    const r = await fetch(`${API}/chunks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, positive: this.kind !== "neg" }) });
                    if (!r.ok) throw new Error(r.status);
                    const res = await r.json();
                    if (this.ta.value !== text) return;
                    this.split = { text, splits: res.chunked ? res.splits : [] };
                    this.render();
                } catch (e) {
                    this.reqText = null; // try again on the next change
                }
            }, text_len_delay(this.ta.value));
        }

        render() {
            const text = this.text || "";
            const toks = this.toks;
            const dups = this.dups;
            const splits = S.chunks && this.split.text === text ? this.split.splits : [];
            const pts = new Set([0, text.length]);
            for (const t of toks) { pts.add(t.s); pts.add(t.e); }
            for (const d of dups) { pts.add(d.s); pts.add(d.e); }
            for (const s of splits) if (s.pos > 0 && s.pos < text.length) pts.add(s.pos);
            const points = [...pts].sort((a, b) => a - b);
            const parts = [];
            let ti = 0, di = 0, si = 0, chunk = 0;
            for (let k = 0; k < points.length - 1; k++) {
                const a = points[k], b = points[k + 1];
                let marker = "";
                while (si < splits.length && splits[si].pos <= a) {
                    if (splits[si].pos === a && a > 0) {
                        const sp = splits[si];
                        const cut = sp.kind !== "break" && cutsTag(text, sp.pos);
                        const title = cut ? `${sp.at} ✂` : `${sp.at}`;
                        marker += `<span class="ph-split ph-split-${sp.kind}${cut ? " ph-split-cut" : ""}" data-n="${title}"></span>`;
                    }
                    chunk += 1;
                    si += 1;
                }
                while (ti < toks.length && toks[ti].e <= a) ti++;
                const tc = ti < toks.length && toks[ti].s <= a ? toks[ti].c : "ph-t";
                while (di < dups.length && dups[di].e <= a) di++;
                const dc = di < dups.length && dups[di].s <= a ? dups[di].c : "";
                const cls = tc + (dc ? " " + dc : "") + (S.bands && chunk % 2 === 1 ? " ph-band" : "");
                const last = parts[parts.length - 1];
                if (!marker && last && last.cls === cls) last.text += text.slice(a, b);
                else parts.push({ marker, cls, text: text.slice(a, b) });
            }
            let html = "";
            for (const p of parts) html += `${p.marker}<span class="${p.cls}">${esc(p.text)}</span>`;
            // a new line at the very end still needs its own (empty) line
            html += text.endsWith("\n") || !text ? "<span>\u200b</span>" : "";
            this.content.innerHTML = html;
            this.syncScroll();
        }
    }

    const text_len_delay = (t) => (t.length > 3000 ? 600 : 300);

    // true when a new chunk starts in the middle of a tag (no comma right before or after the split)
    function cutsTag(text, pos) {
        let a = pos - 1;
        while (a >= 0 && /[\s()[\]{}]/.test(text[a])) a--;
        let b = pos;
        while (b < text.length && /[\s()[\]{}]/.test(text[b])) b++;
        if (a < 0 || b >= text.length) return false;
        return !(text[a] === "," || text[b] === "," || text[a] === "\n" || /:\s*[\d.]+$/.test(text.slice(Math.max(0, a - 8), a + 1)) && text[b] === ",");
    }

    function esc(s) {
        return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    // While typing, splits from the last answer move along with the text until the new answer arrives.
    function shiftSplits(before, after, splits) {
        let p = 0;
        const min = Math.min(before.length, after.length);
        while (p < min && before[p] === after[p]) p++;
        let q = 0;
        while (q < min - p && before[before.length - 1 - q] === after[after.length - 1 - q]) q++;
        const delta = after.length - before.length;
        const out = [];
        for (const s of splits) {
            if (s.pos <= p) out.push(s);
            else if (s.pos >= before.length - q) out.push({ ...s, pos: s.pos + delta });
        }
        return out;
    }

    // ------------------------------------------------------------------ repeated tags, across both prompts

    function updateGroup(name) {
        const g = groups.get(name) || {};
        const list = [g.pos, g.neg].filter(Boolean);
        for (const b of list) b.dups = [];
        const sets = [];
        if (S.dups) {
            const seen = new Map();
            for (const b of list) {
                for (const t of b.tags) {
                    let set = seen.get(t.key);
                    if (!set) seen.set(t.key, (set = { key: t.key, items: [] }));
                    set.items.push({ box: b, s: t.s, e: t.e });
                }
            }
            for (const set of seen.values()) if (set.items.length > 1) sets.push(set);
            sets.forEach((set, n) => {
                set.color = n % 8;
                set.items.forEach((it, k) => it.box.dups.push({ s: it.s, e: it.e, c: `ph-dup ph-d${set.color} ${k === 0 ? "ph-first" : "ph-again"}` }));
            });
        }
        for (const b of list) {
            b.dups.sort((x, y) => x.s - y.s);
            b.sets = sets.filter((set) => set.items.some((it) => it.box === b));
            b.badge.hidden = !b.sets.length;
            b.badge.innerHTML = `<span class="ph-badge-n">${b.sets.length}</span><span class="ph-badge-l"> repeated</span>`;
            b.badge.title = "Repeated tags:\n" + b.sets.map((set) => setLabel(set)).join("\n") + "\n\nClick to jump to them";
            b.render();
        }
    }

    function setLabel(set) {
        const pos = set.items.filter((it) => it.box.kind !== "neg").length;
        const neg = set.items.length - pos;
        const name = set.key;
        if (pos && neg) return `${name}: in both prompts`;
        return `${name}: ${set.items.length} times`;
    }

    let menu = null;
    function closeDupMenu() {
        if (menu) { menu.remove(); menu = null; }
    }

    function openDupMenu(box) {
        closeDupMenu();
        menu = document.createElement("div");
        menu.className = "ph-menu";
        const head = document.createElement("div");
        head.className = "ph-menu-title";
        head.textContent = "Repeated tags · click to select the next one";
        menu.append(head);
        for (const set of box.sets) {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "ph-menu-row";
            const sw = document.createElement("span");
            sw.className = `ph-sw ph-d${set.color}`;
            const label = document.createElement("span");
            label.textContent = setLabel(set);
            row.append(sw, label);
            row.addEventListener("mousedown", (e) => e.preventDefault());
            row.addEventListener("click", () => {
                set.next = ((set.next ?? -1) + 1) % set.items.length;
                const it = set.items[set.next];
                it.box.ta.focus();
                it.box.ta.setSelectionRange(it.s, it.e);
                revealSelection(it.box, it.s);
            });
            menu.append(row);
        }
        document.body.append(menu);
        const r = box.badge.getBoundingClientRect();
        const w = menu.offsetWidth, h = menu.offsetHeight;
        menu.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
        menu.style.top = `${r.bottom + 6 + h > window.innerHeight ? r.top - h - 6 : r.bottom + 6}px`;
        setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
    }

    function outside(e) {
        if (menu && !menu.contains(e.target)) {
            document.removeEventListener("mousedown", outside, true);
            closeDupMenu();
        }
    }

    // scroll the box so the selected tag is visible
    function revealSelection(box, pos) {
        const spans = box.content.querySelectorAll("span");
        let at = 0;
        for (const sp of spans) {
            if (sp.classList.contains("ph-split")) continue;
            const len = sp.textContent.length;
            if (at + len > pos) {
                const top = sp.offsetTop;
                const ta = box.ta;
                if (top < ta.scrollTop || top > ta.scrollTop + ta.clientHeight - 30) ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
                box.syncScroll();
                return;
            }
            at += len;
        }
    }

    // ------------------------------------------------------------------ finding the boxes

    function attach(ta, group, kind) {
        if (!ta || ta._ph || !S.on) return;
        let g = groups.get(group) || {};
        if (g[kind] && g[kind].ta.isConnected) {
            // that place is taken by a box still on the page: this one gets its own group
            let n = 2;
            while (groups.has(`${group}#${n}`) && (groups.get(`${group}#${n}`)[kind] || {}).ta) n++;
            group = `${group}#${n}`;
            g = groups.get(group) || {};
        } else if (g[kind]) {
            g[kind].ta._ph = null;
            g[kind].destroy();
        }
        const box = new Box(ta, group, kind);
        ta._ph = box;
        boxes.add(box);
        g[kind] = box;
        groups.set(group, g);
        updateGroup(group);
    }

    function scan() {
        if (!S.on) return;
        const app = typeof gradioApp === "function" ? gradioApp() : document;
        for (const [id, group, kind] of BOXES) attach(app.querySelector(`#${id} textarea`), group, kind);
        document.querySelectorAll(OPT_IN).forEach((ta) => attach(ta, ta.dataset.phGroup, ta.dataset.phKind === "neg" ? "neg" : "pos"));
    }

    function detachAll() {
        for (const b of [...boxes]) {
            b.ta._ph = null;
            b.destroy();
        }
        groups.clear();
    }

    function readOptions() {
        const o = typeof opts === "object" && opts ? opts : {};
        const pick = (k, d) => (k in o ? !!o[k] : d);
        const before = JSON.stringify(S);
        S.on = pick("ph_enabled", true);
        S.dups = pick("ph_duplicates", true);
        S.chunks = pick("ph_chunks", true);
        S.bands = pick("ph_bands", true);
        S.editorBg = pick("ph_editor_bg", false);
        S.comments = pick("enable_prompt_comments", true);
        if (before === JSON.stringify(S)) return;
        detachAll();
        scan();
    }

    function init() {
        if (window.__promptHighlighter) return;
        window.__promptHighlighter = { boxes, groups, lex, tagsOf, shiftSplits, S, rescan: scan };
        readOptions();
        scan();
        // boxes that appear later (the character editor, extensions)
        new MutationObserver((muts) => {
            for (const m of muts) {
                for (const node of m.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (node.matches && node.matches(OPT_IN)) attach(node, node.dataset.phGroup, node.dataset.phKind === "neg" ? "neg" : "pos");
                    else if (node.querySelector && node.querySelector(OPT_IN)) node.querySelectorAll(OPT_IN).forEach((ta) => attach(ta, ta.dataset.phGroup, ta.dataset.phKind === "neg" ? "neg" : "pos"));
                }
                for (const node of m.removedNodes) {
                    if (node.nodeType !== 1) continue;
                    for (const b of [...boxes]) if (!b.ta.isConnected && (node === b.ta || node.contains(b.ta))) { b.ta._ph = null; b.destroy(); }
                }
            }
        }).observe(document.body, { childList: true, subtree: true });
        window.addEventListener("resize", () => boxes.forEach((b) => b.layout()));
        document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDupMenu(); }, true);
    }

    if (typeof onOptionsChanged === "function") onOptionsChanged(readOptions);
    if (typeof onUiTabChange === "function") onUiTabChange(() => setTimeout(() => { scan(); boxes.forEach((b) => b.layout()); }, 30));
    if (typeof onUiLoaded === "function") onUiLoaded(init);
    else document.addEventListener("DOMContentLoaded", init);
})();
