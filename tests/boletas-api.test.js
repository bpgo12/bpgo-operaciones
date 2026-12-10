"use strict";

// Prueba de punta a punta de los endpoints de boletas: ejecuta el Worker real contra una base SQLite en memoria
// (hace de D1) y un WhatsApp simulado. Todos los datos son inventados.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");

const SECRET = "test-secret";

function makeD1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values.map((value) => (value === undefined ? null : value)); return statement; },
        async run() { const result = db.prepare(sql).run(...params); return { meta: { changes: Number(result.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; },
      };
      return statement;
    },
  };
}

const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function sessionToken() {
  const body = b64url(Buffer.from(JSON.stringify({ user: "carlos", exp: Date.now() + 3600_000 })));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${body}.${b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))}`;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bpgo-worker-"));
  const copy = path.join(tmp, "worker.mjs");
  fs.copyFileSync(path.join(__dirname, "..", "_worker.js"), copy);
  const worker = (await import(pathToFileURL(copy).href)).default;

  const DB = makeD1();
  DB.raw.exec("CREATE TABLE app_state (id TEXT PRIMARY KEY, data TEXT, updated_at TEXT)");
  DB.raw.prepare("INSERT INTO app_state (id, data, updated_at) VALUES ('main', ?, '2026-12-01 10:00:00')").run(JSON.stringify({
    billingRecords: [{ phone: "56911111111", rut: "11.111.111-1", customerName: "Cliente Uno" }],
  }));
  const env = { DB, OPERATIONS_ADMIN_SECRET: SECRET, WHATSAPP_ACCESS_TOKEN: "token", WHATSAPP_PHONE_NUMBER_ID: "123", BILLING_SHEETS_SYNC_URL: "https://sheet.test/sync" };
  // Planilla simulada: el RUT del cliente 4 solo está ahí (no en los registros de cobranza).
  const monthName = new Date().toLocaleString("es-CL", { month: "long", timeZone: "America/Santiago" }).toLowerCase();
  const sheetRows = [
    ["ID del cliente", "Nombre del cliente", "rut", "Telefono", "Monto total", "Fecha de registro", "Estado BPGO", monthName],
    ["1", "Cliente Cuatro Apellido", "22.222.222-2", "944444444", "25000", "", "ACTIVO", "PENDIENTE"],
    ["2", "Otro Cliente", "33.333.333-3", "955555555", "20000", "", "ACTIVO", "PENDIENTE"],
  ];

  // Crea las tablas del bot y siembra casos de pago.
  const token = await sessionToken();
  const call = async (method, route, body, auth = true) => {
    const response = await worker.fetch(new Request(`https://example.test${route}`, {
      method, headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
    }), env, { waitUntil() {} });
    return { status: response.status, json: await response.json().catch(() => ({})) };
  };
  await call("GET", "/api/whatsapp/automation-cases"); // fuerza ensureWhatsAppAutomationTable
  const now = new Date().toISOString();
  const seed = DB.raw.prepare(`INSERT INTO whatsapp_automation_cases (id, source_message_id, phone, customer_name, case_type, status, service_month, amount, decision_note, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'payment', ?, ?, ?, ?, ?, datetime('now'))`);
  seed.run("caso-a", "m-a", "56911111111", "Cliente Uno", "approved", "diciembre", 18000, "Pago confirmado y aplicado a facturación vía botón de WhatsApp.", now);
  seed.run("caso-b", "m-b", "56922222222", "Cliente Dos", "approved", "diciembre", 18000, "Pago por Webpay ya registrado automáticamente en la planilla. Orden BPGO1.", now);
  seed.run("caso-c", "m-c", "56933333333", "Cliente Tres", "suggested", "diciembre", 18000, null, now);
  seed.run("caso-d", "m-d", "56944444444", "Cliente Cuatro", "approved", "02/10/2026", 25000, "Pago confirmado.", now);

  // WhatsApp simulado.
  const graphCalls = [];
  let failMessages = false;
  global.fetch = async (url, init) => {
    if (String(url).includes("sheet.test")) return new Response(JSON.stringify({ ok: true, rows: sheetRows }), { status: 200 });
    graphCalls.push({ url: String(url), body: init && init.body });
    if (String(url).endsWith("/media")) return new Response(JSON.stringify({ id: "media-1" }), { status: 200 });
    if (failMessages) return new Response(JSON.stringify({ error: { message: "Fuera de la ventana de 24 horas" } }), { status: 400 });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${graphCalls.length}` }] }), { status: 200 });
  };

  // 1) Sin sesión no hay acceso.
  assert.equal((await call("GET", "/api/boletas/pending", null, false)).status, 401);
  assert.equal((await call("POST", "/api/boletas/issued", { caseId: "caso-a", folio: "1" }, false)).status, 401);

  // 2) Pendientes: solo pagos aprobados que no son Webpay; el RUT sale de la planilla.
  let pending = (await call("GET", "/api/boletas/pending")).json.pending;
  assert.deepEqual(pending.map((item) => item.caseId).sort(), ["caso-a", "caso-d"]);
  const a = pending.find((item) => item.caseId === "caso-a");
  assert.equal(a.rut, "11111111-1", "RUT desde los registros de cobranza, sin puntos");
  assert.equal(a.amount, 18000);
  assert.equal(a.serviceMonth, "diciembre");
  const d = pending.find((item) => item.caseId === "caso-d");
  assert.equal(d.rut, "22222222-2", "RUT desde la planilla, por teléfono");
  assert.equal(d.serviceMonth, null, "una fecha de comprobante no es un mes");
  assert.equal(d.receiptDate, "02/10/2026");

  // 3) Validaciones: sin folio, PDF falso y pagos que no corresponden no registran nada.
  assert.equal((await call("POST", "/api/boletas/issued", { caseId: "caso-a" })).status, 400);
  assert.equal((await call("POST", "/api/boletas/issued", { caseId: "caso-a", folio: "100", pdfBase64: Buffer.from("no soy pdf").toString("base64") })).status, 400);
  assert.equal((await call("POST", "/api/boletas/issued", { caseId: "caso-b", folio: "101" })).status, 409, "Webpay no se boletea");
  assert.equal((await call("POST", "/api/boletas/issued", { caseId: "caso-c", folio: "102" })).status, 409, "un pago sin confirmar no se boletea");
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM boletas").get().n, 0);
  assert.equal(graphCalls.length, 0, "no se envía nada si no se registró");

  // 4) Registro correcto: aviso con folio al cliente por WhatsApp, una sola vez por pago.
  const ok = await call("POST", "/api/boletas/issued", { caseId: "caso-a", folio: "N° 4.521" });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.folio, "4521");
  assert.equal(ok.json.sentToCustomer, true);
  assert.equal(graphCalls.length, 1);
  const sentBody = JSON.parse(graphCalls[0].body);
  assert.equal(sentBody.to, "56911111111");
  assert.match(sentBody.text.body, /N° 4521/);
  assert.match(sentBody.text.body, /\$18[.,\s]?000/);
  assert.match(sentBody.text.body, /correspondiente a diciembre/);
  assert.equal((await call("POST", "/api/boletas/issued", { caseId: "caso-a", folio: "4522" })).status, 409, "no se puede emitir dos veces");
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM boletas").get().n, 1);
  assert.ok(!(await call("GET", "/api/boletas/pending")).json.pending.some((item) => item.caseId === "caso-a"));

  // 5) Con PDF: se sube a WhatsApp y se envía como documento.
  graphCalls.length = 0;
  const pdf = Buffer.from("%PDF-1.4 boleta de prueba").toString("base64");
  const withPdf = await call("POST", "/api/boletas/issued", { caseId: "caso-d", folio: "4523", pdfBase64: `data:application/pdf;base64,${pdf}` });
  assert.equal(withPdf.json.sentToCustomer, true);
  assert.ok(graphCalls[0].url.endsWith("/media"));
  assert.equal(JSON.parse(graphCalls[1].body).type, "document");
  assert.equal(JSON.parse(graphCalls[1].body).document.filename, "boleta-4523.pdf");
  assert.doesNotMatch(JSON.parse(graphCalls[1].body).document.caption, /correspondiente|2026/, "no se nombra como mes una fecha");

  // 6) Si WhatsApp falla, la boleta queda registrada con el error y se puede reenviar.
  DB.raw.prepare("INSERT INTO whatsapp_automation_cases (id, source_message_id, phone, customer_name, case_type, status, service_month, amount, decision_note, created_at) VALUES ('caso-e','m-e','56955555555','Cliente Cinco','payment','approved','diciembre',20000,'Pago confirmado.',?)").run(now);
  failMessages = true;
  const failed = await call("POST", "/api/boletas/issued", { caseId: "caso-e", folio: "4524" });
  assert.equal(failed.status, 200);
  assert.equal(failed.json.sentToCustomer, false);
  assert.match(failed.json.sendError, /24 horas/);
  let issued = (await call("GET", "/api/boletas/issued")).json.issued;
  assert.equal(issued.length, 3);
  assert.match(issued.find((item) => item.case_id === "caso-e").send_error, /24 horas/);
  failMessages = false;
  const resent = await call("POST", "/api/boletas/resend", { caseId: "caso-e" });
  assert.equal(resent.json.sentToCustomer, true);
  issued = (await call("GET", "/api/boletas/issued")).json.issued;
  assert.ok(issued.find((item) => item.case_id === "caso-e").sent_to_customer_at);
  assert.equal(issued.find((item) => item.case_id === "caso-e").send_error, null);
  assert.equal((await call("POST", "/api/boletas/resend", { caseId: "no-existe" })).status, 404);

  // 7) Boleta generada desde un cliente (Cobranza > búsqueda rápida), sin caso de pago.
  assert.equal((await call("GET", "/api/boletas/customer?phone=56944444444", null, false)).status, 401);
  assert.equal((await call("GET", "/api/boletas/customer?phone=123")).status, 400);
  const customer = await call("GET", "/api/boletas/customer?phone=56944444444&name=Cliente%20Cuatro%20Apellido");
  assert.equal(customer.json.rut, "22222222-2");
  assert.equal(customer.json.existing.length, 1, "ya tiene la boleta 4523 de la prueba anterior");

  assert.equal((await call("POST", "/api/boletas/manual", { phone: "56966666666", amount: 18000 })).status, 400, "falta el folio");
  assert.equal((await call("POST", "/api/boletas/manual", { phone: "56966666666", folio: "7001", amount: 0 })).status, 400, "monto inválido");
  assert.equal((await call("POST", "/api/boletas/manual", { phone: "123", folio: "7001", amount: 18000 })).status, 400, "teléfono inválido");
  assert.equal((await call("POST", "/api/boletas/manual", { phone: "56966666666", folio: "7001", amount: 18000 }, false)).status, 401);

  DB.raw.prepare("INSERT INTO whatsapp_automation_cases (id, source_message_id, phone, customer_name, case_type, status, amount, decision_note, created_at) VALUES ('caso-f','m-f','56977777777','Cliente Siete','payment','approved',18000,'Pago confirmado.',?)").run(now);
  assert.ok((await call("GET", "/api/boletas/pending")).json.pending.some((item) => item.caseId === "caso-f"));
  graphCalls.length = 0;
  const manual = await call("POST", "/api/boletas/manual", { phone: "56977777777", name: "Cliente Siete", amount: 18000, serviceMonth: "diciembre", folio: "N° 7002" });
  assert.equal(manual.status, 200);
  assert.equal(manual.json.folio, "7002");
  assert.equal(manual.json.sentToCustomer, true);
  assert.equal(JSON.parse(graphCalls[0].body).to, "56977777777");
  assert.match(JSON.parse(graphCalls[0].body).text.body, /N° 7002[\s\S]*diciembre/);
  assert.equal((await call("POST", "/api/boletas/manual", { phone: "56977777777", amount: 18000, folio: "7002" })).status, 409, "mismo folio otra vez");
  assert.equal((await call("POST", "/api/boletas/manual", { phone: "56988888888", amount: 18000, folio: "7002" })).status, 409, "un folio no puede usarse en otro cliente");
  assert.equal((await call("POST", "/api/boletas/issued", { caseId: "caso-f", folio: "7002" })).status, 409, "ni desde la cola de pagos");
  assert.ok(!(await call("GET", "/api/boletas/pending")).json.pending.some((item) => item.caseId === "caso-f"), "el pago pendiente del cliente se oculta si ya se le registró boleta");
  const listed = (await call("GET", "/api/boletas/issued")).json.issued.find((item) => item.folio === "7002");
  assert.equal(listed.phone, "56977777777");
  assert.ok(listed.sent_to_customer_at);
  // Si WhatsApp falla, queda registrada y se puede reenviar con su case_id.
  failMessages = true;
  const failedManual = await call("POST", "/api/boletas/manual", { phone: "56977777777", amount: 20000, folio: "7003" });
  assert.equal(failedManual.json.sentToCustomer, false);
  failMessages = false;
  assert.equal((await call("POST", "/api/boletas/resend", { caseId: "manual:56977777777:7003" })).json.sentToCustomer, true);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("boletas-api.test.js OK");
})().catch((error) => { console.error(error); process.exit(1); });
