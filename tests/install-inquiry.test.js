// Prospecto que pregunta por disponibilidad de instalación: el bot NO puede decir "la solicitud quedó registrada / un agente confirmará el horario"
// (no hay sector, ubicación ni factibilidad); debe abrir el flujo de contratación. Frases genéricas con la forma de las del historial (repo público).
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
  grab(/const CLAIMS_REQUEST_REGISTERED = .*\n/, "CLAIMS_REQUEST_REGISTERED"),
  grab(/function claimsRequestRegistered\(text\) \{[\s\S]*?\n\}\n/, "claimsRequestRegistered"),
  grab(/function isInstallationInquiry\(text\) \{[\s\S]*?\n\}\n/, "isInstallationInquiry"),
].join("\n"), context);
const { claimsRequestRegistered, isInstallationInquiry } = context;

// --- Textos inventados por el modelo que afirman una solicitud registrada
for (const text of [
  "La solicitud de instalación quedó registrada, un agente te confirmará el horario disponible para la visita.",
  "Tu solicitud de instalación quedó registrada. Un agente te confirmará el día y horario.",
  "Tu instalación está registrada y un agente la confirmará contigo pronto.",
  "Registramos tu solicitud, un agente te confirmará el horario.",
]) assert.equal(claimsRequestRegistered(text), true, text);

// --- Respuestas normales que no afirman nada registrado
for (const text of [
  "Al momento de la instalación se paga el costo de instalación más el mes de servicio por adelantado.",
  "Para revisar disponibilidad, cuéntanos ¿de qué sector nos escribes? 📍",
  "Si ya pagaste, envíame el comprobante (foto o PDF) para dejarlo en revisión. 🙏",
  "¡Hola! 😊 Cuéntame, ¿qué necesitas?",
  "",
]) assert.equal(claimsRequestRegistered(text), false, text);

// --- Consulta de instalación: sí
for (const text of [
  "Cuando tendria disponibilidad para instalar",
  "Cuándo podrían venir a instalar mi internet por favor",
  "Me interesa agendar una hora para instalación de la fibra",
  "Quiero contratar internet",
]) assert.equal(isInstallationInquiry(text), true, text);

// --- No es consulta de instalación (falla de un servicio que ya tiene, pagos, saludos)
for (const text of [
  "No tengo internet desde ayer y el router tiene luz roja",
  "Se cayó el servicio, pueden reparar la conexión",
  "Hola buenas tardes",
  "Ya pagué, adjunto el comprobante",
  "",
]) assert.equal(isInstallationInquiry(text), false, text);

// --- Cableado: el guard va antes de enviar la respuesta del modelo y reutiliza el flujo de contratación nueva
const guard = source.indexOf('claimsRequestRegistered(action.text) && isInstallationInquiry(message.customerText)');
const sendReply = source.indexOf('if (action.action === "reply" && action.text) {\n    // Nunca dejar que el bot mencione un monto');
assert.ok(guard > 0 && sendReply > guard, "el guard debe ir antes del envío de la respuesta del modelo");
assert.match(source.slice(guard, sendReply), /executeBotAction\(env, credentials, phone, \{ action: "new_customer_request" \}, message\)/);

// --- Prompt: ya no manda decir "quedó registrada"; las preguntas de disponibilidad de instalación son new_customer_request
const prompt = source.slice(source.indexOf("const BOT_SYSTEM_PROMPT"), source.indexOf("# 5. EJEMPLOS"));
assert.ok(!/solo di que la solicitud quedó registrada/.test(prompt), "el prompt no debe instruir a decir 'quedó registrada'");
assert.match(prompt, /disponibilidad (o fecha )?de instalación|cuándo tendrían disponibilidad para instalar/);
assert.match(prompt, /"new_customer_request"/);

console.log("install-inquiry tests passed");
