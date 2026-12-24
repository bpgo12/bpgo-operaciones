// Caso real (2026-12-24): la tarea en segundo plano se cortó entre el corte y la escritura de la planilla y varios quedaron cortados sin SUSPENDIDO.
// La reparación los marca después, sin pisar a quien ya figure PAGADO y sin repetir.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");

const worker = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
const block = worker.slice(worker.indexOf("const SERVICE_CUT_MARK_REPAIR_BATCH"), worker.indexOf("// Un paso del corte: crea el plan,"));

const db = new DatabaseSync(":memory:");
const DB = { prepare: (sql) => { let args = []; const st = {
  bind: (...v) => { args = v; return st; },
  run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: db.prepare(sql).all(...args) }),
}; return st; } };
db.exec("CREATE TABLE service_cut_items (plan_id INT, key TEXT, name TEXT, phone TEXT, status TEXT, detail TEXT, done_at TEXT)");
const add = (key, status, detail) => db.prepare("INSERT INTO service_cut_items VALUES (1, ?, ?, ?, ?, ?, datetime('now', '-10 minutes'))").run(key, key, `phone-${key}`, status, detail);
add("pendiente", "done", "ONU deshabilitada");
add("pago", "done", "ONU deshabilitada");
add("marcado", "done", "ONU deshabilitada | planilla: SUSPENDIDO");
add("salvado", "skipped", "ya estaba cortado");

const month = { pendiente: "", pago: "PAGADO" };
const written = [];
const context = {
  Map, String, Date,
  fetchFreshBillingSource: async () => ({ rows: [] }),
  serviceSheetRows: () => ({ ok: true, list: Object.entries(month).map(([key, monthStatus]) => ({ key, phone: `phone-${key}`, monthStatus })) }),
  applyServiceNameAliases: async () => [],
  normalizeComparablePhone: (value) => value,
  markServiceCutSuspendedInSheet: async (env, items) => { written.push(...items.map((item) => item.key)); return new Map(); },
};
vm.createContext(context);
vm.runInContext(`${block}\nthis.repair = repairServiceCutSheetMarks;`, context);

(async () => {
  for (let i = 0; i < 4; i += 1) await context.repair({ DB }, { id: 1 });
  assert.deepEqual(written, ["pendiente"]);
  const detail = (key) => db.prepare("SELECT detail FROM service_cut_items WHERE key = ?").get(key).detail;
  assert.match(detail("pendiente"), /planilla: SUSPENDIDO$/);
  assert.match(detail("pago"), /ya figura PAGADO$/);
  assert.equal(detail("salvado"), "ya estaba cortado");
  console.log("service cut marks: ok");
})().catch((error) => { console.error(error); process.exit(1); });
