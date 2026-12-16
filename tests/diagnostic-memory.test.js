// Memoria del diagnóstico: el bot no vuelve a preguntar luces / reinicio / dispositivos / desde cuándo si el cliente ya lo contó en la conversación en
// curso (aunque haya sido ayer). Antes solo miraba las últimas 6 horas y 16 mensajes. Frases genéricas con la forma de las del historial (repo público).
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
const context = vm.createContext({ Date, Math, Number, Promise, String, Object, ensureWhatsAppInboxTable: async () => {} });
vm.runInContext([
  grab(/function cyberNormalize\(value\) \{[\s\S]*?\n\}\n/, "cyberNormalize"),
  grab(/const DIAGNOSTIC_STEPS = \{[\s\S]*?\n\};\n/, "DIAGNOSTIC_STEPS"),
  grab(/const INCIDENT_EXTRA_STEPS = \{[\s\S]*?\n\};\n/, "INCIDENT_EXTRA_STEPS"),
  grab(/const FAULT_WORDS_RE = .*\n/, "FAULT_WORDS_RE"),
  grab(/function currentConversationRows\([\s\S]*?\n\}\n/, "currentConversationRows"),
  grab(/async function pendingDiagnosticQuestion\([\s\S]*?\n\}\n/, "pendingDiagnosticQuestion"),
  grab(/const ANSWERED_DIAGNOSTIC_CHECKS = \[[\s\S]*?\n\];\n/, "ANSWERED_DIAGNOSTIC_CHECKS"),
  grab(/function repeatedDiagnosticQuestion\([\s\S]*?\n\}\n/, "repeatedDiagnosticQuestion"),
].join("\n") + "\nthis.api = { currentConversationRows, pendingDiagnosticQuestion, repeatedDiagnosticQuestion, DIAGNOSTIC_STEPS, INCIDENT_EXTRA_STEPS };", context);
const { currentConversationRows, pendingDiagnosticQuestion, repeatedDiagnosticQuestion, DIAGNOSTIC_STEPS, INCIDENT_EXTRA_STEPS } = context.api;

const HOUR = 3600000;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
const fakeEnv = (rowsOldestFirst) => ({ DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [...rowsOldestFirst].reverse() }) }) }) } });

// --- Conversación en curso: se corta en un silencio de más de 24 h (también entre el último mensaje y ahora)
const newestFirst = [
  { created_at: ago(1), message_text: "a" }, { created_at: ago(5), message_text: "b" }, { created_at: ago(20), message_text: "c" },
  { created_at: ago(60), message_text: "d" }, { created_at: ago(61), message_text: "e" },
];
assert.deepEqual(Array.from(currentConversationRows(newestFirst), (row) => row.message_text), ["a", "b", "c"]);
assert.equal(currentConversationRows([{ created_at: ago(30), message_text: "viejo" }]).length, 0, "el último mensaje es de hace más de 24 h");

// --- Caso: la falla se contó ayer (hace ~20 h) y hoy el cliente vuelve; no se repiten las preguntas
const yesterday = [
  { direction: "inbound", created_at: ago(21), message_text: "Hace días que el internet está intermitente" },
  { direction: "outbound", created_at: ago(21), message_text: DIAGNOSTIC_STEPS.lights.ask },
  { direction: "inbound", created_at: ago(21), message_text: "Todas normales" },
  { direction: "outbound", created_at: ago(20.9), message_text: DIAGNOSTIC_STEPS.devices.ask },
  { direction: "inbound", created_at: ago(20.9), message_text: "Sí a todos hasta en la televisión" },
  { direction: "outbound", created_at: ago(20.8), message_text: DIAGNOSTIC_STEPS.since.ask },
  { direction: "inbound", created_at: ago(20.8), message_text: "Va más o menos una semana" },
  { direction: "outbound", created_at: ago(20.7), message_text: DIAGNOSTIC_STEPS.restart.ask },
  { direction: "inbound", created_at: ago(20.7), message_text: "Ya reinicié el router varias veces" },
  { direction: "inbound", created_at: ago(0.1), message_text: "Sigue igual, se arregla un poco y vuelve" },
];
(async () => {
  const next = await pendingDiagnosticQuestion(fakeEnv(yesterday), "56900000000", "Sigue igual, se arregla un poco y vuelve", "Camino Rural s/n");
  assert.notEqual(next, DIAGNOSTIC_STEPS.lights.ask);
  assert.notEqual(next, DIAGNOSTIC_STEPS.devices.ask);
  assert.notEqual(next, DIAGNOSTIC_STEPS.since.ask);
  assert.notEqual(next, DIAGNOSTIC_STEPS.restart.ask);
  assert.equal(next, INCIDENT_EXTRA_STEPS.availability.ask, "solo falta el horario en casa para el técnico");

  // Si el silencio fue de más de 24 h, es otra conversación: se vuelve a diagnosticar desde cero
  const stale = yesterday.map((row) => row.created_at === yesterday[yesterday.length - 1].created_at ? row : { ...row, created_at: new Date(Date.parse(row.created_at) - 10 * HOUR).toISOString() });
  const fresh = await pendingDiagnosticQuestion(fakeEnv(stale), "56900000000", "El internet está lento", "Camino Rural s/n");
  assert.ok(fresh, "una conversación nueva vuelve a preguntar el diagnóstico");

  // --- Red de seguridad: pregunta ya contestada
  const said = yesterday.filter((row) => row.direction === "inbound").map((row) => row.message_text).join(" | ");
  assert.equal(repeatedDiagnosticQuestion("¿Desde cuándo comenzó a pasar esto con el internet?", said), "since");
  assert.equal(repeatedDiagnosticQuestion("¿Afecta a todos los dispositivos conectados o solo a uno?", said), "devices");
  assert.equal(repeatedDiagnosticQuestion("¿Las luces del router están normales o alguna está roja o apagada?", said), "lights");
  // No son repeticiones: pregunta nueva, afirmación, otro flujo o nada contestado todavía
  assert.equal(repeatedDiagnosticQuestion("¿Desde cuándo está así el internet en todos los dispositivos?", "Todas normales"), null, "pregunta desde cuándo; dispositivos no cuenta");
  assert.equal(repeatedDiagnosticQuestion("¿Cuál es el estado de las luces del router ahora?", said), null, "después del reinicio es otra pregunta");
  assert.equal(repeatedDiagnosticQuestion("Perfecto, las luces verdes indican que el router está bien. Reinícialo por 2 minutos.", said), null);
  assert.equal(repeatedDiagnosticQuestion("¿Desde cuándo estuviste sin internet? Así calculamos el descuento.", said), null, "días sin servicio para un descuento");
  assert.equal(repeatedDiagnosticQuestion("¿Desde cuándo comenzó el problema?", "Hola buenas tardes"), null);

  // --- Cableado
  assert.match(source, /ORDER BY created_at DESC LIMIT 60`\)\.bind\(phone\)\.all\(\);\s*\/\/ Caso real \(2026-12-16\)/);
  assert.match(source, /history = history\.slice\(-30\)/);
  assert.ok(!/created_at >= strftime\('%Y-%m-%dT%H:%M:%fZ', 'now', '-6 hours'\)/.test(source.slice(source.indexOf("async function pendingDiagnosticQuestion"), source.indexOf("async function pendingDiagnosticQuestion") + 1500)), "ya no hay ventana fija de 6 horas");
  const guard = source.indexOf("repeatedDiagnosticQuestion(action.text,");
  const sendReply = source.indexOf('if (action.action === "reply" && action.text) {\n    // Nunca dejar que el bot mencione un monto');
  assert.ok(guard > 0 && sendReply > guard, "el guard va antes del envío de la respuesta del modelo");
  assert.match(source.slice(guard, sendReply), /action: "visit_request"/);
  const prompt = source.slice(source.indexOf("const BOT_SYSTEM_PROMPT"), source.indexOf("# 5. EJEMPLOS"));
  assert.match(prompt, /lo ya contestado NO se pregunta de nuevo/);

  console.log("diagnostic-memory tests passed");
})().catch((error) => { console.error(error); process.exit(1); });
