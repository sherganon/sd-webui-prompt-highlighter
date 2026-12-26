// Prompt Highlighter: what Forge's special syntax does here, and what is wrong with it.
// Only reads text (no page access), so it can be tested on its own. Used by prompt_highlighter.js
// for the hover popups and the red and yellow squiggles.
(function (root) {
    "use strict";

    const NUM = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)\s*$/;
    const LONG = 40; // groups longer than this only react to their brackets, not to every word inside

    const fmt = (v) => String(Math.round(v * 100) / 100);
    const pct = (v) => fmt(v * 100) + "%";
    function q(s) {
        s = String(s).replace(/\s+/g, " ").trim();
        return `“${s.length > 34 ? s.slice(0, 33) + "…" : s}”`;
    }
    function list(parts) {
        const p = parts.map(q);
        return p.length <= 2 ? p.join(" and ") : p.slice(0, -1).join(", ") + " and " + p[p.length - 1];
    }

    function commentSpans(text) {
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

    // Forge's rule for [from:to:when]: a number with a dot is a share of the steps, without a dot a step number.
    // Returns the last step (from 1) that still uses "from", like Forge (modules/prompt_parser.py).
    function scheduleStep(when, steps) {
        const v = parseFloat(when);
        if (when.includes(".")) return steps ? Math.min(steps, Math.trunc(v * steps)) : null;
        return steps ? Math.min(steps, Math.trunc(v)) : Math.trunc(v);
    }

    function levenshtein(a, b) {
        if (Math.abs(a.length - b.length) > 4) return 99;
        let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) {
            const cur = [i];
            for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            prev = cur;
        }
        return prev[b.length];
    }

    function closestName(name, names) {
        const low = name.toLowerCase();
        let best = null, bestD = 99;
        for (const n of names) {
            const nl = n.toLowerCase();
            if (nl === low) return n;
            const d = levenshtein(low, nl);
            if (d < bestD) { best = n; bestD = d; }
        }
        return bestD <= Math.max(2, Math.floor(low.length / 4)) ? best : null;
    }

    // --------------------------------------------------------------------------- the parts

    function scheduleText(from, to, when, steps) {
        const lines = [];
        const problems = [];
        const share = when.includes(".");
        const v = parseFloat(when);
        const k = scheduleStep(when, steps);
        const at = share ? `${pct(v)} of the steps` : `step ${Math.trunc(v)}`;
        const never = share ? v >= 1 || (steps && k >= steps) : steps ? k >= steps : false;
        const atStart = steps ? k <= 0 : !share && Math.trunc(v) <= 0;
        if (from && to) {
            if (never) {
                problems.push({ severity: "warning", message: `${q(to)} never appears, because the switch is after the last step${steps ? ` (${steps})` : ""}.`, fix: "Use a smaller number, like 0.5 for halfway." });
            } else if (atStart) {
                problems.push({ severity: "warning", message: `${q(from)} is never used, because the switch is at the very start.`, fix: "" });
            } else if (steps) {
                lines.push(`${q(from)} for the first ${k} steps, then ${q(to)} from step ${k + 1} of ${steps}.`);
            } else {
                lines.push(`${q(from)} until ${at}, then ${q(to)}.`);
            }
        } else if (to) {
            if (never) {
                if (share && v >= 1) {
                    problems.push({
                        severity: "warning",
                        message: `This is prompt editing, not a weight: ${q(to)} would be added after the last step, so it never appears.`,
                        fix: `For a weight, use round brackets: (${to.trim()}:${when.trim()}).`,
                        replacement: `(${to.trim()}:${when.trim()})`,
                    });
                } else {
                    problems.push({ severity: "warning", message: `${q(to)} never appears, because it would be added after the last step.`, fix: "Use a smaller number, like 0.5 for halfway." });
                }
            } else if (atStart) {
                lines.push(`${q(to)} the whole time.`);
            } else if (steps) {
                lines.push(`${q(to)} is added from step ${k + 1} of ${steps}.`);
            } else {
                lines.push(`${q(to)} is added after ${at}.`);
            }
        } else if (from) {
            if (never) {
                problems.push({ severity: "warning", message: `${q(from)} is never removed, because the point is after the last step.`, fix: "Use a smaller number, like 0.5 for halfway." });
            } else if (atStart) {
                problems.push({ severity: "warning", message: `${q(from)} is never used, because it's removed right at the start.`, fix: "" });
            } else if (steps) {
                lines.push(`${q(from)} is removed after step ${k} of ${steps}.`);
            } else {
                lines.push(`${q(from)} is removed after ${at}.`);
            }
        }
        const w = when.trim();
        if (problems.length) {
            // the problem already says what happens
        } else if (share) {
            lines.push(`${w} has a dot, so it's a share of the steps (${pct(v)}) and stays in place when you change Steps.`);
        } else {
            const sug = steps && v > 0 && v < steps ? (v / steps).toFixed(2) : "0.5";
            lines.push(`${w} has no dot, so it means step ${Math.trunc(v)}, even when you change Steps. For a share of the steps write ${sug}.`);
        }
        return { lines, problems };
    }

    function loraItem(name, args, s, e, o) {
        const it = { kind: "lora", s, e, hot: [[s, e]], title: "LoRA", lines: [], problems: [] };
        const ctl = /^\[([^\]]*)\]$/.exec((args[1] || "").trim());
        if (ctl && args.length === 2) {
            it.title = "LoRA with changing strength";
            const parts = ctl[1].split(",").map((c) => c.split("@").map((x) => x.trim()));
            const ok = parts.length > 1 && parts.every((p) => p.length === 2 && NUM.test(p[0]) && NUM.test(p[1]));
            if (ok) {
                it.lines.push(`${q(name)}: strength ${parts.map((p) => `${fmt(parseFloat(p[0]))} at ${pct(parseFloat(p[1]))}`).join(", then ")}.`);
                it.lines.push("This is Forge's LoRA Control. It only works when Forge applies LoRAs on the fly; otherwise the console says “LoRA Control requires on-the-fly Patching” and it's skipped.");
            } else {
                it.problems.push({ severity: "error", message: "Forge can't read this strength schedule.", fix: "Write strength@point pairs, at least two, like [1@0,0@0.5] (points from 0 to 1)." });
            }
        } else {
            const named = {};
            const pos = [];
            for (const a of args.slice(1)) {
                const kv = a.split("=");
                if (kv.length === 2) named[kv[0].trim()] = kv[1];
                else pos.push(a);
            }
            const teRaw = named.te ?? pos[0] ?? "1";
            const unetRaw = named.unet ?? pos[1] ?? teRaw;
            const bad = [teRaw, unetRaw].find((x) => !NUM.test(x));
            if (bad !== undefined) {
                it.problems.push({ severity: "error", message: `${q(bad)} isn't a number, so the LoRA fails to load.`, fix: "Write a strength like <lora:name:0.8>." });
            } else {
                const te = parseFloat(teRaw), unet = parseFloat(unetRaw);
                it.lines.push(te === unet ? `${q(name)} at strength ${fmt(te)}.` : `${q(name)}: text encoder strength ${fmt(te)}, image model strength ${fmt(unet)}.`);
                const top = Math.max(Math.abs(te), Math.abs(unet));
                if (top > 1.5) it.problems.push({ severity: "warning", message: `Strength ${fmt(top)} is very high. Most LoRAs are made for 0.6 to 1 and break the image above that.`, fix: "" });
                else if (te === 0 && unet === 0) it.problems.push({ severity: "warning", message: "Strength 0 does nothing.", fix: "" });
            }
        }
        if (o.loras && !o.loras.has(name)) {
            const near = closestName(name, o.loras);
            if (near) {
                it.problems.unshift({
                    severity: "error",
                    message: `Forge can't find a LoRA called ${q(name)}, so it's skipped.`,
                    fix: near.toLowerCase() === name.toLowerCase() ? `LoRA names must match exactly: ${near}.` : `Did you mean ${near}?`,
                    replacement: "<lora:" + [near, ...args.slice(1)].join(":") + ">",
                });
            } else {
                it.problems.unshift({ severity: "error", message: `Forge can't find a LoRA called ${q(name)}, so it's skipped.`, fix: "Check the name in the LoRA tab. If you just added the file, click Refresh there." });
            }
        }
        return it;
    }

    // --------------------------------------------------------------------------- reading a prompt

    // o: { comments, positive, steps, loras: Set of names or null, controls: Set of Prompt Controls tag names }
    function findSyntax(text, o) {
        o = Object.assign({ comments: true, positive: true, steps: null, loras: null, controls: new Set() }, o || {});
        const items = [];
        const comments = o.comments ? commentSpans(text) : [];
        const stacks = { "(": [], "[": [], "{": [] };
        const openOf = { ")": "(", "]": "[", "}": "{" };
        const open = []; // all open brackets, innermost last
        const wordStart = (k) => k === 0 || !/\w/.test(text[k - 1]);
        const n = text.length;
        let i = 0, ci = 0;

        function close(fr, e) {
            const s = fr.s;
            const inner = text.slice(s + 1, e);
            const hot = [[s, s + 1], [e, e + 1]];
            const whole = inner.length <= LONG;
            if (whole) hot.push([s, e + 1]);
            const it = { s, e: e + 1, hot, lines: [], problems: [] };
            if (fr.kind === "(") {
                const m = /:\s*([+-]?[.\d]+)\s*$/.exec(inner); // Forge's weight pattern
                if (m && NUM.test(m[1])) {
                    Object.assign(it, { kind: "weight", own: parseFloat(m[1]), label: inner.slice(0, m.index) });
                    hot.push([s + 1 + m.index, e]);
                } else {
                    Object.assign(it, { kind: "paren", own: 1.1, label: inner });
                }
            } else if (fr.kind === "[") {
                const colons = fr.colons, bars = fr.bars;
                const last = colons.length ? text.slice(colons[colons.length - 1] + 1, e) : "";
                for (const c of [...colons, ...bars]) hot.push([c, c + 1]);
                if (bars.length && !colons.length) {
                    const opts = [];
                    let a = s + 1;
                    for (const b of bars) { opts.push(text.slice(a, b)); a = b + 1; }
                    opts.push(text.slice(a, e));
                    Object.assign(it, { kind: "alternate", title: "Alternation" });
                    const shown = opts.map((x) => x.trim() || "nothing");
                    it.lines.push(opts.length === 2
                        ? `Switches between ${list(shown)} on every step, which blends them into one.`
                        : `Cycles through ${list(shown)}, one per step, which blends them.`);
                } else if (colons.length && colons.length <= 2 && !bars.length && NUM.test(last)) {
                    const from = colons.length === 2 ? text.slice(s + 1, colons[0]) : "";
                    const to = colons.length === 2 ? text.slice(colons[0] + 1, colons[1]) : text.slice(s + 1, colons[0]);
                    hot.push([colons[colons.length - 1] + 1, e]);
                    Object.assign(it, { kind: "schedule", title: "Prompt editing", from: from.trim(), to: to.trim(), when: last.trim() });
                } else if (colons.length || bars.length) {
                    Object.assign(it, { kind: "broken-schedule", title: "Prompt editing that Forge can't read" });
                    it.problems.push({
                        severity: "warning",
                        message: "This isn't valid prompt editing. Because of it, Forge ignores all prompt editing in this prompt and reads the brackets as “weaker”.",
                        fix: "Use [from:to:0.5], [add:0.5], [remove::0.5] or [a|b]. The last part of prompt editing must be a number.",
                    });
                } else {
                    Object.assign(it, { kind: "square", own: 1 / 1.1, label: inner });
                }
            } else {
                if (text[s - 1] === "$") return; // a Dynamic Prompts variable ${...}
                const m = /^\s*(\d+(?:-\d+)?)\s*\$\$/.exec(inner);
                const opts = [];
                let a = s + 1 + (m ? m[0].length : 0);
                for (const b of fr.bars) { opts.push(text.slice(a, b)); a = b + 1; hot.push([b, b + 1]); }
                opts.push(text.slice(a, e));
                Object.assign(it, { kind: "dynamic", title: "Dynamic Prompts" });
                const shown = opts.map((x) => x.trim() || "nothing");
                if (opts.length < 2) it.lines.push(`Dynamic Prompts reads this as a choice, but there is only one option: ${q(shown[0])}.`);
                else if (m) it.lines.push(`Dynamic Prompts picks ${m[1].replace("-", " to ")} of ${list(shown)} for each image.`);
                else it.lines.push(`Dynamic Prompts picks one of ${list(shown)} for each image.`);
            }
            items.push(it);
        }

        while (i < n) {
            while (ci < comments.length && comments[ci][1] <= i) ci++;
            if (ci < comments.length && comments[ci][0] === i) { i = comments[ci][1]; continue; }
            const ch = text[i];
            if (ch === "\\" && i + 1 < n && text[i + 1] !== "\n") {
                if ("()[]".includes(text[i + 1])) {
                    items.push({ kind: "escape", s: i, e: i + 2, hot: [[i, i + 2]], title: "Escaped bracket", lines: [`A real ${text[i + 1]} character, not a weight. For tags that contain brackets, like character \\(series\\).`], problems: [] });
                }
                i += 2;
                continue;
            }
            if (ch === "<") {
                const m = /^<(\w+):([^>\n]+)>/.exec(text.slice(i, i + 300));
                if (m) {
                    const low = m[1].toLowerCase();
                    const s = i, e = i + m[0].length;
                    if (!o.controls.has(low)) {
                        if (!o.positive) {
                            items.push({
                                kind: "network-neg", s, e, hot: [[s, e]], title: low === "lora" ? "LoRA" : "Tag", lines: [],
                                problems: [{ severity: "error", message: "Tags like this only work in the positive prompt. Here Forge sends it to the model as plain words.", fix: "Move it to the positive prompt." }],
                            });
                        } else if (low === "lora" || low === "lyco") {
                            const args = m[2].split(":");
                            items.push(loraItem(args[0].trim(), args, s, e, o));
                        }
                    }
                    i = e;
                    continue;
                }
            }
            if (ch === "_" && text[i + 1] === "_" && wordStart(i)) {
                const m = /^__[^\s,()[\]{}<>|_][^\s,()[\]{}<>|]*?__/.exec(text.slice(i, i + 200));
                if (m) {
                    const name = m[0].slice(2, -2);
                    items.push({ kind: "wildcard", s: i, e: i + m[0].length, hot: [[i, i + m[0].length]], title: "Wildcard", lines: [`Dynamic Prompts replaces this with a random line from the wildcard file ${q(name)}.`], problems: [] });
                    i += m[0].length;
                    continue;
                }
            }
            if ((ch === "B" || ch === "A") && wordStart(i)) {
                const m = /^(BREAK|AND)(?!\w)/.exec(text.slice(i, i + 6));
                if (m) {
                    const s = i, e = i + m[1].length;
                    if (m[1] === "BREAK") {
                        items.push({ kind: "break", s, e, hot: [[s, e]], title: "BREAK", lines: ["Starts a new chunk of 75 tokens here. The tags before and after it are read separately, which can help keep things apart, like two characters' colours."], problems: [] });
                    } else {
                        const it = { kind: "and", s, e, hot: [[s, e]], title: "AND", lines: ["Splits the prompt into separate prompts that are mixed at every step. Each part costs an extra pass of the model, so it's slower. A part can end with a weight, like “AND a cat :1.2”."], problems: [] };
                        if (!o.positive) it.problems.push({ severity: "warning", message: "AND only works in the positive prompt. Here the model reads it as a word.", fix: "" });
                        items.push(it);
                    }
                    i = e;
                    continue;
                }
            }
            if (ch === "(" || ch === "[" || ch === "{") {
                const fr = { kind: ch, s: i, colons: [], bars: [] };
                stacks[ch].push(fr);
                open.push(fr);
                i += 1;
                continue;
            }
            if (ch === ")" || ch === "]" || ch === "}") {
                const kind = openOf[ch];
                const fr = stacks[kind].pop();
                if (fr) {
                    open.splice(open.lastIndexOf(fr), 1);
                    close(fr, i);
                } else {
                    items.push({
                        kind: "extra-bracket", s: i, e: i + 1, hot: [[i, i + 1]], bracket: true, title: "Extra bracket", lines: [],
                        problems: [{ severity: "error", message: `This ${ch} has no matching ${kind} before it, so Forge reads it as a normal character.`, fix: `Remove it, or add a ${kind} where the group should start.` }],
                    });
                }
                i += 1;
                continue;
            }
            if ((ch === ":" || ch === "|") && open.length) {
                const fr = open[open.length - 1];
                (ch === ":" ? fr.colons : fr.bars).push(i);
            }
            i += 1;
        }
        for (const fr of open) {
            const what = { "(": "so everything after it is 10% stronger", "[": "so everything after it is about 9% weaker", "{": "so Dynamic Prompts can't read it" }[fr.kind];
            const closer = { "(": ")", "[": "]", "{": "}" }[fr.kind];
            items.push({
                kind: "unclosed", s: fr.s, e: fr.s + 1, hot: [[fr.s, fr.s + 1]], bracket: true, title: "Unclosed bracket", lines: [],
                problems: [{ severity: "error", message: `This ${fr.kind} is never closed, ${what}.`, fix: `Add a ${closer} where the group should end.` }],
            });
        }

        // weights multiply with the brackets around them
        const emph = items.filter((it) => it.own !== undefined);
        for (const it of emph) {
            it.total = it.own;
            for (const outer of emph) if (outer !== it && outer.s < it.s && outer.e > it.e) it.total *= outer.own;
        }
        for (const it of emph) {
            const inner = emph.some((x) => x !== it && x.s > it.s && x.e < it.e && x.total > 1.5);
            if (it.total > 1.5 && !inner) {
                it.problems.push({ severity: "warning", message: `×${fmt(it.total)} in total is very strong. Above about 1.5 the image often breaks; 1.1 to 1.4 is usually enough.`, fix: "" });
            }
            if (it.kind === "weight" && it.own <= 0) {
                it.problems.push({ severity: "warning", message: "A weight of 0 or less doesn't remove it from the image.", fix: "Put it in the negative prompt instead." });
            }
        }
        // the explanations, with the real numbers
        for (const it of items) {
            if (it.kind === "weight") {
                const w = it.own;
                it.title = `Weight ×${fmt(w)}`;
                it.lines.push(w > 1 ? `${q(it.label)} is ${fmt((w - 1) * 100)}% stronger.` : w === 1 ? "×1: no change." : w > 0 ? `${q(it.label)} is ${fmt((1 - w) * 100)}% weaker.` : `${q(it.label)} with weight ${fmt(w)}.`);
            } else if (it.kind === "paren") {
                it.title = "Round brackets ×1.1";
                it.lines.push(`Make ${q(it.label)} 10% stronger. Write (text:1.2) to choose the strength yourself.`);
            } else if (it.kind === "square") {
                it.title = "Square brackets ÷1.1";
                it.lines.push(`Make ${q(it.label)} about 9% weaker (×0.91).`);
            } else if (it.kind === "schedule") {
                const r = scheduleText(it.from, it.to, it.when, o.steps);
                it.lines.push(...r.lines);
                it.problems.push(...r.problems);
            }
            if (it.total !== undefined && Math.abs(it.total - it.own) > 1e-9) it.lines.push(`With the brackets around it: ×${fmt(it.total)} in total.`);
        }
        return items.sort((a, b) => a.s - b.s || b.e - a.e);
    }

    // the innermost part whose hot area is at this position
    function pick(items, pos) {
        let best = null;
        for (const it of items) {
            if (!it.hot.some(([a, b]) => pos >= a && pos < b)) continue;
            if (!best || it.e - it.s < best.e - best.s) best = it;
        }
        return best;
    }

    // ranges to underline: {s, e, severity}
    function decor(items) {
        const out = [];
        for (const it of items) {
            if (!it.problems.length || it.bracket) continue; // brackets already show their own red underline
            const sev = it.problems.some((p) => p.severity === "error") ? "error" : "warning";
            out.push({ s: it.s, e: it.e, severity: sev });
        }
        return out;
    }

    const api = { findSyntax, pick, decor, commentSpans, scheduleStep, closestName };
    root.PHExplain = api;
    if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
