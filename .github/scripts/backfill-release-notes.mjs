#!/usr/bin/env node
// 把已发布的服务端 Release 说明重写成「英文原文 + 中文翻译 + 可点击链接」。
//
// 默认只处理最新 N 个（N=--limit，默认 1）服务端构建 Release，且已经是新格式的会跳过。
// 需要显式 --apply 才会 PATCH，默认只打印结果。
//
// 用法（GH_TOKEN 或 GITHUB_TOKEN 环境变量）：
//   node backfill-release-notes.mjs --limit 1 --apply
//   node backfill-release-notes.mjs --tag Custom-20261229-2315 --apply

import { pathToFileURL } from 'node:url';
import {
  buildBody,
  parseEntry,
  translateTitles,
} from './render-release-notes.mjs';

const REPO = process.env.REPO || 'a776058959/Pumpkin_build';
const API = 'https://api.github.com';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) args[a.slice(2)] = argv[++i];
    else args[a.slice(2)] = true;
  }
  return args;
}

function token() {
  const t = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!t) throw new Error('需要 GH_TOKEN 或 GITHUB_TOKEN');
  return t;
}

async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'PumpkinBuild-release-notes',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}`);
  return res.json();
}

/** 从旧版 body 里解析出英文条目、上游 SHA、构建时间和日期。 */
export function parseOldBody(tag, body) {
  const head = (body.match(/上游提交：([0-9a-f]{40})/) || [])[1] || '';
  const buildTime =
    (body.match(/构建时间：([^\r\n]+?)\s*UTC\+8/) || [])[1]?.trim() || '';
  const utcDate =
    (tag.match(/^Custom-(\d{8})/) || [])[1] ||
    (body.match(/pumpkin-[a-z0-9-]+-(\d{8})/) || [])[1] ||
    '';
  const between = body.split(/-{10,}/);
  const listBlock = between.length >= 3 ? between[1] : '';
  const entries = listBlock
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((line) => {
      let title = line.replace(/^-\s+/, '').trim();
      const m = title.match(/\(([0-9a-f]{7,40})\)\s*$/);
      const sha = m ? m[1] : '';
      if (m) title = title.slice(0, m.index).trim();
      return parseEntry({ sha, title });
    })
    .filter((e) => e.title);
  return { head, buildTime, utcDate, entries };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const limit = Number(args.limit || 1);

  let releases;
  if (args.tag) {
    releases = [await api('GET', `/repos/${REPO}/releases/tags/${encodeURIComponent(args.tag)}`)];
  } else {
    const list = await api('GET', `/repos/${REPO}/releases?per_page=100`);
    releases = list
      .filter((r) => (r.body || '').includes('自动构建，上游提交'))
      .slice(0, limit);
  }
  if (!releases.length) throw new Error('没有找到服务端构建 Release');

  for (const rel of releases) {
    if (!args.force && (rel.body || '').includes('### 中文翻译')) {
      console.error(`[backfill] skip ${rel.tag_name}（已经是新格式）`);
      continue;
    }
    const parsed = parseOldBody(rel.tag_name, rel.body || '');
    if (!parsed.entries.length) {
      console.error(`[backfill] skip ${rel.tag_name}（解析不到提交条目）`);
      continue;
    }
    const translations = await translateTitles(parsed.entries);
    const body = buildBody({
      head: parsed.head,
      entries: parsed.entries,
      buildTime: parsed.buildTime,
      utcDate: parsed.utcDate,
      translations,
    });
    const ok = parsed.entries.filter((e) => translations.get(e.core)).length;
    console.error(
      `[backfill] ${rel.tag_name}: ${parsed.entries.length} commits, translated ${ok}/${parsed.entries.length}`,
    );
    if (args.apply) {
      await api('PATCH', `/repos/${REPO}/releases/${rel.id}`, { body });
      console.log(`updated ${rel.tag_name}`);
    } else {
      console.log(`=== ${rel.tag_name} (dry-run) ===\n${body}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`[backfill] fatal: ${e?.message || e}`);
    process.exit(1);
  });
}
