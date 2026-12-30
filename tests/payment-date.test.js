// Fecha de pago: siempre del 1 al 10 (servicio por adelantado). Excepción: clientes marcados con otra fecha (BILLING_DEFER_PHONES) -> una persona.
// Frases genéricas con la forma de las del historial (el repo es público: sin datos reales).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
function grab(re, label) {
  const match = source.match(re);
  assert.ok(match, "no se encontró " + label);
  return match[0];
}
const context = vm.createContext({});
vm.runInContext([
  grab(/const PAYMENT_DATE_REPLY = .*\n/, "PAYMENT_DATE_REPLY"),
  grab(/function paymentDateQuestion\(value\) \{[\s\S]*?\n\}\n/, "paymentDateQuestion"),
  grab(/function billingOtherDatePhoneKeys\(env\) \{[\s\S]*?\n\}\n/, "billingOtherDatePhoneKeys"),
  grab(/function billingDeferredPhoneKeys\(env, day, extraKeys\) \{[\s\S]*?\n\}\n/, "billingDeferredPhoneKeys"),
].join("\n") + "\nthis.PAYMENT_DATE_REPLY = PAYMENT_DATE_REPLY;", context);
const { paymentDateQuestion, billingOtherDatePhoneKeys, billingDeferredPhoneKeys, PAYMENT_DATE_REPLY } = context;

// --- Preguntas por la fecha de pago: sí
for (const text of [
  "Cuando me corresponde el otro pago",
  "Cuando es mi fecha de pago?",
  "Cuando son las fechas de pago ?",
  "cual es la fecha de pago",
  "Hola en q fecha me toca pagar",
  "Hola, que fecha de vencimiento tengo por favor?",
  "También me gustaría saber la fecha de pago del plan",
  "Hasta cuándo puedo pagar",
]) assert.equal(paymentDateQuestion(text), true, text);

// --- No son preguntas por la fecha (afirmaciones, cambios de fecha, cortes, comprobantes, saldo)
for (const text of [
  "Yo pago los 24 de cada mes",
  "Tengo fecha de pago el 20",
  "Recuerde que le dije que cambie la fecha de pago",
  "Se puede cambiar la fecha de pago",
  "Avise que el día 15 cancelare el pago",
  "Cuándo me cortan si no pago",
  "Cuánto debo este mes",
  "Ya pagué, adjunto el comprobante",
  "Hola buenas tardes",
  "",
]) assert.equal(paymentDateQuestion(text), false, text);

// --- La respuesta fija dice del 1 al 10, por adelantado, y no promete otra cosa
assert.match(PAYMENT_DATE_REPLY, /por adelantado/);
assert.match(PAYMENT_DATE_REPLY, /entre el 1 y el 10/);

// --- Lista de clientes con otra fecha: siempre disponible (la cobranza antes del día 20 sigue igual)
const env = { BILLING_DEFER_PHONES: JSON.stringify(["56912000001", "+56 9 1200 0002"]) };
const keys = billingOtherDatePhoneKeys(env);
assert.equal(keys.has("12000001"), true);
assert.equal(keys.has("12000002"), true);
assert.equal(keys.has("12000003"), false);
assert.equal(billingOtherDatePhoneKeys({}).size, 0);
assert.equal(billingDeferredPhoneKeys(env, 25).size, 0, "desde el día 20 la cobranza automática los incluye");
assert.equal(billingDeferredPhoneKeys(env, 10).size, 2);
assert.equal(billingDeferredPhoneKeys(env, 10, new Set(["12000009"])).size, 3, "suma los de la tabla billing_other_date_phones");
assert.equal(billingDeferredPhoneKeys(env, 25, new Set(["12000009"])).size, 0);
assert.match(source, /CREATE TABLE IF NOT EXISTS billing_other_date_phones/);

// --- Cableado: el contexto marca al cliente; la respuesta va antes del link de pago; excepción escala; prompt con la regla
assert.match(source, /otherPaymentDate = billingOtherDatePhoneKeys\(env\)\.has\(phoneKey\) \|\| \(await billingExtraOtherDatePhoneKeys\(env\)\)\.has\(phoneKey\)/);
assert.match(source, /return \{ (phone, )?history, customer, faq, hasPendingReceipt: Boolean\(pendingReceipt\), otherPaymentDate, sectorIncident \}/);
const hook = source.indexOf("paymentDateQuestion(inboundMessage?.text)");
const linkRule = source.indexOf("if (isPaymentLinkRequest(inboundMessage?.text))");
assert.ok(hook > 0 && linkRule > hook, "la regla de fecha de pago va antes del link de pago");
const hookBlock = source.slice(hook, linkRule);
assert.match(hookBlock, /context\.otherPaymentDate\) return \{ action: "escalate"/);
assert.match(hookBlock, /return \{ action: "reply", text: PAYMENT_DATE_REPLY \}/);
const prompt = source.slice(source.indexOf("const BOT_SYSTEM_PROMPT"), source.indexOf("# 5. EJEMPLOS"));
assert.match(prompt, /FECHA DE PAGO: el servicio se paga por adelantado y la fecha de pago es SIEMPRE entre el 1 y el 10/);
assert.match(prompt, /fecha de pago acordada aparte/);
assert.match(source, /context\.otherPaymentDate \? "fecha de pago acordada aparte/);

// Corte masivo: quien tiene fecha acordada del 23 en adelante no se corta el día 23
assert.match(source, /FROM billing_other_date_phones WHERE pay_day >= 23/);
assert.match(source, /lateDatePhones\.has\(phone\)\) \{ skip\(entry\.name, "su fecha de pago acordada es el 23 o después"/);

console.log("payment-date tests passed");
