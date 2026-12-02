#!/usr/bin/env node
'use strict';
// ---------------------------------------------------------------------------
// Copilot CLI status line (adapted from xurxomr/claude-statusline, MIT).
//
// Wired up from ~/.copilot/settings.json (see README.md or run install.js):
//
//   "statusLine": { "type": "command",
//                   "command": "node -e \"require(require('os').homedir()+'/.copilot/statusline/statusline.js')\"" }
//
// The status line is one command, a JSON object on stdin, one line on stdout.
//
// Everything rendered here comes from that stdin JSON or from local git. No
// network requests, no reading of credentials, no undocumented HTTP endpoints.
//
// Layout: everything flush left, most important first.
//
//   📁 dir │ 🌿 branch │ model · effort │ 🔓 /yolo │ ctx [███░] 74% left 52k/200k ↓12k │ +42 -7 │ 3 req
//
// The context bar's FILLED blocks are what has been consumed; the label
// reports what is still free ("left").
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Set SL_DEBUG=1 to see on stderr what is failing instead of having
// every problem swallowed silently.
const DEBUG = !!process.env.SL_DEBUG;
const warn = (where, e) => { if (DEBUG) console.error(`[statusline] ${where}: ${e && e.message}`); };

// ---- Tunables (all overridable from the environment) ----------------------
const BAR_WIDTH   = int(process.env.SL_BAR_WIDTH, 10);
const BAR_FULL    = process.env.SL_BAR_FULL  || '█';  // █
const BAR_EMPTY   = process.env.SL_BAR_EMPTY || '░';  // ░
// Columns left free at the right edge. Copilot CLI may show notifications on
// this row, and overshooting the width wraps the line onto a second row.
const MARGIN      = int(process.env.SL_MARGIN, 2);
// Severity at which a bar starts screaming: adds 💀 and ANSI blink.
const PANIC_AT    = int(process.env.SL_PANIC_AT, 90);
const SEP         = ' │ ';                            // │

function int(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

// ---- ANSI ----------------------------------------------------------------
//
// Secondary text uses explicit greys from the 256-color ramp (232 = black,
// 255 = white) instead of `dim` or `bright black`. Those two are a trap on a
// dark background: SGR 2 and SGR 90 each darken the text, combining them
// ("\x1b[2;90m") leaves it barely readable, and how dark they land is up to
// the terminal's palette rather than up to us. A number from the ramp renders
// the same everywhere. Raise SL_GREY_BOOST to lighten all three at once.
const GREY_BOOST = int(process.env.SL_GREY_BOOST, 0);
const grey = (n) => `\x1b[38;5;${Math.min(255, Math.max(232, n + GREY_BOOST))}m`;

const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  blink:  '\x1b[5m',
  sep:    grey(243),   // the │ dividers: present but out of the way
  muted:  grey(246),   // supporting data: tokens, cost, effort, task
  label:  grey(249),   // the words that name a value: ctx, 5h, 7d
  cyan:   '\x1b[36m',
  magenta:'\x1b[35m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  orange: '\x1b[38;5;208m',
  red:    '\x1b[31m',
  yoloOn: '\x1b[41;97m',   // white on red background
};

// ---------------------------------------------------------------------------
// Cell-width measurement.
//
// Padding the gap between the two zones requires the on-screen width, which is
// neither the byte length nor the code-point count: ANSI escapes occupy no
// cells, emoji occupy two, combining marks occupy none. Measuring by code
// points would drift by one cell per emoji and push the right zone off the
// edge.
// ---------------------------------------------------------------------------
const ANSI_RE = /\x1b\[[0-9;]*m/g;

function isWide(cp) {
  return (cp >= 0x1100 && cp <= 0x115f) ||
         (cp >= 0x2e80 && cp <= 0xa4cf) ||
         (cp >= 0xac00 && cp <= 0xd7a3) ||
         (cp >= 0xf900 && cp <= 0xfaff) ||
         (cp >= 0xfe30 && cp <= 0xfe6f) ||
         (cp >= 0xff00 && cp <= 0xff60) ||
         (cp >= 0xffe0 && cp <= 0xffe6) ||
         (cp >= 0x1f300 && cp <= 0x1f64f) ||
         (cp >= 0x1f680 && cp <= 0x1f6ff) ||
         (cp >= 0x1f900 && cp <= 0x1f9ff) ||
         (cp >= 0x20000 && cp <= 0x3fffd);
}

function isZeroWidth(cp) {
  return (cp >= 0x0300 && cp <= 0x036f) ||   // combining diacriticals
         cp === 0xfe0f || cp === 0xfe0e ||   // variation selectors
         cp === 0x200d;                      // zero-width joiner
}

function cellWidth(str) {
  let w = 0;
  for (const ch of str.replace(ANSI_RE, '')) {
    const cp = ch.codePointAt(0);
    if (isZeroWidth(cp)) continue;
    w += isWide(cp) ? 2 : 1;
  }
  return w;
}

// ---------------------------------------------------------------------------
// Bars and formatting
// ---------------------------------------------------------------------------

// One severity scale for every bar, so a color means the same thing wherever
// it appears: green fine, yellow watch it, orange tight, red trouble.
function severityColor(sev) {
  if (sev < 50) return C.green;
  if (sev < 75) return C.yellow;
  if (sev < 90) return C.orange;
  return C.red;
}

// `severity` is always "how bad is it" (0 = perfect, 100 = exhausted), which
// for both context and rate limits is the percentage consumed.
function bar(severity) {
  const sev = clamp(Math.round(severity), 0, 100);

  // Round to the nearest cell, then nudge the ends so that a small-but-nonzero
  // usage still shows one block and a nearly-full bar still shows one gap.
  let filled = Math.round((sev * BAR_WIDTH) / 100);
  if (filled === 0 && sev > 0) filled = 1;
  if (filled >= BAR_WIDTH && sev < 100) filled = BAR_WIDTH - 1;

  const body = BAR_FULL.repeat(filled) + BAR_EMPTY.repeat(BAR_WIDTH - filled);
  const color = severityColor(sev);
  const panic = sev >= PANIC_AT;

  // Note: some terminals ignore SGR 5 (blink) and will just show the skull.
  return `${panic ? C.blink : ''}${color}${panic ? '\u{1F480} ' : ''}[${body}]${C.reset}`;
}

function clamp(n, lo, hi) { return n < lo ? lo : n > hi ? hi : n; }

function fmtTokens(n) {
  if (!Number.isFinite(n)) return '?';
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return Math.round(n / 1000) + 'k';
  return String(n);
}

// ---------------------------------------------------------------------------
// Local data sources (git)
// ---------------------------------------------------------------------------
function gitBranch(cwd) {
  const run = (args) => execFileSync('git', ['-C', cwd, '--no-optional-locks', ...args],
    { encoding: 'utf8', timeout: 400, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    return run(['branch', '--show-current']) || run(['rev-parse', '--short', 'HEAD']) || null;
  } catch (e) {
    warn('git', e);               // not a repo, or git missing: both fine
    return null;
  }
}

// ---------------------------------------------------------------------------
// Segment assembly
//
// Each segment carries a priority. When the terminal is too narrow for all of
// them, the lowest-priority segments are dropped one at a time until the line
// fits; anything at priority >= 90 is load-bearing and never dropped.
// ---------------------------------------------------------------------------
function buildSegments(data) {
  const segs = [];
  const add = (prio, text) => { if (text) segs.push({ prio, text }); };

  const cwd = (data.workspace && data.workspace.current_dir) || data.cwd || process.cwd();
  add(100, `${C.cyan}\u{1F4C1} ${path.basename(cwd) || cwd}${C.reset}`);

  const branch = gitBranch(cwd);
  add(60, branch && `${C.magenta}\u{1F33F} ${branch}${C.reset}`);

  // Model, as reported by Copilot (it already includes the reasoning effort).
  const model = (data.model && (data.model.display_name || data.model.id)) || 'Copilot';
  add(100, `${C.bold}${model}${C.reset}`);

  // YOLO (allow-all). Copilot CLI documents no dedicated keyboard shortcut for
  // it (Shift+Tab only cycles modes), so the slash command is shown instead.
  add(92, data.allow_all_enabled
    ? `${C.bold}${C.yoloOn} \u{26A0}\u{FE0F} YOLO ON ${C.reset} ${C.muted}/yolo off${C.reset}`
    : `${C.muted}\u{1F513} /yolo${C.reset}`);

  const ctx = data.context_window || {};
  // Copilot CLI reports the live context in current_context_*; the top-level
  // used_percentage / total_input_tokens are session totals and stay at 0 on
  // a fresh session. Fall back to the generic fields for other payloads.
  const usedPct = Number.isFinite(ctx.current_context_used_percentage)
    ? ctx.current_context_used_percentage
    : Number.isFinite(ctx.used_percentage) && ctx.used_percentage > 0
      ? ctx.used_percentage
      : (Number.isFinite(ctx.remaining_percentage) ? 100 - ctx.remaining_percentage : null);
  if (usedPct !== null) {
    const leftPct = clamp(Math.round(100 - usedPct), 0, 100);
    const used = Number.isFinite(ctx.current_context_tokens) ? ctx.current_context_tokens : ctx.total_input_tokens;
    const size = Number.isFinite(ctx.displayed_context_limit) ? ctx.displayed_context_limit : ctx.context_window_size;
    const out = ctx.total_output_tokens > 0 ? ` \u2193${fmtTokens(ctx.total_output_tokens)}` : '';
    const tokens = `${fmtTokens(used)}/${fmtTokens(size)}${out}`;
    add(95, `${C.label}ctx${C.reset} ${bar(usedPct)} ${leftPct}% left ${C.muted}${tokens}${C.reset}`);
  } else {
    add(95, `${C.label}ctx [${BAR_EMPTY.repeat(BAR_WIDTH)}] ?${C.reset}`);
  }

  // Code changes and premium requests, as reported in `cost`.
  const cc = data.cost || {};
  if (cc.total_lines_added > 0 || cc.total_lines_removed > 0) {
    add(40, `${C.green}+${cc.total_lines_added || 0}${C.reset} ${C.red}-${cc.total_lines_removed || 0}${C.reset}`);
  }
  if (cc.total_premium_requests > 0) {
    add(32, `${C.muted}${cc.total_premium_requests} req${C.reset}`);
  }

  return segs;
}

// ---------------------------------------------------------------------------
// Composition: join everything flush left, dropping whatever does not fit.
//
// Terminal width comes from $COLUMNS, when the environment provides it. It
// cannot come from the tty: stdout is captured rather than attached to the
// terminal, so there is nothing to query. It is used only to decide what to
// drop; nothing is padded or positioned, so a stale COLUMNS costs nothing.
// ---------------------------------------------------------------------------
function join(segs) {
  return segs.map((s) => s.text).join(C.sep + SEP + C.reset);
}

function compose(segs) {
  const cols = int(process.env.COLUMNS, 0);
  let active = segs.slice();

  if (cols > 0) {
    const budget = cols - MARGIN;
    while (cellWidth(join(active)) > budget) {
      const droppable = active.filter((s) => s.prio < 90).sort((a, b) => a.prio - b.prio);
      if (!droppable.length) break;   // only load-bearing segments left
      active = active.filter((s) => s !== droppable[0]);
    }
  }

  return join(active);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
function render(data) {
  try {
    return compose(buildSegments(data));
  } catch (e) {
    warn('render', e);
    return `${C.muted}status unavailable${C.reset}`;
  }
}

function main(raw) {
  // SL_DUMP=<path> writes the raw stdin JSON there on every render. The
  // only way to see what Copilot CLI actually sends, which is worth having:
  // fields come and go between versions.
  if (process.env.SL_DUMP) {
    try { fs.writeFileSync(process.env.SL_DUMP, raw); } catch (e) { warn('dump', e); }
  }
  let data = {};
  try { data = JSON.parse(raw); } catch (e) { warn('stdin', e); }
  process.stdout.write(render(data) + '\n');
}

if (process.stdin.isTTY) {
  main('{}');            // run by hand from a shell: render with defaults
} else {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { input += c; });
  process.stdin.on('end', () => main(input));
  process.stdin.on('error', (e) => { warn('stdin', e); main('{}'); });
}
