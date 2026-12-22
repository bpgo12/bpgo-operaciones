// Aviso por sector (falla en un nodo): a quién se avisa, plantilla y cableado. Datos inventados (el repo es público).
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const worker = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
function functionSource(name) {
  const start = worker.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing ${name}`);
  const brace = worker.indexOf("{", start);
  let depth = 0;
  for (let index = brace; index < worker.length; index += 1) {
    if (worker[index] === "{") depth += 1;
    if (worker[index] === "}") depth -= 1;
    if (depth === 0) return worker.slice(start, index + 1);
  }
  throw new Error(`unterminated ${name}`);
}
const context = { Date, Intl, String, Number, Set, Map, Array, Object };
vm.createContext(context);
vm.runInContext(`
  const BILLING_MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const BILLING_CUT_PATTERN = ${worker.match(/const BILLING_CUT_PATTERN = (\/.*\/);/)[1]};
  const BILLING_HARD_CUT_PATTERN = ${worker.match(/const BILLING_HARD_CUT_PATTERN = (\/.*\/);/)[1]};
  function normalizeWhatsAppPhone(value) { let phone=String(value||"").replace(/\\D/g,""); if(phone.startsWith("0")) phone=phone.slice(1); if(phone.length===9) phone="56"+phone; return phone; }
  ${functionSource("chileDateParts")}
  ${functionSource("normalizeSheetHeader")}
  ${functionSource("parseBillingAmount")}
  ${functionSource("billingSheetColumns")}
  ${functionSource("billingLatePayerColumns")}
  ${functionSource("billingIsHabitualLatePayer")}
  ${functionSource("billingEligibilityFromRows")}
  ${functionSource("cyberNormalize")}
  ${functionSource("sectorAlertRecipients")}
  this.api = { sectorAlertRecipients };
`, context);

const headers = ["ID del Cliente", "Nombre del Cliente", "Dirección", "SECTOR", "Teléfono", "Plan Contratado", "MONTO TOTAL", "Diciembre", "fecha pago diciembre", "Diciembre", "ESTADO BPGO"];
const rows = [headers,
  ["1", "Activo Uno", "A", "Peleco", "912345671", "Plan", "$18.000", "", "", "", "ACTIVO"],
  ["2", "Pagado Dos", "A", "PELECO", "912345672", "Plan", "$18.000", "", "", "PAGADO", "ACTIVO"],
  ["3", "Cortado Tres", "A", "Peleco", "912345673", "Plan", "$18.000", "", "", "", "CORTADO"],
  ["4", "Retirado Cuatro", "A", "Peleco", "912345674", "Plan", "$18.000", "", "", "RETIRADO", "ACTIVO"],
  ["5", "Suspendido Cinco", "A", "Peleco", "912345675", "Plan", "$18.000", "", "", "SUSPENDIDO", "ACTIVO"],
  ["6", "Sin Telefono Seis", "A", "Peleco", "123", "Plan", "$18.000", "", "", "", "ACTIVO"],
  ["7", "Dos Servicios A", "A", "Peleco", "912345677", "Plan", "$18.000", "", "", "", "ACTIVO"],
  ["8", "Dos Servicios B", "B", "Peleco", "912345677", "Plan", "$18.000", "", "", "", "ACTIVO"],
  ["9", "Otro Sector", "A", "Lanalhue", "912345679", "Plan", "$18.000", "", "", "", "ACTIVO"],
  ["10", "Monto Cero", "A", "Peleco", "912345680", "Plan", "$0", "", "", "", "ACTIVO"],
];
const result = context.api.sectorAlertRecipients(rows, "Peleco", new Date("2026-12-21T15:00:00Z"));
assert.equal(result.ok, true);
assert.deepEqual([...result.recipients.map((item) => item.phone)].sort(), ["56912345671", "56912345672", "56912345677", "56912345680"]);
assert.deepEqual([...result.excluded.map((item) => item.reason)].sort(), ["cortado_o_suspendido", "cortado_o_suspendido", "cortado_o_suspendido", "telefono_invalido", "telefono_repetido"]);
assert.equal(context.api.sectorAlertRecipients(rows, "Lanalhue", new Date("2026-12-21T15:00:00Z")).recipients.length, 1);
assert.equal(context.api.sectorAlertRecipients([["x"]], "Peleco").ok, false, "planilla sin columnas: no se envía a nadie");

// Plantilla y cableado
assert.match(worker, /name: "aviso_falla_sector_bpgo"/);
assert.match(worker, /falla en la red del sector \{\{1\}\} que puede estar afectando tu servicio de internet/);
assert.match(worker, /category: "UTILITY",\s*components: \[\{ type: "BODY", text: SECTOR_ALERT_TEMPLATE\.text, example: \{ body_text: \[\[SECTOR_ALERT_TEMPLATE\.example\]\] \} \}\]/);
assert.match(worker, /if \(status !== "APPROVED"\) \{[\s\S]{0,300}return \{ ok: true, waiting: true/, "no envía hasta que Meta apruebe la plantilla");
assert.match(worker, /sectorAlerts = await processSectorAlertJobs\(env\)/);
assert.match(worker, /UNIQUE\(job_id, phone\)/, "un solo aviso por teléfono y aviso");
assert.match(worker, /lastSectorAlertCheckMs < 2 \* 60 \* 1000\) return null;[\s\S]{0,80}processSectorAlertJobs\(env\)/, "también se revisa desde el webhook de WhatsApp");
assert.match(worker, /await runBillingAutomation\(env\);\s*await processSectorAlertJobs\(env\)/);
assert.match(worker, /Number\(payload\.error\?\.code\) === 130429\) \{[\s\S]{0,200}break;/, "un límite de velocidad no cuenta como fallo: se reintenta");
assert.match(worker, /setTimeout\(resolve, SECTOR_ALERT_PAUSE_MS\)/);
assert.ok(worker.indexOf("const claim = await env.DB.prepare(`INSERT OR IGNORE INTO sector_alert_sends") > 0, "se reserva el teléfono antes de enviar (ver sector-alert-concurrency)");
console.log("sector-alert tests passed");
