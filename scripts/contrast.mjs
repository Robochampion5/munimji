#!/usr/bin/env node
// WCAG contrast check for the simulator. Reads the colour tokens from
// shoppilot-app/public/ui/styles.css and checks the pairs listed below.
// Text needs 4.5:1. UI parts (borders, focus rings) need 3:1. Exits 1 on any failure.
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../shoppilot-app/public/ui/styles.css", import.meta.url), "utf8");
const tokens = Object.fromEntries(
  [...css.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]),
);

// [label, foreground token, background token, minimum ratio]
const PAIRS = [
  ["body text", "ink", "panel", 4.5],
  ["body text on page", "ink", "page", 4.5],
  ["body text in chat log", "ink", "log", 4.5],
  ["muted text", "muted", "panel", 4.5],
  ["muted text on page", "muted", "page", 4.5],
  ["muted text in chat log", "muted", "log", 4.5],
  ["link (accent text)", "accent", "panel", 4.5],
  ["button label on button fill", "on-accent", "accent", 4.5],
  ["primary button hover", "on-accent", "accent-hover", 4.5],
  ["avatar initials", "on-accent", "accent", 4.5],
  ["badge text", "amber", "amber-bg", 4.5],
  ["SANDBOX badge", "amber", "amber-bg", 4.5],
  ["tab text, active", "on-accent", "accent", 4.5],
  ["tab text, inactive", "ink", "panel", 4.5],
  ["input text", "ink", "panel", 4.5],
  ["inbound bubble text", "ink", "bubble-in", 4.5],
  ["outbound bubble text", "ink", "out", 4.5],
  ["error notice text", "bad", "bad-bg", 4.5],
  ["status ok text", "ok", "panel", 4.5],
  ["phone status bar text", "on-bezel", "bezel", 4.5],
  ["delivery ticks", "accent", "log", 4.5],
  ["day separator text", "muted", "panel", 4.5],
  ["input and button border", "control", "panel", 3],
  ["focus ring", "focus", "panel", 3],
  ["focus ring on page", "focus", "page", 3],
  ["typing dots", "muted", "bubble-in", 3],
];

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

let failed = 0;
for (const [label, fgName, bgName, min] of PAIRS) {
  const fg = tokens[fgName];
  const bg = tokens[bgName];
  if (!fg || !bg) {
    console.log(`FAIL  ${label}: missing token ${!fg ? fgName : bgName}`);
    failed++;
    continue;
  }
  const r = ratio(fg, bg);
  const ok = r >= min;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${r.toFixed(2).padStart(5)}:1  need ${min}:1  ${label}  (${fgName} ${fg} on ${bgName} ${bg})`);
}

console.log(failed ? `\n${failed} pair(s) below the minimum.` : `\nAll ${PAIRS.length} pairs pass.`);
process.exitCode = failed ? 1 : 0;
