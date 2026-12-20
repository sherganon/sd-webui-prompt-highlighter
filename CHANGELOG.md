# Changelog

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
