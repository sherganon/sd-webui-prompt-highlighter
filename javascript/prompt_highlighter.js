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
    // the Prompt Controls extension (<steps:28>, <cfg:7::4>, ...), when it is installed
    const CTL_API = ROOT_URL + "/prompt-controls/api";
    const CTL = { on: false, names: new Set(), types: {} };
    // installed LoRA names, to spot typos
    const NET = { loras: null, at: 0 };
    const HOVER_DELAY = 450;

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
        check: true,
        hover: true,
        hoverErrorsOnly: false,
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
                if (m && CTL.names.has(m[1].toLowerCase())) {
                    // a Prompt Controls tag: its own colour for the name, numbers green, : and :: purple
                    flush();
                    let p = i;
                    push(p, p + 1, "ph-ln"); p += 1;
                    push(p, p + m[1].length, "ph-ck"); p += m[1].length;
                    push(p, p + 1, "ph-ln"); p += 1;
                    const words = CTL.types[m[1].toLowerCase()] === "sampler" || CTL.types[m[1].toLowerCase()] === "scheduler";
                    const re = words ? /(:+)|([^:]+)/g : /(:+)|([+-]?(?:\d+\.?\d*|\.\d+)%?)|([^:\d+.-]+|.)/g;
                    let a;
                    while ((a = re.exec(m[2]))) {
                        const c = a[1] ? "ph-op" : !words && a[2] ? "ph-n" : "ph-cv";
                        push(p, p + a[0].length, c);
                        p += a[0].length;
                    }
                    push(p, p + 1, "ph-ln");
                    i = p + 1;
                    continue;
                }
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
            if (c === "ph-c" || c === "ph-kw" || c === "ph-cm" || c === "ph-op" || c === "ph-ck") { end(); continue; }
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
            this.syntax = []; // Forge's special syntax, explained (prompt_highlighter_explain.js)
            this.ctl = { text: null, tags: [] }; // Prompt Controls tags, checked by its API
            this.ctlReq = null;
            this.ctlTimer = null;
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
            this.onInput = () => { hidePop(); this.changed(); };
            this.onScroll = () => { hidePop(); this.syncScroll(); };
            this.onMove = (e) => hoverMove(this, e);
            this.onLeave = () => hoverLeave();
            this.onKey = (e) => {
                // Shift, Ctrl, the Windows key and shortcuts like Win+Shift+S don't count as typing
                if (QUIET_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
                lastKey = Date.now();
                hidePop();
            };
            ta.addEventListener("input", this.onInput);
            ta.addEventListener("scroll", this.onScroll, { passive: true });
            ta.addEventListener("mousemove", this.onMove);
            ta.addEventListener("mouseleave", this.onLeave);
            ta.addEventListener("keydown", this.onKey);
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
            this.ta.removeEventListener("mousemove", this.onMove);
            this.ta.removeEventListener("mouseleave", this.onLeave);
            this.ta.removeEventListener("keydown", this.onKey);
            if (pop.box === this) hidePop();
            clearTimeout(this.ctlTimer);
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
            if (this.ctl.text !== null && this.ctl.text !== text) this.ctl = { text, tags: shiftTags(this.ctl.text, text, this.ctl.tags) };
            this.text = text;
            this.toks = lex(text);
            this.tags = S.dups ? tagsOf(text, this.toks) : [];
            this.explain();
            updateGroup(this.group);
            this.askSplits();
            this.askControls();
        }

        // what Forge's special syntax does here (for the popups) and what's wrong with it (for the squiggles)
        explain() {
            const X = window.PHExplain;
            this.syntax = X && (S.check || S.hover)
                ? X.findSyntax(this.text || "", { comments: S.comments, positive: this.kind !== "neg", steps: this.steps(), loras: NET.loras, controls: CTL.names })
                : [];
        }

        // the Steps the prompt really gets: a <steps:..> tag, or the slider of this tab
        steps() {
            const t = this.ctl.tags.find((x) => x.name === "steps" && x.used);
            if (t) { const m = /\d+/.exec(t.text.split(":")[1] || ""); if (m) return parseInt(m[0], 10); }
            const id = this.group.startsWith("img2img") ? "img2img_steps" : "txt2img_steps";
            const el = document.querySelector(`#${id} input[type=number]`) || document.querySelector(`#${id} input`);
            const v = el ? parseInt(el.value, 10) : NaN;
            return v > 0 ? v : null;
        }

        // the Width and Height sliders of this tab
        size() {
            const tab = this.group.startsWith("img2img") ? "img2img" : "txt2img";
            const read = (id) => {
                const el = document.querySelector(`#${tab}_${id} input[type=number]`) || document.querySelector(`#${tab}_${id} input`);
                const v = el ? parseInt(el.value, 10) : NaN;
                return v > 0 ? v : null;
            };
            return [read("width"), read("height")];
        }

        askControls(force) {
            clearTimeout(this.ctlTimer);
            if (!CTL.on || !(S.check || S.hover)) return;
            this.ctlTimer = setTimeout(async () => {
                const text = this.ta.value;
                const steps = this.steps();
                const [width, height] = this.size();
                const key = `${steps}:${width}x${height}\u0000${text}`;
                if (!force && this.ctlReq === key) return;
                this.ctlReq = key;
                if (!/<\w+:/.test(text) && !this.ctl.tags.length) { // nothing to check
                    this.ctl = { text, tags: [] };
                    return;
                }
                try {
                    const r = await fetch(`${CTL_API}/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, positive: this.kind !== "neg", steps, width, height }) });
                    if (!r.ok) throw new Error(r.status);
                    const res = await r.json();
                    if (this.ta.value !== text) return;
                    this.ctl = { text, tags: res.tags || [] };
                    this.explain(); // a <steps> tag changes the explanations
                    this.render();
                } catch (e) {
                    this.ctlReq = null;
                }
            }, text_len_delay(this.ta.value));
        }

        // ranges to underline: Prompt Controls tags and Forge syntax with problems
        decor() {
            if (!S.check) return [];
            const out = [];
            for (const t of this.ctl.text === this.text ? this.ctl.tags : []) if (t.severity) out.push({ s: t.start, e: t.end, severity: t.severity });
            if (window.PHExplain) out.push(...window.PHExplain.decor(this.syntax));
            return out;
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
            const decor = this.decor();
            const pts = new Set([0, text.length]);
            for (const t of toks) { pts.add(t.s); pts.add(t.e); }
            for (const d of dups) { pts.add(d.s); pts.add(d.e); }
            for (const d of decor) { if (d.s >= 0 && d.e <= text.length) { pts.add(d.s); pts.add(d.e); } }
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
                let sq = "";
                for (const d of decor) {
                    if (d.s <= a && d.e >= b) {
                        if (d.severity === "error") { sq = " ph-sq-err"; break; }
                        sq = " ph-sq-warn";
                    }
                }
                const cls = tc + (dc ? " " + dc : "") + sq + (S.bands && chunk % 2 === 1 ? " ph-band" : "");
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

    // Prompt Controls results move along with the text the same way
    function shiftTags(before, after, tags) {
        let p = 0;
        const min = Math.min(before.length, after.length);
        while (p < min && before[p] === after[p]) p++;
        let q = 0;
        while (q < min - p && before[before.length - 1 - q] === after[after.length - 1 - q]) q++;
        const delta = after.length - before.length;
        const out = [];
        for (const t of tags) {
            if (t.end <= p) out.push(t);
            else if (t.start >= before.length - q) out.push({ ...t, start: t.start + delta, end: t.end + delta });
        }
        return out;
    }

    // ------------------------------------------------------------------ hover popups

    const pop = { el: null, box: null, target: null, timer: 0, hideTimer: 0, raf: 0, x: 0, y: 0, frozen: false, blurAt: 0 };
    const HIDE_DELAY = 450; // time to move the mouse from the text to the popup
    let lastKey = 0;
    // keys that don't change the text: pressing them (Shift, the Windows key for a screenshot...) keeps the popup open
    const QUIET_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "OS", "CapsLock", "NumLock", "PrintScreen", "ContextMenu", "Fn"]);

    // which character of the prompt is under the mouse: the coloured copy has exactly the box's layout
    function offsetAt(box, x, y) {
        const r = box.ta.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return -1;
        // a line is taller than its letters: count the space above and below them as part of the line
        const lh = parseFloat(getComputedStyle(box.ta).lineHeight) || 0;
        const inside = (rc) => {
            const pad = Math.max(0, (lh - rc.height) / 2) + 1;
            return x >= rc.left && x < rc.right && y >= rc.top - pad && y < rc.bottom + pad;
        };
        const range = document.createRange();
        let at = 0;
        for (const sp of box.content.children) {
            const len = sp.classList.contains("ph-split") ? 0 : sp.textContent.length;
            const node = sp.firstChild;
            if (len && node && [...sp.getClientRects()].some(inside)) {
                for (let k = 0; k < len; k++) {
                    range.setStart(node, k);
                    range.setEnd(node, k + 1);
                    if ([...range.getClientRects()].some(inside)) return at + k;
                }
            }
            at += len;
        }
        return -1;
    }

    // a Prompt Controls tag or a piece of Forge syntax at this position, or null for plain words
    function targetAt(box, pos) {
        if (pos < 0 || pos >= (box.text || "").length) return null;
        if (box.ctl.text === box.text) {
            const t = box.ctl.tags.find((x) => pos >= x.start && pos < x.end);
            if (t) return { kind: "control", key: `c${t.start}:${t.text}`, s: t.start, e: t.end, orig: t.text, tag: t };
        }
        const it = window.PHExplain ? window.PHExplain.pick(box.syntax, pos) : null;
        if (it) return { kind: "syntax", key: `s${it.s}:${it.e}:${it.kind}`, s: it.s, e: it.e, orig: box.text.slice(it.s, it.e), item: it };
        return null;
    }

    function hoverMove(box, e) {
        if (!S.hover) return;
        pop.x = e.clientX;
        pop.y = e.clientY;
        if (e.buttons) { hidePop(); return; } // selecting text
        if (pop.frozen && Date.now() - pop.blurAt > 500) pop.frozen = false; // back from a screenshot or another window
        if (pop.el) {
            if (!pop.raf) pop.raf = requestAnimationFrame(() => { pop.raf = 0; followMouse(box); });
            return;
        }
        clearTimeout(pop.timer);
        pop.timer = setTimeout(() => showPop(box), HOVER_DELAY);
    }

    // while a popup is open it stays as long as the mouse is anywhere inside its tag or group
    // (also on the words inside [ ] and ( )), or on its way to the popup.
    // Resting on something else inside, like a weight within prompt editing, switches to that one.
    function followMouse(box) {
        if (!pop.el || !pop.target) return;
        const pos = offsetAt(box, pop.x, pop.y);
        const t = targetAt(box, pos);
        const keep = () => { clearTimeout(pop.hideTimer); pop.hideTimer = 0; };
        if (box !== pop.box) { if (!pop.hideTimer && !pop.frozen) pop.hideTimer = setTimeout(hidePop, HIDE_DELAY); return; }
        if (t && t.key === pop.target.key) { keep(); clearTimeout(pop.timer); return; }
        const inside = pos < 0 || (pos >= pop.target.s && pos < pop.target.e);
        if (inside) {
            keep();
            clearTimeout(pop.timer);
            if (t) pop.timer = setTimeout(() => showPop(box), HOVER_DELAY);
            return;
        }
        if (!pop.hideTimer && !pop.frozen) pop.hideTimer = setTimeout(hidePop, HIDE_DELAY);
        clearTimeout(pop.timer);
        if (t) pop.timer = setTimeout(() => showPop(box), HOVER_DELAY);
    }

    function hoverLeave() {
        clearTimeout(pop.timer);
        if (pop.el && !pop.hideTimer && !pop.frozen) pop.hideTimer = setTimeout(hidePop, HIDE_DELAY);
    }

    // a screenshot tool (Win+Shift+S) or another window takes the focus: keep the popup where it is
    function freezePop() {
        pop.frozen = true;
        pop.blurAt = Date.now();
        clearTimeout(pop.hideTimer);
        pop.hideTimer = 0;
        clearTimeout(pop.timer);
    }

    function hidePop() {
        clearTimeout(pop.timer);
        clearTimeout(pop.hideTimer);
        pop.hideTimer = 0;
        if (pop.el) pop.el.remove();
        pop.el = pop.box = pop.target = null;
    }

    function showPop(box) {
        if (!S.hover || !box.ta.isConnected) return;
        if (Date.now() - lastKey < 700) return; // still typing
        const t = targetAt(box, offsetAt(box, pop.x, pop.y));
        if (!t) return;
        const problems = t.kind === "control" ? t.tag.problems : t.item.problems;
        if (S.hoverErrorsOnly && !problems.length) return;
        if (t.kind === "syntax" && t.item.kind === "lora" && problems.length) loadLoras(); // maybe it was just added
        renderPop(box, t);
    }

    function node(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    function renderPop(box, t) {
        hidePop();
        let title, lines, problems, summary = "", forms = [], curve = null, curveKind = "", map = null, mapCaption = "";
        if (t.kind === "control") {
            const tag = t.tag, info = tag.info || {};
            title = info.title || `<${tag.written}>`;
            lines = info.explain ? [info.explain] : [];
            problems = tag.problems;
            summary = info.summary || "";
            if (tag.severity === "error") forms = info.forms && info.forms.length ? info.forms : (info.syntax || []).map((s) => ({ syntax: s, meaning: "" }));
            curve = info.curve || null;
            curveKind = tag.name;
            map = info.map || null;
            mapCaption = info.map_caption || "";
        } else {
            title = t.item.title;
            lines = t.item.lines;
            problems = t.item.problems;
        }
        const p = node("div", "ph-pop");
        p.setAttribute("role", "tooltip");
        const sev = problems.some((x) => x.severity === "error") ? "err" : problems.length ? "warn" : "info";
        const head = node("div", "ph-pop-head");
        head.append(node("span", `ph-pop-dot ph-pop-${sev}`), node("span", "ph-pop-title", title));
        p.append(head);
        for (const pr of problems) {
            const row = node("div", `ph-pop-problem ph-pop-${pr.severity === "error" ? "err" : "warn"}`);
            row.append(node("div", "ph-pop-msg", pr.message));
            if (pr.fix) row.append(node("div", "ph-pop-fix", pr.fix));
            if (pr.replacement) {
                const b = node("button", "ph-pop-btn");
                b.type = "button";
                b.append("Change to ", node("code", null, pr.replacement));
                b.addEventListener("mousedown", (e) => e.preventDefault());
                b.addEventListener("click", () => applyFix(box, t, pr.replacement));
                row.append(b);
            }
            p.append(row);
        }
        for (const line of lines) p.append(node("div", "ph-pop-line", line));
        if (curve && curve.length > 1) p.append(curveSvg(curve, curveKind));
        if (map && map.length) p.append(mapSvg(map, mapCaption));
        if (forms.length) {
            const f = node("div", "ph-pop-forms");
            for (const fm of forms) {
                const r = node("div", "ph-pop-form");
                r.append(node("code", null, fm.syntax));
                if (fm.meaning) r.append(node("span", null, fm.meaning));
                f.append(r);
            }
            p.append(f);
        }
        if (summary) p.append(node("div", "ph-pop-summary", summary));
        p.addEventListener("mouseenter", () => { clearTimeout(pop.hideTimer); pop.hideTimer = 0; });
        p.addEventListener("mouseleave", hoverLeave);
        document.body.append(p);
        pop.el = p;
        pop.box = box;
        pop.target = t;
        const w = p.offsetWidth, h = p.offsetHeight, m = 8;
        let x = pop.x + 14, y = pop.y + 20;
        if (x + w > window.innerWidth - m) x = Math.max(m, window.innerWidth - w - m);
        if (y + h > window.innerHeight - m) y = Math.max(m, pop.y - h - 12);
        p.style.left = `${x}px`;
        p.style.top = `${y}px`;
    }

    // a small chart of how a value changes from the first to the last step
    function curveSvg(points, kind) {
        const W = 264, H = 70, L = 30, R = 8, T = 8, B = 18;
        const ys = points.map((p) => p[1]);
        let lo = Math.min(...ys), hi = Math.max(...ys);
        if (kind === "detail") { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
        if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
        const X = (x) => L + x * (W - L - R);
        const Y = (y) => T + (1 - (y - lo) / (hi - lo)) * (H - T - B);
        const d = points.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(" ");
        const f = (v) => String(Math.round(v * 100) / 100);
        const zero = kind === "detail" ? `<line x1="${L}" x2="${W - R}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" class="ph-pop-axis" stroke-dasharray="3 3"/>` : "";
        const wrap = node("div", "ph-pop-curve");
        wrap.innerHTML =
            `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">` +
            `<line x1="${L}" x2="${L}" y1="${T}" y2="${H - B}" class="ph-pop-axis"/>` +
            `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" class="ph-pop-axis"/>${zero}` +
            `<path d="${d}" class="ph-pop-line-path"/>` +
            `<text x="${L - 4}" y="${T + 4}" text-anchor="end">${f(hi)}</text>` +
            `<text x="${L - 4}" y="${H - B}" text-anchor="end">${f(lo)}</text>` +
            `<text x="${L}" y="${H - 4}">first step</text>` +
            `<text x="${W - R}" y="${H - 4}" text-anchor="end">last step</text></svg>`;
        return wrap;
    }

    // where <light:...> pushes the image towards bright or dark, as a small grey picture
    function mapSvg(rows, caption) {
        const W = 132, H = 88, cw = W / rows[0].length, ch = H / rows.length;
        let cells = "";
        rows.forEach((row, y) => row.forEach((v, x) => {
            const g = Math.round(Math.min(1, Math.max(0, v)) * 255);
            cells += `<rect x="${(x * cw).toFixed(2)}" y="${(y * ch).toFixed(2)}" width="${(cw + 0.5).toFixed(2)}" height="${(ch + 0.5).toFixed(2)}" fill="rgb(${g},${g},${g})"/>`;
        }));
        const wrap = node("div", "ph-pop-map");
        wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><defs><filter id="ph-blur"><feGaussianBlur stdDeviation="4"/></filter></defs><g filter="url(#ph-blur)">${cells}</g><rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" class="ph-pop-axis"/></svg>`;
        wrap.append(node("span", null, caption || "Lighter and darker areas the image is pushed towards"));
        return wrap;
    }

    // replace the tag with the suggested one, as if typed (so Ctrl+Z undoes it)
    function applyFix(box, t, replacement) {
        const ta = box.ta;
        const text = ta.value;
        let s = t.s, e = t.e;
        if (text.slice(s, e) !== t.orig) {
            const k = text.indexOf(t.orig);
            if (k < 0) { hidePop(); return; }
            s = k;
            e = k + t.orig.length;
        }
        hidePop();
        ta.focus();
        ta.setSelectionRange(s, e);
        let ok = false;
        try { ok = document.execCommand("insertText", false, replacement); } catch (err) { ok = false; }
        if (!ok) {
            ta.setRangeText(replacement, s, e, "end");
            ta.dispatchEvent(new Event("input", { bubbles: true }));
        }
    }

    // ------------------------------------------------------------------ Prompt Controls and LoRA names

    async function loadControls() {
        try {
            const r = await fetch(`${CTL_API}/tags`);
            if (!r.ok) throw new Error(r.status);
            const res = await r.json();
            const tags = res.tags || {};
            CTL.names = new Set(Object.keys(tags));
            CTL.types = Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, v.type]));
            CTL.on = CTL.names.size > 0;
        } catch (e) {
            CTL.on = false; // not installed: everything else works as before
            CTL.names = new Set();
        }
        for (const b of boxes) { b.text = null; b.update(); }
    }

    async function loadLoras(force) {
        if (!force && Date.now() - NET.at < 15000) return;
        NET.at = Date.now();
        try {
            const r = await fetch(`${API}/networks`);
            if (!r.ok) throw new Error(r.status);
            const res = await r.json();
            NET.loras = Array.isArray(res.loras) ? new Set(res.loras) : null;
        } catch (e) {
            NET.loras = null;
        }
        for (const b of boxes) { b.explain(); b.render(); }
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
        S.check = pick("ph_check", true);
        S.hover = pick("ph_hover", true);
        S.hoverErrorsOnly = pick("ph_hover_errors_only", false);
        if (before === JSON.stringify(S)) return;
        detachAll();
        scan();
    }

    function init() {
        if (window.__promptHighlighter) return;
        window.__promptHighlighter = { boxes, groups, lex, tagsOf, shiftSplits, shiftTags, S, CTL, NET, rescan: scan, offsetAt, targetAt, hidePop };
        readOptions();
        scan();
        loadControls();
        loadLoras(true);
        // a different Steps value or size changes the explanations ("from step 12 of 28")
        let stepsRaf = 0;
        const stepsChanged = (e) => {
            if (!e.target || !e.target.closest || !e.target.closest("#txt2img_steps, #img2img_steps, #txt2img_width, #txt2img_height, #img2img_width, #img2img_height")) return;
            if (stepsRaf) return;
            stepsRaf = requestAnimationFrame(() => {
                stepsRaf = 0;
                boxes.forEach((b) => { b.explain(); b.render(); b.askControls(); });
            });
        };
        document.addEventListener("input", stepsChanged, true);
        document.addEventListener("change", stepsChanged, true);
        window.addEventListener("scroll", () => { if (pop.el && !pop.frozen) hidePop(); }, true);
        window.addEventListener("blur", () => { if (pop.el) freezePop(); });
        document.addEventListener("visibilitychange", () => { if (document.hidden && pop.el) freezePop(); });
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
        document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeDupMenu(); hidePop(); } }, true);
    }

    if (typeof onOptionsChanged === "function") onOptionsChanged(readOptions);
    if (typeof onUiTabChange === "function") onUiTabChange(() => setTimeout(() => { scan(); boxes.forEach((b) => b.layout()); }, 30));
    if (typeof onUiLoaded === "function") onUiLoaded(init);
    else document.addEventListener("DOMContentLoaded", init);
})();
