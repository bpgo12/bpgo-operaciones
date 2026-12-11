(function () {
  "use strict";

  // Panel "Boletas": pagos por transferencia / CajaVecina ya confirmados que todavía no tienen boleta.
  // La boleta se emite en el SII con la sesión personal de Carlos (este sistema nunca ve ni guarda su clave
  // tributaria); aquí se copian los datos, se registra el folio y se envía la boleta al cliente por WhatsApp.

  const TOKEN_KEY = "bpgo-operaciones-auth-token";
  const SII_URL = "https://www.sii.cl";
  const MAX_PDF_BYTES = 5 * 1024 * 1024;
  let active = false;
  let loading = false;
  let lastBadgeFetch = 0;

  function authHeaders(json) {
    const headers = new Headers(json ? { "content-type": "application/json" } : {});
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (token) headers.set("authorization", "Bearer " + token);
    return headers;
  }

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]);
  const money = (value) => "$" + Number(value || 0).toLocaleString("es-CL");

  async function api(path, options) {
    const response = await fetch(path, Object.assign({ cache: "no-store", headers: authHeaders(false) }, options || {}));
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "No se pudo completar la operación.");
    return data;
  }

  function readPdf(file) {
    return new Promise((resolve, reject) => {
      if (!file) return resolve("");
      if (file.type && file.type !== "application/pdf") return reject(new Error("El archivo adjunto no es un PDF."));
      if (file.size > MAX_PDF_BYTES) return reject(new Error("El PDF pesa demasiado (máximo 5 MB)."));
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("No se pudo leer el PDF."));
      reader.readAsDataURL(file);
    });
  }

  function sidebarNav() { return document.querySelector(".sidebar .nav"); }

  // Ya no hay pestaña "Boletas" en el menú: la boleta se genera desde Cobranza (al registrar el pago o desde la búsqueda rápida).
  // Si quedó un botón de una versión anterior, se retira.
  function ensureButton() {
    const nav = sidebarNav();
    if (!nav) return null;
    const old = nav.querySelector("[data-boletas-nav]");
    if (old) old.remove();
    return nav;
  }

  function overlayRoot() {
    let root = document.getElementById("boletas-overlay");
    if (root) return root;
    if (!document.querySelector(".app-shell")) return null;
    root = document.createElement("div");
    root.id = "boletas-overlay";
    root.hidden = true;
    root.innerHTML = '<div class="boletas-page"><header class="boletas-header"><div><p class="eyebrow">Facturación</p><h1>Boletas emitidas</h1><p>Estado de entrega de las boletas enviadas por WhatsApp. Las boletas nuevas se generan desde Cobranza, al registrar un pago o desde la búsqueda de un cliente.</p></div><div class="boletas-header-actions"><button type="button" class="btn" data-boletas-close>Volver a Cobranza</button><a class="btn secondary" href="' + SII_URL + '" target="_blank" rel="noopener noreferrer">Abrir SII</a><button type="button" class="btn secondary" data-boletas-refresh>Actualizar</button></div></header><div data-boletas-status></div><div data-boletas-template></div><h2 class="boletas-section">Pendientes de boleta</h2><div data-boletas-pending></div><h2 class="boletas-section">Emitidas recientes</h2><div data-boletas-issued></div></div>';
    document.body.appendChild(root);
    root.querySelector("[data-boletas-refresh]").addEventListener("click", () => load());
    return root;
  }

  function positionOverlay() {
    const root = document.getElementById("boletas-overlay");
    const sidebar = document.querySelector(".sidebar");
    if (root && sidebar) root.style.left = sidebar.getBoundingClientRect().width + "px";
    // La página cubre todo el costado derecho (también la barra superior de la app, #bpgo-os-commandbar, que es pegajosa y
    // cambia de posición según el scroll o el zoom): antes se calculaba su altura al abrir y, con otro scroll o zoom, dejaba
    // asomar la pantalla de Cobranza por arriba ("Pagos pendientes" encima de Boletas).
    if (root) root.style.top = "0";
  }

  function setActiveNav(isActive) {
    const nav = sidebarNav();
    if (!nav) return;
    if (isActive) [...nav.querySelectorAll("button")].forEach((item) => item.classList.remove("active"));
    const btn = nav.querySelector("[data-boletas-nav]");
    if (btn) btn.classList.toggle("active", isActive);
  }

  const OVERLAY_KEY = "bpgo-operaciones-overlay";
  let restored = false;

  function deactivate() {
    if (!active) return;
    active = false;
    try { if (sessionStorage.getItem(OVERLAY_KEY) === "boletas") sessionStorage.removeItem(OVERLAY_KEY); } catch (error) { /* sin almacenamiento */ }
    setActiveNav(false);
    const root = document.getElementById("boletas-overlay");
    if (root) root.hidden = true;
  }

  function activate() {
    active = true;
    try { sessionStorage.setItem(OVERLAY_KEY, "boletas"); } catch (error) { /* sin almacenamiento */ }
    setActiveNav(true);
    const root = overlayRoot();
    if (!root) return;
    positionOverlay();
    root.hidden = false;
    load();
  }

  function updateBadge(count) {
    const btn = sidebarNav() && sidebarNav().querySelector("[data-boletas-nav]");
    if (!btn) return;
    // El contador se dibuja con CSS (::after): si fuera un elemento dentro del botón, su número se pegaba al título
    // de la barra superior de la app, que copia el texto del botón activo ("Boletas3").
    if (count) btn.dataset.boletasCount = String(count);
    else delete btn.dataset.boletasCount;
  }

  function setStatus(message, kind) {
    const root = document.getElementById("boletas-overlay");
    const box = root && root.querySelector("[data-boletas-status]");
    if (!box) return;
    box.innerHTML = message ? '<div class="whatsapp-test-status ' + (kind || "pending") + '">' + escapeHtml(message) + "</div>" : "";
  }

  function pendingCard(item) {
    const who = escapeHtml(item.name || "Titular sin identificar");
    const rut = item.rut ? "RUT " + escapeHtml(item.rut) : '<em class="boletas-missing">RUT no encontrado en la planilla</em>';
    const detail = [item.receiptDate ? "Comprobante del " + escapeHtml(item.receiptDate) : null, item.serviceMonth ? escapeHtml(item.serviceMonth) : null, "+" + escapeHtml(item.phone)].filter(Boolean).join(" · ");
    return '<article class="boletas-card" data-case-id="' + escapeHtml(item.caseId) + '" data-name="' + who + '" data-phone="' + escapeHtml(item.phone) + '" data-amount="' + escapeHtml(item.amount) + '">'
      + '<header><div><strong>' + who + '</strong><small>' + rut + '</small><small>' + detail + '</small></div><span class="boletas-amount">' + escapeHtml(money(item.amount)) + '</span></header>'
      + '<div class="boletas-copy"><button type="button" class="btn secondary small" data-boletas-copy="' + escapeHtml(item.rut || "") + '"' + (item.rut ? "" : " disabled") + '>Copiar RUT</button>'
      + '<button type="button" class="btn secondary small" data-boletas-copy="' + escapeHtml(item.amount) + '">Copiar monto</button></div>'
      + '<div class="boletas-register"><label>N° de folio<input type="text" inputmode="numeric" data-boletas-folio placeholder="Folio de la boleta emitida" /></label>'
      + '<label>PDF de la boleta (opcional)<input type="file" accept="application/pdf" data-boletas-pdf /></label>'
      + '<button type="button" class="btn small" data-boletas-register>Registrar y enviar al cliente</button></div></article>';
  }

  // WhatsApp acepta el envío al instante pero la entrega se confirma después: "enviada" no es "entregada".
  function describeSend(data) {
    if (!data.sentToCustomer) return { text: "no se pudo enviar por WhatsApp: " + (data.sendError || "error desconocido") + ".", kind: "error" };
    if (data.via === "template-document") return { text: "enviada con la plantilla de WhatsApp y el PDF adjunto. Confirmando entrega…", kind: "pending" };
    if (data.via === "template") return { text: "enviada con la plantilla de WhatsApp" + (data.pdfSkipped ? " (fuera de las 24 h no se puede adjuntar el PDF: solo llega el aviso con folio y monto)" : "") + ". Confirmando entrega…", kind: "pending" };
    return { text: "enviada por WhatsApp. Confirmando entrega…", kind: "pending" };
  }

  // Consulta unos segundos el estado de entrega real del mensaje y avisa cuando WhatsApp lo confirma o lo rechaza.
  async function watchDelivery(caseId, onResult) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 3000));
      try {
        const data = await api("/api/boletas/issued");
        const item = (data.issued || []).find((entry) => entry.case_id === caseId);
        const status = item ? String(item.delivery_status || "").toLowerCase() : "";
        if (item && (item.delivery_failure || status === "failed")) { onResult({ ok: false, message: item.delivery_failure || "WhatsApp no la entregó." }); return; }
        if (status === "delivered" || status === "read") { onResult({ ok: true }); return; }
      } catch (error) { /* se reintenta */ }
    }
    onResult(null);
  }

  function issuedCard(item) {
    const who = escapeHtml(item.customer_name || "Titular sin identificar");
    const status = String(item.delivery_status || "").toLowerCase();
    const viaTemplate = item.sent_via === "template" ? " (plantilla, sin PDF)" : item.sent_via === "template-document" ? " (plantilla con PDF)" : "";
    let state;
    let needsResend = false;
    if (!item.sent_to_customer_at) {
      state = '<span class="boletas-warn">No se pudo enviar' + (item.send_error ? ": " + escapeHtml(item.send_error) : "") + "</span>";
      needsResend = true;
    } else if (item.delivery_failure || status === "failed") {
      state = '<span class="boletas-warn">WhatsApp no la entregó: ' + escapeHtml(item.delivery_failure || "error de entrega") + "</span>";
      needsResend = true;
    } else if (status === "delivered" || status === "read") {
      state = '<span class="boletas-ok">Entregada al cliente ✓' + viaTemplate + "</span>";
    } else {
      state = '<span class="boletas-pending">Enviada, esperando confirmación de WhatsApp…' + viaTemplate + "</span>";
    }
    const resend = needsResend ? '<div class="boletas-register"><label>PDF (opcional, solo llega si el cliente escribió en las últimas 24 h)<input type="file" accept="application/pdf" data-boletas-pdf /></label><button type="button" class="btn secondary small" data-boletas-resend>Reenviar</button></div>' : "";
    return '<article class="boletas-card issued" data-case-id="' + escapeHtml(item.case_id) + '"><header><div><strong>Boleta N° ' + escapeHtml(item.folio) + " · " + who + "</strong><small>" + escapeHtml(money(item.amount)) + (item.service_month ? " · " + escapeHtml(item.service_month) : "") + " · +" + escapeHtml(item.phone) + " · " + escapeHtml(new Date(item.created_at.replace(" ", "T") + (item.created_at.includes("Z") ? "" : "Z")).toLocaleString("es-CL")) + "</small></div>" + state + "</header>" + resend + "</article>";
  }

  // Fuera de las 24 h WhatsApp solo entrega plantillas aprobadas por Meta: este aviso muestra su estado y permite enviarla a aprobación.
  function templateBanner(info) {
    if (!info) return "";
    const textOk = info.status === "APPROVED";
    const docOk = info.documentStatus === "APPROVED";
    if (textOk && docOk) return "";
    const base = {
      NOT_FOUND: "Falta la plantilla de WhatsApp para boletas. Sin ella, las boletas de clientes que no escribieron en las últimas 24 h no se pueden enviar.",
      PENDING: "La plantilla de WhatsApp para boletas está pendiente de aprobación de Meta (suele tardar minutos u horas).",
      REJECTED: "Meta rechazó la plantilla de WhatsApp para boletas.",
      ERROR: "No se pudo enviar la plantilla a Meta.",
      UNAVAILABLE: "WhatsApp no está conectado: no se pudo revisar la plantilla.",
    };
    const docMessages = {
      NOT_FOUND: "Falta la plantilla con el PDF adjunto. Sin ella, a los clientes que no escribieron en las últimas 24 h solo les llega el aviso con folio y monto, no la boleta.",
      PENDING: "La plantilla con el PDF adjunto está pendiente de aprobación de Meta. Mientras tanto, fuera de las 24 h solo llega el aviso con folio y monto.",
      REJECTED: "Meta rechazó la plantilla con el PDF adjunto: fuera de las 24 h solo llega el aviso con folio y monto.",
      ERROR: "No se pudo enviar a Meta la plantilla con el PDF adjunto.",
    };
    const message = !textOk ? (base[info.status] || ("Estado: " + info.status)) : (docMessages[info.documentStatus] || ("Estado de la plantilla con PDF: " + info.documentStatus));
    const missing = info.status === "NOT_FOUND" || info.status === "ERROR" || (textOk && (info.documentStatus === "NOT_FOUND" || info.documentStatus === "ERROR"));
    const button = missing ? '<button type="button" class="btn small" data-boletas-template-create>Enviar plantilla a aprobación de Meta</button>' : "";
    return '<div class="boletas-template"><div><strong>Plantilla de WhatsApp</strong><p>' + escapeHtml(message) + '</p><small>Texto: ' + escapeHtml(info.text || "") + "</small></div>" + button + "</div>";
  }

  // keepStatus: recargar las listas sin borrar el mensaje de resultado que se acaba de mostrar.
  async function load(keepStatus) {
    if (loading) return;
    loading = true;
    const root = overlayRoot();
    if (!root) { loading = false; return; }
    const pendingBox = root.querySelector("[data-boletas-pending]");
    const issuedBox = root.querySelector("[data-boletas-issued]");
    if (keepStatus !== true) setStatus("Buscando pagos sin boleta…", "pending");
    try {
      const [pending, issued, template] = await Promise.all([api("/api/boletas/pending"), api("/api/boletas/issued"), api("/api/boletas/template").catch(() => null)]);
      if (keepStatus !== true) setStatus("");
      root.querySelector("[data-boletas-template]").innerHTML = templateBanner(template);
      updateBadge((pending.pending || []).length);
      pendingBox.innerHTML = (pending.pending || []).length ? pending.pending.map(pendingCard).join("") : '<div class="whatsapp-inbox-empty">No hay pagos pendientes de boleta.</div>';
      issuedBox.innerHTML = (issued.issued || []).length ? issued.issued.map(issuedCard).join("") : '<div class="whatsapp-inbox-empty">Todavía no hay boletas registradas.</div>';
    } catch (error) {
      setStatus(error.message || "No se pudieron cargar las boletas.", "error");
    } finally {
      loading = false;
    }
  }

  async function copyText(button) {
    const value = button.dataset.boletasCopy;
    try { await navigator.clipboard.writeText(value); } catch { window.prompt("Copia este valor:", value); return; }
    const original = button.textContent;
    button.textContent = "Copiado ✓";
    window.setTimeout(() => { button.textContent = original; }, 1500);
  }

  async function registerBoleta(button) {
    const card = button.closest(".boletas-card");
    const folio = (card.querySelector("[data-boletas-folio]").value || "").replace(/\D/g, "");
    if (!folio) { setStatus("Escribe el número de folio de la boleta que emitiste en el SII.", "error"); return; }
    const message = "Registrar la boleta N° " + folio + " de " + card.dataset.name + " por " + money(card.dataset.amount) + " y enviarla por WhatsApp al +" + card.dataset.phone + "?";
    if (!window.confirm(message)) return;
    button.disabled = true;
    try {
      const pdfBase64 = await readPdf(card.querySelector("[data-boletas-pdf]").files[0]);
      const data = await api("/api/boletas/issued", { method: "POST", headers: authHeaders(true), body: JSON.stringify({ caseId: card.dataset.caseId, folio, pdfBase64 }) });
      const sent = describeSend(data);
      setStatus("Boleta N° " + data.folio + " registrada: " + sent.text, sent.kind);
      if (data.sentToCustomer) watchDelivery(data.caseId, (result) => { if (result) { setStatus(result.ok ? "Boleta N° " + data.folio + " entregada al cliente ✓" : "Boleta N° " + data.folio + ": " + result.message, result.ok ? "ok" : "error"); load(true); } });
    } catch (error) {
      setStatus(error.message, "error");
    }
    button.disabled = false;
    load(true);
  }

  async function resendBoleta(button) {
    const card = button.closest(".boletas-card");
    button.disabled = true;
    try {
      const pdfBase64 = await readPdf(card.querySelector("[data-boletas-pdf]").files[0]);
      const data = await api("/api/boletas/resend", { method: "POST", headers: authHeaders(true), body: JSON.stringify({ caseId: card.dataset.caseId, pdfBase64 }) });
      const sent = describeSend(data);
      setStatus("Boleta " + sent.text, sent.kind);
      if (data.sentToCustomer) watchDelivery(data.caseId, (result) => { if (result) { setStatus(result.ok ? "Boleta entregada al cliente ✓" : "Reenvío: " + result.message, result.ok ? "ok" : "error"); load(true); } });
    } catch (error) {
      setStatus(error.message, "error");
    }
    button.disabled = false;
    load(true);
  }

  document.addEventListener("click", (event) => {
    const copy = event.target.closest("[data-boletas-copy]");
    if (copy) { copyText(copy); return; }
    const createTemplate = event.target.closest("[data-boletas-template-create]");
    if (createTemplate) {
      createTemplate.disabled = true;
      api("/api/boletas/template", { method: "POST", headers: authHeaders(true) })
        .then((data) => { const failed = data.status === "ERROR" || data.documentStatus === "ERROR";
          const pending = data.status === "PENDING" || data.documentStatus === "PENDING";
          setStatus(failed ? "No se pudo enviar la plantilla a Meta." : pending ? "Plantilla enviada a Meta para su aprobación." : "Las plantillas ya existen en Meta.", failed ? "error" : "ok"); load(true); })
        .catch((error) => { setStatus(error.message, "error"); createTemplate.disabled = false; });
      return;
    }
    const register = event.target.closest("[data-boletas-register]");
    if (register) { registerBoleta(register); return; }
    const resend = event.target.closest("[data-boletas-resend]");
    if (resend) { resendBoleta(resend); return; }
    if (event.target.closest("[data-boletas-close]")) { deactivate(); return; }
    const navBtn = event.target.closest(".sidebar .nav button");
    if (navBtn) deactivate();
  }, true);

  // ---- Ventana "Generar boleta" (Cobranza > búsqueda rápida de un cliente) --------------------------------------------
  // Prepara los datos del cliente (RUT desde la planilla, monto y mes), deja abrir el SII y, con el folio de la boleta
  // emitida, la registra y la envía al WhatsApp del cliente. La emisión en el SII la hace Carlos con su sesión.
  function closeDialog() {
    const dialog = document.getElementById("boletas-dialog");
    if (dialog) dialog.remove();
    document.removeEventListener("keydown", onDialogKey);
  }

  function onDialogKey(event) { if (event.key === "Escape") closeDialog(); }

  function dialogStatus(dialog, message, kind) {
    const box = dialog.querySelector("[data-boletas-d-status]");
    box.innerHTML = message ? '<div class="whatsapp-test-status ' + (kind || "pending") + '">' + escapeHtml(message) + "</div>" : "";
  }

  async function openBoletaDialog(info) {
    closeDialog();
    const phone = String((info && info.phone) || "").replace(/\D/g, "");
    const name = String((info && info.name) || "Cliente");
    const month = String((info && info.month) || "");
    const startAmount = Math.round(Number(info && info.amount)) || 0;
    if (!phone) { window.alert("Este cliente no tiene teléfono: no se puede enviar la boleta por WhatsApp."); return; }
    const dialog = document.createElement("div");
    dialog.id = "boletas-dialog";
    dialog.className = "boletas-dialog-backdrop";
    dialog.innerHTML = '<div class="boletas-dialog" role="dialog" aria-modal="true" aria-label="Generar boleta">'
      + '<header><h2>Generar boleta</h2><button type="button" class="boletas-close" data-boletas-d-close aria-label="Cerrar">×</button></header>'
      + '<p class="boletas-dialog-who"><strong>' + escapeHtml(name) + "</strong><small>+" + escapeHtml(phone) + (month ? " · " + escapeHtml(month) : "") + '</small><small data-boletas-d-rut>Buscando RUT en la planilla…</small></p>'
      + '<div data-boletas-d-existing></div>'
      + '<label class="boletas-field">Monto de la boleta (IVA incluido)<input type="text" inputmode="numeric" data-boletas-d-amount value="' + escapeHtml(startAmount || "") + '" /></label>'
      + '<div class="boletas-copy"><button type="button" class="btn secondary small" data-boletas-d-copy-rut disabled>Copiar RUT</button>'
      + '<button type="button" class="btn secondary small" data-boletas-d-copy-amount>Copiar monto</button>'
      + '<a class="btn secondary small" href="' + SII_URL + '" target="_blank" rel="noopener noreferrer">Abrir SII</a></div>'
      + '<p class="boletas-dialog-help">1) Emite la boleta en el SII con tu sesión (RUT y monto copiados arriba). 2) Escribe aquí el folio que te dio el SII. 3) Registrar y enviar.</p>'
      + '<label class="boletas-field">N° de folio<input type="text" inputmode="numeric" data-boletas-d-folio placeholder="Folio de la boleta emitida" /></label>'
      + '<label class="boletas-field">PDF de la boleta (opcional)<input type="file" accept="application/pdf" data-boletas-d-pdf /></label>'
      + '<div data-boletas-d-status></div>'
      + '<footer><button type="button" class="btn secondary" data-boletas-d-list>Ver boletas emitidas</button><button type="button" class="btn secondary" data-boletas-d-close>Cancelar</button><button type="button" class="btn" data-boletas-d-send>Registrar y enviar por WhatsApp</button></footer></div>';
    document.body.appendChild(dialog);
    document.addEventListener("keydown", onDialogKey);
    dialog.addEventListener("click", async (event) => {
      if (event.target === dialog || event.target.closest("[data-boletas-d-close]")) { closeDialog(); return; }
      if (event.target.closest("[data-boletas-d-list]")) { closeDialog(); activate(); return; }
      const copyRut = event.target.closest("[data-boletas-d-copy-rut]");
      if (copyRut) { copyRut.dataset.boletasCopy = dialog.dataset.rut || ""; copyText(copyRut); return; }
      const copyAmount = event.target.closest("[data-boletas-d-copy-amount]");
      if (copyAmount) { copyAmount.dataset.boletasCopy = String(Math.round(Number(dialog.querySelector("[data-boletas-d-amount]").value.replace(/\D/g, "")) || 0)); copyText(copyAmount); return; }
      const send = event.target.closest("[data-boletas-d-send]");
      if (!send) return;
      const amount = Math.round(Number(dialog.querySelector("[data-boletas-d-amount]").value.replace(/\D/g, "")) || 0);
      const folio = (dialog.querySelector("[data-boletas-d-folio]").value || "").replace(/\D/g, "");
      if (!amount) { dialogStatus(dialog, "Escribe el monto de la boleta.", "error"); return; }
      if (!folio) { dialogStatus(dialog, "Escribe el número de folio de la boleta que emitiste en el SII.", "error"); return; }
      const repeated = dialog.dataset.existing ? "\n\nOJO: " + dialog.dataset.existing : "";
      if (!window.confirm("Registrar la boleta N° " + folio + " de " + name + " por " + money(amount) + " y enviarla por WhatsApp al +" + phone + "?" + repeated)) return;
      send.disabled = true;
      dialogStatus(dialog, "Registrando y enviando…", "pending");
      try {
        const pdfBase64 = await readPdf(dialog.querySelector("[data-boletas-d-pdf]").files[0]);
        const data = await api("/api/boletas/manual", { method: "POST", headers: authHeaders(true), body: JSON.stringify({ phone, name, amount, serviceMonth: month, folio, pdfBase64 }) });
        lastBadgeFetch = 0;
        // Ya quedó registrada: el botón pasa a "Listo" (cerrar) para que un segundo clic no vuelva a enviar nada.
        send.removeAttribute("data-boletas-d-send");
        send.setAttribute("data-boletas-d-close", "");
        send.textContent = "Listo";
        const sent = describeSend(data);
        dialogStatus(dialog, "Boleta N° " + data.folio + " registrada: " + sent.text + (data.sentToCustomer ? "" : " Puedes reenviarla desde Boletas > Emitidas recientes."), sent.kind);
        if (data.sentToCustomer) {
          watchDelivery(data.caseId, (result) => {
            if (!result || !document.getElementById("boletas-dialog")) return;
            dialogStatus(dialog, result.ok ? "Boleta N° " + data.folio + " entregada al cliente por WhatsApp ✓" : "Boleta N° " + data.folio + " registrada, pero WhatsApp no la entregó: " + result.message + " Puedes reenviarla desde Boletas > Emitidas recientes.", result.ok ? "ok" : "error");
          });
        }
      } catch (error) {
        dialogStatus(dialog, error.message, "error");
      }
      send.disabled = false;
    });
    try {
      const data = await api("/api/boletas/customer?phone=" + encodeURIComponent(phone) + "&name=" + encodeURIComponent(name));
      if (!document.getElementById("boletas-dialog")) return;
      const rutBox = dialog.querySelector("[data-boletas-d-rut]");
      if (data.rut) {
        dialog.dataset.rut = data.rut;
        rutBox.textContent = "RUT " + data.rut;
        dialog.querySelector("[data-boletas-d-copy-rut]").disabled = false;
      } else {
        rutBox.innerHTML = '<em class="boletas-missing">RUT no encontrado en la planilla</em>';
      }
      if ((data.existing || []).length) {
        const last = data.existing[0];
        dialog.dataset.existing = "este cliente ya tiene la boleta N° " + last.folio + " registrada (" + money(last.amount) + ").";
        dialog.querySelector("[data-boletas-d-existing]").innerHTML = '<div class="whatsapp-test-status error">Ya hay una boleta registrada para este cliente: N° ' + escapeHtml(last.folio) + " por " + escapeHtml(money(last.amount)) + (last.service_month ? " (" + escapeHtml(last.service_month) + ")" : "") + ". Revisa que no sea la misma.</div>";
      }
    } catch (error) {
      const rutBox = dialog.querySelector("[data-boletas-d-rut]");
      if (rutBox) rutBox.innerHTML = '<em class="boletas-missing">No se pudo buscar el RUT</em>';
    }
  }

  window.__bpgoGenerarBoleta = openBoletaDialog;

  // Cobranza llama a esto cuando el pago ya quedó registrado en la plataforma Y marcado en la planilla: pregunta si se genera la boleta.
  window.__bpgoOfferBoleta = function offerBoleta(info) {
    const phone = String((info && info.phone) || "").replace(/\D/g, "");
    if (!phone) return;
    const amount = Math.round(Number(info && info.amount)) || 0;
    // Pequeña espera para que Cobranza alcance a mostrar "Pago confirmado y sincronizado" antes de abrir la pregunta.
    window.setTimeout(() => {
      const question = "Registro exitoso en la planilla.\n\n¿Generamos la boleta de " + String((info && info.name) || "este cliente") + (amount ? " por " + money(amount) : "") + "?";
      if (window.confirm(question)) window.__bpgoGenerarBoleta(info);
    }, 400);
  };

  window.addEventListener("resize", positionOverlay);

  function refresh() {
    const button = ensureButton();
    // Al actualizar la página, si esta pantalla estaba abierta, se vuelve a abrir (una sola vez).
    if (!restored && button) {
      restored = true;
      let saved = null;
      try { saved = sessionStorage.getItem(OVERLAY_KEY); } catch (error) { saved = null; }
      if (saved === "boletas") activate();
    }
    if (active) {
      const root = document.getElementById("boletas-overlay");
      if (!root || root.hidden) activate(); else positionOverlay();
    }
  }

  new MutationObserver(refresh).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", refresh);
  refresh();
})();
