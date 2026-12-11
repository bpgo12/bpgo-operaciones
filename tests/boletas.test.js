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
  for (let i = brace; i < worker.length; i += 1) {
    if (worker[i] === "{") depth += 1;
    else if (worker[i] === "}") { depth -= 1; if (depth === 0) return worker.slice(start, i + 1); }
  }
  throw new Error(`unterminated ${name}`);
}

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(["isBoletaEligibleCase", "boletaMonthName", "formatBoletaRut", "boletaCustomerMessage"].map(functionSource).join("\n"), sandbox);
const { isBoletaEligibleCase, boletaCustomerMessage, boletaMonthName, formatBoletaRut } = sandbox;

// El campo service_month de los casos guarda a veces la fecha del comprobante: no es un mes y no se nombra como tal.
assert.equal(boletaMonthName("diciembre"), "diciembre");
assert.equal(boletaMonthName("Pago de Septiembre 2026"), "septiembre");
assert.equal(boletaMonthName("02/10/2026"), null);
assert.equal(boletaMonthName("2026-09-21T20:44:00"), null);
assert.equal(boletaMonthName(null), null);
assert.doesNotMatch(boletaCustomerMessage("55", 25000, "02/10/2026"), /correspondiente|2026/);

// RUT para copiar al SII: sin puntos, con guion.
assert.equal(formatBoletaRut("11.111.111-1"), "11111111-1");
assert.equal(formatBoletaRut("22222222k"), "22222222-K");
assert.equal(formatBoletaRut(""), null);
assert.equal(formatBoletaRut(null), null);

// Solo pagos confirmados por una persona, con monto, y que no sean Webpay.
assert.equal(isBoletaEligibleCase({ status: "approved", amount: 18000, decision_note: "Pago confirmado y aplicado a facturación vía botón de WhatsApp." }), true);
assert.equal(isBoletaEligibleCase({ status: "approved", amount: 18000, decision_note: null }), true);
assert.equal(isBoletaEligibleCase({ status: "approved", amount: 18000, decision_note: "Pago por Webpay ya registrado automáticamente en la planilla. Orden BPGO1." }), false);
assert.equal(isBoletaEligibleCase({ status: "suggested", amount: 18000 }), false);
assert.equal(isBoletaEligibleCase({ status: "dismissed", amount: 18000 }), false);
assert.equal(isBoletaEligibleCase({ status: "approved", amount: 0 }), false);
assert.equal(isBoletaEligibleCase({ status: "approved", amount: null }), false);
assert.equal(isBoletaEligibleCase(null), false);

const message = boletaCustomerMessage("1234", 18000, "diciembre");
assert.match(message, /N° 1234/);
assert.match(message, /\$18[.,\s]?000/);
assert.match(message, /diciembre/);
assert.doesNotMatch(boletaCustomerMessage("9", 18000, null), /correspondiente/);

// Cableado: rutas con sesión, una sola boleta por pago (case_id UNIQUE) y sin credenciales del SII en el código.
assert.match(worker, /case_id TEXT NOT NULL UNIQUE/);
assert.match(worker, /url\.pathname === "\/api\/boletas\/pending"[\s\S]{0,200}readSession/);
assert.match(worker, /url\.pathname === "\/api\/boletas\/issued"[\s\S]{0,200}readSession/);
assert.match(worker, /INSERT OR IGNORE INTO boletas/);
assert.ok(!/env\.SII_\w*(PASS|CLAVE|RUT)/i.test(worker), "el Worker no debe leer credenciales del SII");

// Pantalla del panel: cargada desde index.html, confirma antes de registrar/enviar y no maneja credenciales del SII.
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const panel = fs.readFileSync(path.join(__dirname, "..", "assets", "boletas-v1.js"), "utf8");
assert.match(html, /assets\/boletas-v1\.js/);
assert.match(html, /assets\/boletas-v1\.css/);
assert.match(panel, /window\.confirm\(message\)/, "debe pedir confirmación antes de registrar y enviar");
assert.ok(!/type=[\"']?password/i.test(panel), "el panel no debe tener campos de contraseña");
assert.match(panel, /\/api\/boletas\/pending/);
assert.match(panel, /\/api\/boletas\/issued/);
assert.match(panel, /\/api\/boletas\/resend/);

// Pantalla (caso real 2026-12-10): la barra superior fija tapaba el encabezado, el contador se pegaba al título ("Boletas3") y salía "RUT RUT".
// La página cubre todo el costado derecho y queda por encima de la barra superior pegajosa (z-index 90): no se calcula su altura.
const css = fs.readFileSync(path.join(__dirname, "..", "assets", "boletas-v1.css"), "utf8");
assert.match(panel, /root\.style\.top = "0"/);
assert.ok(!/getBoundingClientRect\(\)\.bottom/.test(panel), "no depender de la posición de la barra superior (cambia con scroll y zoom)");
assert.match(css, /#boletas-overlay\{[^}]*z-index:95/, "por encima de la barra superior (90)");
assert.match(panel, /dataset\.boletasCount/, "el contador va en un atributo, no dentro del texto del botón");
assert.ok(!/createElement\("span"\)[\s\S]{0,80}boletasBadge/.test(panel), "no debe haber un elemento contador dentro del botón");
assert.ok(!/RUT <\/small>|RUT ' \+ rut|<small>RUT '/.test(panel), "no debe repetir el prefijo RUT");
assert.match(fs.readFileSync(path.join(__dirname, "..", "assets", "boletas-v1.css"), "utf8"), /\[data-boletas-count\]::after/);

// Botón "Generar boleta" en la búsqueda rápida de Cobranza (pedido de Carlos 2026-12-10).
const bundle = fs.readFileSync(path.join(__dirname, "..", "assets", "index-bulk-v28.js"), "utf8");
assert.ok(bundle.includes("window.__bpgoGenerarBoleta({phone:me.phone,name:me.customerName,amount:me.amount,month:me.billingMonth||f})"), "el resultado de la búsqueda rápida debe tener el botón Generar boleta");
assert.ok(bundle.includes("children:`Generar boleta`})]})]}),(0,Q.jsxs)(`div`,{className:`panel billing-campaign-card`"), "el botón debe quedar dentro de las acciones de la tarjeta");
assert.match(panel, /window\.__bpgoGenerarBoleta = openBoletaDialog/);
assert.match(panel, /\/api\/boletas\/manual/);
assert.match(panel, /\/api\/boletas\/customer/);
assert.match(panel, /window\.confirm\("Registrar la boleta/, "la ventana debe confirmar antes de enviar");
assert.match(worker, /url\.pathname === "\/api\/boletas\/manual"[\s\S]{0,200}readSession/);
assert.match(worker, /url\.pathname === "\/api\/boletas\/customer"[\s\S]{0,200}readSession/);

// Entrega real (caso 2026-12-10: WhatsApp aceptó el envío y lo rechazó después por la ventana de 24 h): la pantalla no dice
// "enviada" como si fuera entregada, sigue el estado, avisa de la plantilla y no borra el resultado al recargar.
assert.match(panel, /function watchDelivery/);
assert.match(panel, /Confirmando entrega/);
assert.match(panel, /Entregada al cliente/);
assert.match(panel, /WhatsApp no la entregó/);
assert.match(panel, /data-boletas-template-create/);
assert.match(panel, /async function load\(keepStatus\)/);
assert.match(panel, /addEventListener\("click", \(\) => load\(\)\)/, "el botón Actualizar no debe pasar el evento como keepStatus");
assert.ok(!/Boleta N° " \+ data\.folio \+ " registrada y enviada al cliente por WhatsApp\.\"/.test(panel), "no debe afirmar entrega antes de confirmarla");
assert.match(worker, /customerWindowOpen\(env, phone\)/);
assert.match(worker, /boleta_emitida_bpgo/);

// Segunda plantilla (PDF adjunto fuera de las 24 h, caso 2026-12-10: la boleta N° 16 llegó solo como aviso).
assert.match(worker, /boleta_adjunta_bpgo/);
assert.match(worker, /format: "DOCUMENT"/);
assert.match(panel, /template-document/);
assert.match(panel, /documentStatus/);
assert.match(panel, /plantilla con PDF/);

console.log("boletas.test.js OK");
