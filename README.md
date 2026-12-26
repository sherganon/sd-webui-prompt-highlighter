# Prompt Highlighter for Forge Neo

**Colour-coded prompts like in a code editor, with the exact 75-token chunk splits, repeated tags marked, and mistakes underlined with a fix one click away.**

An extension for [Stable Diffusion WebUI Forge – Neo](https://github.com/Haoming02/sd-webui-forge-classic/tree/neo) that colours your prompts with VS Code's Dark+ colours (Light+ in the light theme). You can see at a glance which bracket closes which, where a weight or LoRA is, where Forge cuts your prompt into chunks of 75 tokens, and which tags you accidentally wrote twice.

You keep typing in Forge's own prompt box: autocomplete, Ctrl+Up/Down for weights, undo and paste all work the same. The colours are drawn exactly behind your text.

![Prompt Highlighter overview](docs/screenshots/prompt.png)

---

## Features

**Colours**

| What | Looks like |
|---|---|
| tags | light grey (VS Code's normal text) |
| commas | dimmed |
| `( )` `[ ]` `{ }` | gold, purple and blue, with nested ones in a lighter or darker shade |
| a bracket that is never closed (or closed twice) | red with a wavy underline |
| weights `:1.2` | the colon light blue, the number green |
| `<lora:name:0.8>` | `<` `>` grey, `lora` blue, the name teal, the weight green |
| `BREAK`, `AND`, `\|` in `[a\|b]` and `{a\|b}`, the colons in `[from:to:0.5]` | purple |
| wildcards `__name__` | orange |
| escaped brackets `\(` `\)` | yellow |
| comments `# …`, `// …`, `/* … */` | green (only when Forge's "Remove Comments from Prompts" is on) |

**Chunks of 75 tokens**
- A thin numbered line shows where each new chunk starts (75, 150, 225…), and every second chunk is lightly tinted
- **Blue line:** the split falls between tags
- **Red line with ✂:** the split cuts a tag in half. Move the tag, shorten the prompt, or put a `BREAK` before it
- The splits are calculated exactly the way Forge does it, with the loaded model's own tokenizer: comments and LoRA tags removed, `[from:to:when]`, `AND`, emphasis, `BREAK`, comma backtracking ("Token Wrap Length") and embeddings are all taken into account
- Models that don't use 75-token chunks (Flux, Qwen, Z-Image…) show no lines

**Repeated tags**
- A tag you wrote twice is marked: the first one filled, the repeats striped
- The positive and negative prompts count together, so `smile` in both is caught too
- `(smile:1.2)`, `[smile]`, `smile` and `Smile` count as the same tag; LoRAs are compared by name
- A small counter in the corner of the box shows how many tags are repeated. Click it for the list, and click a tag there to jump to its next copy

**Mistakes underlined, explanations on hover**
- **Red wavy line:** Forge ignores it or reads it differently than you probably meant (an unclosed bracket, a LoRA that isn't installed, a `<lora:…>` in the negative prompt, `[tag:1.2]` written like a weight, prompt editing Forge can't read)
- **Yellow wavy line:** it works, but maybe not as you meant (a very high LoRA strength, weights that add up to ×1.5 or more, prompt editing that never switches)
- **Rest the mouse** on special syntax and a small popup says what it does with your numbers: the total weight of `((nested:1.2))` brackets, the real step where `[from:to:0.4]` switches (from the Steps slider), LoRA strengths and LoRA Control schedules, `[a|b]`, `{a|b}`, `__wildcards__`, `BREAK`, `AND`, escaped brackets. Plain words never get a popup
- If something is wrong, the popup says how to fix it, often with a **fix button**. Ctrl+Z undoes it
- LoRA names are checked against your installed LoRAs, with the right spelling suggested when it's close
- The popup stays while you move the mouse onto it, and while you take a screenshot (Win+Shift+S)

**Works with Prompt Controls**
- With [Prompt Controls](https://github.com/sherganon/sd-webui-prompt-controls) installed, its tags (`<cfg:7::4>`, `<steps:28>`, `<light:left>`…) get their own colours, mistakes in them are underlined, and their popups show what the tag does, a fix button, and small charts (how CFG or detail changes over the steps, where the light falls)

**Where it works**
- txt2img, img2img and Hires prompt boxes
- The prompt boxes of [Character Gallery](https://github.com/sherganon/sd-webui-character-gallery), if you use it

| Brackets & weights | Chunk splits | Repeated tags |
|---|---|---|
| ![Brackets](docs/screenshots/brackets.png) | ![Chunks](docs/screenshots/chunks.png) | ![Repeats](docs/screenshots/repeats.png) |

---

## Installation

1. In Forge Neo, open **Extensions → Install from URL**
2. Paste `https://github.com/sherganon/sd-webui-prompt-highlighter` and click **Install**
3. **Fully restart Forge** (close the console window and run `webui-user.bat` again). "Reload UI" is not enough the first time

No extra packages are needed. Everything it uses already ships with Forge.

**Manual install:** download the repo as a zip and unpack it into `sd-webui-forge-neo/extensions/sd-webui-prompt-highlighter/`.

### Updating
**Extensions → Check for updates → Apply and restart UI.**

---

## Settings

**Settings → Prompt Highlighter:** turn colours, repeated tags, chunk lines and chunk tint on or off, optionally give the prompt boxes VS Code's code editor background, and choose whether to underline problems and show popups (or popups only for problems).

---

## For extension developers

Any `<textarea data-ph-group="name" data-ph-kind="pos">` (or `neg`) gets coloured too. Boxes with the same group count repeated tags together.

`GET /prompt-highlighter/api/networks` lists the installed LoRA names.

---

## Compatibility

- Made for **Forge Neo** (tested on Forge Neo 2.17)
- Works alongside tag autocomplete and Forge's own weight shortcuts
- Probably works on other Forge / A1111-based WebUIs, but they aren't tested

## Changelog

See [CHANGELOG.md](CHANGELOG.md). Current version: **1.2.1**

## Feedback & bugs

Found a bug or have an idea? Please open an [issue](../../issues) and include your Forge version and, if possible, the error from the console window.

## License

[AGPL-3.0](LICENSE), the same license as Forge itself. You can use, change and share it. If you share a changed version, it has to stay open source under the same license.

Made by **sherganon**.
