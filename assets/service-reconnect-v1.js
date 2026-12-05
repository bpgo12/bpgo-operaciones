(function () {
  "use strict";

  // Botón "Reconectar" (2026-12-05): en Clientes suspendidos y en la búsqueda rápida de Pagos pendientes.
  // Solo aparece si el Worker informa que el control de servicio está encendido (SERVICE_CONTROL_MODE=reconnect).
  var enabled = false;
  var scanTimer = 0;

  function api(path, options) {
    return fetch(path, Object.assign({ credentials: "same-origin", cache: "no-store" }, options || {})).then(function (response) {
      return response.json().catch(function () { return { ok: false, error: "Respuesta inválida del servidor." }; });
    });
  }

  function setNote(holder, text, kind) {
    var note = holder.querySelector(".svc-note");
    if (!note) {
      note = document.createElement("span");
      note.className = "svc-note";
      holder.appendChild(note);
    }
    note.textContent = text;
    note.dataset.kind = kind || "";
  }

  function watchAction(holder, id, node, tries) {
    if (tries > 40) { setNote(holder, "El router aún no confirma. Revisa que su script esté funcionando.", "warn"); return; }
    window.setTimeout(function () {
      api("/api/servicios/accion?id=" + encodeURIComponent(id)).then(function (result) {
        var status = result && result.action ? result.action.status : "";
        if (status === "done") setNote(holder, "Reconectado ✓", "ok");
        else if (status === "failed") setNote(holder, "El router no pudo: " + (result.action.detail || "sin detalle"), "error");
        else if (status === "expired") setNote(holder, "La orden venció sin ejecutarse.", "error");
        else { setNote(holder, "Esperando al router de " + node + "…", ""); watchAction(holder, id, node, tries + 1); }
      }).catch(function () { watchAction(holder, id, node, tries + 1); });
    }, 3000);
  }

  function reconnect(button, holder, data) {
    if (!data.name) return;
    if (!window.confirm("¿Reconectar el servicio de " + data.name + "?")) return;
    button.disabled = true;
    setNote(holder, "Enviando…", "");
    api("/api/servicios/reconectar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) }).then(function (result) {
      button.disabled = false;
      if (!result || !result.ok) { setNote(holder, (result && result.error) || "No se pudo reconectar.", "error"); return; }
      var parts = result.results || [];
      var queued = parts.filter(function (item) { return item.queued; });
      if (queued.length) {
        setNote(holder, "Orden enviada al router de " + queued[0].node + "…", "");
        watchAction(holder, queued[0].actionId, queued[0].node, 0);
      } else {
        var enabledCount = parts.reduce(function (sum, item) { return sum + (item.enabled || 0); }, 0);
        setNote(holder, enabledCount ? "Reconectado ✓" : "Ya estaba habilitado ✓", "ok");
      }
    }).catch(function () {
      button.disabled = false;
      setNote(holder, "No se pudo comunicar con el servidor.", "error");
    });
  }

  function makeButton(holder, getData) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "btn small svc-reconnect";
    button.textContent = "Reconectar";
    button.addEventListener("click", function () { reconnect(button, holder, getData()); });
    return button;
  }

  function scanSuspended() {
    var heading = Array.from(document.querySelectorAll("h2")).find(function (h) { return h.textContent.trim() === "Clientes suspendidos"; });
    var panel = heading ? heading.closest("section") : null;
    if (!panel) return;
    Array.from(panel.querySelectorAll("tbody tr")).forEach(function (row) {
      var actions = row.querySelector('[data-label="Accion"] .actions');
      if (!actions || actions.querySelector(".svc-reconnect")) return;
      actions.appendChild(makeButton(actions, function () {
        var name = row.querySelector('[data-label="Cliente"] strong');
        var phone = row.querySelector('[data-label="WhatsApp"]');
        var address = row.querySelector('[data-label="Direccion"] .table-note');
        return {
          name: name ? name.textContent.trim() : "",
          phone: phone ? phone.textContent.trim() : "",
          sector: address ? address.textContent.replace(/^Sector:\s*/i, "").trim() : "",
        };
      }));
    });
  }

  function scanQuickPay() {
    Array.from(document.querySelectorAll(".billing-quick-pay")).forEach(function (card) {
      var actions = card.querySelector(".quick-pay-actions");
      if (!actions || actions.querySelector(".svc-reconnect")) return;
      actions.appendChild(makeButton(actions, function () {
        var name = card.querySelector("h2");
        var line = card.querySelector("p.muted");
        var phone = line ? line.textContent.split("|")[0].trim() : "";
        return { name: name ? name.textContent.trim() : "", phone: phone };
      }));
    });
  }

  function scan() {
    if (!enabled) return;
    scanSuspended();
    scanQuickPay();
  }

  function schedule() {
    if (!enabled) return;
    window.clearTimeout(scanTimer);
    scanTimer = window.setTimeout(scan, 400);
  }

  function start() {
    api("/api/servicios/estado").then(function (result) {
      if (!result || !result.ok || !result.enabled) return;
      enabled = true;
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
      scan();
    }).catch(function () { /* sin sesión o sin conexión: el botón no aparece */ });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
