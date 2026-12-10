"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "..", "assets", "shared-state-sync-v1.js"), "utf8");

// Navegador simulado: lo justo para ejecutar el script y observar qué hace ante un cambio remoto.
function makeBrowser({ remoteUpdatedAt, knownUpdatedAt, hidden = false, typing = false, hotRefresh, nativeFetch }) {
  const log = { reloads: 0, banners: [], toasts: [], hot: [] };
  const store = (initial) => { const map = new Map(Object.entries(initial)); return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }; };
  const element = () => ({ children: [], style: {}, className: "", textContent: "", remove() {}, append(...n) { this.children.push(...n); }, addEventListener(e, fn) { this.click = fn; } });
  const timers = [];
  const window = {
    fetch: nativeFetch || (async () => ({ ok: true, status: 200, clone() { return this; }, async json() { return { data: { workOrders: [], customers: [] }, updatedAt: remoteUpdatedAt }; } })),
    addEventListener() {},
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    setInterval: () => 0,
    location: { reload() { log.reloads += 1; } },
  };
  window.fetch.bind = () => window.fetch;
  if (hotRefresh) window.__bpgoHotRefresh = (data) => { log.hot.push(data); return hotRefresh(data); };
  const document = {
    hidden,
    activeElement: typing ? { tagName: "INPUT", type: "text" } : { tagName: "BODY" },
    getElementById: () => null,
    createElement: element,
    head: { appendChild() {} },
    body: { appendChild(node) { if (/shared-state-banner/.test(node.className)) log.banners.push(node.children[0]?.textContent); else if (/shared-state-saved/.test(node.className)) log.toasts.push(node.textContent); } },
    addEventListener() {},
  };
  const sandbox = {
    window, document, console, Date, String, Boolean, Promise, Math,
    localStorage: store({ "bpgo-operaciones-session": "x" }),
    sessionStorage: store(knownUpdatedAt ? { "bpgo-shared-state-version": knownUpdatedAt } : {}),
  };
  sandbox.window.localStorage = sandbox.localStorage;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  return { log, window, document, sandbox, check: async () => { await timers[timers.length - 1](); await new Promise((r) => setImmediate(r)); } };
}

(async () => {
  // 1) Cambio remoto + refresco en caliente disponible: se aplica sin recargar y sin aviso con botón.
  {
    const b = makeBrowser({ remoteUpdatedAt: "2026-12-10T15:00:00.000Z", knownUpdatedAt: "2026-12-10T14:00:00.000Z", hotRefresh: () => true });
    await b.check();
    assert.equal(b.log.hot.length, 1, "debe aplicar los datos nuevos en el lugar");
    assert.equal(b.log.reloads, 0, "no debe recargar la página");
    assert.equal(b.log.banners.length, 0, "no debe mostrar el aviso con botón");
    assert.deepEqual(b.log.toasts, ["Datos actualizados"]);
    assert.equal(b.sandbox.sessionStorage.getItem("bpgo-shared-state-version"), "2026-12-10T15:00:00.000Z");
  }

  // 2) Mientras la persona escribe no se aplica y la versión NO se marca como vista (se reintenta después).
  {
    const b = makeBrowser({ remoteUpdatedAt: "2026-12-10T15:00:00.000Z", knownUpdatedAt: "2026-12-10T14:00:00.000Z", typing: true, hotRefresh: () => true });
    await b.check();
    assert.equal(b.log.hot.length, 0);
    assert.equal(b.log.reloads, 0);
    assert.equal(b.sandbox.sessionStorage.getItem("bpgo-shared-state-version"), "2026-12-10T14:00:00.000Z", "debe quedar pendiente");
    b.document.activeElement = { tagName: "BODY" };
    await b.check();
    assert.equal(b.log.hot.length, 1, "al dejar de escribir se aplica");
  }

  // 3) Sin cambios remotos no hace nada.
  {
    const b = makeBrowser({ remoteUpdatedAt: "2026-12-10T14:00:00.000Z", knownUpdatedAt: "2026-12-10T14:00:00.000Z", hotRefresh: () => true });
    await b.check();
    assert.equal(b.log.hot.length + b.log.reloads + b.log.banners.length, 0);
  }

  // 4) Pantalla sin refresco en caliente: respaldo con aviso (visible) o recarga (oculta).
  {
    const visible = makeBrowser({ remoteUpdatedAt: "2026-12-10T15:00:00.000Z", knownUpdatedAt: "2026-12-10T14:00:00.000Z" });
    await visible.check();
    assert.equal(visible.log.banners.length, 1);
    const hidden = makeBrowser({ remoteUpdatedAt: "2026-12-10T15:00:00.000Z", knownUpdatedAt: "2026-12-10T14:00:00.000Z", hidden: true });
    await hidden.check();
    assert.equal(hidden.log.reloads, 1);
  }

  // 5) Si el refresco en caliente falla (devuelve false), se usa el respaldo en vez de perder el cambio.
  {
    const b = makeBrowser({ remoteUpdatedAt: "2026-12-10T15:00:00.000Z", knownUpdatedAt: "2026-12-10T14:00:00.000Z", hotRefresh: () => false });
    await b.check();
    assert.equal(b.log.banners.length, 1);
  }

  // 6) Un guardado en curso pospone la actualización.
  {
    let release;
    const pendingPut = new Promise((resolve) => { release = resolve; });
    let call = 0;
    const nativeFetch = async (input, init) => {
      call += 1;
      if (init && init.method === "PUT") { await pendingPut; return { ok: true, status: 200, clone() { return this; }, async json() { return { updatedAt: "2026-12-10T14:30:00.000Z" }; } }; }
      return { ok: true, status: 200, clone() { return this; }, async json() { return { data: { workOrders: [], customers: [] }, updatedAt: "2026-12-10T15:00:00.000Z" }; } };
    };
    const b = makeBrowser({ remoteUpdatedAt: "x", knownUpdatedAt: "2026-12-10T14:00:00.000Z", hotRefresh: () => true, nativeFetch });
    const save = b.window.fetch("/api/state", { method: "PUT", body: "{}" });
    await b.check();
    assert.equal(b.log.hot.length, 0, "no debe pisar un guardado en curso");
    release();
    await save;
  }

  // Cableado del panel: la función de refresco en caliente existe y sólo acepta estados completos.
  const bundle = fs.readFileSync(path.join(__dirname, "..", "assets", "index-bulk-v28.js"), "utf8");
  assert.ok(bundle.includes("window.__bpgoHotRefresh=e=>{if(!e||!Array.isArray(e.workOrders)||!Array.isArray(e.customers))return!1;"), "el panel debe exponer el refresco en caliente");
  assert.ok(bundle.includes("delete window.__bpgoHotRefresh"), "debe limpiarse al desmontar");

  console.log("shared-state-sync.test.js OK");
})().catch((error) => { console.error(error); process.exit(1); });
