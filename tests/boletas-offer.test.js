// Cobranza: al registrar un pago y quedar marcado en la planilla, se pregunta "¿Generamos la boleta?" y, si se acepta, se abre la
// generación de la boleta del cliente. Sin pestaña propia de Boletas en el menú.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const panel = fs.readFileSync(path.join(root, "assets", "boletas-v1.js"), "utf8");
const bundle = fs.readFileSync(path.join(root, "assets", "index-bulk-v28.js"), "utf8");

// --- 1) El flujo de Cobranza: la pregunta va DESPUÉS de confirmar la planilla, nunca cuando la planilla falla.
const start = bundle.indexOf("async function Oe(n){let r=new Date().toISOString()");
assert.ok(start > 0, "no se encontró la función que registra el pago");
const body = bundle.slice(start, bundle.indexOf("async function ke(e)", start));
assert.ok(body.includes("updatePaymentStatus"), "la función debe marcar el pago en la planilla");
const failIndex = body.indexOf("NO quedo marcado en la planilla");
const syncedIndex = body.indexOf("Pago confirmado y sincronizado en Google Sheets");
const offerIndex = body.indexOf("window.__bpgoOfferBoleta");
assert.ok(failIndex > 0 && syncedIndex > failIndex && offerIndex > syncedIndex, "la pregunta va solo después del éxito en la planilla");
assert.equal(body.split("window.__bpgoOfferBoleta&&").length - 1, 1, "una sola pregunta, en la rama de éxito");
assert.match(body.slice(offerIndex), /phone:n\.phone,name:n\.customerName,amount:n\.amount,month:n\.billingMonth\?\?f/);
// ambos botones de pago (búsqueda rápida y lista) usan esa misma función
assert.equal((bundle.match(/onClick:\(\)=>Oe\(/g) || []).length, 2);

// --- 2) Sin pestaña "Boletas" en el menú lateral
assert.ok(!/btn\.textContent = "Boletas"/.test(panel), "no debe crear el botón del menú");
assert.ok(!/document\.createElement\("button"\)[\s\S]{0,120}boletasNav/.test(panel));

// --- 3) Comportamiento de la pregunta, con un navegador simulado
function run() {
  const calls = { confirm: [], open: [] };
  const timers = [];
  const window = {
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    confirm: (text) => { calls.confirm.push(text); return window.__answer; },
    alert: () => {},
    addEventListener: () => {},
    __answer: true,
  };
  const document = {
    querySelector: () => null, getElementById: () => null, documentElement: {},
    addEventListener: () => {}, createElement: () => ({}), body: { appendChild: () => {} },
  };
  class MutationObserver { observe() {} }
  const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const context = vm.createContext({ window, document, MutationObserver, sessionStorage: storage, localStorage: storage, console, Headers, fetch: async () => ({ ok: true, json: async () => ({}) }) });
  vm.runInContext(panel, context);
  window.__bpgoGenerarBoleta = (info) => calls.open.push(info);
  const flush = () => timers.splice(0).forEach((fn) => fn());
  return { window, calls, flush };
}

{
  const { window, calls, flush } = run();
  assert.equal(typeof window.__bpgoOfferBoleta, "function");
  window.__bpgoOfferBoleta({ phone: "56911112222", name: "Cliente Prueba", amount: 18000, month: "diciembre" });
  assert.equal(calls.confirm.length, 0, "espera un instante para mostrar primero el mensaje de Cobranza");
  flush();
  assert.equal(calls.confirm.length, 1);
  assert.match(calls.confirm[0], /Registro exitoso en la planilla/);
  assert.match(calls.confirm[0], /¿Generamos la boleta de Cliente Prueba por \$18\.000\?/);
  assert.equal(calls.open.length, 1, "si se acepta se abre la generación de la boleta");
  assert.deepEqual({ ...calls.open[0] }, { phone: "56911112222", name: "Cliente Prueba", amount: 18000, month: "diciembre" });
}
{
  const { window, calls, flush } = run();
  window.__answer = false;
  window.__bpgoOfferBoleta({ phone: "56911112222", name: "Cliente Prueba", amount: 18000 });
  flush();
  assert.equal(calls.confirm.length, 1);
  assert.equal(calls.open.length, 0, "si dice que no, no se genera nada");
}
{
  const { window, calls, flush } = run();
  window.__bpgoOfferBoleta({ phone: "", name: "Sin teléfono", amount: 18000 });
  flush();
  assert.equal(calls.confirm.length, 0, "sin teléfono no se puede enviar la boleta: no se pregunta");
}

console.log("boletas-offer.test.js OK");
