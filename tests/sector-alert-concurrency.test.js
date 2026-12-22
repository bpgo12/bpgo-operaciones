// Caso real (2026-12-22): el aviso por sector se procesaba desde el webhook; cada mensaje enviado genera webhooks de Meta (enviado, entregado, leído),
// que lanzaban otra corrida en paralelo. Todas veían "a este teléfono aún no le llegó" antes de que alguna lo anotara: hasta ~19 copias por cliente.
// Aquí se corren muchas a la vez contra una base real (node:sqlite) y cada teléfono debe recibir exactamente un mensaje.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");

const worker = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
const block = worker.slice(worker.indexOf("const SECTOR_ALERT_TEMPLATE = {"), worker.indexOf("async function syncBillingAutomationTemplates("));

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const prepare = (sql) => {
    let args = [];
    const statement = {
      bind: (...values) => { args = values; return statement; },
      // cada llamada cede el turno, como una consulta real: así las corridas se intercalan
      run: async () => { await null; const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
      first: async () => { await null; return db.prepare(sql).get(...args) || null; },
      all: async () => { await null; return { results: db.prepare(sql).all(...args) }; },
    };
    return statement;
  };
  return { prepare, raw: db };
}

const people = [1, 2, 3, 4, 5].map((n) => ({ phone: `5691111000${n}`, name: `Cliente ${n}` }));

async function scenario({ runs, reply, stopAfter }) {
  const sent = [];
  const DB = fakeD1();
  const context = {
    Date, String, Number, Set, Map, Array, Object, JSON, Promise, encodeURIComponent,
    setTimeout: (resolve) => setImmediate(resolve),
    getWhatsAppCredentials: async () => ({ accessToken: "t", wabaId: "w", phoneNumberId: "p" }),
    saveWhatsAppStatus: async () => null,
    fetchFreshBillingSource: async () => ({ rows: [] }),
    fetch: async (url, options = {}) => {
      if (options.method !== "POST") return { ok: true, json: async () => ({ data: [{ name: "aviso_falla_sector_bpgo", language: "es_CL", status: "APPROVED" }] }) };
      const to = JSON.parse(options.body).to;
      sent.push(to);
      if (stopAfter && sent.length === stopAfter) DB.raw.prepare("UPDATE sector_alert_jobs SET status='stopped'").run();
      const payload = reply ? reply(to, sent) : { messages: [{ id: `m${sent.length}` }] };
      return { ok: !payload.error, json: async () => payload };
    },
  };
  vm.createContext(context);
  vm.runInContext(`${block}
    sectorAlertRecipients = () => ({ ok: true, recipients: ${JSON.stringify(people)}, excluded: [] });
    this.api = { ensureSectorAlertTables, processSectorAlertJobs };`, context);
  await context.api.ensureSectorAlertTables({ DB });
  DB.raw.prepare("INSERT INTO sector_alert_jobs (sector, sector_label) VALUES ('Norte', 'Norte')").run();
  const env = { DB };
  await Promise.all(Array.from({ length: runs }, () => context.api.processSectorAlertJobs(env)));
  const job = () => ({ ...DB.raw.prepare("SELECT status, sent, failed FROM sector_alert_jobs").get() });
  return { sent, job, env, api: context.api };
}

(async () => {
  // 20 corridas a la vez: un solo mensaje por teléfono
  const parallel = await scenario({ runs: 20 });
  assert.equal(parallel.sent.length, people.length, `se enviaron ${parallel.sent.length} mensajes a ${people.length} personas`);
  assert.deepEqual(parallel.job(), { status: "done", sent: 5, failed: 0 });
  await parallel.api.processSectorAlertJobs(parallel.env);
  assert.equal(parallel.sent.length, people.length, "un aviso terminado no se vuelve a enviar");

  // Límite de velocidad: no cuenta como fallo y se reintenta solo a quien no le llegó
  let limited = false;
  const rate = await scenario({ runs: 1, reply: (to, sent) => (!limited && sent.length === 3 ? ((limited = true), { error: { code: 130429 } }) : { messages: [{ id: `m${sent.length}` }] }) });
  assert.equal(rate.job().status, "sending");
  await rate.api.processSectorAlertJobs(rate.env);
  assert.deepEqual(rate.job(), { status: "done", sent: 5, failed: 0 });
  assert.equal(rate.sent.length, 6, "5 personas + el intento rechazado");

  // Detenido a mitad de envío: no sale nada más y la corrida no lo revive
  const stopped = await scenario({ runs: 1, stopAfter: 2 });
  assert.equal(stopped.sent.length, 2);
  assert.equal(stopped.job().status, "stopped");
  console.log("sector-alert concurrency tests passed");
})().catch((error) => { console.error(error.message); process.exit(1); });
