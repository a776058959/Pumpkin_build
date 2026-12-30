#!/usr/bin/env node
// 生成服务端 Release 的更新说明（build.yml 的 release job 调用）。
//
// 输出：英文原文列表 + 中文机器翻译 + PR / commit 可点击链接。
// 翻译接口不可用时只降级为英文原文，绝不让 Release 失败。
//
// 用法：
//   node render-release-notes.mjs --compare compare.json --head <sha> --base <sha> \
//        --build-time "2026-12-30 07:15" --utc-date 20261229 --out notes.md

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const UPSTREAM = 'https://github.com/Pumpkin-MC/Pumpkin';

/** Make a plain commit subject safe to drop into Markdown. */
export function escapeMd(text) {
  return String(text).replace(/([\\[\]<>*_`])/g, '\\$1');
}

/** Split a subject into title core + PR numbers (links are appended after both original and translated text). */
export function splitTitle(subject) {
  const raw = String(subject || '').trim();
  const prNumbers = [...raw.matchAll(/\(#(\d+)\)/g)].map((m) => m[1]);
  const core = raw.replace(/\s*\(#\d+\)/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return { core, prNumbers };
}

export function parseEntry({ sha, title }) {
  const { core, prNumbers } = splitTitle(title);
  return { sha: String(sha || ''), title: String(title || ''), core, prNumbers };
}

function suffixFor(entry) {
  const prs = entry.prNumbers.map(
    (n) => `([#${n}](${UPSTREAM}/pull/${n}))`,
  );
  if (entry.sha) {
    const short = entry.sha.slice(0, 7);
    prs.push(`([${short}](${UPSTREAM}/commit/${entry.sha}))`);
  }
  return prs.join(' ');
}

function bullet(entry, text) {
  const suffix = suffixFor(entry);
  return `- ${escapeMd(text)}${suffix ? ' ' + suffix : ''}`;
}

function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'");
}

async function fetchJson(url, timeoutMs = 8000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'PumpkinBuild-release-notes' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Translate one English commit subject. Tries MyMemory, then Google's public
 * gtx endpoint. Both are keyless; if either returns garbage we return null so
 * the caller can fall back to the English text.
 */
export async function translateOne(text) {
  const q = encodeURIComponent(text);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const j = await fetchJson(
        `https://api.mymemory.translated.net/get?q=${q}&langpair=en|zh-CN`,
      );
      const t = j?.responseData?.translatedText;
      if (
        typeof t === 'string' &&
        t.trim() &&
        !/MYMEMORY WARNING|QUOTA/i.test(t)
      ) {
        return decodeEntities(t.trim());
      }
    } catch {}
    try {
      const j = await fetchJson(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=${q}`,
      );
      const t = Array.isArray(j?.[0])
        ? j[0].map((x) => (Array.isArray(x) ? x[0] : '')).join('').trim()
        : '';
      if (t) return decodeEntities(t);
    } catch {}
  }
  return null;
}

/** Translate unique titles; stops early if the translation services are down. */
export async function translateTitles(entries, translate = translateOne) {
  const out = new Map();
  let consecutiveFailures = 0;
  for (const text of [...new Set(entries.map((e) => e.core).filter(Boolean))]) {
    let translated = null;
    if (consecutiveFailures < 3) {
      try {
        translated = await translate(text);
      } catch {
        translated = null;
      }
      if (translated) consecutiveFailures = 0;
      else consecutiveFailures++;
    }
    if (translated) out.set(text, translated);
    await new Promise((r) => setTimeout(r, 120));
  }
  return out;
}

function downloadBlock(utcDate) {
  const d = utcDate || 'YYYYMMDD';
  return [
    '下载链接（在 Release 附件中）：',
    `- \`pumpkin-linux-x86_64-${d}\` – Linux x86_64 标准构建`,
    `- \`pumpkin-linux-x86_64-legacy-${d}\` – Linux x86_64 旧 CPU 优化`,
    `- \`pumpkin-linux-aarch64-${d}\` – Linux ARM64 构建`,
    `- \`pumpkin-linux-loongarch64-${d}\` – Linux LoongArch64 构建（实验性）`,
    `- \`pumpkin-windows-x86_64-${d}.exe\` – Windows x86_64 标准构建`,
    `- \`pumpkin-windows-x86_64-legacy-${d}.exe\` – Windows x86_64 旧 CPU 优化`,
    `- \`pumpkin-windows-arm64-${d}.exe\` – Windows ARM64 构建（实验性）`,
    `- \`pumpkin-android-arm64-${d}\` – Android ARM64 构建（aarch64-linux-android，Termux 可运行，实验性）`,
    '',
    '南瓜坞 App（APK）不在这条流水线里发布 —— 它由 `Build Pumpkin App (APK only)`',
    '单独构建与发布。取 App 请用 App 内的「检查更新」，或去 Releases 页找最新的',
    '那个带 `pumpkin-shell.apk` 的发布。',
  ].join('\n');
}

/** Build the release body Markdown. */
export function buildBody({
  head,
  entries,
  buildTime,
  utcDate,
  translations = new Map(),
  placeholder = '（未能获取提交列表）',
}) {
  const headLink = head
    ? `[${head}](${UPSTREAM}/commit/${head})`
    : '（未知）';
  const lines = [
    `自动构建，上游提交：${headLink}`,
    `构建时间：${buildTime || ''} UTC+8`,
    '',
    '----------------------------------------',
  ];

  if (entries.length) {
    lines.push('### 更新内容（英文原文）');
    for (const e of entries) lines.push(bullet(e, e.core));

    lines.push('');
    lines.push('### 中文翻译（机器翻译，仅供参考）');
    const allMissing = entries.every((e) => !translations.get(e.core));
    if (allMissing) {
      lines.push('（翻译服务暂不可用，本次仅提供上方英文原文。）');
    } else {
      for (const e of entries) {
        const t = translations.get(e.core) || e.core;
        lines.push(bullet(e, t));
      }
    }
  } else {
    lines.push(placeholder);
  }

  lines.push('----------------------------------------');
  lines.push('');
  lines.push(downloadBlock(utcDate));
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) {
      args[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (i + 1 < argv.length) {
      args[a.slice(2)] = argv[++i];
    } else {
      args[a.slice(2)] = '';
    }
  }
  return args;
}

function readCompare(file, base) {
  const fallback = base ? '（未能获取提交列表）' : '（首次构建，无对比基线）';
  if (!file || !fs.existsSync(file)) {
    return { entries: [], placeholder: fallback };
  }
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = (Array.isArray(j.commits) ? j.commits : [])
      .slice(0, 60)
      .map((c) =>
        parseEntry({
          sha: c.sha,
          title: String(c?.commit?.message || '').split('\n')[0],
        }),
      )
      .filter((e) => e.title);
    if (!entries.length) return { entries: [], placeholder: fallback };
    return { entries, placeholder: fallback };
  } catch {
    return { entries: [], placeholder: fallback };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { entries, placeholder } = readCompare(args.compare, args.base);
  const translations = entries.length ? await translateTitles(entries) : new Map();
  const body = buildBody({
    head: args.head || '',
    entries,
    buildTime: args['build-time'] || '',
    utcDate: args['utc-date'] || '',
    translations,
    placeholder,
  });
  const out = args.out || 'notes.md';
  fs.writeFileSync(out, body, 'utf8');
  const ok = entries.filter((e) => translations.get(e.core)).length;
  console.error(
    `[release-notes] ${entries.length} commits, translated ${ok}/${entries.length} -> ${out}`,
  );
  if (entries.length && ok === 0) {
    console.error(
      '[release-notes] translation unavailable; English-only release notes emitted',
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`[release-notes] fatal: ${e?.message || e}`);
    process.exit(1);
  });
}
