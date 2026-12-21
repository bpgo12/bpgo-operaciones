// Falla masiva en un sector: el bot responde un texto fijo en vez del diagnóstico. Frases genéricas (repo público).
"use strict";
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
const ctx = vm.createContext({});
vm.runInContext([
  grab(/function cyberNormalize\(value\) \{[\s\S]*?\n\}\n/, "cyberNormalize"),
  grab(/const FAULT_WORDS_RE = .*\n/, "FAULT_WORDS_RE"),
  grab(/const SECTOR_INCIDENT_MARKER = .*\n/, "SECTOR_INCIDENT_MARKER"),
  grab(/function sectorIncidentReply\(label, alreadyInformed\) \{[\s\S]*?\n\}\n/, "sectorIncidentReply"),
  grab(/function reportsInternetFault\(text\) \{[\s\S]*?\n\}\n/, "reportsInternetFault"),
  grab(/function sectorForPhone\(state, wanted\) \{[\s\S]*?\n\}\n/, "sectorForPhone"),
  "function normalizeComparablePhone(v){return String(v||'').replace(/\\D/g,'').slice(-8);}",
].join("\n") + "\nthis.f = { sectorIncidentReply, reportsInternetFault, sectorForPhone };", ctx);
const { sectorIncidentReply, reportsInternetFault, sectorForPhone } = ctx.f;

for (const text of [
  "No tengo internet",
  "Hola, el internet está muy lento",
  "se cae el wifi a cada rato",
  "Sin internet desde ayer",
  "no funciona el internet",
  "tengo intermitencia, está intermitente",
  "El internet está malo",
]) assert.equal(reportsInternetFault(text), true, text);
for (const text of [
  "Quiero que me envíen un técnico",
  "Necesito una visita",
  "Quiero dar de baja el servicio",
  "Ya pagué, adjunto comprobante",
  "Cuánto debo",
  "Cuántos megas tengo",
  "Hola buenas tardes",
  "Gracias",
]) assert.equal(reportsInternetFault(text), false, text);

assert.match(sectorIncidentReply("Peleco", false), /^Sabemos que hay una falla en la red del sector Peleco que está afectando el internet de varios clientes\./);
assert.match(sectorIncidentReply("Peleco", true), /^Seguimos trabajando en la falla del sector Peleco\./);
assert.doesNotMatch(sectorIncidentReply("Peleco", false), /luces|reinici/i);

const state = { billingCustomers: [{ phone: "+56 9 1111 2222", sector: "PELECO" }, { phone: "56933334444", sector: "" }] };
assert.equal(sectorForPhone(state, "11112222"), "PELECO");
assert.equal(sectorForPhone(state, "33334444"), null);
assert.equal(sectorForPhone(null, "11112222"), null);

// Cableado
assert.match(source, /context\.sectorIncident && reportsInternetFault\(inboundMessage\?\.text\)/);
assert.match(source, /const sectorIncident = await activeSectorIncident\(env, customer\?\.sector\)/);
assert.match(source, /sector: sectorForPhone\(state, wanted\),[\s\S]{0,40}balance/);
assert.match(source, /FALLA ACTIVA en su sector/);
assert.match(source, /CREATE TABLE IF NOT EXISTS sector_incidents/);
console.log("sector-incident tests passed");
