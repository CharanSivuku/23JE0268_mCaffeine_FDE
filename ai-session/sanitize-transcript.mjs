// Builds the public, sanitized copy of a Claude Code session export.
//
//   node --env-file-if-exists=.env ai-session/sanitize-transcript.mjs <export/transcript.jsonl>
//
// Writes ai-session/transcript.sanitized.jsonl, ai-session/conversation.md and
// ai-session/sanitization-report.json. The original export is never modified.
//
// What it does:
//  1. Keeps the conversation record: every `user`, `assistant` and `system` entry,
//     including all tool calls, tool results and screenshots.
//  2. Drops app-internal records that are not part of the conversation:
//     raw API request payloads, injected app context (environment, account,
//     session and tool listings), file-history snapshots, data-flow and UI state.
//  3. Redacts, inside everything kept:
//       - JWT-shaped tokens (session cookies)  -> [REDACTED_SESSION_TOKEN]
//       - personal webmail addresses            -> [REDACTED_EMAIL]
//       - public IPv6 / IPv4 addresses          -> [REDACTED_IP]
//       - the local OS user name in paths       -> <user>
//       - any secret value from .env if it were present (defensive)
//  Nothing else is changed: no messages are removed, reordered or reworded.
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';

const input = process.argv[2];
if (!input) throw new Error('Pass the path of the exported transcript.jsonl');
const OUT = new URL('./', import.meta.url);

const KEEP_TYPES = new Set(['user', 'assistant', 'system']);
const osUser = os.userInfo().username;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hostOf = (u) => {
  try {
    return new URL(String(u).replace(/^mongodb\+srv/, 'http')).hostname;
  } catch {
    return '';
  }
};
// Secret values plus the database/storage hostnames (not credentials, but not needed publicly).
const secretValues = [
  ...['SEED_PASSWORD', 'JWT_SECRET', 'MONGODB_URI', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL'].map((k) => process.env[k]),
  hostOf(process.env.MONGODB_URI),
  hostOf(process.env.SUPABASE_URL),
].filter((v) => v && v.length > 8);

const RULES = [
  ...secretValues.map((v) => ({ name: 'env_secret_value', re: new RegExp(escape(v), 'g'), to: '[REDACTED_SECRET]' })),
  { name: 'session_token', re: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, to: '[REDACTED_SESSION_TOKEN]' },
  // Also matches partially masked addresses (local part written with asterisks).
  { name: 'personal_email', re: /[A-Za-z0-9._%+*-]+@(gmail|googlemail|yahoo|outlook|hotmail|icloud|proton(mail)?)\.[a-z.]{2,}/gi, to: '[REDACTED_EMAIL]' },
  { name: 'ip_address', re: /\b(?:[23][0-9a-f]{3}):[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,6}\b/gi, to: '[REDACTED_IP]' },
  { name: 'ip_address', re: /\b(?!127\.|0\.|10\.|192\.168\.|255\.)(?:\d{1,3}\.){3}\d{1,3}\b(?![.\d])/g, to: '[REDACTED_IP]' },
  ...(osUser && osUser.length > 2 ? [{ name: 'os_user_name', re: new RegExp(escape(osUser), 'g'), to: '<user>' }] : []),
];
const counts = Object.fromEntries(RULES.map((r) => [r.name, 0]));

function redact(value) {
  if (typeof value === 'string') {
    // Leave embedded image bytes alone (base64 cannot contain these patterns' dots/@).
    if (value.length > 2000 && /^[A-Za-z0-9+/=]+$/.test(value)) return value;
    let s = value;
    for (const r of RULES) s = s.replace(r.re, () => (counts[r.name]++, r.to));
    return s;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  return value;
}

const lines = readFileSync(input, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const dropped = {};
const kept = [];
for (const entry of lines) {
  if (KEEP_TYPES.has(entry.type)) kept.push(redact(entry));
  else dropped[entry.type] = (dropped[entry.type] ?? 0) + 1;
}
writeFileSync(new URL('transcript.sanitized.jsonl', OUT), kept.map((e) => JSON.stringify(e)).join('\n') + '\n');

// Readable view: user prompts and assistant text verbatim, tool calls by name.
const text = (c) => (typeof c === 'string' ? c : (c ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n'));
let md = '# AI session (Claude Code): readable view\n\n' +
  'Generated from `transcript.sanitized.jsonl`. User prompts and assistant replies are verbatim (after the ' +
  'redactions listed in `README.md`); tool calls are listed by name, and tool outputs are in the JSONL.\n';
let prompts = 0;
for (const e of kept) {
  if (e.type === 'user' && e.message && !e.isMeta) {
    const t = text(e.message.content).trim();
    if (!t || /^<(system-reminder|task-notification|local-command|command-)/.test(t)) continue;
    prompts++;
    md += `\n---\n\n## User${e.timestamp ? ` · ${e.timestamp.slice(0, 16).replace('T', ' ')} UTC` : ''}\n\n${t}\n`;
  } else if (e.type === 'assistant' && e.message) {
    for (const p of e.message.content ?? []) {
      if (p.type === 'text' && p.text.trim()) md += `\n**Assistant:** ${p.text.trim()}\n`;
      else if (p.type === 'tool_use') md += `\n> tool: \`${p.name}\`${p.input?.description ? ` — ${String(p.input.description).slice(0, 120)}` : ''}\n`;
    }
  }
}
writeFileSync(new URL('conversation.md', OUT), md);

const report = {
  source: 'Claude Code desktop session export (transcript.jsonl)',
  entriesInExport: lines.length,
  entriesKept: kept.length,
  keptTypes: [...KEEP_TYPES],
  droppedTypes: dropped,
  redactions: counts,
  userPromptsInReadableView: prompts,
};
writeFileSync(new URL('sanitization-report.json', OUT), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
