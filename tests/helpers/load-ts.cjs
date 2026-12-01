const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

module.exports = function createLoader(overrides = {}) {
  const cache = new Map();
  const root = path.resolve(__dirname, "../..");
  function load(file) {
    const filename = path.resolve(root, file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = { exports: {} };
    cache.set(filename, mod);
    const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    function localRequire(id) {
      if (Object.hasOwn(overrides, id)) return overrides[id];
      if (id === "server-only") return {};
      if (id.startsWith("@/")) return load(`${id.slice(2)}.ts`);
      if (id.startsWith(".")) return load(path.relative(root, path.resolve(path.dirname(filename), `${id}.ts`)));
      return require(id);
    }
    new Function("require", "module", "exports", source)(localRequire, mod, mod.exports);
    return mod.exports;
  }
  return load;
};
