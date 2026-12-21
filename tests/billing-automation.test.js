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
  ${functionSource("billingStageForDate")}
  ${functionSource("billingMonthKey")}
  ${functionSource("normalizeSheetHeader")}
  ${functionSource("parseBillingAmount")}
  ${functionSource("billingSheetColumns")}
  ${functionSource("billingLatePayerColumns")}
  ${functionSource("billingIsHabitualLatePayer")}
  ${functionSource("billingEligibilityFromRows")}
  this.api={billingStageForDate,billingMonthKey,billingEligibilityFromRows};
`, context);

const api = context.api;
assert.equal(api.billingStageForDate(new Date("2026-09-20T16:00:00Z")), "day20");
assert.equal(api.billingStageForDate(new Date("2026-09-21T16:00:00Z")), null);
assert.equal(api.billingStageForDate(new Date("2026-09-22T16:00:00Z")), "day22");
assert.equal(api.billingStageForDate(new Date("2026-09-23T16:00:00Z")), "day23");
assert.equal(api.billingMonthKey(new Date("2026-09-23T16:00:00Z")), "2026-09");

const headers = ["ID del Cliente", "Nombre del Cliente", "Dirección", "SECTOR", "Teléfono", "Plan Contratado", "MONTO TOTAL", "Septiembre", "fecha pago septiembre", "Septiembre", "ESTADO BPGO"];
const rows = [headers,
  ["1", "Pendiente", "A", "Norte", "912345671", "Plan", "$21.300", "PAGADO", "", "", "ACTIVO"],
  ["2", "Pagado", "A", "Norte", "912345672", "Plan", "$21.300", "", "", "PAGADO", "ACTIVO"],
  ["3", "Cortado", "A", "Norte", "912345673", "Plan", "$21.300", "", "", "", "CORTADO"],
  ["4", "Inactivo", "A", "Norte", "912345674", "Plan", "$21.300", "", "", "", "inactive"],
  ["5", "Cero", "A", "Norte", "912345675", "Plan", "$0", "", "", "", "ACTIVO"],
  ["6", "Inválido", "A", "Norte", "123", "Plan", "$21.300", "", "", "", "ACTIVO"],
  ["7", "Comprobante", "A", "Norte", "912345677", "Plan", "$21.300", "", "", "", "ACTIVO"],
  ["8", "Duplicado A", "A", "Norte", "912345678", "Plan", "$21.300", "", "", "", "ACTIVO"],
  ["9", "Duplicado B", "A", "Norte", "912345678", "Plan", "$21.300", "", "", "", "ACTIVO"],
  // 2026-10-24: "retirado" y "cortado" significan lo mismo (el cliente ya no es parte de BPGO), en la celda del mes o en ESTADO BPGO.
  ["10", "Retirado en el mes", "A", "Norte", "912345680", "Plan", "$21.300", "", "", "RETIRADO", "ACTIVO"],
  ["11", "Retirado en estado", "A", "Norte", "912345681", "Plan", "$21.300", "", "", "", "RETIRADO"],
  ["12", "Cortado en el mes", "A", "Norte", "912345682", "Plan", "$21.300", "", "", "CORTADO", "ACTIVO"],
];
const parsed = api.billingEligibilityFromRows(rows, new Date("2026-09-23T16:00:00Z"), new Set(["56912345677"]));
assert.equal(parsed.ok, true);
// Orden de Carlos (2026-10-20): un comprobante en revisión NO excluye; solo manda la planilla (el cliente "Comprobante" sí recibe el recordatorio).
assert.deepEqual(Array.from(parsed.eligible, (item) => item.customerName), ["Pendiente", "Comprobante"]);
const reasons = Array.from(parsed.excluded, (item) => item.reason);
for (const reason of ["paid", "inactive_or_suspended", "non_positive_amount", "invalid_phone", "duplicate_phone"]) {
  assert.ok(reasons.includes(reason), `missing exclusion ${reason}`);
}

// 2026-10-29: SUSPENDIDO (en el mes) = cliente suspendido que sigue pendiente de pago. La cobranza automática no le escribe, pero el envío manual
// (includeSuspended) sí; CORTADO/RETIRADO nunca reciben nada.
const suspRows = [headers,
  ["20", "Suspendido mes", "A", "Norte", "912345690", "Plan", "$21.300", "", "", "SUSPENDIDO", "ACTIVO"],
  ["21", "Retirado mes", "A", "Norte", "912345691", "Plan", "$21.300", "", "", "RETIRADO", "ACTIVO"],
  ["22", "Cortado estado", "A", "Norte", "912345692", "Plan", "$21.300", "", "", "", "CORTADO"],
  ["23", "Pendiente normal", "A", "Norte", "912345693", "Plan", "$21.300", "", "", "", "ACTIVO"],
];
const automatico = api.billingEligibilityFromRows(suspRows, new Date("2026-09-23T16:00:00Z"));
assert.deepEqual(Array.from(automatico.eligible, (item) => item.customerName), ["Pendiente normal"]);
assert.equal(automatico.excluded.find((item) => item.customerName === "Suspendido mes").reason, "inactive_or_suspended");
const manual = api.billingEligibilityFromRows(suspRows, new Date("2026-09-23T16:00:00Z"), new Set(), { includeSuspended: true });
assert.deepEqual(Array.from(manual.eligible, (item) => item.customerName), ["Suspendido mes", "Pendiente normal"]);
assert.equal(manual.excluded.find((item) => item.customerName === "Retirado mes").reason, "inactive_or_suspended");
assert.equal(manual.excluded.find((item) => item.customerName === "Cortado estado").reason, "inactive_or_suspended");
assert.match(worker, /billingEligibilityFromRows\(source\.rows, new Date\(\), await pendingPaymentReceiptPhones\(env, month\),\s*\{ includeSuspended: true, deferredPhones: billingDeferredPhoneKeys\(env, chileDateParts\(\)\.day, await billingExtraOtherDatePhoneKeys\(env\)\), deferLatePayers: chileDateParts\(\)\.day < 20 \}\)/);

// 2026-12-09: clientes con otra fecha de pago (amarillos en la planilla) no entran al envío manual antes del día 20; los CORTADO siguen
// excluidos por su propio motivo y los demás clientes no cambian.
const defRows = [headers,
  ["30", "Otra fecha", "A", "Norte", "912345700", "Plan", "$21.300", "", "", "", "ACTIVO"],
  ["31", "Otra fecha cortado", "A", "Norte", "912345701", "Plan", "$21.300", "", "", "", "CORTADO"],
  ["32", "Normal", "A", "Norte", "912345702", "Plan", "$21.300", "", "", "", "ACTIVO"],
];
const defer = new Set(["12345700", "12345701"]);
const conDefer = api.billingEligibilityFromRows(defRows, new Date("2026-09-09T16:00:00Z"), new Set(), { includeSuspended: true, deferredPhones: defer });
assert.deepEqual(Array.from(conDefer.eligible, (item) => item.customerName), ["Normal"]);
assert.equal(conDefer.excluded.find((item) => item.customerName === "Otra fecha").reason, "deferred_pay_date");
assert.equal(conDefer.excluded.find((item) => item.customerName === "Otra fecha cortado").reason, "inactive_or_suspended");
const sinDefer = api.billingEligibilityFromRows(defRows, new Date("2026-09-09T16:00:00Z"), new Set(), { includeSuspended: true });
assert.deepEqual(Array.from(sinDefer.eligible, (item) => item.customerName), ["Otra fecha", "Normal"]);
// Quien paga "tarde" por costumbre (los 3 meses anteriores PAGADO el día 22 o después) no recibe el envío manual de inicio de mes.
const lateHeaders = ["ID del Cliente", "Nombre del Cliente", "Dirección", "SECTOR", "Teléfono", "Plan Contratado", "MONTO TOTAL", "septiembre", "Fecha Pago Septiembre", "octubre", "Fecha Pago Octubre", "noviembre", "Fecha Pago Noviembre", "diciembre", "Fecha Pago Diciembre", "ESTADO BPGO"];
const lateRows = [lateHeaders,
  ["40", "Paga el 24", "A", "Norte", "912345710", "Plan", "$21.300", "PAGADO", "24/09/2026", "PAGADO", "24/10/2026", "PAGADO", "25/11/2026", "", "", "ACTIVO"],
  ["41", "Paga temprano", "A", "Norte", "912345711", "Plan", "$21.300", "PAGADO", "05/09/2026", "PAGADO", "04/10/2026", "PAGADO", "06/11/2026", "", "", "ACTIVO"],
  ["42", "Una vez tarde", "A", "Norte", "912345712", "Plan", "$21.300", "PAGADO", "05/09/2026", "PAGADO", "24/10/2026", "PAGADO", "24/11/2026", "", "", "ACTIVO"],
  ["43", "Sin historial", "A", "Norte", "912345713", "Plan", "$21.300", "", "", "PAGADO", "24/10/2026", "PAGADO", "24/11/2026", "", "", "ACTIVO"],
  ["44", "Suspendido en octubre", "A", "Norte", "912345714", "Plan", "$21.300", "PAGADO", "24/09/2026", "SUSPENDIDO", "", "PAGADO", "24/11/2026", "", "", "ACTIVO"],
];
const decDate = new Date("2026-12-09T16:00:00Z");
const conTarde = api.billingEligibilityFromRows(lateRows, decDate, new Set(), { includeSuspended: true, deferLatePayers: true });
assert.deepEqual(Array.from(conTarde.eligible, (item) => item.customerName), ["Paga temprano", "Una vez tarde", "Sin historial", "Suspendido en octubre"]);
assert.equal(conTarde.excluded.find((item) => item.customerName === "Paga el 24").reason, "deferred_pay_date");
const sinTarde = api.billingEligibilityFromRows(lateRows, decDate, new Set(), { includeSuspended: true });
assert.equal(sinTarde.eligible.length, 5, "sin la opción nadie queda excluido por pagar tarde");
assert.match(worker, /deferLatePayers: chileDateParts\(\)\.day < 20/);
// El secreto solo rige antes del día 20 y tolera BOM, saltos de línea, JSON y números con formato.
const ctx2 = { Set, String, Number, Array, JSON };
vm.createContext(ctx2);
vm.runInContext(`${functionSource("billingOtherDatePhoneKeys")}\n${functionSource("billingDeferredPhoneKeys")}; this.f = billingDeferredPhoneKeys;`, ctx2);
assert.deepEqual(Array.from(ctx2.f({ BILLING_DEFER_PHONES: "﻿9 1234 5700;912345702\r\n" }, 9)).sort(), ["12345700", "12345702"]);
assert.deepEqual(Array.from(ctx2.f({ BILLING_DEFER_PHONES: '["912345700"]' }, 19)), ["12345700"]);
assert.equal(ctx2.f({ BILLING_DEFER_PHONES: "912345700" }, 20).size, 0);
assert.equal(ctx2.f({ BILLING_DEFER_PHONES: "912345700" }, 25).size, 0);
assert.equal(ctx2.f({}, 9).size, 0);

for (const name of ["Retirado en el mes", "Retirado en estado", "Cortado en el mes", "Cortado"]) {
  const found = parsed.excluded.find((item) => item.customerName === name);
  assert.equal(found && found.reason, "inactive_or_suspended", `${name} debe quedar excluido como cortado/retirado`);
}

assert.doesNotMatch(worker, /reason = "pending_receipt"/);
assert.equal((worker.match(/async function runBillingAutomation\(/g) || []).length, 1);
assert.equal((worker.match(/function billingAutomationTemplateDefinition\(/g) || []).length, 1);
assert.match(worker, /\["accepted", "sent", "delivered", "read"\]\.includes\(previous\.status\)/);
assert.match(worker, /Google Sheets falló durante la revalidación; lote detenido/);
assert.match(worker, /template\?\.status !== "APPROVED"/);
assert.match(worker, /billing_suspension_queue/);
assert.match(worker, /claims\.repository === "bpgo12\/bpgo-operaciones"/);
assert.match(worker, /claims\.ref === "refs\/heads\/main"/);
assert.match(worker, /claims\.event_name/);
// Orden de Carlos (2026-10-20): los comprobantes (aprobados o no) ya no excluyen a nadie de la cobranza; solo manda la planilla.
assert.doesNotMatch(worker, /status='approved' AND strftime\('%Y-%m', created_at\) = \?/);
assert.match(worker, /async function pendingPaymentReceiptPhones\(\) \{\s*\n\s*return new Set\(\);/);

console.log("billing automation: ok");

// 2026-10-15: el envío manual ("Enviar lote por API") aplica las mismas reglas que la cobranza automática
// (no cortados/suspendidos, no pagados, con monto) contra la planilla leída al momento; sin planilla no envía.
{
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "_worker.js"), "utf8");
  const start = src.indexOf("async function sendBillingMessages(");
  const body = src.slice(start, src.indexOf("\nfunction toBase64Url(", start));
  require("node:assert/strict").match(body, /billingEligibilityFromRows\(source\.rows/);
  require("node:assert/strict").match(body, /fetchFreshBillingSource\(env\)/);
  require("node:assert/strict").match(body, /billingAllowed && !billingAllowed\.eligible\.has\(phone\)/);
  require("node:assert/strict").match(body, /no se envió ningún mensaje/);
}

// 2026-10-23: la cobranza automática está en pausa mientras se repara el número de WhatsApp; la corrida responde "omitida" antes de tocar Meta o la planilla.
assert.match(worker, /const BILLING_AUTOMATION_PAUSED = (?:true|false);\s*async function runBillingAutomation\(env, options = \{\}\) \{\s*if \(BILLING_AUTOMATION_PAUSED\) return \{ ok: true, skipped: true, reason: "paused" \};/);

// 2026-10-24: la pantalla de cobranza no incluye en la cola ni en el contador a los clientes CORTADO/RETIRADO de la planilla (ESTADO BPGO o celda del mes).
const clientBundle = fs.readFileSync(path.join(__dirname, "..", "assets", "index-bulk-v28.js"), "utf8");
assert.ok(clientBundle.includes("cutCol=c6(a,[`estado bpgo`])"));
assert.ok(clientBundle.includes("cutFlag=/cortad|retirad|de baja|inactiv/.test(K3(h)+` `+(cutCol>=0?K3(v6(e[cutCol])):``))"));
assert.ok(clientBundle.includes("active:!K3(h).includes(`suspendido`)&&!cutFlag,cut:cutFlag,"));
assert.ok(clientBundle.includes("function q6(e,t,n=!1){return e.filter(e=>{if(e.cut)return!1;"));

// 2026-10-26: la pestaña "Suspendidos" de operaciones muestra solo a quienes están suspendidos en el mes actual, no a todos los que alguna vez lo estuvieron.
assert.ok(clientBundle.includes("(e.suspendedMonths??[]).some(t=>K3(t)===K3(f))"));
assert.ok(!clientBundle.includes("se=e.filter(e=>!e.active||(e.suspendedMonths?.length??0)>0),"));

// 2026-10-29: la pestaña Suspendidos no lista a los CORTADO/RETIRADO ni a clientes que ya no están en la planilla (se marcan fuera de BPGO al sincronizar).
const bundleNow = fs.readFileSync(path.join(__dirname, "..", "assets", "index-bulk-v28.js"), "utf8");
assert.ok(bundleNow.includes("se=e.filter(e=>!e.cut&&(!e.active||(e.suspendedMonths??[]).some(t=>K3(t)===K3(f)))),"));
assert.ok(bundleNow.includes("map(e=>String(e.id??``).startsWith(`billing-customer-`)?{...e,cut:!0,active:!1}:e)"));

// 2026-10-29: módulo "Suspendidos largo plazo": meses seguidos suspendidos hasta el mes actual, con contacto y zona; excluye CORTADO/RETIRADO.
const largoStart = clientBundle.indexOf("function largoRows(");
assert.notEqual(largoStart, -1);
let largoDepth = 0, largoEnd = -1;
for (let i = clientBundle.indexOf("{", largoStart); i < clientBundle.length; i += 1) {
  if (clientBundle[i] === "{") largoDepth += 1;
  if (clientBundle[i] === "}") { largoDepth -= 1; if (largoDepth === 0) { largoEnd = i + 1; break; } }
}
const largoContext = { Set };
vm.createContext(largoContext);
vm.runInContext(`const S3=["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"]; function K3(e){return e.trim().toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g,"")} ${clientBundle.slice(largoStart, largoEnd)}; this.largoRows=largoRows;`, largoContext);
const cliente = (nombre, meses, extra = {}) => ({ customerName: nombre, phone: "56912345678", sector: "Norte", suspendedMonths: meses, ...extra });
const base = [
  cliente("Cuatro seguidos", ["julio", "agosto", "septiembre", "octubre"]),
  cliente("Seis seguidos", ["mayo", "junio", "julio", "agosto", "septiembre", "octubre"], { sector: "Sur" }),
  cliente("Tres seguidos", ["agosto", "septiembre", "octubre"]),
  cliente("Con hueco", ["enero", "febrero", "marzo", "abril", "junio", "julio", "septiembre", "octubre"]),
  cliente("Ya no suspendido", ["mayo", "junio", "julio", "agosto", "septiembre"]),
  cliente("Retirado", ["julio", "agosto", "septiembre", "octubre"], { cut: true }),
];
const largo = largoContext.largoRows(base, "octubre", 4, "");
assert.deepEqual(Array.from(largo.rows, (x) => `${x.customerName}:${x.run}`), ["Seis seguidos:6", "Cuatro seguidos:4"]);
assert.deepEqual(Array.from(largoContext.largoRows(base, "octubre", 3, "").rows, (x) => x.customerName), ["Seis seguidos", "Cuatro seguidos", "Tres seguidos"]);
assert.deepEqual(Array.from(largoContext.largoRows(base, "octubre", 2, "Sur").rows, (x) => x.customerName), ["Seis seguidos"]);
assert.deepEqual(Array.from(largo.sectors), ["Norte", "Sur"]);
assert.ok(clientBundle.includes("{id:`largo`,label:`Suspendidos largo plazo`}"));
assert.ok(clientBundle.includes("u===`largo`&&(()=>{let L=largoRows(e,f,largoMin,largoZona);"));
