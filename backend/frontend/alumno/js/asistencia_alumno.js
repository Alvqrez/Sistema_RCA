// alumno/js/asistencia_alumno.js — Clases de hoy, registro de asistencia e historial
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  let claseSel = null;

  async function api(metodo, ruta, cuerpo) {
    const r = await fetch(`${API_URL}/api/asistencia${ruta}`, {
      method: metodo,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("token")}` },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "No se pudo completar la acción");
    return d;
  }
  const fechaLarga = (f) => {
    const t = new Date(f + "T12:00:00").toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" });
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const pillEstado = (e) =>
    e === "Presente" ? '<span class="badge badge-success">Presente</span>'
      : e === "Justificada" ? '<span class="badge badge-info">Justificada</span>'
        : e === "Falta" ? '<span class="badge badge-danger">Falta</span>'
          : '<span class="badge">Sin registro</span>';

  // ── Clases de hoy ────────────────────────────────────────────────────
  async function cargarHoy() {
    const caja = $("#asisHoy");
    try {
      const d = await api("GET", "/alumno/hoy");
      $("#asisHoyFecha").textContent = fechaLarga(d.hoy.fecha);
      if (!d.clases.length) {
        caja.innerHTML = '<div class="empty-state"><iconify-icon icon="lucide:calendar"></iconify-icon><p>Hoy no tienes clases programadas.</p></div>';
        return;
      }
      caja.innerHTML = `<div class="asis-hoy">${d.clases.map((c, i) => {
        let estado;
        if (c.estado_clase === "Cancelada") estado = '<span class="badge">Cancelada</span>';
        else if (c.mi_estado) estado = pillEstado(c.mi_estado) + (c.hora_registro ? ` <small class="num">${esc(c.hora_registro)}</small>` : "");
        else if (c.momento === "en_curso") estado = '<span class="badge badge-info cal-envivo">En curso</span>';
        else if (c.momento === "futura") estado = '<span class="badge">Próxima</span>';
        else estado = '<span class="badge">Sin pase de lista</span>';
        return `
          <div class="asis-clase${c.momento === "en_curso" && c.estado_clase !== "Cancelada" ? " is-envivo" : ""}">
            <div class="asis-clase-cab">
              <span><b>${esc(c.materia)}</b><small>${esc(c.nombre_grupo)} · ${esc(c.hora_inicio)}–${esc(c.hora_fin)}</small></span>
              <span>${estado}</span>
            </div>
            ${c.tema ? `<small class="t-muted">Tema: ${esc(c.tema)}</small>` : ""}
            ${c.momento === "en_curso" && c.estado_clase !== "Cancelada" && !c.mi_estado
              ? `<button type="button" class="btn btn-primary btn-sm" data-i="${i}"><iconify-icon icon="lucide:check-circle"></iconify-icon> Registrar asistencia</button>`
              : ""}
          </div>`;
      }).join("")}</div>`;
      caja.querySelectorAll("button[data-i]").forEach((b) => b.addEventListener("click", () => abrirRegistro(d.clases[Number(b.dataset.i)])));
    } catch (e) {
      caja.innerHTML = `<div class="empty-state"><iconify-icon icon="lucide:wifi-off"></iconify-icon><p>${esc(e.message)}</p></div>`;
    }
  }

  function abrirRegistro(c) {
    claseSel = c;
    $("#regAsisClase").textContent = `${c.materia} · ${c.nombre_grupo} · ${c.hora_inicio}–${c.hora_fin}`;
    $("#inpCodigoAsis").value = "";
    $("#regAsisError").hidden = true;
    $("#modalRegistrarAsistencia").classList.add("visible");
    setTimeout(() => $("#inpCodigoAsis").focus(), 80);
  }
  function cerrarRegistro() { $("#modalRegistrarAsistencia").classList.remove("visible"); }

  async function enviarRegistro() {
    const codigo = $("#inpCodigoAsis").value.replace(/\D/g, "");
    const err = $("#regAsisError");
    err.hidden = true;
    if (codigo.length !== 6) { err.textContent = "Escribe los 6 dígitos del código."; err.hidden = false; return; }
    const btn = $("#btnEnviarRegAsis");
    btn.disabled = true;
    try {
      const cuerpo = claseSel.id_sesion ? { id_sesion: claseSel.id_sesion, codigo } : { id_grupo: claseSel.id_grupo, codigo };
      const r = await api("POST", "/registrar", cuerpo);
      cerrarRegistro();
      showToast(r.ya_registrado ? "Ya tenías registrada tu asistencia" : "Asistencia registrada", "success");
      cargarHoy();
      cargarHistorial();
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally { btn.disabled = false; }
  }

  // ── Historial ────────────────────────────────────────────────────────
  async function cargarHistorial() {
    const caja = $("#asisHistorial");
    try {
      const d = await api("GET", "/alumno/historial");
      const mats = d.materias.filter((m) => m.clases.length);
      if (!mats.length) {
        caja.innerHTML = '<div class="empty-state"><iconify-icon icon="lucide:clipboard-check"></iconify-icon><p>Aún no hay pases de lista registrados en tus materias de este periodo.</p></div>';
        return;
      }
      caja.innerHTML = mats.map((m, i) => {
        const pct = m.porcentaje;
        const tono = pct === null ? "" : pct >= 80 ? " barra-ok" : pct >= 60 ? " barra-aviso" : " barra-bad";
        return `
          <div class="asis-mat">
            <div class="asis-mat-cab" data-i="${i}" role="button" tabindex="0" aria-expanded="false">
              <span><b>${esc(m.materia)}</b><small>${esc(m.nombre_grupo)} · ${m.asistencias} de ${m.total} clases · ${m.faltas} ${m.faltas === 1 ? "falta" : "faltas"}</small></span>
              <span class="asis-pct">${pct === null ? "—" : pct.toFixed(1).replace(/\.0$/, "") + " %"}</span>
              <span class="barra${tono}"><i style="--p:${pct === null ? 0 : pct / 100}"></i></span>
            </div>
            <ul class="asis-detalle" hidden>
              ${m.clases.map((c) => `
                <li>
                  <span class="num">${new Date(c.fecha + "T12:00:00").toLocaleDateString("es-MX", { day: "numeric", month: "short" })} · ${esc(c.hora_inicio)}</span>
                  <span>${c.tema ? esc(c.tema) : '<span class="t-subtle">Sin tema</span>'}${c.unidad ? ` <small class="t-subtle">· ${esc(c.unidad)}</small>` : ""}</span>
                  <span>${c.momento === "en_curso" && !c.estado ? '<span class="badge badge-info">En curso</span>' : pillEstado(c.estado)}</span>
                </li>`).join("")}
            </ul>
          </div>`;
      }).join("");
      caja.querySelectorAll(".asis-mat-cab").forEach((cab) => {
        const alternar = () => {
          const ul = cab.nextElementSibling;
          ul.hidden = !ul.hidden;
          cab.setAttribute("aria-expanded", String(!ul.hidden));
        };
        cab.addEventListener("click", alternar);
        cab.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); alternar(); } });
      });
    } catch (e) {
      caja.innerHTML = `<div class="empty-state"><iconify-icon icon="lucide:wifi-off"></iconify-icon><p>${esc(e.message)}</p></div>`;
    }
  }

  // ── Registro pendiente (llegó por QR antes de iniciar sesión) ───────
  async function registroPendiente() {
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem("asistencia_pendiente") || "null"); } catch { p = null; }
    if (!p) return;
    sessionStorage.removeItem("asistencia_pendiente");
    if (Date.now() - p.t > 3 * 60 * 1000) return showToast("El código del QR expiró; escanéalo de nuevo o escribe el código.", "error");
    try {
      const r = await api("POST", "/registrar", { id_sesion: p.s, codigo: p.c, via: "qr" });
      showToast(r.ya_registrado ? "Ya tenías registrada tu asistencia" : "Asistencia registrada con el QR", "success");
    } catch (e) { showToast(e.message, "error"); }
  }

  $("#btnEnviarRegAsis").addEventListener("click", enviarRegistro);
  $("#btnCancelarRegAsis").addEventListener("click", cerrarRegistro);
  $("#btnCerrarRegAsis").addEventListener("click", cerrarRegistro);
  $("#inpCodigoAsis").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); enviarRegistro(); } });

  (async () => {
    await registroPendiente();
    cargarHoy();
    cargarHistorial();
    setInterval(cargarHoy, 60000);
  })();
})();
