"use strict";

// Control de servicio (reconexión MikroTik por cola y SmartOLT por API) contra el Worker real con una base en memoria. Todos los datos son inventados.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const workerSource = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
const tmpFile = path.join(os.tmpdir(), `bpgo-worker-service-test-${process.pid}.mjs`);
fs.writeFileSync(tmpFile, workerSource);

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const chile = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
  .reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {});
const currentMonth = MONTHS[Number(chile.month) - 1];
const SECRET = "secreto-de-prueba-0123456789";
const TOKENS = JSON.stringify({ peleco: "token-peleco-0123456789", trangilboro: "token-trangilboro-0123456789" });

function sheetRows() {
  return [
    ["ID del Cliente", "Nombre del Cliente", "rut", "Dirección", "SECTOR", "Teléfono", "Plan Contratado", "MONTO TOTAL", "Fecha de Registro", currentMonth, "ESTADO BPGO"],
    ["1", "JUAN PRUEBA UNO", "11.111.111-1", "A", "PELECO", "911110001", "BASICO 30MB", "$18.000", "10/01/2025", "SUSPENDIDO", "ACTIVO"],
    ["2", "ANA PRUEBA DOS", "22.222.222-2", "A", "PELECO", "922220002", "FULL 50MB", "$25.000", "10/01/2025", "PAGADO", "ACTIVO"],
    ["3", "LUIS PRUEBA TRES", "33.333.333-3", "A", "TRANGILBORO", "933330003", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
    ["4", "MARIA ÑUÑEZ PRUEBA (CASA)", "44.444.444-4", "A", "CAYUCUPIL", "944440004", "BASICO 100MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
    ["5", "PEDRO PRUEBA CINCO", "55.555.555-5", "A", "PELECO", "955550005", "BASICO 30MB", "$18.000", "10/01/2025", "", "CORTADO"],
    ["6", "SOFIA PRUEBA SEIS", "66.666.666-6", "A", "PELECO", "966660006", "PLAN RARO", "$18.000", "10/01/2025", "", "ACTIVO"],
    ["7", "OSCAR PRUEBA SIETE", "77.777.777-7", "A", "CAYUCUPIL", "977770007", "BASICO 100MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"],
  ];
}

let harnessCount = 0;
async function harness(extraEnv) {
  const { DatabaseSync } = require("node:sqlite");
  harnessCount += 1;
  const worker = (await import("file:///" + tmpFile.replace(/\\/g, "/") + "?v=" + harnessCount)).default;
  const sqlite = new DatabaseSync(":memory:");
  const db = { prepare(sql) {
    const wrap = (args) => ({
      async first() { return sqlite.prepare(sql).get(...args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      async run() { const info = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(info.changes) }, success: true }; },
    });
    return { bind: (...args) => ({ ...wrap(args), _sql: sql, _args: args }), ...wrap([]), _sql: sql, _args: [] };
  },
  async batch(statements) {
    sqlite.exec("BEGIN");
    try { const out = statements.map((item) => { sqlite.prepare(item._sql).run(...item._args); return { success: true }; }); sqlite.exec("COMMIT"); return out; } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
  } };
  const rows = sheetRows();
  const smartOlt = { onus: [
    { unique_external_id: "SN0000OSCAR", name: "BP000099 - SIN000199 - OSCAR PRUEBA SIETE", administrative_status: "Disabled" },
    { unique_external_id: "SN0000MARIA", name: "MARIA NUNEZ PRUEBA", administrative_status: "Enabled" },
  ], enabled: [], refreshes: 0 };
  const sheet = { writes: [], fail: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    if (u.startsWith("https://script.example")) {
      if (options?.method === "POST") {
        const body = JSON.parse(options.body);
        sheet.writes.push(body);
        if (sheet.fail) return new Response(JSON.stringify({ ok: false, error: "rechazado por la planilla" }), { status: 200 });
        const row = rows.slice(1).find((item) => String(item[5]).slice(-8) === String(body.phone).slice(-8));
        if (!row) return new Response(JSON.stringify({ ok: false, error: "la planilla no encontro la fila de este telefono" }), { status: 200 });
        row[9] = body.status;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, rows }), { status: 200 });
    }
    if (u === "https://demo.smartolt.com/api/onu/get_all_onus_details") {
      smartOlt.refreshes += 1;
      if (smartOlt.fail429) return new Response("{}", { status: 429 });
      assert.equal(options.headers["X-Token"], "clave-smartolt-de-prueba");
      return new Response(JSON.stringify({ status: true, onus: smartOlt.onus }), { status: 200 });
    }
    if (u.startsWith("https://demo.smartolt.com/api/onu/disable/")) {
      assert.equal(options.method, "POST");
      (smartOlt.disabled = smartOlt.disabled || []).push(decodeURIComponent(u.split("/").pop()));
      return new Response(JSON.stringify({ status: true, response: "ok" }), { status: 200 });
    }
    if (u.startsWith("https://demo.smartolt.com/api/onu/enable/")) {
      const id = decodeURIComponent(u.split("/").pop());
      assert.equal(options.method, "POST");
      smartOlt.enabled.push(id);
      return new Response(JSON.stringify({ status: true, response: "ok" }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };
  const env = { DB: db, OPERATIONS_ADMIN_SECRET: SECRET, SHEETS_SCRIPT_URL: "https://script.example/exec", SHEETS_SCRIPT_TOKEN: "t", MIKROTIK_QUEUE_TOKENS: TOKENS,
    SMARTOLT_SUBDOMAIN: "demo", SMARTOLT_API_TOKEN: "clave-smartolt-de-prueba", WHATSAPP_ACCESS_TOKEN: "x", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_WABA_ID: "1", ...extraEnv };
  const ctx = { tasks: [], waitUntil(p) { this.tasks.push(p); } };
  const b64 = (value) => Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const session = (role) => { const body = b64(JSON.stringify({ role, username: "prueba", exp: 4102444800000 })); return `${body}.${b64(crypto.createHmac("sha256", SECRET).update(body).digest())}`; };
  const call = async (method, pathname, { body, token, bearer } = {}) => {
    const headers = {};
    if (token) headers["x-token"] = token;
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    const response = await worker.fetch(new Request(`https://operaciones.bpgo.cl${pathname}`, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env, ctx);
    await Promise.all(ctx.tasks.splice(0));
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* texto plano */ }
    return { status: response.status, text, json };
  };
  return { rows, sqlite, smartOlt, sheet, call, session, restore: () => { globalThis.fetch = realFetch; } };
}

(async () => {
  // 1) Apagado por defecto: ni el panel ni los routers ejecutan nada.
  {
    const h = await harness({});
    const admin = h.session("admin");
    assert.equal((await h.call("GET", "/api/servicios/estado", { bearer: admin })).json.enabled, false);
    const result = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Juan Prueba Uno", phone: "911110001" } });
    assert.equal(result.status, 422);
    assert.match(result.json.error, /apagado/);
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" })).text, "");
    assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0);
    h.restore();
  }

  // 2) Autorización: sin sesión el panel responde 401; el router necesita el token de SU nodo.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    assert.equal((await h.call("GET", "/api/servicios/estado")).status, 401);
    assert.equal((await h.call("POST", "/api/servicios/reconectar", { body: { name: "Juan Prueba Uno" } })).status, 401);
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=peleco")).status, 401);
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-trangilboro-0123456789" })).status, 401, "el token de otro nodo no sirve");
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=lanalhue", { token: "token-peleco-0123456789" })).status, 401, "nodo sin token configurado");
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-012345678X" })).status, 401);
    h.restore();
  }

  // 3) MikroTik: el botón encola, el router lee la cola, aplica y confirma.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    const admin = h.session("admin");
    const result = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Juan Prueba Uno", phone: "911110001", sector: "Peleco" } });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.json.results[0].system, "mikrotik");
    assert.equal(result.json.results[0].profile, "30MB", "Peleco usa 30MB");
    const again = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Juan Prueba Uno", phone: "911110001" } });
    assert.equal(again.json.results[0].already, true, "no se duplica la orden pendiente");
    assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 1);
    const queue = await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" });
    const id = result.json.results[0].actionId;
    assert.equal(queue.text, `${id};reconnect;juanpruebauno;30MB`);
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=trangilboro", { token: "token-trangilboro-0123456789" })).text, "", "otro nodo no ve la orden");
    assert.equal((await h.call("GET", `/api/servicios/accion?id=${id}`, { bearer: admin })).json.action.status, "pending");
    assert.equal((await h.call("POST", `/api/mikrotik/confirmar?nodo=peleco&id=${id}&ok=1`, { token: "token-peleco-0123456789" })).status, 200);
    assert.equal((await h.call("GET", `/api/servicios/accion?id=${id}`, { bearer: admin })).json.action.status, "done");
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" })).text, "", "confirmada: sale de la cola");
    h.restore();
  }

  // 4) Si el router informó su lista de usuarios, un nombre que no existe se avisa en vez de encolar; el nombre real del router se respeta.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    const admin = h.session("admin");
    assert.equal((await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "anapruebados;50MB,otrousuario;Moroso" })).json.stored, 2);
    const missing = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Juan Prueba Uno", phone: "911110001" } });
    assert.equal(missing.status, 422);
    assert.match(missing.json.error, /No encontré el usuario "juanpruebauno"/);
    const ok = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Ana Prueba Dos", phone: "922220002" } });
    assert.equal(ok.json.results[0].profile, "50MB");
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" })).text.split(";")[2], "anapruebados");
    h.restore();
  }

  // 5) Plan que no se entiende, y cliente que ya no es de BPGO: se rechaza sin tocar nada.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    const admin = h.session("admin");
    const raro = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Sofia Prueba Seis" } });
    assert.match(raro.json.error, /No reconozco la velocidad del plan/);
    const cortado = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Pedro Prueba Cinco" } });
    assert.match(cortado.json.error, /ya no es parte de BPGO/);
    assert.equal((await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Nadie Que Exista" } })).status, 404);
    assert.equal(h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0);
    h.restore();
  }

  // 6) Fallo informado por el router: queda registrado y se avisa a Carlos.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    const admin = h.session("admin");
    const result = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Luis Prueba Tres" } });
    const id = result.json.results[0].actionId;
    assert.equal(result.json.results[0].profile, "30MEGAS", "Trangilboro usa 30MEGAS");
    await h.call("POST", `/api/mikrotik/confirmar?nodo=trangilboro&id=${id}&ok=0&detalle=perfil%20no%20existe`, { token: "token-trangilboro-0123456789" });
    const action = (await h.call("GET", `/api/servicios/accion?id=${id}`, { bearer: admin })).json.action;
    assert.equal(action.status, "failed");
    assert.equal(action.detail, "perfil no existe");
    h.restore();
  }

  // 7) SmartOLT: se busca la ONU por nombre (tildes y paréntesis no importan) y se habilita solo la que está deshabilitada.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    const admin = h.session("admin");
    const oscar = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Oscar Prueba Siete" } });
    assert.equal(oscar.status, 200, oscar.text);
    assert.deepEqual(h.smartOlt.enabled, ["SN0000OSCAR"]);
    assert.equal(oscar.json.results[0].enabled, 1);
    const maria = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "María Ñuñez Prueba (casa)" } });
    assert.equal(maria.json.results[0].already, 1, "ya estaba habilitada: no se vuelve a habilitar");
    assert.deepEqual(h.smartOlt.enabled, ["SN0000OSCAR"]);
    assert.equal(h.smartOlt.refreshes, 1, "la lista de ONU se guarda; no se pide a SmartOLT en cada clic");
    h.restore();
  }

  // 7e) La lista de ONU se guarda completa y de una vez (más de un bloque de filas) y no se repite la consulta a SmartOLT dentro de 5 minutos.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    for (let i = 0; i < 47; i += 1) h.smartOlt.onus.push({ unique_external_id: `SNREL${i}`, name: `CLIENTE RELLENO ${i}`, administrative_status: "Enabled" });
    const diag = (await h.call("GET", "/api/servicios/diagnostico?refrescar=1", { bearer: h.session("super_admin") })).json;
    assert.equal(diag.smartolt.onus, 49);
    assert.equal(diag.smartolt.refresh.stored, 49);
    await h.call("GET", "/api/servicios/cortes", { bearer: h.session("admin") });
    assert.equal(h.smartOlt.refreshes, 1, "el refresco forzado reservó el turno: /cortes no vuelve a consultar SmartOLT");
    h.restore();
  }

  // 7f) Si SmartOLT rechaza la consulta (HTTP 429), no se insiste cada minuto: el siguiente intento espera.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    h.smartOlt.fail429 = true;
    const admin = h.session("admin");
    await h.call("GET", "/api/servicios/cortes", { bearer: admin });
    const afterFirst = h.smartOlt.refreshes;
    assert.equal(afterFirst, 1);
    await h.call("GET", "/api/servicios/cortes", { bearer: admin });
    await h.call("GET", "/api/servicios/cortes", { bearer: admin });
    assert.equal(h.smartOlt.refreshes, afterFirst, "tras un rechazo no se vuelve a consultar de inmediato");
    h.restore();
  }

  // 7d) El botón solo se ofrece a quien hoy está realmente cortado (ONU deshabilitada o perfil Moroso); CORTADO en planilla no cuenta.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "juanpruebauno;Moroso,anapruebados;50MB,pedropruebacinco;Moroso" });
    const admin = h.session("admin");
    const first = (await h.call("GET", "/api/servicios/cortes", { bearer: admin })).json;
    assert.deepEqual(first.cortes.map((item) => item.name).sort(), ["JUAN PRUEBA UNO", "OSCAR PRUEBA SIETE"]);
    assert.equal((await h.call("GET", "/api/servicios/cortes")).status, 401, "sin sesión no responde");
    await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Oscar Prueba Siete" } });
    const second = (await h.call("GET", "/api/servicios/cortes", { bearer: admin })).json;
    assert.deepEqual(second.cortes.map((item) => item.name), ["JUAN PRUEBA UNO"], "tras reconectar, Oscar ya no figura cortado");
    h.restore();
  }

  // 7c) El panel puede traer un nombre viejo: sin coincidencia de nombre se usa el teléfono si identifica a un único servicio.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    const admin = h.session("admin");
    const byPhone = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Nombre Antiguo Del Cliente", phone: "56977770007" } });
    assert.equal(byPhone.status, 200, byPhone.text);
    assert.deepEqual(h.smartOlt.enabled, ["SN0000OSCAR"]);
    const unknown = await h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Nombre Antiguo Del Cliente", phone: "56900000000" } });
    assert.equal(unknown.status, 404, "teléfono desconocido: no se hace nada");
    h.restore();
  }

  // 7a) Usuarios PPPoE con espacios y tildes se aceptan (así se escriben "nombre + dos apellidos"); comillas, ; y $ nunca.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    const stored = await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "Ana Prueba Dos;50MB,María Ñuñez Prueba;Moroso,Mal\"Nombre;X,Peligro$(x);X" });
    assert.equal(stored.json.stored, 2);
    h.restore();
  }

  // 7b) Equivalencias de nombre: la ONU tiene una letra distinta; solo se acepta si el nombre de la planilla está en SERVICE_NAME_ACCEPT.
  {
    const typo = async (extra) => {
      const h = await harness({ SERVICE_CONTROL_MODE: "reconnect", ...extra });
      h.smartOlt.onus[0].name = "OSCAR PRUEBA SIETTE";
      return h;
    };
    const sin = await typo({});
    const fail = await sin.call("POST", "/api/servicios/reconectar", { bearer: sin.session("admin"), body: { name: "Oscar Prueba Siete" } });
    assert.equal(fail.status, 422, "sin equivalencia, un nombre distinto no se toca");
    assert.deepEqual(sin.smartOlt.enabled, []);
    sin.restore();
    const con = await typo({ SERVICE_NAME_ACCEPT: JSON.stringify(["Oscar Prueba Siete"]) });
    const ok = await con.call("POST", "/api/servicios/reconectar", { bearer: con.session("admin"), body: { name: "Oscar Prueba Siete" } });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(con.smartOlt.enabled, ["SN0000OSCAR"]);
    const diag = (await con.call("GET", "/api/servicios/diagnostico?refrescar=1", { bearer: con.session("super_admin") })).json;
    assert.equal(diag.smartolt.equivalenciasAplicadas.length, 1);
    con.restore();
    const texto = await typo({ SERVICE_NAME_ACCEPT: "﻿Oscar Prueba Siete; Otro Cliente" });
    const leido = await texto.call("POST", "/api/servicios/reconectar", { bearer: texto.session("admin"), body: { name: "Oscar Prueba Siete" } });
    assert.equal(leido.status, 200, "una lista escrita como texto (con BOM) también se entiende");
    const aviso = (await texto.call("GET", "/api/servicios/diagnostico", { bearer: texto.session("super_admin") })).json;
    assert.equal(aviso.smartolt.equivalenciasConfiguradas.nombres, 2);
    texto.restore();
    // MikroTik: el usuario PPPoE no lleva el segundo apellido; solo se acepta si el nombre de la planilla está en la lista.
    const router = async (extra) => {
      const h = await harness({ SERVICE_CONTROL_MODE: "reconnect", ...extra });
      await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "anapruebadosx;Moroso" });
      return h;
    };
    const rSin = await router({});
    assert.equal((await rSin.call("POST", "/api/servicios/reconectar", { bearer: rSin.session("admin"), body: { name: "Ana Prueba Dos" } })).status, 422);
    rSin.restore();
    const rCon = await router({ SERVICE_NAME_ACCEPT: JSON.stringify(["Ana Prueba Dos"]) });
    const rOk = await rCon.call("POST", "/api/servicios/reconectar", { bearer: rCon.session("admin"), body: { name: "Ana Prueba Dos" } });
    assert.equal(rOk.status, 200, rOk.text);
    assert.match((await rCon.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" })).text, /^\d+;reconnect;anapruebadosx;50MB$/);
    rCon.restore();
    // Par fijado a mano ("planilla=>usuario"): sirve aunque el nombre sea muy distinto, pero solo si ese usuario existe en el router del nodo.
    const rMan = await harness({ SERVICE_CONTROL_MODE: "reconnect", SERVICE_NAME_ACCEPT: JSON.stringify(["Ana Prueba Dos=>otronombrecualquiera", "Sofia Prueba Seis=>noexiste"]) });
    await rMan.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "otronombrecualquiera;Moroso" });
    assert.equal((await rMan.call("POST", "/api/servicios/reconectar", { bearer: rMan.session("admin"), body: { name: "Ana Prueba Dos" } })).status, 200);
    assert.match((await rMan.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" })).text, /^\d+;reconnect;otronombrecualquiera;50MB$/);
    assert.equal((await rMan.call("POST", "/api/servicios/reconectar", { bearer: rMan.session("admin"), body: { name: "Sofia Prueba Seis" } })).status, 422, "un par que apunta a un usuario inexistente no hace nada");
    rMan.restore();
    const otro = await typo({ SERVICE_NAME_ACCEPT: JSON.stringify(["Sofia Prueba Seis"]) });
    const no = await otro.call("POST", "/api/servicios/reconectar", { bearer: otro.session("admin"), body: { name: "Oscar Prueba Siete" } });
    assert.equal(no.status, 422, "aceptar a otro cliente no habilita este");
    otro.restore();
  }

  // 8) Reconexión automática: quien figura PAGADO y sigue en Moroso / ONU deshabilitada se reconecta; quien debe, no.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect", SERVICE_AUTO_RECONNECT: "true\r\n" }); // el secreto puede llegar con salto de línea
    await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "juanpruebauno;Moroso,anapruebados;Moroso,sofiapruebaseis;Moroso" });
    // El latido del router dispara la revisión: Ana (PAGADO) vuelve; Juan (SUSPENDIDO) y Sofia (sin pago) no; Oscar (PAGADO, ONU deshabilitada) se habilita.
    const queue = await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" });
    assert.equal(queue.text, "", "la primera consulta dispara la revisión; la orden aparece en la siguiente");
    const next = await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" });
    assert.match(next.text, /^\d+;reconnect;anapruebados;50MB$/);
    assert.deepEqual(h.smartOlt.enabled, ["SN0000OSCAR"]);
    // Dentro de los 3 minutos no se vuelve a revisar.
    const refreshes = h.smartOlt.refreshes;
    await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" });
    assert.equal(h.smartOlt.refreshes, refreshes);
    h.restore();
  }
  // Sin SERVICE_AUTO_RECONNECT no se reconecta nada solo.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "anapruebados;Moroso" });
    await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" });
    assert.equal((await h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: "token-peleco-0123456789" })).text, "");
    assert.deepEqual(h.smartOlt.enabled, []);
    h.restore();
  }

  // 9) Diagnóstico (solo superadministrador): cruce planilla / router / SmartOLT.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect" });
    await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: "token-peleco-0123456789", body: "juanpruebauno;Moroso,anapruebados;50MB,usuarioextra;30MB" });
    assert.equal((await h.call("GET", "/api/servicios/diagnostico", { bearer: h.session("admin") })).status, 403);
    const diag = (await h.call("GET", "/api/servicios/diagnostico?refrescar=1", { bearer: h.session("super_admin") })).json;
    assert.equal(diag.mikrotik.peleco.enRouter, 3);
    assert.deepEqual(diag.mikrotik.peleco.sinPlanilla, ["usuarioextra"]);
    assert.deepEqual(diag.mikrotik.peleco.sinUsuarioEnRouter, ["SOFIA PRUEBA SEIS"], "Pedro (CORTADO) no cuenta; Sofia no está en el router");
    assert.equal(diag.mikrotik.peleco.morosos, 1);
    assert.equal(diag.smartolt.onus, 2);
    assert.equal(diag.smartolt.deshabilitadas, 1);
    assert.ok(Array.isArray(diag.smartolt.cruces.sugeridos) && Array.isArray(diag.smartolt.cruces.planillaSinPareja));
    h.restore();
  }

  // 10) Sin token de SmartOLT: error claro y nada se ejecuta.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "reconnect", SMARTOLT_API_TOKEN: "" });
    const result = await h.call("POST", "/api/servicios/reconectar", { bearer: h.session("admin"), body: { name: "Oscar Prueba Siete" } });
    assert.equal(result.status, 422);
    assert.match(result.json.error, /SmartOLT no está configurado/);
    h.restore();
  }

  // 10b) Prueba del corte en SmartOLT con la ONU de la oficina: solo superadministrador, solo esa ONU.
  {
    const h = await harness({ SERVICE_CONTROL_MODE: "cut" });
    h.smartOlt.onus.push({ unique_external_id: "SN0000OFIC", name: "OFICINA CANETE", administrative_status: "Enabled" });
    assert.equal((await h.call("POST", "/api/servicios/probar-corte-oficina", { bearer: h.session("admin") })).status, 403);
    const done = await h.call("POST", "/api/servicios/probar-corte-oficina", { bearer: h.session("super_admin") });
    assert.equal(done.json.deshabilitada, true, done.text);
    assert.deepEqual(h.smartOlt.disabled, ["SN0000OFIC"], "solo la ONU de la oficina");
    assert.equal((await h.call("POST", "/api/servicios/probar-corte-oficina", { bearer: h.session("super_admin") })).json.yaEstabaDeshabilitada, true);
    assert.equal(h.smartOlt.disabled.length, 1, "no repite la orden");
    h.restore();
  }

  // 11) Corte masivo: anuncio previo, freno (Detener / Reanudar), exclusiones, salvados y reconexión al perfil anterior.
  {
    const RealDate = Date;
    const clock = { t: 0 };
    const setClock = () => { globalThis.Date = class extends RealDate { constructor(...args) { if (args.length) super(...args); else super(clock.t); } static now() { return clock.t; } }; };
    const t0 = Date.UTC(Number(chile.year), Number(chile.month) - 1, 23, 17, 0, 0); // día 23, 13:00 o 14:00 en Chile
    const MIN = 60000;
    const utc = (ms) => new RealDate(ms).toISOString().slice(0, 19).replace("T", " ");
    const tokenPeleco = "token-peleco-0123456789";
    async function scenario(extraEnv) {
      const h = await harness({ SERVICE_CONTROL_MODE: "cut", SERVICE_CUT_EXCLUDE: JSON.stringify(["Sofia Prueba Seis"]), ...extraEnv });
      const month = `${chile.year}-${chile.month}`;
      h.sqlite.exec(`CREATE TABLE IF NOT EXISTS billing_automation_sends (id INTEGER PRIMARY KEY AUTOINCREMENT, billing_month TEXT NOT NULL, stage TEXT NOT NULL, phone TEXT NOT NULL,
        customer_id TEXT, customer_name TEXT, amount INTEGER, template_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', message_id TEXT, error_code TEXT, error_message TEXT,
        is_test INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_automation_unique ON billing_automation_sends(billing_month, stage, phone) WHERE is_test=0;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_automation_message ON billing_automation_sends(message_id) WHERE message_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS billing_suspension_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, billing_month TEXT NOT NULL, phone TEXT NOT NULL, customer_id TEXT, customer_name TEXT,
          sector TEXT, plan TEXT, amount INTEGER, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(billing_month, phone));
        CREATE TABLE IF NOT EXISTS billing_automation_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, billing_month TEXT NOT NULL, stage TEXT, status TEXT NOT NULL, eligible_count INTEGER NOT NULL DEFAULT 0,
          excluded_count INTEGER NOT NULL DEFAULT 0, sent_count INTEGER NOT NULL DEFAULT 0, failed_count INTEGER NOT NULL DEFAULT 0, details TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE IF NOT EXISTS receipt_payment_log (id INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT, phone TEXT, reported TEXT, tx TEXT, amount INTEGER, decision TEXT, mode TEXT,
          registered INTEGER NOT NULL DEFAULT 0, reasons TEXT, sheet_row INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));`);
      const cell = (name) => h.rows.find((row) => row[1] === name);
      for (const name of ["JUAN PRUEBA UNO", "MARIA ÑUÑEZ PRUEBA (CASA)", "OSCAR PRUEBA SIETE"]) cell(name)[9] = "";
      h.rows.push(["8", "RAUL PRUEBA OCHO", "88.888.888-8", "A", "PELECO", "988880008", "BASICO 30MB", "$18.000", "10/01/2025", "", "ACTIVO"]);
      h.rows.push(["9", "LAURA PRUEBA NUEVE", "99.999.999-9", "A", "CAYUCUPIL", "999990009", "BASICO 100MB", "$18.000", "10/01/2025", "", "ACTIVO"]);
      h.smartOlt.onus.push({ unique_external_id: "SN0000LAURA", name: "LAURA PRUEBA NUEVE", administrative_status: "Enabled" });
      await h.call("POST", "/api/mikrotik/usuarios?nodo=peleco", { token: tokenPeleco, body: "juanpruebauno;45MB,sofiapruebaseis;30MB,raulpruebaocho;30MB,anapruebados;50MB,pedropruebacinco;30MB" });
      // Avisados el día 23 (mensaje aceptado hace 45 minutos). Nadia: su mensaje falló, así que no se le corta.
      const queued = [["JUAN PRUEBA UNO", "911110001"], ["ANA PRUEBA DOS", "922220002"], ["MARIA ÑUÑEZ PRUEBA (CASA)", "944440004"], ["PEDRO PRUEBA CINCO", "955550005"], ["SOFIA PRUEBA SEIS", "966660006"],
        ["OSCAR PRUEBA SIETE", "977770007"], ["RAUL PRUEBA OCHO", "988880008"], ["LAURA PRUEBA NUEVE", "999990009"], ["NADIA PRUEBA DIEZ", "900000010"]];
      for (const [name, phone] of queued) {
        h.sqlite.prepare("INSERT INTO billing_suspension_queue (billing_month, phone, customer_name, status) VALUES (?, ?, ?, 'pending')").run(month, `56${phone}`, name);
        h.sqlite.prepare("INSERT INTO billing_automation_sends (billing_month, stage, phone, template_name, status, created_at) VALUES (?, 'day23', ?, 'x', ?, ?)")
          .run(month, `56${phone}`, name.startsWith("NADIA") ? "failed" : "delivered", utc(t0 - 45 * MIN));
      }
      h.sqlite.prepare("INSERT INTO billing_automation_runs (billing_month, stage, status, sent_count) VALUES (?, 'day23', 'completed', 8)").run(month);
      h.sqlite.prepare("INSERT INTO receipt_payment_log (phone, decision, registered, created_at) VALUES ('56988880008', 'review', 0, datetime('now'))").run();
      const tick = async (minutes) => { clock.t = t0 + minutes * MIN; return h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: tokenPeleco }); };
      return { h, tick, month };
    }
    setClock();
    try {
      // a) Anuncio: solo se anuncia (no se corta nada); quedan listados los salvados con su motivo.
      const s = await scenario({});
      const admin = s.h.session("admin");
      const root = s.h.session("super_admin");
      await s.tick(0);
      const first = await s.h.call("GET", "/api/servicios/corte", { bearer: admin });
      let view = first.json;
      assert.equal(view?.enabled, true, first.text);
      assert.equal(view.plan.status, "announced");
      assert.deepEqual(view.plan.items.map((item) => item.name).sort(), ["JUAN PRUEBA UNO", "LAURA PRUEBA NUEVE", "MARIA ÑUÑEZ PRUEBA (CASA)"]);
      const reasons = Object.fromEntries(view.plan.skipped.map((item) => [item.name, item.reason]));
      assert.match(reasons["ANA PRUEBA DOS"], /ya pagó/);
      assert.match(reasons["SOFIA PRUEBA SEIS"], /excluidos/);
      assert.match(reasons["RAUL PRUEBA OCHO"], /comprobante/);
      assert.match(reasons["OSCAR PRUEBA SIETE"], /ya estaba cortado/);
      assert.match(reasons["PEDRO PRUEBA CINCO"], /CORTADO/);
      assert.equal(reasons["NADIA PRUEBA DIEZ"], undefined, "sin mensaje aceptado no se le corta ni se lista");
      assert.equal(s.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0, "anunciar no corta");
      assert.equal((s.h.smartOlt.disabled || []).length, 0);
      // La vista previa (solo superadministrador) coincide con el plan.
      assert.equal((await s.h.call("GET", "/api/servicios/corte?vista=1", { bearer: admin })).status, 403);
      assert.equal((await s.h.call("GET", "/api/servicios/corte?vista=1", { bearer: root })).json.cortaria.length, 3);

      // b) Antes de la hora no se corta; el freno detiene; detenido, aunque llegue la hora, no se corta.
      await s.tick(10);
      assert.equal(s.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0);
      const stop = await s.h.call("POST", "/api/servicios/corte/detener", { bearer: admin });
      assert.equal(stop.json.plan.status, "stopped");
      assert.equal(stop.json.plan.counts.stopped, 3);
      await s.tick(30);
      assert.equal(s.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0, "detenido: no corta");
      assert.equal((await s.h.call("POST", "/api/servicios/corte/detener", { bearer: admin })).status, 409);

      // c) Reanudar da otros 20 minutos; María paga mientras tanto y se salva; los demás se cortan.
      const resumed = await s.h.call("POST", "/api/servicios/corte/reanudar", { bearer: admin });
      assert.equal(resumed.json.plan.status, "announced");
      s.h.rows.find((row) => row[1].startsWith("MARIA"))[9] = "PAGADO";
      await s.tick(35);
      assert.equal(s.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0, "tras reanudar espera la nueva hora");
      await s.tick(60);
      view = (await s.h.call("GET", "/api/servicios/corte", { bearer: admin })).json;
      assert.equal(view.plan.status, "done");
      const byName = Object.fromEntries(view.plan.items.map((item) => [item.name, item]));
      assert.equal(byName["JUAN PRUEBA UNO"].status, "done");
      assert.equal(byName["LAURA PRUEBA NUEVE"].status, "done");
      assert.equal(byName["MARIA ÑUÑEZ PRUEBA (CASA)"].status, "skipped");
      assert.match(byName["MARIA ÑUÑEZ PRUEBA (CASA)"].detail, /ya pagó/);
      assert.deepEqual(s.h.smartOlt.disabled, ["SN0000LAURA"], "solo se deshabilita la ONU de quien sigue debiendo");
      // Quien se corta queda SUSPENDIDO en la planilla (y solo ellos); se comprobó con una lectura posterior.
      assert.deepEqual(s.h.sheet.writes.map((write) => `${write.customerName}|${write.status}|${write.phone}`).sort(),
        ["JUAN PRUEBA UNO|SUSPENDIDO|56911110001", "LAURA PRUEBA NUEVE|SUSPENDIDO|56999990009"]);
      assert.equal(s.h.sheet.writes[0].action, "updatePaymentStatus");
      assert.equal(s.h.sheet.writes[0].billingMonth, currentMonth);
      assert.equal(s.h.rows.find((row) => row[1] === "LAURA PRUEBA NUEVE")[9], "SUSPENDIDO");
      assert.match(byName["LAURA PRUEBA NUEVE"].detail, /planilla: SUSPENDIDO/);
      assert.equal((await s.h.call("GET", "/api/servicios/probar-planilla", { bearer: admin })).status, 403);
      assert.equal((await s.h.call("GET", "/api/servicios/probar-planilla", { bearer: root })).json.respuestaDeLaPlanilla.ok, false, "teléfono inexistente: la planilla no toca a nadie");
      const cutAction = s.h.sqlite.prepare("SELECT id, action, username, target_profile, node FROM service_actions WHERE system = 'mikrotik'").all();
      assert.equal(cutAction.length, 1);
      assert.equal(cutAction[0].action, "cut");
      assert.equal(cutAction[0].target_profile, "Moroso");
      // El router recibe la orden con el nombre de acción que ya entiende y la confirma.
      assert.equal((await s.tick(61)).text, `${cutAction[0].id};reconnect;juanpruebauno;Moroso`);
      assert.equal((await s.h.call("POST", `/api/mikrotik/confirmar?nodo=peleco&id=${cutAction[0].id}&ok=1`, { token: tokenPeleco })).status, 200);
      assert.equal(s.h.sqlite.prepare("SELECT profile FROM mikrotik_users WHERE username = 'juanpruebauno'").get().profile, "Moroso");
      // Reconectar lo devuelve al perfil que tenía antes del corte (45MB), no al del plan de la planilla (30MB).
      const back = await s.h.call("POST", "/api/servicios/reconectar", { bearer: admin, body: { name: "Juan Prueba Uno", phone: "911110001" } });
      assert.equal(back.json.results[0].profile, "45MB");
      // Un plan terminado no se repite el mismo mes.
      await s.tick(120);
      assert.equal(s.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions WHERE action = 'cut'").get().n, 2);
      s.h.restore();

      // d) Seguridad: una lista demasiado grande no se ejecuta sola.
      const big = await scenario({ SERVICE_CUT_MAX: "1" });
      await big.tick(0);
      assert.equal((await big.h.call("GET", "/api/servicios/corte", { bearer: big.h.session("admin") })).json.plan.status, "blocked");
      await big.tick(60);
      assert.equal(big.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0);
      big.h.restore();

      // e) Solo de día: la hora llega de noche y el corte espera a las 10:00.
      const night = await scenario({});
      await night.tick(0);
      clock.t = Date.UTC(Number(chile.year), Number(chile.month) - 1, 24, 3, 0, 0); // ~00:00 en Chile
      await night.h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: tokenPeleco });
      assert.equal(night.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions").get().n, 0, "de noche no se corta");
      night.h.restore();

      // g) Si la planilla no acepta escribir SUSPENDIDO, el corte igual se hace y queda el aviso de marcarlos a mano.
      const rejected = await scenario({});
      await rejected.tick(0);
      rejected.h.sheet.fail = true;
      await rejected.tick(25);
      const failedView = (await rejected.h.call("GET", "/api/servicios/corte", { bearer: rejected.h.session("admin") })).json;
      assert.equal(failedView.plan.status, "done");
      assert.equal(failedView.plan.counts.done, 3);
      assert.ok(failedView.plan.items.every((item) => /planilla: ERROR \(rechazado por la planilla\)/.test(item.detail)));
      assert.equal(rejected.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_actions WHERE action = 'cut'").get().n, 3, "cortó igual");
      rejected.h.restore();

      // f) Con el modo "reconnect" no se planea ningún corte.
      const off = await scenario({ SERVICE_CONTROL_MODE: "reconnect" });
      await off.tick(0);
      assert.equal(off.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_cut_plans").get().n, 0);
      assert.equal((await off.h.call("GET", "/api/servicios/corte", { bearer: off.h.session("admin") })).json.enabled, false);
      off.h.restore();

      // h) Fecha acordada después del 23: el día 26 a las 08:30 se corta a quien siga sin pago, sin mensaje previo. Un teléfono
      // compartido corta solo el servicio impago y no escribe en la planilla (para no pisar el PAGADO del otro).
      const late = await scenario({});
      // Instante en que en Chile son las hh:mm de ese día (sirve con y sin horario de verano).
      const chileAt = (day, hour, minute) => {
        const guess = Date.UTC(Number(chile.year), Number(chile.month) - 1, day, hour + 3, minute);
        const shown = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Santiago", hour: "2-digit", hourCycle: "h23" }).format(new RealDate(guess)));
        return guess + (hour - shown) * 60 * MIN;
      };
      const tickAt = async (day, hour, minute) => { clock.t = chileAt(day, hour, minute); return late.h.call("GET", "/api/mikrotik/cola?nodo=peleco", { token: tokenPeleco }); };
      late.h.rows.push(["10", "KARINA PRUEBA ONCE", "1.111.111-1", "A", "CAYUCUPIL", "911119999", "BASICO 30MB", "$18.000", "10/01/2025", "", "ACTIVO"]);
      late.h.rows.push(["11", "MIRNA PRUEBA DOCE", "2.222.222-2", "A", "CAYUCUPIL", "922229999", "BASICO 30MB", "$18.000", "10/01/2025", "", "ACTIVO"]);
      late.h.rows.push(["12", "PABLA PRUEBA TRECE", "3.333.333-3", "A", "CAYUCUPIL", "922229999", "BASICO 30MB", "$18.000", "10/01/2025", "PAGADO", "ACTIVO"]);
      for (const [sn, name] of [["SN0000KARI", "KARINA PRUEBA ONCE"], ["SN0000MIRN", "MIRNA PRUEBA DOCE"], ["SN0000PABL", "PABLA PRUEBA TRECE"]]) {
        late.h.smartOlt.onus.push({ unique_external_id: sn, name, administrative_status: "Enabled" });
      }
      late.h.sqlite.exec("CREATE TABLE IF NOT EXISTS billing_other_date_phones (phone TEXT PRIMARY KEY, pay_day INTEGER, note TEXT, created_at TEXT DEFAULT (datetime('now')))");
      for (const [phone, day] of [["56911119999", 30], ["56922229999", 26]]) late.h.sqlite.prepare("INSERT INTO billing_other_date_phones (phone, pay_day) VALUES (?, ?)").run(phone, day);
      const lateCuts = () => late.h.sqlite.prepare("SELECT COUNT(*) AS n FROM service_cut_plans WHERE month LIKE '%-d26'").get().n;
      await tickAt(25, 9, 0);
      await tickAt(26, 8, 0);
      assert.equal(lateCuts(), 0, "antes de las 08:10 del 26 no hay plan");
      await tickAt(26, 8, 11);
      let lateView = (await late.h.call("GET", "/api/servicios/corte", { bearer: late.h.session("admin") })).json.plan;
      assert.equal(lateView.status, "announced");
      assert.equal(lateView.month.endsWith("-d26"), true);
      assert.deepEqual(lateView.items.map((item) => item.name).sort(), ["KARINA PRUEBA ONCE", "MIRNA PRUEBA DOCE"]);
      const before = (late.h.smartOlt.disabled || []).length;
      await tickAt(26, 8, 25);
      assert.equal((late.h.smartOlt.disabled || []).length, before, "antes de las 08:30 no corta");
      await tickAt(26, 8, 32);
      assert.deepEqual(late.h.smartOlt.disabled.slice(before).sort(), ["SN0000KARI", "SN0000MIRN"], "no toca el servicio pagado del mismo teléfono");
      lateView = (await late.h.call("GET", "/api/servicios/corte", { bearer: late.h.session("admin") })).json.plan;
      assert.equal(lateView.status, "done");
      const lateDetail = Object.fromEntries(lateView.items.map((item) => [item.name, item.detail]));
      assert.match(lateDetail["KARINA PRUEBA ONCE"], /planilla: SUSPENDIDO/);
      assert.match(lateDetail["MIRNA PRUEBA DOCE"], /teléfono compartido/);
      assert.equal(late.h.rows.find((row) => row[1] === "PABLA PRUEBA TRECE")[9], "PAGADO");
      assert.equal(late.h.sheet.writes.some((write) => write.customerName === "MIRNA PRUEBA DOCE"), false);
      // i) Corte pedido a mano: un plan manual en curso se ejecuta en el siguiente latido de día, y marca SUSPENDIDO.
      late.h.rows.push(["13", "OLGA PRUEBA CATORCE", "4.444.444-4", "A", "CAYUCUPIL", "933339999", "BASICO 30MB", "$18.000", "10/01/2025", "", "ACTIVO"]);
      late.h.smartOlt.onus.push({ unique_external_id: "SN0000OLGA", name: "OLGA PRUEBA CATORCE", administrative_status: "Enabled" });
      late.h.sqlite.prepare("INSERT INTO smartolt_onus (external_id, name, name_key, admin_status) VALUES ('SN0000OLGA', 'OLGA PRUEBA CATORCE', 'olgapruebacatorce', 'enabled')").run();
      late.h.sqlite.prepare("INSERT INTO service_cut_plans (month, status, cut_at) VALUES (?, 'running', 0)").run(`${chile.year}-${chile.month}-manual1`);
      late.h.sqlite.prepare("INSERT INTO service_cut_items (plan_id, key, name, phone, sector, system, device_key) SELECT id, 'olgapruebacatorce', 'OLGA PRUEBA CATORCE', '56933339999', 'CAYUCUPIL', 'smartolt', 'olgapruebacatorce' FROM service_cut_plans WHERE month LIKE '%-manual1'").run();
      await tickAt(27, 23, 0);
      assert.equal(late.h.smartOlt.disabled.includes("SN0000OLGA"), false, "de noche no corta");
      await tickAt(28, 12, 0);
      assert.equal(late.h.smartOlt.disabled.includes("SN0000OLGA"), true);
      assert.equal(late.h.rows.find((row) => row[1] === "OLGA PRUEBA CATORCE")[9], "SUSPENDIDO");
      late.h.restore();
    } finally {
      globalThis.Date = RealDate;
    }
  }

  fs.rmSync(tmpFile, { force: true });
  console.log("service control: ok");
})().catch((error) => { fs.rmSync(tmpFile, { force: true }); console.error(error); process.exit(1); });
