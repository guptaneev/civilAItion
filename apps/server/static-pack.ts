// The static gallery's data, packed. Working it out replays every recorded scene and takes minutes; the answer depends
// only on the recordings and the code that reads them, so it is made once (`npm run pack:static`), kept in the repository,
// and unpacked by the build. The pack carries a digest of its inputs: if any of them has changed since, the build does
// the work again, so an old pack can make a build slow but never wrong.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const packFile = join(root, 'packages/scenarios/static-data.json.br');
type Pack = { inputs: string; files: Record<string, string> };

export function walk(directory: string): string[] {
  return readdirSync(directory).sort().flatMap(name => { const path = join(directory, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
}
/** Every local module reached from `entry`, by static, type-only or dynamic import. */
function modules(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  for (const [, path] of readFileSync(entry, 'utf8').matchAll(/(?:\bfrom|\bimport|\bimport\()\s*['"](\.[^'"]+)['"]/g)) { const file = resolve(dirname(entry), path); if (existsSync(file)) modules(file, seen); }
  return seen;
}
/** A digest of everything the data is made from: the recordings, the code that reads them, and the list of rules "How it works" shows. */
export function inputsDigest() {
  const scenarios = walk(join(root, 'packages/scenarios')).filter(file => file !== packFile);
  const files = [...new Set([...modules(join(root, 'apps/server/static-site.ts')), ...scenarios, join(root, 'docs/hardcoded-rules.md')])].map(file => relative(root, file).split(sep).join('/')).sort();
  const hash = createHash('sha256');
  for (const file of files) hash.update(file + '\0').update(createHash('sha256').update(readFileSync(join(root, file))).digest('hex') + '\n');
  return hash.digest('hex');
}
export function readPack(): Pack | null {
  return existsSync(packFile) ? JSON.parse(brotliDecompressSync(readFileSync(packFile)).toString('utf8')) as Pack : null;
}
export function writePack(data: string) {
  const files = Object.fromEntries(walk(data).map(file => [relative(data, file).split(sep).join('/'), readFileSync(file, 'utf8')]));
  const body = Buffer.from(JSON.stringify({ inputs: inputsDigest(), files } satisfies Pack));
  writeFileSync(packFile, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }));
  return { files: Object.keys(files).length, bytes: statSync(packFile).size };
}
/** Writes the packed data to `data`, if the pack was made from the inputs as they are now. */
export function unpack(data: string): boolean {
  const pack = readPack();
  if (!pack || pack.inputs !== inputsDigest()) return false;
  rmSync(data, { recursive: true, force: true });
  for (const [path, text] of Object.entries(pack.files)) { const file = join(data, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
  return true;
}
