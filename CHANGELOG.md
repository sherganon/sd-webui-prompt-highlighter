# Changelog

## 1.2.2 — 2026-12-26

### Fixed
- At 100% browser zoom (seen on Windows) the text cursor and the coloured letters could drift apart, so typing and moving the cursor felt like it skipped letters. Both layers now space every letter the same way (no kerning or joined letters)

## 1.2.1 — 2026-12-20

### Changed
- The small light/dark picture in a popup can have its own caption (used by Prompt Controls 0.4.0's `<splotch>`)

## 1.2.0 — 2026-12-20

### Added
- Popups for Prompt Controls 0.2.0's `<light>` (with a small picture of the light and dark areas) and `<bigres>` (with the size the layout is planned at)
- The Width and Height sliders are sent to Prompt Controls, and explanations update when they change

## 1.1.1 — 2026-12-20

### Fixed
- An open popup stays while the mouse moves anywhere inside its tag or group, including the words inside long `[ ]` and `( )` groups and the space between lines. Resting on something else inside (like a weight inside prompt editing) switches to that popup
- More time (0.45 s) to move the mouse from the text onto the popup
- Shift, Ctrl, Alt, the Windows key and shortcuts like Win+Shift+S no longer close the popup, so you can take a screenshot of it. It also stays while another window or the Snipping Tool has the focus

## 1.1.0 — 2026-12-20

### Added
- Problems underlined in red (Forge ignores it or reads it differently) and yellow (works, but probably not as you meant)
- Popups when the mouse rests on special syntax: weights and brackets (with the total from the brackets around them), `[from:to:when]` with the real step numbers from the Steps slider, `[a|b]`, Dynamic Prompts `{a|b}` and `__wildcards__`, `<lora:…>` (strength, LoRA Control schedules, whether it's installed), `BREAK`, `AND`, escaped brackets, unclosed and extra brackets. Plain words never get one; long groups only react to their brackets
- New checks: LoRA names that don't exist (with the right spelling when it's close), very high LoRA strengths, LoRA and other `<…>` tags in the negative prompt, `AND` in the negative prompt, total weights of ×1.5 and more, `[tag:1.2]` written as a weight, prompt editing that never switches or that Forge can't read
- One-click fixes in the popup (Ctrl+Z undoes them)
- Prompt Controls support: its tags get their own colours, underlines from its checks, popups with what the tag does, a fix button and a chart for CFG and detail
- Settings: underline problems, popups, popups only for problems
- `/prompt-highlighter/api/networks` lists the installed LoRA names
- Tests for the syntax explanations (`node --test tests/explain.test.cjs`)

### Fixed
- Chunks of 75 tokens in the negative prompt now count `<lora:…>` and similar tags, because Forge reads them as words there

## 1.0.1 — 2026-12-20

### Changed
- Brighter commas in the dark theme, easier to see while still a little dimmer than the tags

## 1.0.0 — 2026-12-20

### Added
- Code editor colours (VS Code Dark+ / Light+) in the txt2img, img2img and Hires prompt boxes and in the Character Gallery's prompt boxes
- Brackets coloured by kind and nesting depth; unclosed or extra brackets in red with a wavy underline
- Weights, LoRA tags (keyword, name, weight), BREAK, AND, prompt editing `[from:to:when]`, alternation `[a|b]`, Dynamic Prompts `{a|b}` and `__wildcards__`, escaped brackets, comments
- Lines where Forge starts a new chunk of 75 tokens, worked out on the server exactly like Forge (comments, LoRA tags, AND, schedules, emphasis, BREAK, comma backtracking with "Token Wrap Length", embeddings) with the loaded model's tokenizer. Red ✂ when a split cuts a tag in half. Every second chunk tinted
- Repeated tags marked (first filled, repeats striped), counted across the positive and negative prompt; a button in the corner lists them and selects each copy
- Settings → Prompt Highlighter to turn each part on or off, and an optional code editor background
