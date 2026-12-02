# 📊 Copilot CLI Status Line

A compact, single-file status line for [GitHub Copilot CLI](https://github.com/features/copilot/cli), powered by Node.js. Adapted from [xurxomr/claude-statusline](https://github.com/xurxomr/claude-statusline).

```
📁 myproject │ 🌿 main │ claude-sonnet-5.5 · medium │ 🔓 /yolo │ ctx [███░░░░░░░] 74% left 52k/200k ↓12k │ +42 -7 │ 3 req
```

Everything is flush left and ordered by importance. It adapts to narrow terminals by dropping the least important segments first. Local only: no network requests, no credential access, no dependencies.

## ✨ Features

- 📁 **Directory** and 🌿 **git branch**
- 🤖 **Model** as reported by Copilot (it already includes the reasoning effort, e.g. `claude-sonnet-5.5 · medium`)
- 🔓 **YOLO indicator**: always shows the `/yolo` command; when allow-all is active it turns into a bold white-on-red ` ⚠️ YOLO ON ` badge followed by `/yolo off`
- 🧠 **Context window** as a bar, with what is left, the current context size over the limit and output tokens (`↓`) when non-zero
- ✏️ **Lines added/removed** by Copilot (`+N -M`) and **premium requests** (`N req`), shown when non-zero

## 🚀 Installation

Requires [Node.js](https://nodejs.org/) in your `PATH`.

```
node install.js             # copy files to ~/.copilot/statusline and add statusLine to settings.json
node install.js --dry-run   # show what would happen, change nothing
node install.js --force     # replace a different statusLine that is already configured
```

Then restart Copilot CLI. The installer honors `COPILOT_HOME`, backs up any file it overwrites as `.bak-<timestamp>`, and stops without touching anything if `settings.json` is not valid JSON.

### Manual installation

Copy `statusline.js` to `~/.copilot/statusline/` and add this to `~/.copilot/settings.json`:

```json
"statusLine": {
  "type": "command",
  "command": "node -e \"require(require('os').homedir()+'/.copilot/statusline/statusline.js')\"",
  "refreshInterval": 5
}
```

The command resolves the home directory from Node itself, so it works the same in cmd, PowerShell, bash, zsh and fish, on Windows, macOS and Linux.

If the bar does not show up, check that `custom` is enabled in `/statusline` and that `node` is reachable from a new terminal.

## 🔌 How it connects to Copilot CLI

Copilot CLI runs `statusLine.command`, passes a JSON object on stdin and draws each line the script prints as a row. The payload (captured from version 1.0.119, see `sample.json`) has `cwd`, `session_id`, `session_name`, `transcript_path`, `model` (`id`, `display_name`), `workspace`, `username`, `remote`, `version`, `cost` (durations, lines added/removed, premium requests), `context_window`, `ai_used` and `allow_all_enabled`.

Note that `context_window.used_percentage` and `total_input_tokens` are session totals and stay at `0` on a fresh session; the live context lives in `current_context_tokens`, `current_context_used_percentage` and `displayed_context_limit`, which are the ones used here. `ai_used` is not displayed because its raw value is not meaningful on a status line.

Fields may change between versions. Use `SL_DUMP` to see the real payload.

## ⚙️ Configuration

Environment variables, set in the `command` itself or in your shell:

| Variable         | Default | What it does                                                 |
| ---------------- | ------- | ------------------------------------------------------------ |
| `SL_BAR_WIDTH`   | `10`    | cells per bar                                                |
| `SL_BAR_FULL`    | `█`     | fill character (use `#` if your font lacks the glyph)        |
| `SL_BAR_EMPTY`   | `░`     | empty character                                              |
| `SL_MARGIN`      | `2`     | columns reserved when deciding what fits                     |
| `SL_GREY_BOOST`  | `0`     | lightens the three greys at once (useful 0–6)                |
| `SL_PANIC_AT`    | `90`    | severity at which 💀 and blinking appear                      |
| `SL_DEBUG`       | —       | `1` prints failures to stderr instead of swallowing them     |
| `SL_DUMP`        | —       | a file path: the raw stdin JSON is written there on each run |

> The dump may contain your username and paths. Name it `dump*.json` so `.gitignore` keeps it out of the repository.

## 🧪 Try it by hand

```
COLUMNS=200 node statusline.js < sample.json
```

(PowerShell: `$env:COLUMNS=200; Get-Content sample.json -Raw | node statusline.js`)

## 📄 License

MIT. Based on [claude-statusline](https://github.com/xurxomr/claude-statusline).
