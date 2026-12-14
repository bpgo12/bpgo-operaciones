// Dudas del WiFi de la casa: nunca pasos del router (IP inventada, usuario "admin"). Dispositivos conectados -> app WiFiman; cambio de clave -> persona.
// Los textos son frases genéricas con la misma forma que las del historial (el repo es público: sin datos reales).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "_worker.js"), "utf8");
function grab(name) {
  const match = source.match(new RegExp("function " + name + "\\(value\\) \\{[\\s\\S]*?\\n\\}\\n"));
  assert.ok(match, "no se encontró " + name);
  return match[0];
}
const context = vm.createContext({});
vm.runInContext(grab("connectedDevicesQuestion") + grab("wifiPasswordChangeRequest"), context);
const { connectedDevicesQuestion, wifiPasswordChangeRequest } = context;

// --- Dispositivos conectados: sí
for (const text of [
  "Necesito saber cuántas personas hay conectadas",
  "Cómo puedo revisar cuanta jente hay conectado",
  "Tengo una duda puedo ver quienes se conectan a la red",
  "¿Cómo veo cuántos dispositivos están conectados a mi wifi?",
  "quiero saber quien esta conectado a mi internet",
]) assert.equal(connectedDevicesQuestion(text), true, text);

// --- Dispositivos conectados: no (fallas, capacidad del plan, pagos, saludos)
for (const text of [
  "Ningún dispositivo se puede conectar no hay nada de internet",
  "No puedo conectar mi celular al wifi",
  "Cuántos dispositivos puedo conectar con el plan de 300",
  "Tengo conectados solo el pc y la tele",
  "Hola buenas tardes",
  "Quiero saber cuánto debo",
  "Se refiere a los que tengo conectados en el router de mi casa ?",
  "",
]) assert.equal(connectedDevicesQuestion(text), false, text);

// --- Cambio de clave del WiFi: sí
for (const text of [
  "Quiero cambiar la clave del wifi",
  "Necesito cambiar la contraseña del router",
  "Como se hace para cambiar la clave",
  "Quisiera cambiar la clave",
  "me pueden modificar la contraseña de mi red",
]) assert.equal(wifiPasswordChangeRequest(text), true, text);

// --- Cambio de clave: no (otras claves, pagos, textos largos)
for (const text of [
  "Cambié la clave de mi banco y no puedo transferir",
  "Olvidé la clave unica para entrar al SII",
  "Me sale contraseña incorrecta",
  "La clave de mi wifi",
  "Hola quiero pagar",
  "x".repeat(200) + " cambiar la clave",
]) assert.equal(wifiPasswordChangeRequest(text), false, text);

// --- Cableado: el bot responde WiFiman o escala, antes de la IA y solo con texto
const hook = source.slice(source.indexOf("// Dudas del WiFi de la casa"), source.indexOf("// Tras ofrecerle el portal"));
assert.match(hook, /!media && inboundMessage\?\.type !== "image" && inboundMessage\?\.type !== "document"/);
assert.match(hook, /wifiPasswordChangeRequest[\s\S]*action: "escalate"/);
assert.match(hook, /connectedDevicesQuestion[\s\S]*action: "reply", text: WIFIMAN_REPLY/);
assert.ok(source.indexOf("// Dudas del WiFi de la casa") < source.indexOf("// Tras ofrecerle el portal"), "antes de los flujos de pago y de la IA");
const reply = source.match(/const WIFIMAN_REPLY = "([^"]+)"/)[1];
assert.match(reply, /WiFiman/);
assert.match(reply, /Ubiquiti/);
assert.ok(!/192\.168|admin/.test(reply), "la respuesta no da IP ni usuario del router");

// --- Prompt: prohíbe IP/usuario del router y manda a WiFiman
const prompt = source.slice(source.indexOf("const BOT_SYSTEM_PROMPT"), source.indexOf("function formatCurrency"));
assert.match(prompt, /WiFi y router de la casa del cliente/);
assert.match(prompt, /NUNCA des direcciones IP de router \(192\.168\.x\.x\)/);
assert.match(prompt, /app WiFiman \(de Ubiquiti\)/);
assert.match(prompt, /cambiar la clave o el nombre del WiFi[\s\S]{0,80}"escalate"/);

console.log("wifi-help.test.js OK");
