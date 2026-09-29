import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';

export async function loadTypeScript(filename, { root, aliasRoot = path.join(root, 'src'), stubs = {}, globals = {} }) {
  root = path.resolve(root);
  const context = vm.createContext({ console, Buffer, URL, URLSearchParams, setTimeout, clearTimeout, ...globals });
  const cache = new Map();
  const synthetic = (key, exports) => {
    if (!cache.has(key)) cache.set(key, new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context, identifier: key }));
    return cache.get(key);
  };
  async function resolve(req) {
    for (const candidate of [req, `${req}.ts`, `${req}.js`, path.join(req, 'index.ts')]) {
      try { await access(candidate); return path.resolve(candidate); } catch {}
    }
    throw new Error(`Cannot resolve ${req}`);
  }
  async function source(req) {
    const file = await resolve(req);
    if (!file.startsWith(root + path.sep)) throw new Error('outside root');
    if (cache.has(file)) return cache.get(file);
    const contents = await readFile(file, 'utf8');
    const module = new vm.SourceTextModule(file.endsWith('.ts') ? stripTypeScriptTypes(contents, { mode: 'transform', sourceUrl: file }) : contents, { context, identifier: file });
    cache.set(file, module);
    return module;
  }
  async function link(specifier, referrer) {
    if (Object.hasOwn(stubs, specifier)) return synthetic(`stub:${specifier}`, stubs[specifier]);
    if (specifier === 'bcryptjs') return synthetic('bcryptjs', { default: { hash: async () => 'hash' } });
    if (specifier.startsWith('@/')) return source(path.join(aliasRoot, specifier.slice(2)));
    if (specifier.startsWith('.')) return source(path.resolve(path.dirname(referrer.identifier), specifier));
    throw new Error(`Unstubbed ${specifier}`);
  }
  const entry = await source(path.resolve(root, filename));
  await entry.link(link);
  await entry.evaluate();
  return entry.namespace;
}
