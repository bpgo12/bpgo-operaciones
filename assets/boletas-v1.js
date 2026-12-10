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

  function ensureButton() {
    const nav = sidebarNav();
    if (!nav) return null;
    let btn = nav.querySelector("[data-boletas-nav]");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.boletasNav = "true";
      btn.textContent = "Boletas";
      btn.addEventListener("click", (event) => { event.stopPropagation(); activate(); });
    }
    const anchor = [...nav.querySelectorAll("button")].find((item) => !item.dataset.boletasNav && item.textContent.trim().toLowerCase().endsWith("cobranza"));
    if (anchor && anchor.nextElementSibling !== btn) anchor.insertAdjacentElement("afterend", btn);
    else if (!anchor && !btn.isConnected) nav.appendChild(btn);
    return btn;
  }

  function overlayRoot() {
    let root = document.getElementById("boletas-overlay");
    if (root) return root;
    if (!document.querySelector(".app-shell")) return null;
    root = document.createElement("div");
    root.id = "boletas-overlay";
    root.hidden = true;
    root.innerHTML = '<div class="boletas-page"><header class="boletas-header"><div><p class="eyebrow">Facturación</p><h1>Boletas</h1><p>Pagos por transferencia y CajaVecina ya confirmados que aún no tienen boleta. Emite la boleta en el SII con tu sesión, registra el folio acá y el cliente la recibe por WhatsApp.</p></div><div class="boletas-header-actions"><a class="btn secondary" href="' + SII_URL + '" target="_blank" rel="noopener noreferrer">Abrir SII</a><button type="button" class="btn secondary" data-boletas-refresh>Actualizar</button></div></header><div data-boletas-status></div><h2 class="boletas-section">Pendientes de boleta</h2><div data-boletas-pending></div><h2 class="boletas-section">Emitidas recientes</h2><div data-boletas-issued></div></div>';
    document.body.appendChild(root);
    root.querySelector("[data-boletas-refresh]").addEventListener("click", load);
    return root;
  }

  function positionOverlay() {
    const root = document.getElementById("boletas-overlay");
    const sidebar = document.querySelector(".sidebar");
    if (root && sidebar) root.style.left = sidebar.getBoundingClientRect().width + "px";
    // La barra superior de la app (#bpgo-os-commandbar) es fija y quedaba por encima, tapando el encabezado de la página.
    const bar = document.getElementById("bpgo-os-commandbar");
    if (root) root.style.top = bar ? Math.max(0, Math.round(bar.getBoundingClientRect().bottom)) + "px" : "0";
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

  function issuedCard(item) {
    const who = escapeHtml(item.customer_name || "Titular sin identificar");
    const state = item.sent_to_customer_at
      ? '<span class="boletas-ok">Enviada al cliente</span>'
      : '<span class="boletas-warn">No se pudo enviar' + (item.send_error ? ": " + escapeHtml(item.send_error) : "") + "</span>";
    const resend = item.sent_to_customer_at ? "" : '<div class="boletas-register"><label>PDF (opcional)<input type="file" accept="application/pdf" data-boletas-pdf /></label><button type="button" class="btn secondary small" data-boletas-resend>Reenviar</button></div>';
    return '<article class="boletas-card issued" data-case-id="' + escapeHtml(item.case_id) + '"><header><div><strong>Boleta N° ' + escapeHtml(item.folio) + " · " + who + "</strong><small>" + escapeHtml(money(item.amount)) + (item.service_month ? " · " + escapeHtml(item.service_month) : "") + " · +" + escapeHtml(item.phone) + " · " + escapeHtml(new Date(item.created_at.replace(" ", "T") + (item.created_at.includes("Z") ? "" : "Z")).toLocaleString("es-CL")) + "</small></div>" + state + "</header>" + resend + "</article>";
  }

  async function load() {
    if (loading) return;
    loading = true;
    const root = overlayRoot();
    if (!root) { loading = false; return; }
    const pendingBox = root.querySelector("[data-boletas-pending]");
    const issuedBox = root.querySelector("[data-boletas-issued]");
    setStatus("Buscando pagos sin boleta…", "pending");
    try {
      const [pending, issued] = await Promise.all([api("/api/boletas/pending"), api("/api/boletas/issued")]);
      setStatus("");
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
      setStatus(data.sentToCustomer ? "Boleta N° " + data.folio + " registrada y enviada al cliente." : "Boleta N° " + data.folio + " registrada, pero no se pudo enviar al cliente: " + (data.sendError || "error desconocido") + ". Puedes reenviarla desde Emitidas recientes.", data.sentToCustomer ? "ok" : "error");
    } catch (error) {
      setStatus(error.message, "error");
    }
    button.disabled = false;
    load();
  }

  async function resendBoleta(button) {
    const card = button.closest(".boletas-card");
    button.disabled = true;
    try {
      const pdfBase64 = await readPdf(card.querySelector("[data-boletas-pdf]").files[0]);
      const data = await api("/api/boletas/resend", { method: "POST", headers: authHeaders(true), body: JSON.stringify({ caseId: card.dataset.caseId, pdfBase64 }) });
      setStatus(data.sentToCustomer ? "Boleta reenviada al cliente." : "Tampoco se pudo enviar: " + (data.sendError || "error desconocido"), data.sentToCustomer ? "ok" : "error");
    } catch (error) {
      setStatus(error.message, "error");
    }
    button.disabled = false;
    load();
  }

  document.addEventListener("click", (event) => {
    const copy = event.target.closest("[data-boletas-copy]");
    if (copy) { copyText(copy); return; }
    const register = event.target.closest("[data-boletas-register]");
    if (register) { registerBoleta(register); return; }
    const resend = event.target.closest("[data-boletas-resend]");
    if (resend) { resendBoleta(resend); return; }
    const navBtn = event.target.closest(".sidebar .nav button");
    if (navBtn && !navBtn.dataset.boletasNav) deactivate();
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
      + '<footer><button type="button" class="btn secondary" data-boletas-d-close>Cancelar</button><button type="button" class="btn" data-boletas-d-send>Registrar y enviar por WhatsApp</button></footer></div>';
    document.body.appendChild(dialog);
    document.addEventListener("keydown", onDialogKey);
    dialog.addEventListener("click", async (event) => {
      if (event.target === dialog || event.target.closest("[data-boletas-d-close]")) { closeDialog(); return; }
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
        if (data.sentToCustomer) {
          dialogStatus(dialog, "Boleta N° " + data.folio + " registrada y enviada al cliente por WhatsApp.", "ok");
          window.setTimeout(closeDialog, 2500);
        } else {
          dialogStatus(dialog, "Boleta N° " + data.folio + " registrada, pero no se pudo enviar por WhatsApp: " + (data.sendError || "error desconocido") + ". Puedes reenviarla desde Boletas > Emitidas recientes.", "error");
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

  window.addEventListener("resize", positionOverlay);

  // El contador de pendientes se consulta como máximo una vez por minuto (el observador corre en cada cambio de la pantalla).
  function refreshBadge() {
    if (Date.now() - lastBadgeFetch < 60000 || !localStorage.getItem("bpgo-operaciones-session")) return;
    lastBadgeFetch = Date.now();
    api("/api/boletas/pending").then((data) => updateBadge((data.pending || []).length)).catch(() => null);
  }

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
    } else {
      refreshBadge();
    }
  }

  new MutationObserver(refresh).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", refresh);
  refresh();
})();
