import fs from "node:fs";
import path from "node:path";

function patchFile(file, replacements) {
  const p = path.resolve(file);
  if (!fs.existsSync(p)) return console.warn("skip", file);
  let c = fs.readFileSync(p, "utf8");
  let changed = false;
  for (const [from, to] of replacements) {
    if (c.includes(to)) continue;
    if (c.includes(from)) { c = c.split(from).join(to); changed = true; }
  }
  if (changed) { fs.writeFileSync(p, c); console.log("patched", file); }
  else console.log("ok", file);
}

// Workaround: esbuild can evaluate MCP schema modules before zod's lazy ctor is initialized.
// Make lazy() initialize zod schemas on demand in ESM/CJS builds.
const lazyOld = `export function lazy(getter) {
    return new ZodLazy({
        type: "lazy",
        getter: getter,
    });
}`;
const lazyNew = `export function lazy(getter) {
    if (!ZodLazy) {
        if (typeof init_schemas === "function") init_schemas();
${Array.from({length:60},(_,i)=>`        else if (typeof init_schemas${i+1} === "function") init_schemas${i+1}();`).join("\n")}
    }
    return new ZodLazy({
        type: "lazy",
        getter: getter,
    });
}`;
patchFile("node_modules/zod/v4/classic/schemas.js", [[lazyOld, lazyNew]]);

const lazyOldC = `function lazy(getter) {
    return new exports.ZodLazy({
        type: "lazy",
        getter: getter,
    });
}`;
const lazyNewC = `function lazy(getter) {
    if (!exports.ZodLazy) {
        if (typeof init_schemas === "function") init_schemas();
${Array.from({length:60},(_,i)=>`        else if (typeof init_schemas${i+1} === "function") init_schemas${i+1}();`).join("\n")}
    }
    return new exports.ZodLazy({
        type: "lazy",
        getter: getter,
    });
}`;
patchFile("node_modules/zod/v4/classic/schemas.cjs", [[lazyOldC, lazyNewC]]);

// Workaround: avoid static z.lazy property access in MCP schema modules to prevent eager TDZ issues under esbuild.
for (const f of [
  "node_modules/@modelcontextprotocol/client/dist/src-CeKsbNLO.mjs",
  "node_modules/@modelcontextprotocol/core/dist/schemas-DscsoNZN.mjs",
  "node_modules/@modelcontextprotocol/server/dist/src-DdvbAHrR.mjs",
]) {
  patchFile(f, [["z.lazy(", "z[(()=>\"lazy\")()]("], ['z["lazy"](', 'z[(()=>\"lazy\")()]('], ['z["la"+"zy"](', 'z[(()=>\"lazy\")()](']]);
}

// Workaround: better-auth MCP local JWKS fetch returns Response; verify expects JWKS object.
patchFile("node_modules/@better-auth/oauth-provider/dist/resource-challenge-C6hgNsuG.mjs", [[
  `function readJwksInProcess({ context, request, headers, path }, jwtPlugin) {
	const jwksFetch = async () => jwtPlugin.endpoints.getJwks({
		context,
		request,
		headers,
		path
	});
	if (jwtPlugin.options?.adapter?.getJwks) return { jwksFetch };
	return {
		jwksFetch,
		jwksCacheKey: context.adapter
	};
}`,
  `function readJwksInProcess({ context, request, headers, path }, jwtPlugin) {
	const jwksFetch = async () => {
		const res = await jwtPlugin.endpoints.getJwks({ context, request, headers, path });
		if (res && typeof res.json === "function") return res.json();
		return res;
	};
	if (jwtPlugin.options?.adapter?.getJwks) return { jwksFetch };
	return { jwksFetch, jwksCacheKey: context.adapter };
}`
]]);
