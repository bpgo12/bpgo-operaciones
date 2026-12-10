"use strict";

// Caso real 2026-12-10: al actualizar la página (F5) la aplicación volvía a "Selecciona el departamento". Ahora la pantalla
// actual se recuerda mientras la pestaña siga abierta, validando que el usuario tenga permiso para esa pantalla.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const bundle = fs.readFileSync(path.join(__dirname, "..", "assets", "index-bulk-v28.js"), "utf8");

function between(start, end, from = 0) {
  const a = bundle.indexOf(start, from);
  assert.notEqual(a, -1, `missing: ${start}`);
  const b = bundle.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing end: ${end}`);
  return bundle.slice(a + start.length, b);
}

// D5 real del bundle (menú por pantalla y rol); los íconos son identificadores sueltos del bundle.
const d5Start = bundle.indexOf("function D5(");
const d5End = bundle.indexOf("function O5(", d5Start);
const d5Source = bundle.slice(d5Start, d5End);

function makeContext(saved) {
  const store = new Map(saved === undefined ? [] : [["bpgo-operaciones-view", saved]]);
  const sandbox = { sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }, store };
  for (const icon of ["P", "L", "R", "ae", "N", "z", "V"]) sandbox[icon] = icon;
  vm.createContext(sandbox);
  vm.runInContext(d5Source, sandbox);
  return sandbox;
}

// 1) Estado inicial: restaura lo guardado (solo texto de letras) y, si no hay nada, abre el selector de departamento.
const appStart = bundle.indexOf("function b5(){");
assert.notEqual(appStart, -1);
const initial = between("[i,a]=(0,v.useState)(", "),[o,s]=(0,v.useState)(null)", appStart);
assert.ok(initial.length < 400, "no se pudo aislar el estado inicial de la pantalla");
const startView = (saved) => vm.runInContext(`(${initial})()`, makeContext(saved));
assert.equal(startView(undefined), "dashboard");
assert.equal(startView("billing"), "billing");
assert.equal(startView("fuel"), "fuel");
assert.equal(startView("work"), "work");
assert.equal(startView("<script>"), "dashboard", "un valor raro no se acepta");

// 2) Permisos: lo restaurado se valida con el menú real; si no corresponde, vuelve al selector.
const check = between("(0,v.useEffect)(()=>{y&&i!==`dashboard`&&!(", ")&&a(`dashboard`)}", appStart);
assert.ok(check.length < 400, "no se pudo aislar la validación de permisos");
const denied = (role, view) => {
  const context = makeContext();
  Object.assign(context, { y: { role }, i: view });
  return vm.runInContext(`!(${check})`, context) === true;
};
for (const view of ["billing", "finance", "fuel", "executive", "work", "review", "settings", "operationsDashboard", "customers"]) {
  assert.equal(denied("super_admin", view), false, `administrador debe poder volver a ${view}`);
}
for (const view of ["operationsDashboard", "technicalPlanning", "work", "customers"]) {
  assert.equal(denied("technician", view), false, `técnico debe poder volver a ${view}`);
}
for (const view of ["billing", "finance", "fuel", "executive", "review", "settings", "team", "inventory", "scheduling", "inventado"]) {
  assert.equal(denied("technician", view), true, `técnico NO debe entrar a ${view} por una pantalla guardada`);
}
assert.equal(denied("super_admin", "inventado"), true);

// 3) Se guarda al cambiar de pantalla y se olvida al cerrar sesión.
assert.ok(bundle.includes("sessionStorage.setItem(`bpgo-operaciones-view`,i)"));
assert.ok(bundle.includes("function E(){localStorage.removeItem(k3),sessionStorage.removeItem(`bpgo-operaciones-view`),sessionStorage.removeItem(`bpgo-operaciones-overlay`),r(null)}"));

// 4) Páginas superpuestas (Boletas, Incidencias Bot): recuerdan que estaban abiertas y se reabren una sola vez.
for (const [file, key] of [["boletas-v1.js", "boletas"], ["bot-incidents-v1.js", "bot-incidents"]]) {
  const source = fs.readFileSync(path.join(__dirname, "..", "assets", file), "utf8");
  assert.ok(source.includes(`sessionStorage.setItem(OVERLAY_KEY, "${key}")`), `${file} debe guardar que está abierta`);
  assert.ok(source.includes(`if (saved === "${key}") activate();`), `${file} debe reabrirse al actualizar`);
  assert.ok(source.includes("if (!restored && button)"), `${file} debe restaurar una sola vez`);
}

console.log("view-persistence.test.js OK");
