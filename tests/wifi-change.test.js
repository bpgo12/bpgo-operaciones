"use strict";

// El cliente cambia nombre y clave del WiFi conversando con el bot. Worker real, base en memoria, SmartOLT y WhatsApp simulados. Datos inventados.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
const tmpFile = path.join(os.tmpdir(), `bpgo-worker-wifi-test-${process.pid}.mjs`);
// El horario de atención no es parte de lo que se prueba aquí.
fs.writeFileSync(tmpFile, `${source.replace(/function isBotOpenNow\(env, date = new Date\(\)\) \{/, "function isBotOpenNow(env, date = new Date()) { if (env.TEST_OPEN) return true;")}\nexport const __t = { wifiChangeRequest, wifiNameFrom, wifiPasswordFrom, wifiBothFrom, wifiKeepsName, handleWifiFlow };\n`);

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const month = MONTHS[Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Santiago", month: "numeric" }).format(new Date())) - 1];

const rows = [
  ["ID del Cliente", "Nombre del Cliente", "rut", "Dirección", "SECTOR", "Teléfono", "Plan Contratado", "MONTO TOTAL", "Fecha de Registro", month, "ESTADO BPGO"],
  ["1", "ANA PRUEBA", "1-1", "Camino 1", "CAYUCUPIL", "911110001", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
  ["2", "BETO PRUEBA", "2-2", "Camino 2", "CAYUCUPIL", "922220002", "BASICO 30MB", "$18.000", "10/01/2025", "SUSPENDIDO", "ACTIVO"],
  ["3", "CARLA PRUEBA CASA", "3-3", "Camino 3", "CAYUCUPIL", "933330003", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
  ["4", "CARLA PRUEBA LOCAL", "3-3", "Camino 4", "CAYUCUPIL", "933330003", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
  ["5", "ELI PRUEBA PELECO", "5-5", "Camino 5", "PELECO", "955550005", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
];
const onus = [["SN1", "ANA PRUEBA"], ["SN2", "BETO PRUEBA"], ["SN3", "CARLA PRUEBA CASA"], ["SN4", "CARLA PRUEBA LOCAL"], ["SN5", "ELI PRUEBA PELECO"], ["OFI", "OFICINA PRUEBA"]];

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

  // Equipos simulados: dos bandas; "linked" = el equipo usa la misma red en 2.4 y 5 GHz.
  const radios = {};
  for (const [id] of onus) radios[id] = { "2.4": { ssid: `Red_${id}`, password: "vieja123" }, "5": { ssid: `Red_${id}`, password: "vieja123" }, linked: false, fail: null };
  const writes = [];
  const sent = [];
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.startsWith("https://script.example")) return reply({ ok: true, rows });
    if (u.startsWith("https://demo.smartolt.com/api/")) {
      const route = u.split("/api")[1];
      if (route === "/onu/get_all_onus_details") return reply({ status: true, onus: onus.map(([id, name]) => ({ unique_external_id: id, name, administrative_status: "Enabled" })) });
      const id = route.split("/").pop();
      if (route.startsWith("/onu/get_wifi_settings/")) return reply({ status: true, wifi_settings: ["2.4", "5"].map((band) => ({ port: band === "5" ? "wifi_0/5" : "wifi_0/1", band: `${band}GHz`, primary: band === "2.4", status: "enabled", ssid: radios[id][band].ssid })) });
      if (route.startsWith("/onu/get_onu_wifi_ports/")) return reply({ status: true, wifi_ports: [{ port: "wifi_0/5", band: "5GHz", mode: radios[id].mode5 || "LAN", ssid: radios[id]["5"].ssid, password: radios[id]["5"].password }] });
      if (route.startsWith("/onu/set_wifi_port_lan/")) {
        const form = Object.fromEntries(new URLSearchParams(String(options.body)));
        writes.push({ id, port: form.wifi_port, ssid: form.ssid, password: form.password });
        Object.assign(radios[id]["5"], { ssid: form.ssid, password: form.password });
        return reply({ status: true });
      }
      if (route.startsWith("/onu/set_wifi_settings/")) {
        const form = Object.fromEntries(new URLSearchParams(String(options.body)));
        writes.push({ id, ...form });
        if (radios[id].fail) return reply({ status: false, error_code: radios[id].fail }, 409);
        if (radios[id].mesh && form.band === "5") return reply({ status: false, error_code: "wifi_mesh_backhaul_managed_by_cpe" }, 400);
        for (const band of radios[id].linked ? ["2.4", "5"] : [form.band]) Object.assign(radios[id][band], form.ssid ? { ssid: form.ssid } : {}, { password: form.password });
        return reply({ status: true, response_code: "success" });
      }
      return reply({ status: false, error: "ruta no simulada" }, 400);
    }
    if (u.startsWith("https://graph.facebook.com")) {
      const body = options?.body ? JSON.parse(options.body) : {};
      sent.push(body);
      return reply({ messages: [{ id: `wamid.${sent.length}` }] });
    }
    return reply({});
  };
  const env = { DB, TEST_OPEN: true, WIFI_BUSY_WAIT_MS: 0, SHEETS_SCRIPT_URL: "https://script.example/exec", SHEETS_SCRIPT_TOKEN: "t", SMARTOLT_SUBDOMAIN: "demo", SMARTOLT_API_TOKEN: "clave-de-prueba",
    WHATSAPP_ACCESS_TOKEN: "x", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_WABA_ID: "1", STAFF_PHONE_CARLOS: "911119999", STAFF_PHONE_EDUARDO: "922229999" };
  const credentials = { accessToken: "x", phoneNumberId: "1" };
  let counter = 0;
  const say = async (phone, text, staff = false) => {
    const before = sent.length;
    const id = `in.${++counter}`;
    sqlite.prepare("INSERT OR IGNORE INTO whatsapp_inbox_messages (message_id, phone, direction, message_type, message_text, created_at, raw_json) VALUES (?, ?, 'inbound', 'text', ?, ?, ?)")
      .run(id, phone, text, new Date().toISOString(), JSON.stringify({ text }));
    const handled = await __t.handleWifiFlow(env, credentials, phone, { id, type: "text", text: { body: text } }, staff);
    return { handled, replies: sent.slice(before).map((item) => item.text?.body || "").join("\n") };
  };
  const setState = (key, value) => sqlite.prepare("INSERT OR REPLACE INTO service_control_state (key, value) VALUES (?, ?)").run(key, value);

  // Lectura de respuestas (frases genéricas).
  for (const text of ["Quiero cambiar la clave del wifi", "Cambienme la clave porfa", "quiero cambiar el nombre de mi red wifi"]) assert.equal(__t.wifiChangeRequest(text), true, text);
  for (const text of ["cambiar el nombre del titular del internet", "olvidé la clave del banco", "me puede dar la clave del wifi?", "no tengo internet"]) assert.equal(__t.wifiChangeRequest(text), false, text);
  assert.equal(__t.wifiNameFrom("Casa Pérez"), "Casa Perez");
  assert.equal(__t.wifiNameFrom("que se llame Los Robles."), "Los Robles");
  assert.equal(__t.wifiNameFrom("Casa & Campo"), null);
  assert.equal(__t.wifiPasswordFrom("la clave es perez2027"), "perez2027");
  assert.equal(__t.wifiPasswordFrom("clave1234"), "clave1234");
  assert.equal(__t.wifiPasswordFrom("corta"), null);
  assert.equal(__t.wifiPasswordFrom("con espacios largos"), null);
  assert.deepEqual(__t.wifiBothFrom("Nombre puede ser FamiliaPrueba Contraseña: Campo2027."), { name: "FamiliaPrueba", password: "Campo2027" });
  assert.equal(__t.wifiKeepsName("solo la clave"), true);

  // Apagado: nunca interviene.
  await __t.handleWifiFlow(env, credentials, "56911110001", { id: "x", type: "text", text: { body: "hola" } }, false);
  sqlite.exec("CREATE TABLE IF NOT EXISTS whatsapp_inbox_messages (message_id TEXT PRIMARY KEY, phone TEXT, direction TEXT, message_type TEXT, message_text TEXT, media_id TEXT, created_at TEXT, raw_json TEXT, customer_name TEXT)");
  assert.equal((await say("56911110001", "quiero cambiar la clave del wifi")).handled, false);

  // Modo prueba: solo el equipo, y siempre sobre la ONU de prueba.
  setState("wifi_change", "test");
  setState("wifi_test_onu", "OFI");
  assert.equal((await say("56911110001", "quiero cambiar la clave del wifi")).handled, false, "un cliente no entra en modo prueba");
  let step = await say("56911119999", "quiero cambiar la clave del wifi", true);
  assert.match(step.replies, /Hoy se llama "Red_OFI"/);
  step = await say("56911119999", "Oficina Nueva", true);
  assert.match(step.replies, /clave nueva/);
  step = await say("56911119999", "abc", true);
  assert.match(step.replies, /entre 8 y 32/);
  step = await say("56911119999", "Nueva2027x", true);
  assert.match(step.replies, /¿Confirmas\?/);
  assert.equal(writes.length, 0, "nada se cambia antes de confirmar");
  step = await say("56911119999", "si", true);
  assert.match(step.replies, /Listo ✅/);
  assert.deepEqual(writes.map((item) => [item.id, item.band, item.ssid, item.password]), [["OFI", "2.4", "Oficina Nueva", "Nueva2027x"], ["OFI", "5", "Oficina Nueva-5G", "Nueva2027x"]]);
  // La clave no queda en la bandeja.
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM whatsapp_inbox_messages WHERE message_text LIKE '%Nueva2027x%' OR raw_json LIKE '%Nueva2027x%'").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM wifi_change_sessions").get().n, 0);

  // Clientes.
  setState("wifi_change", "on");
  writes.length = 0;
  // Solo la clave, en un equipo con la misma red en las dos bandas.
  radios.SN1.linked = true;
  await say("56911110001", "necesito cambiar la clave");
  await say("56911110001", "mismo");
  await say("56911110001", "Segura2027");
  step = await say("56911110001", "SI");
  assert.match(step.replies, /"Red_SN1"/);
  assert.equal(writes.every((item) => item.id === "SN1" && !item.ssid), true);
  // Nombre nuevo en equipo enlazado: no se renombra a "-5G".
  writes.length = 0;
  await say("56911110001", "quiero cambiar la clave del wifi");
  await say("56911110001", "Casa Ana");
  await say("56911110001", "Segura2028");
  step = await say("56911110001", "si");
  assert.equal(writes.length, 1);
  assert.equal(radios.SN1["5"].ssid, "Casa Ana");

  // Cortado por no pago: se informa y no se toca.
  writes.length = 0;
  step = await say("56922220002", "quiero cambiar la clave del wifi");
  assert.match(step.replies, /suspendido por pago pendiente/);
  assert.equal(writes.length, 0);

  // Dos servicios: pregunta cuál y cambia solo ese.
  step = await say("56933330003", "quiero cambiar la clave del wifi");
  assert.match(step.replies, /1\. Red "Red_SN3"\n2\. Red "Red_SN4"/);
  await say("56933330003", "2");
  await say("56933330003", "mismo");
  await say("56933330003", "Local2027");
  await say("56933330003", "si");
  assert.equal(writes.length > 0 && writes.every((item) => item.id === "SN4"), true);

  // Nodo MikroTik o número desconocido: lo atiende el bot normal (persona).
  assert.equal((await say("56955550005", "quiero cambiar la clave del wifi")).handled, false);
  assert.equal((await say("56977770007", "quiero cambiar la clave del wifi")).handled, false);

  // Cambia de tema: se suelta el flujo.
  await say("56911110001", "quiero cambiar la clave del wifi");
  assert.equal((await say("56911110001", "cuánto debo?")).handled, false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM wifi_change_sessions").get().n, 0);
  // Cancelar no cambia nada.
  writes.length = 0;
  sqlite.exec("DELETE FROM wifi_change_log");
  await say("56911110001", "quiero cambiar la clave del wifi");
  step = await say("56911110001", "cancelar");
  assert.match(step.replies, /no cambié nada/);
  assert.equal(writes.length, 0);

  // Equipo con red mesh: la de 5 GHz se cambia por su puerto.
  writes.length = 0;
  sqlite.exec("DELETE FROM wifi_change_log");
  radios.SN4.mesh = true;
  await say("56933330003", "quiero cambiar la clave del wifi");
  await say("56933330003", "2");
  await say("56933330003", "Bodega");
  await say("56933330003", "Bodega2027");
  step = await say("56933330003", "si");
  assert.match(step.replies, /Listo ✅/);
  assert.deepEqual([radios.SN4["5"].ssid, radios.SN4["5"].password, writes.at(-1).port], ["Bodega-5G", "Bodega2027", "wifi_0/5"]);
  // Si ese puerto no está en modo LAN no se toca y pasa a una persona (aquí en prueba, para no contar otro aviso).
  radios.OFI.mesh = true;
  radios.OFI.mode5 = "Access";
  setState("wifi_change", "test");
  writes.length = 0;
  await say("56911119999", "quiero cambiar la clave del wifi", true);
  await say("56911119999", "mismo", true);
  await say("56911119999", "Otra2027x", true);
  step = await say("56911119999", "si", true);
  assert.match(step.replies, /2\.4 GHz pero no la de 5 GHz/);
  assert.equal(writes.some((item) => item.port), false);
  setState("wifi_change", "on");

  // SmartOLT rechaza: nunca dice "listo", pasa a una persona y avisa al técnico.
  radios.SN1.fail = "onu_offline";
  await say("56911110001", "quiero cambiar la clave del wifi");
  await say("56911110001", "Casa Ana");
  await say("56911110001", "Segura2029");
  step = await say("56911110001", "si");
  assert.doesNotMatch(step.replies, /Listo ✅/);
  assert.match(step.replies, /persona del equipo/);
  assert.equal(sqlite.prepare("SELECT mode FROM whatsapp_bot_sessions WHERE phone = '56911110001'").get().mode, "human");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM staff_notifications_log WHERE role = 'eduardo'").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM staff_notifications_log WHERE summary LIKE '%Segura2029%'").get().n, 0);

  console.log("wifi change: ok");
})().catch((error) => { console.error(error); process.exit(1); });
