// Genera los scripts RouterOS de cada nodo con su token propio y, con --subir, guarda los tokens como secreto del Worker.
// Los tokens NUNCA se imprimen ni se versionan: quedan en mikrotik-local/ (ignorada por git).
//   node scripts/mikrotik-generar.mjs            -> crea mikrotik-local/bpgo-<nodo>.rsc (reusa tokens si ya existen)
//   node scripts/mikrotik-generar.mjs --subir    -> además guarda MIKROTIK_QUEUE_TOKENS en Cloudflare Pages
//   node scripts/mikrotik-generar.mjs --rotar    -> genera tokens nuevos (hay que volver a importar los .rsc)
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "mikrotik-local");
const tokensFile = join(outDir, "tokens.json");
const nodes = ["lanalhue", "trangilboro", "peleco", "llenquehue"];
const args = new Set(process.argv.slice(2));

mkdirSync(outDir, { recursive: true });
let tokens = {};
if (!args.has("--rotar") && existsSync(tokensFile)) tokens = JSON.parse(readFileSync(tokensFile, "utf8"));
for (const node of nodes) if (args.has(`--rotar=${node}`)) delete tokens[node]; // rota solo ese nodo
for (const node of nodes) if (!tokens[node] || tokens[node].length < 32) tokens[node] = randomBytes(24).toString("hex");
writeFileSync(tokensFile, JSON.stringify(tokens));

const template = readFileSync(join(root, "scripts", "mikrotik", "plantilla.rsc"), "utf8");
for (const node of nodes) {
  writeFileSync(join(outDir, `bpgo-${node}.rsc`), template.replaceAll("__NODO__", node).replaceAll("__TOKEN__", tokens[node]));
  console.log(`listo: mikrotik-local/bpgo-${node}.rsc`);
}

if (args.has("--subir")) {
  const result = spawnSync("npx.cmd", ["wrangler@4", "pages", "secret", "put", "MIKROTIK_QUEUE_TOKENS", "--project-name", "bpgo-operaciones"], {
    input: JSON.stringify(tokens), shell: true, encoding: "utf8",
  });
  console.log(result.status === 0 ? "MIKROTIK_QUEUE_TOKENS guardado en Cloudflare." : `No se pudo guardar el secreto (codigo ${result.status}).`);
  if (result.status !== 0) console.log(String(result.stderr || "").replace(/[0-9a-f]{32,}/gi, "***").slice(0, 400));
}
