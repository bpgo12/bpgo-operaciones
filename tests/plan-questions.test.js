// Preguntas sobre el plan: (1) cliente instalado pregunta "¿cuántos megas?" -> se le dice su plan; (2) prospecto con planes ya ofrecidos
// pregunta si son de internet hogar / fibra -> texto fijo, no un agente. Frases genéricas (el repo es público: sin datos reales).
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
  grab(/function cyberNormalize\(value\) \{[\s\S]*?\n\}\n/, "cyberNormalize"),
  grab(/const INSTALLATION_COST = .*\n/, "INSTALLATION_COST"),
  grab(/const SALES_PLAN_INFO_REPLY = .*\n/, "SALES_PLAN_INFO_REPLY"),
  grab(/function isSalesPlanInfoQuestion\(text\) \{[\s\S]*?\n\}\n/, "isSalesPlanInfoQuestion"),
  grab(/function isSalesPlanKindQuestion\(text\) \{[\s\S]*?\n\}\n/, "isSalesPlanKindQuestion"),
  grab(/function salesPlanInfoReply\(text\) \{[\s\S]*?\n\}\n/, "salesPlanInfoReply"),
  grab(/function planSpeedQuestion\(value\) \{[\s\S]*?\n\}\n/, "planSpeedQuestion"),
  grab(/function planSpeedReply\(plan, value\) \{[\s\S]*?\n\}\n/, "planSpeedReply"),
  grab(/function contractedPlanForPhone\(state, wanted\) \{[\s\S]*?\n\}\n/, "contractedPlanForPhone"),
  "function normalizeComparablePhone(v){return String(v||'').replace(/\\D/g,'').slice(-8);}",
].join("\n") + "\nthis.f = { isSalesPlanInfoQuestion, salesPlanInfoReply, planSpeedQuestion, planSpeedReply, contractedPlanForPhone };", context);
const { isSalesPlanInfoQuestion, salesPlanInfoReply, planSpeedQuestion, planSpeedReply, contractedPlanForPhone } = context.f;

// --- Prospecto: preguntas sobre qué son los planes -> texto fijo
for (const text of [
  "Ésos planes son de internet hogar?",
  "Esos planes son para casa?",
  "Es fibra óptica?",
  "Los planes tienen límite de datos?",
  "Son planes residenciales?",
  "Esos son con wifi?",
  "Estos planes incluyen TV?",
]) assert.equal(isSalesPlanInfoQuestion(text), true, text);
assert.match(salesPlanInfoReply("Ésos planes son de internet hogar?"), /^Sí, son planes de internet para el hogar\. Todos nuestros planes son de internet por fibra/);
assert.doesNotMatch(salesPlanInfoReply("Es fibra óptica?"), /^Sí, son planes/);

// --- No son preguntas de tipo de plan (elegir plan, empresa, otros temas)
for (const text of [
  "El de 30 mil",
  "Quiero el de 300mb",
  "Sirven para un negocio o empresa?",
  "Cuando pueden instalar?",
  "Cuanto demoran en instalar",
  "Mi casa queda en Peleco",
]) assert.equal(isSalesPlanInfoQuestion(text), false, text);

// --- Cliente instalado pregunta por megas / plan
for (const text of [
  "Cuantos megas de carga son?",
  "Cuántos megas tengo?",
  "Que velocidad tengo contratada",
  "Cual es mi plan",
  "De cuanto es mi plan?",
  "Cuantos mb de subida tiene mi plan",
  "velocidad de bajada?",
]) assert.equal(planSpeedQuestion(text), true, text);
for (const text of [
  "Hola buenas tardes",
  "Me marca 15 megas cuando mido",
  "Hice una medición y sale 20 megas",
  "Quiero subir de plan",
  "Cuanto debo",
  "No tengo internet",
  "Cuando me corresponde pagar",
]) assert.equal(planSpeedQuestion(text), false, text);

assert.equal(planSpeedReply("BASICO 30MB", "Cuantos megas tengo"), "Tu plan es el BASICO 30MB: 30 Mb/s de velocidad contratada. 🙌");
assert.equal(planSpeedReply("FULL 50MB +TV", "Cuantos megas tengo"), "Tu plan es el FULL 50MB: 50 Mb/s de velocidad contratada. 🙌");
assert.match(planSpeedReply("BASICO 30MB", "Cuantos megas de carga son?"), /velocidad contratada\. 🙌 Para el dato exacto de subida te lo confirma un agente/);
assert.doesNotMatch(planSpeedReply("BASICO 30MB", "Cuantos megas tengo"), /subida/);

// --- El plan se toma de la planilla / ficha por teléfono
const state = {
  billingCustomers: [{ phone: "+56 9 1111 2222", plan: "BASICO 100MB" }, { phone: "56933334444", plan: "" }],
  customers: [{ phone: "56933334444", plan: "FULL 50MB" }],
};
assert.equal(contractedPlanForPhone(state, "11112222"), "BASICO 100MB");
assert.equal(contractedPlanForPhone(state, "33334444"), "FULL 50MB");
assert.equal(contractedPlanForPhone(state, "55556666"), null);
assert.equal(contractedPlanForPhone(null, "11112222"), null);

// --- Cableado en el worker
assert.match(source, /plan: contractedPlanForPhone\(state, wanted\),[\s\S]{0,80}balance: hasExplicitBalance \? Number\(rawBalance\)/);
assert.match(source, /context\.customer\?\.plan && planSpeedQuestion\(inboundMessage\?\.text\)/);
assert.match(source, /PLAN CONTRATADO: si en "Cliente identificado" figura "plan contratado"/);
assert.match(source, /\$\{salesPlanInfoReply\(text\)\}\\n\\nPlanes disponibles en tu sector:/);

console.log("plan-questions.test.js OK");
