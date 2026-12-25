// El aviso del día 23 de diciembre no salió (token de WhatsApp vencido) y se reprogramó al 24 con corte a las 09:30. Lo dispara el latido de los
// routers, así que llegan muchas llamadas a la vez: cada cliente debe recibir exactamente un aviso, y el corte solo alcanza a los avisados.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");

const worker = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
const block = worker.slice(worker.indexOf("// ===== Aviso y corte de diciembre reprogramados"), worker.indexOf("// GitHub Actions ejecuta los \"cron\""));
const windowFn = worker.match(/function inServiceCutWindow\(now[^)]*\) \{[\s\S]*?\n\}/)[0];

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const prepare = (sql) => {
    let args = [];
    const statement = {
      bind: (...values) => { args = values; return statement; },
      run: async () => { await null; const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
      first: async () => { await null; return db.prepare(sql).get(...args) || null; },
      all: async () => { await null; return { results: db.prepare(sql).all(...args) }; },
    };
    return statement;
  };
  return { prepare, raw: db };
}

const DB = fakeD1();
DB.raw.exec(`CREATE TABLE billing_automation_runs (id INTEGER PRIMARY KEY, billing_month TEXT, stage TEXT, status TEXT, eligible_count INT, excluded_count INT, sent_count INT, failed_count INT, details TEXT);
  CREATE TABLE billing_automation_sends (billing_month TEXT, stage TEXT, phone TEXT, customer_id TEXT, customer_name TEXT, amount INT, template_name TEXT, status TEXT, message_id TEXT, error_code TEXT, error_message TEXT, is_test INT, created_at TEXT, updated_at TEXT);
  CREATE UNIQUE INDEX one_send ON billing_automation_sends (billing_month, stage, phone) WHERE is_test = 0;
  CREATE TABLE billing_suspension_queue (billing_month TEXT, phone TEXT, customer_id TEXT, customer_name TEXT, sector TEXT, plan TEXT, amount INT, status TEXT, created_at TEXT, updated_at TEXT, UNIQUE (billing_month, phone));
  CREATE TABLE claims (id TEXT PRIMARY KEY);`);

const people = Array.from({ length: 20 }, (_, n) => ({ phone: `569000000${String(n).padStart(2, "0")}`, customerId: String(n), customerName: `Cliente ${n}`, sector: "Norte", plan: "X", amount: 1000 }));
const lateKey = people[0].phone.slice(-8);
const sent = [];
let clock = Date.parse("2026-12-24T08:29:00-03:00");
const context = {
  Date, String, Number, Set, Map, Array, Object, JSON, Math, Promise,
  ensureBillingAutomationTables: async () => null,
  claimInboundMessageForBot: async (env, id) => Number((await DB.prepare("INSERT OR IGNORE INTO claims (id) VALUES (?)").bind(id).run()).meta.changes) > 0,
  syncBillingAutomationTemplates: async () => ({ ok: true, templates: [{ stage: "day23", name: "aviso", status: "APPROVED" }] }),
  fetchFreshBillingSource: async () => ({ rows: [] }),
  billingEligibilityFromRows: () => ({ ok: true, eligible: people, excluded: [] }),
  billingExtraOtherDatePhoneKeys: async () => new Set([lateKey]),
  sendBillingAutomationTemplate: async (env, stage, phone) => { sent.push(phone); await null; return { ok: true, messageId: `m${sent.length}`, errorCode: null, error: null }; },
  chileClock: (now) => { const t = new Date(now.getTime() - 3 * 3600000); return { minutes: t.getUTCHours() * 60 + t.getUTCMinutes() }; },
};
vm.createContext(context);
vm.runInContext(`${block}\n${windowFn}\nthis.api = { runDecemberNotice, inServiceCutWindow };`, context);

(async () => {
  const call = () => context.api.runDecemberNotice({ DB }, new Date(clock));
  await call();
  assert.equal(sent.length, 0, "antes de las 08:30 no sale nada");
  clock = Date.parse("2026-12-24T08:30:00-03:00");
  for (let round = 0; round < 8; round += 1) {
    await Promise.all(Array.from({ length: 10 }, call));
    clock += 30000;
  }
  assert.equal(sent.length, 19, "todos menos el que tiene otra fecha de pago");
  assert.equal(new Set(sent).size, 19, "nadie recibe dos");
  assert.ok(!sent.includes(people[0].phone));
  const runs = DB.raw.prepare("SELECT status, sent_count FROM billing_automation_runs").all().map((row) => ({ ...row }));
  assert.deepEqual(runs, [{ status: "completed", sent_count: 19 }]);
  assert.equal(context.api.inServiceCutWindow(new Date("2026-12-24T09:29:00-03:00")), false);
  assert.equal(context.api.inServiceCutWindow(new Date("2026-12-24T09:30:00-03:00")), true);
  assert.equal(context.api.inServiceCutWindow(new Date("2026-12-26T09:30:00-03:00")), false, "solo ese día");
  // El corte: solo avisados, y nunca quien mandó una imagen con el bot caído.
  assert.match(worker, /s\.stage = 'day23' AND s\.phone = q\.phone AND s\.is_test = 0\s+AND s\.status IN \('accepted'/);
  assert.match(worker, /if \(unreviewedMedia\.has\(phone\)\)/);
  console.log("december notice: ok");
})().catch((error) => { console.error(error); process.exit(1); });
