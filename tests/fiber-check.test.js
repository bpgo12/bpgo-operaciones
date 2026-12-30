"use strict";

// El bot mira la ONU del cliente de fibra y el sistema avisa las caídas. Worker real, base en memoria, SmartOLT y WhatsApp simulados. Datos inventados.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
const tmpFile = path.join(os.tmpdir(), `bpgo-worker-fiber-test-${process.pid}.mjs`);
fs.writeFileSync(tmpFile, `${source}\nexport const __t = { describesNoInternet, buildBotContext, callBotResponder, executeBotAction, monitorFiberOutages };\n`);

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const month = MONTHS[Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Santiago", month: "numeric" }).format(new Date())) - 1];

const rows = [
  ["ID del Cliente", "Nombre del Cliente", "rut", "Dirección", "SECTOR", "Teléfono", "Plan Contratado", "MONTO TOTAL", "Fecha de Registro", month, "ESTADO BPGO"],
  ["1", "ANA PRUEBA ONLINE", "1-1", "Camino 1", "CAYUCUPIL", "911110001", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
  ["2", "BETO PRUEBA LOS", "2-2", "Camino 2", "CAYUCUPIL", "922220002", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
  ["3", "CARLA PRUEBA CORTADA", "3-3", "Camino 3", "CAYUCUPIL", "933330003", "BASICO 30MB", "$18.000", "10/01/2025", "SUSPENDIDO", "ACTIVO"],
  ["4", "DANI PRUEBA LUZ", "4-4", "Camino 4", "CAYUCUPIL", "944440004", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
  ["5", "ELI PRUEBA PELECO", "5-5", "Camino 5", "PELECO", "955550005", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
];
const onus = [
  ["SN1", "ANA PRUEBA ONLINE", "Enabled"], ["SN2", "BETO PRUEBA LOS", "Enabled"], ["SN3", "CARLA PRUEBA CORTADA", "Disabled"], ["SN4", "DANI PRUEBA LUZ", "Enabled"], ["SN5", "ELI PRUEBA PELECO", "Enabled"],
];

(async () => {
  const { __t } = await import("file:///" + tmpFile.replace(/\\/g, "/"));
  const { DatabaseSync } = require("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  const DB = { prepare(sql) {
    const wrap = (args) => ({
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      async run() { const info = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(info.changes) }, success: true }; },
    });
    return { bind: (...args) => ({ ...wrap(args), _sql: sql, _args: args }), ...wrap([]), _sql: sql, _args: [] };
  }, async batch(list) { for (const item of list) sqlite.prepare(item._sql).run(...item._args); return []; } };

  const state = { SN1: "Online", SN2: "LOS", SN4: "Power fail", signal: "Very good", pons: [], statuses: [] };
  const sent = [];
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    const reply = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (u.startsWith("https://script.example")) return reply({ ok: true, rows });
    if (u.startsWith("https://demo.smartolt.com/api/")) {
      const route = u.split("/api")[1];
      calls.push(route);
      if (route === "/onu/get_all_onus_details") return reply({ status: true, onus: onus.map(([id, name, admin]) => ({ unique_external_id: id, name, administrative_status: admin })) });
      if (route.startsWith("/onu/get_onu_status/")) return reply({ status: true, onu_status: state[route.split("/").pop()] });
      if (route.startsWith("/onu/get_onu_signal/")) return reply({ status: true, onu_signal: state.signal });
      if (route === "/system/get_outage_pons") return reply({ status: true, response: { total_pons: state.pons.length, sections: [{ key: "los", groups: [{ pons: state.pons }] }] } });
      if (route.startsWith("/onu/get_onus_statuses")) return reply({ status: true, response: state.statuses });
      return reply({ status: false, error: "ruta no simulada" });
    }
    if (u.startsWith("https://graph.facebook.com")) {
      const body = options?.body ? JSON.parse(options.body) : {};
      sent.push(body);
      return reply({ messages: [{ id: `wamid.${sent.length}` }] });
    }
    return reply({});
  };
  const env = { DB, SHEETS_SCRIPT_URL: "https://script.example/exec", SHEETS_SCRIPT_TOKEN: "t", SMARTOLT_SUBDOMAIN: "demo", SMARTOLT_API_TOKEN: "clave-de-prueba",
    WHATSAPP_ACCESS_TOKEN: "x", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_WABA_ID: "1", STAFF_PHONE_CARLOS: "911119999", STAFF_PHONE_EDUARDO: "922229999" };
  const phones = { ana: "56911110001", beto: "56922220002", carla: "56933330003", dani: "56944440004", eli: "56955550005" };
  const ask = async (phone, text) => {
    const context = await __t.buildBotContext(env, phone, "Prueba");
    return __t.callBotResponder(env, context, { type: "text", text }, null);
  };

  // Detector (frases genéricas).
  for (const text of ["No tengo internet", "estamos sin señal desde ayer", "el internet está muy lento", "se me fue el internet", "hay una luz roja", "me cortaron el internet", "Que pasa con el internet", "se cae a cada rato"]) {
    assert.equal(__t.describesNoInternet(text), true, text);
  }
  for (const text of ["Pago internet, muchas gracias", "quiero contratar internet", "cambiar la clave del wifi", "ya volvió la señal", "estuvimos tres días sin internet, me corresponde descuento", "la página de pago no carga", "cuántos megas tengo"]) {
    assert.equal(__t.describesNoInternet(text), false, text);
  }

  // Apagado hasta encender el interruptor: no se consulta el equipo.
  await ask(phones.ana, "no tengo internet");
  assert.equal(calls.some((route) => route.startsWith("/onu/get_onu_status")), false);
  sqlite.exec("INSERT OR REPLACE INTO service_control_state (key, value) VALUES ('bot_onu_check', 'on')");

  // Equipo conectado.
  let action = await ask(phones.ana, "no tengo internet");
  assert.equal(action.action, "reply");
  assert.match(action.text, /^Revisé tu equipo y está conectado/);
  assert.match(action.text, /desenchúfalo/);
  // Si ya contó que lo reinició, no se le pide otra vez.
  action = await ask(phones.ana, "ya lo reinicié y sigo sin internet");
  assert.doesNotMatch(action.text, /desenchúfalo/);
  // Señal crítica: visita.
  state.signal = "Critical";
  action = await ask(phones.ana, "el internet está muy lento");
  assert.equal(action.action, "fiber_visit");
  state.signal = "Very good";

  // Sin señal de fibra: registra la visita y avisa al técnico, una sola vez.
  action = await ask(phones.beto, "tengo una luz roja");
  assert.equal(action.action, "fiber_visit");
  const credentials = { accessToken: "x", phoneNumberId: "1" };
  await __t.executeBotAction(env, credentials, phones.beto, action, { customerText: "tengo una luz roja", messageId: "m1" });
  await __t.executeBotAction(env, credentials, phones.beto, action, { customerText: "tengo una luz roja", messageId: "m2" });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM whatsapp_visit_requests WHERE phone = ?").get(phones.beto).n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM staff_notifications_log WHERE role = 'eduardo'").get().n, 1);

  // Cortado por no pago: se le explica, sin consultar el estado en vivo.
  action = await ask(phones.carla, "Por qué estoy sin internet");
  assert.match(action.text, /figura suspendido por pago pendiente/);
  assert.match(action.text, /bpgo\.cl\/pagar/);

  // Sin energía.
  action = await ask(phones.dani, "no tengo internet");
  assert.match(action.text, /sin electricidad/);

  // Nodo MikroTik: nunca se consulta SmartOLT.
  const before = calls.length;
  action = await ask(phones.eli, "no tengo internet");
  assert.equal(calls.slice(before).some((route) => route.startsWith("/onu/get_onu")), false);
  assert.doesNotMatch(String(action.text || ""), /Revisé tu/);

  // Alertas: apagadas no avisan; encendidas avisan una vez al confirmarse y otra al recuperarse.
  state.pons = [{ olt_id: "1", board: "1", port: "2", zone_name: "ZONA DE PRUEBA", total_onus: 10, los_count: 4, power_count: 0, offline_count: 0 }];
  state.statuses = [1, 2, 3, 4].map((n) => ({ unique_external_id: n === 1 ? "SN2" : `X${n}`, name: `VECINO ${n}`, status: "LOS" }));
  const alerts = () => sqlite.prepare("SELECT role, case_type, summary FROM staff_notifications_log WHERE case_type IN ('Caída de fibra', 'Sector recuperado')").all();
  let now = Date.now();
  const tick = async (minutes) => { now += minutes * 60000; return __t.monitorFiberOutages(env, now); };
  await tick(10);
  assert.equal(alerts().length, 0);
  sqlite.exec("INSERT OR REPLACE INTO service_control_state (key, value) VALUES ('fiber_alerts', 'on')");
  await tick(10);
  assert.equal(alerts().length, 0, "primera vez: todavía no se avisa");
  await tick(6);
  assert.deepEqual(alerts().map((row) => row.role).sort(), ["carlos", "eduardo"]);
  assert.match(alerts()[0].summary, /4 de 10 equipos sin conexión/);
  await tick(6);
  assert.equal(alerts().length, 2, "no se repite el aviso");
  // Con la caída confirmada, el vecino afectado recibe la explicación y no una visita individual.
  sqlite.exec("DELETE FROM whatsapp_inbox_messages");
  action = await ask(phones.beto, "no tengo internet");
  assert.equal(action.action, "reply");
  assert.match(action.text, /falla en la red de fibra en ZONA DE PRUEBA/);
  state.pons = [];
  await tick(6);
  assert.equal(alerts().filter((row) => row.case_type === "Sector recuperado").length, 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM fiber_outages").get().n, 0);

  // Consulta de prueba: solo lecturas permitidas.
  sqlite.exec("INSERT OR REPLACE INTO service_control_state (key, value) VALUES ('smartolt_probe', '/onu/disable/SN1')");
  await tick(1);
  assert.equal(calls.includes("/onu/disable/SN1"), false);
  sqlite.exec("INSERT OR REPLACE INTO service_control_state (key, value) VALUES ('smartolt_probe', '/onu/get_onu_status/SN1')");
  await tick(1);
  assert.match(sqlite.prepare("SELECT value FROM service_control_state WHERE key = 'smartolt_probe_result'").get().value, /Online/);

  console.log("fiber check: ok");
})().catch((error) => { console.error(error); process.exit(1); });
