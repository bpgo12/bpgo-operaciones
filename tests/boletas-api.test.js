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
  const env = { DB, OPERATIONS_ADMIN_SECRET: SECRET, WHATSAPP_ACCESS_TOKEN: "token", WHATSAPP_PHONE_NUMBER_ID: "123", WHATSAPP_WABA_ID: "999", META_APP_ID: "555", BILLING_SHEETS_SYNC_URL: "https://sheet.test/sync" };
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
  await call("GET", "/api/whatsapp/inbox"); // fuerza ensureWhatsAppInboxTable
  const now = new Date().toISOString();
  const wroteRecently = (phone) => DB.raw.prepare("INSERT INTO whatsapp_inbox_messages (message_id, phone, direction, message_type, message_text, created_at) VALUES (?, ?, 'inbound', 'text', 'hola', ?)").run(`in-${phone}`, phone, new Date(Date.now() - 3600_000).toISOString());
  ["56911111111", "56944444444", "56955555555", "56977777777"].forEach(wroteRecently);
  const seed = DB.raw.prepare(`INSERT INTO whatsapp_automation_cases (id, source_message_id, phone, customer_name, case_type, status, service_month, amount, decision_note, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'payment', ?, ?, ?, ?, ?, datetime('now'))`);
  seed.run("caso-a", "m-a", "56911111111", "Cliente Uno", "approved", "diciembre", 18000, "Pago confirmado y aplicado a facturación vía botón de WhatsApp.", now);
  seed.run("caso-b", "m-b", "56922222222", "Cliente Dos", "approved", "diciembre", 18000, "Pago por Webpay ya registrado automáticamente en la planilla. Orden BPGO1.", now);
  seed.run("caso-c", "m-c", "56933333333", "Cliente Tres", "suggested", "diciembre", 18000, null, now);
  seed.run("caso-d", "m-d", "56944444444", "Cliente Cuatro", "approved", "02/10/2026", 25000, "Pago confirmado.", now);

  // WhatsApp simulado.
  const graphCalls = [];
  let failMessages = false;
  const templateStates = { boleta_emitida_bpgo: "NOT_FOUND", boleta_adjunta_bpgo: "NOT_FOUND" };
  const uploadCalls = [];
  const templateCreates = [];
  global.fetch = async (url, init) => {
    if (String(url).includes("/message_templates")) {
      if (init && init.method === "POST") { const body = JSON.parse(init.body); templateCreates.push(body); templateStates[body.name] = "PENDING"; return new Response(JSON.stringify({ id: "t1" }), { status: 200 }); }
      const name = new URL(String(url)).searchParams.get("name");
      return new Response(JSON.stringify({ data: templateStates[name] === "NOT_FOUND" ? [] : [{ name, language: "es_CL", status: templateStates[name] }] }), { status: 200 });
    }
    if (String(url).includes("/v21.0/555/uploads")) { uploadCalls.push(String(url)); return new Response(JSON.stringify({ id: "upload:1" }), { status: 200 }); }
    if (String(url).includes("/v21.0/upload:1")) { uploadCalls.push(String(url)); return new Response(JSON.stringify({ h: "4:sample-handle" }), { status: 200 }); }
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

  // 8) Fuera de las 24 h solo sirve una plantilla aprobada: nunca se manda un mensaje libre que WhatsApp rechazaría después.
  graphCalls.length = 0;
  const cold = { phone: "56988889999", name: "Cliente Frio", amount: 18000, serviceMonth: "diciembre" };
  let coldTry = await call("POST", "/api/boletas/manual", { ...cold, folio: "8001" });
  assert.equal(coldTry.status, 200);
  assert.equal(coldTry.json.sentToCustomer, false);
  assert.match(coldTry.json.sendError, /falta crear la plantilla/);
  assert.equal(graphCalls.length, 0, "no se manda ningún mensaje libre fuera de la ventana");
  const before = (await call("GET", "/api/boletas/template")).json;
  assert.equal(before.status, "NOT_FOUND");
  assert.equal(before.documentStatus, "NOT_FOUND");
  const created = await call("POST", "/api/boletas/template");
  assert.equal(created.json.status, "PENDING");
  assert.equal(created.json.documentStatus, "PENDING");
  assert.equal(templateCreates.length, 2, "se crean las dos plantillas: aviso y boleta adjunta");
  const textTemplate = templateCreates.find((t) => t.name === "boleta_emitida_bpgo");
  const docTemplate = templateCreates.find((t) => t.name === "boleta_adjunta_bpgo");
  assert.equal(textTemplate.category, "UTILITY");
  assert.equal(textTemplate.components.length, 1);
  assert.deepEqual(textTemplate.components[0].example.body_text, [["1234", "$18.000"]]);
  assert.equal(docTemplate.category, "UTILITY");
  assert.equal(docTemplate.components[0].type, "HEADER");
  assert.equal(docTemplate.components[0].format, "DOCUMENT");
  assert.deepEqual(docTemplate.components[0].example.header_handle, ["4:sample-handle"]);
  assert.equal(uploadCalls.length, 2, "se sube un PDF de ejemplo a Meta con su API de carga");
  assert.ok(uploadCalls[0].includes("file_type=application/pdf"));
  assert.equal((await call("GET", "/api/boletas/template", null, false)).status, 401);
  const pendingTry = await call("POST", "/api/boletas/resend", { caseId: "manual:56988889999:8001" });
  assert.match(pendingTry.json.sendError, /pendiente de aprobación/);
  const pdfCold = Buffer.from("%PDF-1.4 prueba").toString("base64");

  // Solo el aviso aprobado: llega folio y monto, sin PDF.
  templateStates.boleta_emitida_bpgo = "APPROVED";
  const viaTemplate = await call("POST", "/api/boletas/resend", { caseId: "manual:56988889999:8001", pdfBase64: pdfCold });
  assert.equal(viaTemplate.json.sentToCustomer, true);
  assert.equal(viaTemplate.json.via, "template");
  assert.equal(viaTemplate.json.pdfSkipped, true, "con la plantilla con PDF pendiente el PDF no se puede adjuntar");
  const templateBody = JSON.parse(graphCalls[0].body);
  assert.equal(templateBody.type, "template");
  assert.equal(templateBody.template.name, "boleta_emitida_bpgo");
  assert.deepEqual(templateBody.template.components[0].parameters.map((p) => p.text), ["8001", "$18.000"]);

  // Plantilla con documento aprobada: la boleta (PDF) viaja adjunta aunque el cliente no haya escrito.
  templateStates.boleta_adjunta_bpgo = "APPROVED";
  graphCalls.length = 0;
  const coldWithPdf = await call("POST", "/api/boletas/resend", { caseId: "manual:56988889999:8001", pdfBase64: pdfCold });
  assert.equal(coldWithPdf.json.sentToCustomer, true);
  assert.equal(coldWithPdf.json.via, "template-document");
  assert.equal(coldWithPdf.json.pdfSkipped, false);
  assert.ok(graphCalls[0].url.endsWith("/media"), "primero se sube el PDF");
  const docBody = JSON.parse(graphCalls[1].body);
  assert.equal(docBody.type, "template");
  assert.equal(docBody.template.name, "boleta_adjunta_bpgo");
  assert.deepEqual(docBody.template.components[0], { type: "header", parameters: [{ type: "document", document: { id: "media-1", filename: "boleta-8001.pdf" } }] });
  assert.deepEqual(docBody.template.components[1].parameters.map((p) => p.text), ["8001", "$18.000"]);
  // Sin PDF sigue saliendo el aviso simple.
  graphCalls.length = 0;
  const noPdf = await call("POST", "/api/boletas/resend", { caseId: "manual:56988889999:8001" });
  assert.equal(noPdf.json.via, "template");
  assert.equal(JSON.parse(graphCalls[0].body).template.name, "boleta_emitida_bpgo");

  // 9) WhatsApp acepta el mensaje pero lo rechaza después (error 131047 real del 2026-12-10): el listado lo refleja.
  const sentRow = DB.raw.prepare("SELECT wa_message_id FROM boletas WHERE case_id = 'manual:56988889999:8001'").get();
  assert.ok(sentRow.wa_message_id, "se guarda el id del mensaje para seguir su entrega");
  let row = (await call("GET", "/api/boletas/issued")).json.issued.find((item) => item.folio === "8001");
  assert.equal(row.delivery_status, null);
  assert.equal(row.delivery_failure, null);
  DB.raw.prepare("INSERT INTO whatsapp_message_status (message_id, recipient, status, error_json) VALUES (?, '56988889999', 'failed', ?)")
    .run(sentRow.wa_message_id, JSON.stringify({ code: 131047, title: "Re-engagement message" }));
  row = (await call("GET", "/api/boletas/issued")).json.issued.find((item) => item.folio === "8001");
  assert.equal(row.delivery_status, "failed");
  assert.match(row.delivery_failure, /24 horas/);
  DB.raw.prepare("UPDATE whatsapp_message_status SET status = 'delivered', error_json = NULL WHERE message_id = ?").run(sentRow.wa_message_id);
  row = (await call("GET", "/api/boletas/issued")).json.issued.find((item) => item.folio === "8001");
  assert.equal(row.delivery_status, "delivered");
  assert.equal(row.delivery_failure, null);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("boletas-api.test.js OK");
})().catch((error) => { console.error(error); process.exit(1); });
