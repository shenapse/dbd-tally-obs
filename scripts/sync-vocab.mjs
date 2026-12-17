// Copies the killer, map and realm vocabulary (slugs, EN/JA names, search aliases, each map's realm) from
// https://github.com/shenapse/dbd-assets into packages/core/src/vocab.json.
//
//   npm run sync:vocab            latest main
//   npm run sync:vocab -- <ref>   a branch, tag or commit
//
// The copy is committed, so the app never depends on GitHub at run time.
import { readFile, writeFile } from 'node:fs/promises';

const REPO = 'shenapse/dbd-assets';
const OUT = new URL('../packages/core/src/vocab.json', import.meta.url);
const ref = process.argv[2] ?? 'main';

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}: ${url}`);
  return r.json();
}

const { sha } = await get(`https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(ref)}`);
const data = (path) => get(`https://raw.githubusercontent.com/${REPO}/${sha}/data/${path}.json`);

async function load(type) {
  const [entities, ja, aliases] = await Promise.all([
    data(`entities/${type}`),
    data(`i18n/ja/${type}`),
    type === 'realms' ? {} : data(`aliases/${type}`), // realms have no aliases
  ]);
  const ids = Object.keys(entities).sort();
  if (!ids.length) throw new Error(`no ${type} found`);
  return ids.map((id) => {
    const { name, realm } = entities[id];
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !name) throw new Error(`bad ${type} record: ${id}`);
    if (!ja[id]) console.warn(`warning: no Japanese name for ${type}/${id}`);
    const a = aliases[id] ?? {};
    const search = [...(a.aliases ?? []), ...(a.abbreviations ?? [])];
    return { id, name, ...(ja[id] ? { ja: ja[id] } : {}), ...(realm ? { realm } : {}), ...(search.length ? { aliases: search } : {}) };
  });
}

const [killers, maps, realms] = await Promise.all([load('killers'), load('maps'), load('realms')]);
const realmIds = new Set(realms.map((r) => r.id));
for (const m of maps) if (!realmIds.has(m.realm)) throw new Error(`map ${m.id}: unknown realm ${m.realm}`);

const old = await readFile(OUT, 'utf8').then(JSON.parse, () => ({}));
for (const [type, now] of Object.entries({ killers, maps, realms })) {
  const before = new Set((old[type] ?? []).map((x) => x.id));
  const after = new Set(now.map((x) => x.id));
  const added = [...after].filter((x) => !before.has(x));
  const removed = [...before].filter((x) => !after.has(x));
  console.log(`${type}: ${now.length} (+${added.length} −${removed.length})`, ...(before.size ? [...added.map((x) => `+${x}`), ...removed.map((x) => `−${x}`)] : []));
}

await writeFile(OUT, `${JSON.stringify({ source: `https://github.com/${REPO}`, commit: sha, killers, maps, realms }, null, 2)}\n`);
