(function () {
  "use strict";

  // Botón "Reconectar" (2026-12-05): en Clientes suspendidos y en la búsqueda rápida de Pagos pendientes.
  // Solo aparece si el Worker informa que el control de servicio está encendido y SOLO en clientes que hoy están
  // realmente cortados (ONU deshabilitada en SmartOLT o perfil Moroso en su router).
  var enabled = false;
  var loaded = false;
  var cutPhones = new Set();
  var cutKeys = new Set();
  var scanTimer = 0;

  function api(path, options) {
    return fetch(path, Object.assign({ credentials: "same-origin", cache: "no-store" }, options || {})).then(function (response) {
      return response.json().catch(function () { return { ok: false, error: "Respuesta inválida del servidor." }; });
    });
  }

  function phoneKey(value) {
    var digits = String(value || "").replace(/\D/g, "");
    return digits.length >= 9 ? digits.slice(-9) : "";
  }

  function nameKey(value) {
    return String(value || "")
      .replace(/^\s*BP\d+\s*-\s*SIN\d+\s*-\s*/i, "")
      .replace(/\(.*?\)/g, " ")
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function isCut(data) {
    if (!loaded) return false;
    var phone = phoneKey(data.phone);
    if (phone && cutPhones.has(phone)) return true;
    var key = nameKey(data.name);
    return Boolean(key && cutKeys.has(key));
  }

  function loadCuts() {
    return api("/api/servicios/cortes").then(function (result) {
      if (!result || !result.ok || !result.enabled) { if (result && result.ok && !result.enabled) enabled = false; return; }
      cutPhones = new Set();
      cutKeys = new Set();
      (result.cortes || []).forEach(function (item) {
        var phone = phoneKey(item.phone);
        if (phone) cutPhones.add(phone);
        if (item.key) cutKeys.add(item.key);
      });
      loaded = true;
      scan();
    }).catch(function () { /* sin conexión: se conserva la última lista */ });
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
        if (status === "done") { setNote(holder, "Reconectado ✓", "ok"); window.setTimeout(loadCuts, 2000); }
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
        window.setTimeout(loadCuts, 2000);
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

  // Pone o quita el botón según el cliente esté cortado. Si hay un aviso de resultado en curso, no se quita.
  function sync(holder, getData) {
    var existing = holder.querySelector(".svc-reconnect");
    var note = holder.querySelector(".svc-note");
    if (isCut(getData())) {
      if (!existing) holder.appendChild(makeButton(holder, getData));
    } else if (existing) {
      existing.remove();
      if (note && !/^(Enviando|Orden enviada|Esperando)/.test(note.textContent || "")) note.remove();
    }
  }

  function scanSuspended() {
    var heading = Array.from(document.querySelectorAll("h2")).find(function (h) { return h.textContent.trim() === "Clientes suspendidos"; });
    var panel = heading ? heading.closest("section") : null;
    if (!panel) return;
    Array.from(panel.querySelectorAll("tbody tr")).forEach(function (row) {
      var actions = row.querySelector('[data-label="Accion"] .actions');
      if (!actions) return;
      sync(actions, function () {
        var name = row.querySelector('[data-label="Cliente"] strong');
        var phone = row.querySelector('[data-label="WhatsApp"]');
        var address = row.querySelector('[data-label="Direccion"] .table-note');
        return {
          name: name ? name.textContent.trim() : "",
          phone: phone ? phone.textContent.trim() : "",
          sector: address ? address.textContent.replace(/^Sector:\s*/i, "").trim() : "",
        };
      });
    });
  }

  function scanQuickPay() {
    Array.from(document.querySelectorAll(".billing-quick-pay")).forEach(function (card) {
      var actions = card.querySelector(".quick-pay-actions");
      if (!actions) return;
      sync(actions, function () {
        var name = card.querySelector("h2");
        var line = card.querySelector("p.muted");
        var phone = line ? line.textContent.split("|")[0].trim() : "";
        return { name: name ? name.textContent.trim() : "", phone: phone };
      });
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

  // ---- Corte masivo: barra con el freno (Detener / Reanudar). Solo existe si el servidor está en modo "cut" y hay un corte del mes. ----
  var cutBar = null;
  var cutListOpen = false;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function cutAction(path, button) {
    button.disabled = true;
    api(path, { method: "POST" }).then(function (result) {
      button.disabled = false;
      if (!result || !result.ok) { window.alert((result && result.error) || "No se pudo completar la acción."); return; }
      renderCutBar(result.plan);
    }).catch(function () { button.disabled = false; window.alert("No se pudo comunicar con el servidor."); });
  }

  function renderCutBar(plan) {
    var visible = plan && ["announced", "running", "stopped", "blocked"].indexOf(plan.status) >= 0;
    if (plan && plan.status === "done" && plan.executedAt && Date.now() - Date.parse(plan.executedAt.replace(" ", "T") + "Z") < 6 * 3600 * 1000) visible = true;
    if (!visible) { if (cutBar) { cutBar.remove(); cutBar = null; } return; }
    if (!cutBar) { cutBar = el("div", "svc-cut-bar"); document.body.appendChild(cutBar); }
    cutBar.textContent = "";
    cutBar.dataset.kind = plan.status;
    var counts = plan.counts || {};
    var title;
    if (plan.status === "announced") title = "Corte programado a las " + plan.cutAtLabel + ": " + plan.total + " clientes sin pagar";
    else if (plan.status === "running") title = "Cortando… " + (counts.done || 0) + " de " + plan.total;
    else if (plan.status === "stopped") title = "Corte DETENIDO" + (plan.stoppedBy ? " por " + plan.stoppedBy : "") + ": no se cortó a nadie más";
    else if (plan.status === "blocked") title = "Corte NO ejecutado por seguridad: la lista (" + plan.total + ") supera el máximo permitido";
    else title = "Corte terminado: " + (counts.done || 0) + " cortados, " + (counts.skipped || 0) + " salvados, " + (counts.failed || 0) + " con error";
    cutBar.appendChild(el("strong", "", title));
    if (plan.status === "announced") cutBar.appendChild(el("div", "", "Si algo está mal, pulsa Detener antes de esa hora. Si no pulsas nada, se corta."));
    var actions = el("div", "svc-cut-actions");
    if (plan.status === "announced" || plan.status === "running") {
      var stop = el("button", "svc-cut-stop", "Detener corte");
      stop.type = "button";
      stop.addEventListener("click", function () { cutAction("/api/servicios/corte/detener", stop); });
      actions.appendChild(stop);
    }
    if (plan.status === "stopped") {
      var resume = el("button", "svc-cut-more", "Reanudar corte");
      resume.type = "button";
      resume.addEventListener("click", function () { if (window.confirm("¿Reanudar el corte? Se volverá a avisar y se cortará 20 minutos después.")) cutAction("/api/servicios/corte/reanudar", resume); });
      actions.appendChild(resume);
    }
    var more = el("button", "svc-cut-more", cutListOpen ? "Ocultar lista" : "Ver lista");
    more.type = "button";
    more.addEventListener("click", function () { cutListOpen = !cutListOpen; renderCutBar(plan); });
    actions.appendChild(more);
    cutBar.appendChild(actions);
    if (cutListOpen) {
      var list = el("ul", "svc-cut-list");
      (plan.items || []).forEach(function (item) {
        var label = item.name + " (" + (item.sector || (item.system === "mikrotik" ? "MikroTik" : "SmartOLT")) + ")";
        if (item.status === "skipped" || item.status === "failed") label += " — " + (item.status === "failed" ? "ERROR: " : "salvado: ") + (item.detail || "");
        else if (item.status === "done") label += " — cortado";
        list.appendChild(el("li", "", label));
      });
      cutBar.appendChild(list);
      if ((plan.skipped || []).length) {
        cutBar.appendChild(el("div", "", "No se cortan (" + plan.skipped.length + "):"));
        var skipped = el("ul", "svc-cut-list");
        plan.skipped.forEach(function (item) { skipped.appendChild(el("li", "", item.name + " — " + item.reason)); });
        cutBar.appendChild(skipped);
      }
    }
  }

  function loadCutPlan() {
    api("/api/servicios/corte").then(function (result) {
      if (!result || !result.ok || !result.enabled) { renderCutBar(null); return; }
      renderCutBar(result.plan);
    }).catch(function () { /* sin conexión: se conserva la barra */ });
  }

  function start() {
    api("/api/servicios/estado").then(function (result) {
      if (!result || !result.ok || !result.enabled) return;
      enabled = true;
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
      loadCuts();
      window.setInterval(loadCuts, 60000);
      if (result.mode === "cut") { loadCutPlan(); window.setInterval(loadCutPlan, 60000); }
    }).catch(function () { /* sin sesión o sin conexión: el botón no aparece */ });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
