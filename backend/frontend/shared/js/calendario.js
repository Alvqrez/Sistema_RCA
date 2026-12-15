// shared/js/calendario.js — Calendario de clases y pase de lista (docente y administración)
(function () {
  "use strict";
  soloPermitido("maestro", "administrador");

  const rol = localStorage.getItem("rol");
  const $ = (s) => document.querySelector(s);
  const ESTADO_TXT = { Presente: "Presente", Falta: "Falta", Justificada: "Justificada" };
  const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

  const st = {
    mes: null, // { y, m } (m: 0-11)
    hoy: null,
    grupos: [],
    clases: [],
    dia: null,
    detalle: null, // respuesta de /asistencia/clase
    claveClase: null, // { id_sesion } o { id_grupo, fecha, hora_inicio }
    timerCodigo: null,
    timerLista: null,
    codigo: null,
  };

  // ── API ──────────────────────────────────────────────────────────────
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

  // ── Fechas ───────────────────────────────────────────────────────────
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const fechaObj = (f) => new Date(f + "T12:00:00");
  function fechaLarga(f) {
    const t = fechaObj(f).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function etiquetaDia(f) {
    if (st.hoy && f === st.hoy.fecha) return "Hoy · " + fechaLarga(f);
    return fechaLarga(f);
  }

  // ── Estados visuales ─────────────────────────────────────────────────
  function pillClase(c) {
    if (c.estado === "Cancelada") return '<span class="badge">Cancelada</span>';
    if (c.momento === "en_curso") return '<span class="badge badge-info cal-envivo">En curso</span>';
    if (c.momento === "futura") return '<span class="badge">Próxima</span>';
    if (!c.lista_pasada && !c.id_sesion) return '<span class="badge badge-warning">Sin pase de lista</span>';
    return '<span class="badge badge-success">Terminada</span>';
  }

  // ── Mes ──────────────────────────────────────────────────────────────
  async function cargarMes() {
    const { y, m } = st.mes;
    const desde = iso(y, m, 1);
    const hasta = iso(y, m, new Date(y, m + 1, 0).getDate());
    $("#tituloMes").textContent = `${MESES[m].charAt(0).toUpperCase() + MESES[m].slice(1)} ${y}`;
    $("#calGrid").innerHTML = '<div class="cal-cargando"><span class="spinner"></span> Cargando clases…</div>';
    try {
      const idG = $("#filtroGrupo").value;
      const d = await api("GET", `/calendario?desde=${desde}&hasta=${hasta}${idG ? "&id_grupo=" + idG : ""}`);
      st.hoy = d.hoy;
      st.clases = d.clases;
      pintarMes();
      const sinHorario = st.grupos.filter((g) => !g.dias_clase || !g.hora_inicio);
      const nota = $("#calNota");
      if (sinHorario.length && (!idG || sinHorario.some((g) => String(g.id_grupo) === idG))) {
        nota.hidden = false;
        nota.innerHTML = `<iconify-icon icon="lucide:info"></iconify-icon> ${sinHorario.length === 1 ? "Un grupo no tiene" : sinHorario.length + " grupos no tienen"} horario registrado; la administración lo captura en Grupos. Puedes agregar clases sueltas desde el panel del día.`;
      } else nota.hidden = true;
    } catch (e) {
      $("#calGrid").innerHTML = `<div class="cal-cargando cal-error"><iconify-icon icon="lucide:wifi-off"></iconify-icon> ${esc(e.message)} <button class="btn btn-sm btn-outline" type="button" id="btnReintentar">Reintentar</button></div>`;
      $("#btnReintentar").addEventListener("click", cargarMes);
    }
  }

  function pintarMes() {
    const { y, m } = st.mes;
    const primero = new Date(y, m, 1);
    const offset = (primero.getDay() + 6) % 7; // lunes primero
    const diasMes = new Date(y, m + 1, 0).getDate();
    const celdas = [];
    for (let i = 0; i < offset; i++) celdas.push('<div class="cal-celda is-vacia" aria-hidden="true"></div>');
    for (let d = 1; d <= diasMes; d++) {
      const f = iso(y, m, d);
      const clases = st.clases.filter((c) => c.fecha === f);
      const activas = clases.filter((c) => c.estado !== "Cancelada");
      const chips = clases.slice(0, 3).map((c) =>
        `<span class="cal-chip${c.estado === "Cancelada" ? " is-cancelada" : ""}${c.momento === "en_curso" ? " is-envivo" : ""}"><b>${esc(c.nombre_grupo)}</b><small>${esc(c.hora_inicio)}${c.tema ? " · " + esc(c.tema) : ""}</small></span>`,
      ).join("");
      const mas = clases.length > 3 ? `<span class="cal-mas">+${clases.length - 3} más</span>` : "";
      celdas.push(
        `<button type="button" role="gridcell" class="cal-celda${f === st.hoy?.fecha ? " is-hoy" : ""}${f === st.dia ? " is-sel" : ""}" data-fecha="${f}" aria-label="${fechaLarga(f)}: ${activas.length} ${activas.length === 1 ? "clase" : "clases"}">
          <span class="cal-num">${d}</span>${chips}${mas}
        </button>`,
      );
    }
    $("#calGrid").innerHTML = celdas.join("");
  }

  // ── Panel del día ────────────────────────────────────────────────────
  function abrirDia(f, enfocar) {
    st.dia = f;
    st.claveClase = null;
    detenerTimers();
    document.querySelectorAll(".cal-celda.is-sel").forEach((c) => c.classList.remove("is-sel"));
    const celda = document.querySelector(`.cal-celda[data-fecha="${f}"]`);
    if (celda) celda.classList.add("is-sel");
    pintarDia();
    if (enfocar && window.innerWidth < 1100) $("#panelDia").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function pintarDia() {
    const f = st.dia;
    const clases = st.clases.filter((c) => c.fecha === f);
    const lista = clases.length
      ? clases.map((c, i) => `
        <li>
          <button type="button" class="cal-clase" data-i="${st.clases.indexOf(c)}">
            <span class="cal-clase-hora"><b>${esc(c.hora_inicio)}</b><small>${esc(c.hora_fin || "")}</small></span>
            <span class="cal-clase-txt">
              <b>${esc(c.nombre_grupo)} <span>· ${esc(c.materia)}</span></b>
              <small>${c.tema ? "Tema: " + esc(c.tema) : "Sin tema registrado"}</small>
              ${rol === "administrador" ? `<small>${esc(c.maestro)}</small>` : ""}
            </span>
            <span class="cal-clase-estado">${pillClase(c)}${c.id_sesion && c.estado !== "Cancelada" && c.momento !== "futura" ? `<small>${c.presentes + c.justificadas} de ${c.inscritos}</small>` : ""}</span>
            <iconify-icon icon="lucide:chevron-right" class="ql-arrow"></iconify-icon>
          </button>
        </li>`).join("")
      : "";
    $("#panelContenido").innerHTML = `
      <div class="cal-panel-head">
        <div>
          <p class="cal-panel-kicker">${f === st.hoy?.fecha ? "Hoy" : "Día seleccionado"}</p>
          <h2>${fechaLarga(f)}</h2>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btnReposicion"><iconify-icon icon="lucide:plus"></iconify-icon> Agregar clase</button>
      </div>
      ${clases.length ? `<ul class="cal-clases">${lista}</ul>` : `
        <div class="empty-state">
          <iconify-icon icon="lucide:calendar"></iconify-icon>
          <p>No hay clases este día. Si diste una reposición, agrégala para pasar lista.</p>
        </div>`}`;
    document.querySelectorAll(".cal-clase").forEach((b) =>
      b.addEventListener("click", () => {
        const c = st.clases[Number(b.dataset.i)];
        abrirClase(c.id_sesion ? { id_sesion: c.id_sesion } : { id_grupo: c.id_grupo, fecha: c.fecha, hora_inicio: c.hora_inicio });
      }),
    );
    $("#btnReposicion").addEventListener("click", abrirReposicion);
  }

  // ── Detalle de clase ─────────────────────────────────────────────────
  async function abrirClase(clave) {
    st.claveClase = clave;
    detenerTimers();
    $("#panelContenido").innerHTML = '<div class="cal-cargando"><span class="spinner"></span> Cargando clase…</div>';
    await recargarClase(true);
  }

  async function recargarClase(completo) {
    const c = st.claveClase;
    if (!c) return;
    const qs = c.id_sesion ? `id_sesion=${c.id_sesion}` : `id_grupo=${c.id_grupo}&fecha=${c.fecha}&hora_inicio=${c.hora_inicio}`;
    try {
      const d = await api("GET", `/clase?${qs}`);
      st.detalle = d;
      if (d.clase.id_sesion) st.claveClase = { id_sesion: d.clase.id_sesion };
      if (completo) pintarClase();
      else pintarLista();
      programarRefresco();
    } catch (e) {
      $("#panelContenido").innerHTML = `<div class="empty-state"><iconify-icon icon="lucide:alert-triangle"></iconify-icon><p>${esc(e.message)}</p></div>`;
    }
  }

  async function asegurarSesion() {
    const d = st.detalle;
    if (d.clase.id_sesion) return d.clase.id_sesion;
    const r = await api("POST", "/clase", {
      id_grupo: d.grupo.id_grupo, fecha: d.clase.fecha, hora_inicio: d.clase.hora_inicio, hora_fin: d.clase.hora_fin,
    });
    d.clase.id_sesion = r.id_sesion;
    st.claveClase = { id_sesion: r.id_sesion };
    return r.id_sesion;
  }

  function pintarClase() {
    const { grupo, clase, unidades } = st.detalle;
    const cancelada = clase.estado === "Cancelada";
    const momentoTxt = cancelada ? "Clase cancelada" : clase.momento === "en_curso" ? "En curso: los alumnos pueden registrarse" : clase.momento === "futura" ? `El registro abre a las ${clase.hora_inicio}` : "La clase terminó; el registro está cerrado";
    const opcionesLimite = ['<option value="">Sin límite</option>']
      .concat(Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}"${grupo.limite_faltas === i + 1 ? " selected" : ""}>${i + 1} ${i ? "faltas" : "falta"} por unidad</option>`))
      .join("");
    $("#panelContenido").innerHTML = `
      <button type="button" class="link-accion cal-volver" id="btnVolverDia"><iconify-icon icon="lucide:arrow-left"></iconify-icon> ${esc(fechaLarga(clase.fecha))}</button>
      <div class="cal-clase-cab">
        <div>
          <p class="cal-panel-kicker">${esc(clase.hora_inicio)}–${esc(clase.hora_fin || "")}${clase.origen === "Reposicion" ? " · Reposición" : ""}</p>
          <h2>${esc(grupo.nombre_grupo)} <span>· ${esc(grupo.materia)}</span></h2>
          ${rol === "administrador" ? `<p class="cal-panel-sub">${esc(grupo.maestro)}</p>` : ""}
        </div>
        ${pillClase({ ...clase, lista_pasada: Boolean(clase.id_sesion) })}
      </div>

      <div class="cal-campos">
        <div class="form-group">
          <label for="inpTema">Tema de la clase</label>
          <div class="cal-tema">
            <input type="text" id="inpTema" maxlength="200" placeholder="Ej. Modelo OSI y TCP/IP" value="${esc(clase.tema || "")}" />
            <button type="button" class="btn btn-outline btn-sm" id="btnGuardarTema">Guardar</button>
          </div>
        </div>
        <div class="form-group">
          <label for="selUnidad">Unidad</label>
          <select id="selUnidad"${unidades.length ? "" : " disabled"}>
            ${unidades.length ? unidades.map((u, i) => `<option value="${u.id_unidad}"${u.id_unidad === clase.id_unidad ? " selected" : ""}>Unidad ${i + 1} · ${esc(u.nombre_unidad)}</option>`).join("") : '<option value="">El grupo no tiene unidades configuradas</option>'}
          </select>
          <small>La asistencia de la unidad se usa en la actividad «Asistencia».</small>
        </div>
      </div>

      <div class="cal-qr" id="cajaQR">
        <div class="cal-qr-info">
          <p class="cal-qr-titulo"><iconify-icon icon="lucide:shield-check"></iconify-icon> Pase de lista con QR</p>
          <p class="cal-qr-estado${clase.momento === "en_curso" && !cancelada ? " is-abierto" : ""}">${momentoTxt}</p>
          ${cancelada ? "" : `<div class="cal-qr-acciones">
            <button type="button" class="btn btn-primary btn-sm" id="btnMostrarQR"><iconify-icon icon="mdi:numeric"></iconify-icon> ${clase.id_sesion ? "Actualizar código" : "Mostrar QR y código"}</button>
            <button type="button" class="btn btn-outline btn-sm" id="btnProyectar"${clase.id_sesion ? "" : " hidden"}><iconify-icon icon="mdi:presentation"></iconify-icon> Proyectar</button>
          </div>`}
        </div>
        <div class="cal-qr-vista" id="qrVista" hidden>
          <div class="cal-qr-img" id="qrImg"></div>
          <div class="cal-qr-codigo"><span>Código</span><b id="qrCodigo">——————</b><div class="qr-barra"><i id="qrBarra"></i></div></div>
        </div>
      </div>

      <div class="cal-lista-cab">
        <h3>Pase de lista</h3>
        <div class="cal-lista-acc">
          <select id="selLimite" class="sel-mini" aria-label="Límite de faltas">${opcionesLimite}</select>
          ${cancelada ? "" : '<button type="button" class="btn btn-outline btn-sm" id="btnTodosPresentes"><iconify-icon icon="lucide:check-circle"></iconify-icon> Faltantes presentes</button>'}
        </div>
      </div>
      <div class="cal-resumen" id="resumenLista"></div>
      <div id="listaAlumnos"></div>

      <div class="cal-pie">
        ${cancelada
          ? '<button type="button" class="btn btn-outline btn-sm" id="btnReactivar"><iconify-icon icon="lucide:rotate-ccw"></iconify-icon> Reactivar clase</button>'
          : '<button type="button" class="btn btn-danger-outline btn-sm" id="btnCancelarClase"><iconify-icon icon="lucide:calendar-x"></iconify-icon> Cancelar esta clase</button>'}
        ${clase.origen === "Reposicion" ? '<button type="button" class="btn btn-danger-outline btn-sm" id="btnEliminarClase"><iconify-icon icon="lucide:trash-2"></iconify-icon> Eliminar reposición</button>' : ""}
      </div>`;

    pintarLista();
    $("#btnVolverDia").addEventListener("click", () => { detenerTimers(); st.claveClase = null; cargarMes().then(() => abrirDia(st.dia)); });
    $("#btnGuardarTema").addEventListener("click", guardarTema);
    $("#inpTema").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); guardarTema(); } });
    $("#selUnidad").addEventListener("change", guardarUnidad);
    $("#selLimite").addEventListener("change", guardarLimite);
    const bQR = $("#btnMostrarQR"); if (bQR) bQR.addEventListener("click", mostrarQR);
    const bPr = $("#btnProyectar"); if (bPr) bPr.addEventListener("click", proyectar);
    const bTP = $("#btnTodosPresentes"); if (bTP) bTP.addEventListener("click", faltantesPresentes);
    const bCa = $("#btnCancelarClase"); if (bCa) bCa.addEventListener("click", () => cambiarEstadoClase("Cancelada"));
    const bRe = $("#btnReactivar"); if (bRe) bRe.addEventListener("click", () => cambiarEstadoClase("Programada"));
    const bEl = $("#btnEliminarClase"); if (bEl) bEl.addEventListener("click", eliminarReposicion);
    if (clase.id_sesion && !cancelada) mostrarQR();
  }

  function pintarLista() {
    const { alumnos, grupo, clase } = st.detalle;
    const cancelada = clase.estado === "Cancelada";
    const n = { Presente: 0, Justificada: 0, Falta: 0, sin: 0 };
    alumnos.forEach((a) => (a.estado ? n[a.estado]++ : n.sin++));
    $("#resumenLista").innerHTML = `
      <span class="badge badge-success">${n.Presente} ${n.Presente === 1 ? "presente" : "presentes"}</span>
      <span class="badge badge-info">${n.Justificada} ${n.Justificada === 1 ? "justificada" : "justificadas"}</span>
      <span class="badge badge-danger">${n.Falta} ${n.Falta === 1 ? "falta" : "faltas"}</span>
      ${n.sin ? `<span class="badge">${n.sin} sin registro</span>` : ""}
      ${clase.momento === "terminada" && clase.id_sesion ? '<span class="cal-nota-mini">Quien no se registró cuenta como falta.</span>' : ""}`;
    if (!alumnos.length) {
      $("#listaAlumnos").innerHTML = '<div class="empty-state"><iconify-icon icon="lucide:users"></iconify-icon><p>No hay alumnos inscritos en este grupo.</p></div>';
      return;
    }
    const limite = grupo.limite_faltas;
    $("#listaAlumnos").innerHTML = alumnos.map((a, i) => {
      const iniciales = a.nombre.split(" ").slice(0, 2).map((p) => p[0]).join("");
      const meta = [];
      if (a.hora_registro && !a.automatico) meta.push(`<span class="num">${esc(a.hora_registro)}</span>`);
      if (a.origen) meta.push(`<span class="badge">${a.origen === "QR" ? "QR" : a.origen === "Codigo" ? "Código" : a.origen === "Importado" ? "Importado" : "Manual"}</span>`);
      if (a.automatico) meta.push('<span class="badge">Automática</span>');
      if (limite && a.faltas_unidad > limite) meta.push(`<span class="badge badge-warning"><iconify-icon icon="lucide:alert-triangle"></iconify-icon> Supera el límite: ${a.faltas_unidad} faltas</span>`);
      else if (limite && a.faltas_unidad === limite) meta.push(`<span class="badge">En el límite: ${a.faltas_unidad} de ${limite}</span>`);
      return `
        <div class="pase">
          <div class="pase-alumno">
            <span class="avatar avatar-sm">${esc(iniciales)}</span>
            <span><b>${esc(a.nombre)}</b><small class="mono">${esc(a.no_control)}</small>${meta.length ? `<span class="pase-meta">${meta.join("")}</span>` : ""}</span>
          </div>
          <div class="pase-ops" role="group" aria-label="Asistencia de ${esc(a.nombre)}">
            ${["Presente", "Falta", "Justificada"].map((e) => `<button type="button" class="pase-op" data-i="${i}" data-estado="${e[0]}" data-valor="${e}" aria-pressed="${a.estado === e && !a.automatico}"${cancelada ? " disabled" : ""}>${RCAIconos.icono(e === "Presente" ? "presente" : e === "Falta" ? "falta" : "justificada")}${ESTADO_TXT[e]}</button>`).join("")}
          </div>
        </div>`;
    }).join("");
    document.querySelectorAll(".pase-op").forEach((b) => b.addEventListener("click", () => marcar(Number(b.dataset.i), b.dataset.valor)));
  }

  async function marcar(i, valor) {
    const a = st.detalle.alumnos[i];
    const nuevo = a.estado === valor && !a.automatico ? null : valor;
    try {
      const id = await asegurarSesion();
      await api("PUT", `/clase/${id}/lista`, { registros: [{ no_control: a.no_control, estado: nuevo }] });
      await recargarClase(false);
    } catch (e) { showToast(e.message, "error"); }
  }
  async function faltantesPresentes() {
    const faltantes = st.detalle.alumnos.filter((a) => !a.estado || a.automatico);
    if (!faltantes.length) return showToast("Todos los alumnos ya tienen registro", "info");
    try {
      const id = await asegurarSesion();
      await api("PUT", `/clase/${id}/lista`, { registros: faltantes.map((a) => ({ no_control: a.no_control, estado: "Presente" })) });
      showToast(`${faltantes.length} ${faltantes.length === 1 ? "alumno marcado" : "alumnos marcados"} como presentes`, "success");
      await recargarClase(false);
    } catch (e) { showToast(e.message, "error"); }
  }
  async function guardarTema() {
    try {
      const id = await asegurarSesion();
      await api("PUT", `/clase/${id}`, { tema: $("#inpTema").value });
      showToast("Tema guardado", "success");
      actualizarEnMes();
    } catch (e) { showToast(e.message, "error"); }
  }
  async function guardarUnidad() {
    try {
      const id = await asegurarSesion();
      await api("PUT", `/clase/${id}`, { id_unidad: $("#selUnidad").value || null });
      showToast("Unidad actualizada", "success");
      await recargarClase(false);
    } catch (e) { showToast(e.message, "error"); }
  }
  async function guardarLimite() {
    try {
      await api("PUT", `/grupo/${st.detalle.grupo.id_grupo}/limite`, { limite_faltas: $("#selLimite").value || null });
      st.detalle.grupo.limite_faltas = $("#selLimite").value ? Number($("#selLimite").value) : null;
      showToast("Límite de faltas actualizado", "success");
      pintarLista();
    } catch (e) { showToast(e.message, "error"); }
  }
  async function cambiarEstadoClase(estado) {
    try {
      const id = await asegurarSesion();
      await api("PUT", `/clase/${id}`, { estado });
      showToast(estado === "Cancelada" ? "Clase cancelada" : "Clase reactivada", "success");
      detenerTimers();
      await recargarClase(true);
      actualizarEnMes();
    } catch (e) { showToast(e.message, "error"); }
  }
  async function eliminarReposicion() {
    try {
      await api("DELETE", `/clase/${st.detalle.clase.id_sesion}`);
      showToast("Reposición eliminada", "success");
      detenerTimers();
      st.claveClase = null;
      await cargarMes();
      abrirDia(st.dia);
    } catch (e) { showToast(e.message, "error"); }
  }
  async function actualizarEnMes() {
    const dia = st.dia;
    await cargarMes();
    st.dia = dia;
    document.querySelector(`.cal-celda[data-fecha="${dia}"]`)?.classList.add("is-sel");
  }

  // ── QR y código rotativo ─────────────────────────────────────────────
  function urlRegistro(id, codigo) {
    const base = window.location.origin + window.location.pathname.replace(/\/shared\/pages\/calendario\.html$/, "");
    return `${base}/alumno/pages/registrar_asistencia.html?s=${id}&c=${codigo}`;
  }
  function svgQR(texto) {
    const qr = qrcode(0, "M");
    qr.addData(texto);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }
  async function mostrarQR() {
    try {
      const id = await asegurarSesion();
      const d = await api("GET", `/clase/${id}/codigo`);
      st.codigo = { ...d, recibido: Date.now(), id };
      $("#qrVista").hidden = false;
      const bPr = $("#btnProyectar"); if (bPr) bPr.hidden = false;
      const bQR = $("#btnMostrarQR"); if (bQR) bQR.innerHTML = RCAIconos.icono("refrescar") + " Actualizar código";
      pintarCodigo();
      clearTimeout(st.timerCodigo);
      st.timerCodigo = setTimeout(mostrarQR, d.segundos_restantes * 1000 + 300);
      if (!st.timerBarra) st.timerBarra = setInterval(pintarBarra, 250);
    } catch (e) { showToast(e.message, "error"); }
  }
  function pintarCodigo() {
    const c = st.codigo;
    if (!c) return;
    const txt = c.codigo.slice(0, 3) + " " + c.codigo.slice(3);
    const svg = svgQR(urlRegistro(c.id, c.codigo));
    if ($("#qrImg")) { $("#qrImg").innerHTML = svg; $("#qrCodigo").textContent = txt; }
    if (!$("#qrProyeccion").hidden) { $("#qrProyImg").innerHTML = svg; $("#qrProyCodigo").textContent = txt; }
    pintarBarra();
  }
  function pintarBarra() {
    const c = st.codigo;
    if (!c) return;
    const restante = Math.max(0, c.segundos_restantes - (Date.now() - c.recibido) / 1000);
    const p = Math.min(1, restante / 30);
    ["#qrBarra", "#qrProyBarra"].forEach((s) => { const el = $(s); if (el) el.style.transform = `scaleX(${p})`; });
  }
  function proyectar() {
    const { grupo, clase } = st.detalle;
    $("#qrProyTitulo").textContent = `${grupo.nombre_grupo} · ${grupo.materia} · ${clase.hora_inicio}–${clase.hora_fin}`;
    $("#qrProyTema").textContent = clase.tema ? `Tema: ${clase.tema}` : fechaLarga(clase.fecha);
    $("#qrProyeccion").hidden = false;
    document.body.classList.add("con-proyeccion");
    pintarCodigo();
    $("#btnCerrarProyeccion").focus();
  }
  function cerrarProyeccion() {
    $("#qrProyeccion").hidden = true;
    document.body.classList.remove("con-proyeccion");
  }

  function programarRefresco() {
    clearTimeout(st.timerLista);
    const c = st.detalle && st.detalle.clase;
    if (c && c.id_sesion && c.momento === "en_curso" && c.estado !== "Cancelada") {
      st.timerLista = setTimeout(() => recargarClase(false), 8000);
    }
  }
  function detenerTimers() {
    clearTimeout(st.timerCodigo); clearTimeout(st.timerLista); clearInterval(st.timerBarra);
    st.timerCodigo = st.timerLista = st.timerBarra = null;
    st.codigo = null;
    cerrarProyeccion();
  }

  // ── Reposición ───────────────────────────────────────────────────────
  function abrirReposicion() {
    $("#reposFecha").textContent = fechaLarga(st.dia);
    const sel = $("#reposGrupo");
    sel.innerHTML = st.grupos.filter((g) => g.estatus === "Activo").map((g) => `<option value="${g.id_grupo}" data-hi="${g.hora_inicio || ""}" data-hf="${g.hora_fin || ""}">${esc(g.nombre_grupo)} · ${esc(g.nombre_materia)}</option>`).join("");
    const idF = $("#filtroGrupo").value;
    if (idF) sel.value = idF;
    const rellenar = () => { const o = sel.selectedOptions[0]; if (!o) return; $("#reposInicio").value = o.dataset.hi || ""; $("#reposFin").value = o.dataset.hf || ""; };
    sel.onchange = rellenar;
    rellenar();
    $("#reposError").hidden = true;
    $("#modalReposicion").classList.add("visible");
  }
  async function guardarReposicion() {
    const err = $("#reposError");
    err.hidden = true;
    const hi = $("#reposInicio").value, hf = $("#reposFin").value;
    if (!$("#reposGrupo").value || !hi || !hf) { err.textContent = "Elige el grupo y las horas de inicio y fin."; err.hidden = false; return; }
    if (hf <= hi) { err.textContent = "La hora de fin debe ser posterior a la de inicio."; err.hidden = false; return; }
    try {
      const r = await api("POST", "/clase", { id_grupo: $("#reposGrupo").value, fecha: st.dia, hora_inicio: hi, hora_fin: hf, reposicion: true });
      $("#modalReposicion").classList.remove("visible");
      showToast("Clase agregada", "success");
      await actualizarEnMes();
      abrirClase({ id_sesion: r.id_sesion });
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  }

  // ── Importar lo guardado en este navegador (páginas anteriores) ─────
  async function importarNavegador() {
    if (rol !== "maestro") return;
    const porGrupo = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const m = /^asist_(\d+)_([A-Za-z0-9]+)$/.exec(k || "");
      if (!m || localStorage.getItem(`asist_importado_${m[1]}`)) continue;
      let datos = {};
      try { datos = JSON.parse(localStorage.getItem(k)) || {}; } catch { continue; }
      Object.entries(datos).forEach(([fecha, estado]) => {
        (porGrupo[m[1]] = porGrupo[m[1]] || []).push({ no_control: m[2], fecha, estado });
      });
    }
    let total = 0;
    for (const [idG, registros] of Object.entries(porGrupo)) {
      try {
        const r = await api("POST", "/importar", { id_grupo: Number(idG), registros });
        localStorage.setItem(`asist_importado_${idG}`, new Date().toISOString());
        total += r.importados;
      } catch (e) { /* grupo ajeno o inexistente: se ignora */ }
    }
    if (total) showToast(`Se importaron ${total} registros de asistencia guardados en este navegador`, "success");
  }

  // ── Inicio ───────────────────────────────────────────────────────────
  async function iniciar() {
    try {
      st.grupos = await api("GET", "/grupos");
    } catch (e) { st.grupos = []; }
    const sel = $("#filtroGrupo");
    const vigentes = st.grupos.filter((g) => g.estatus === "Activo");
    sel.innerHTML = `<option value="">${rol === "administrador" ? "Todos los grupos" : "Todos mis grupos"}</option>` +
      vigentes.map((g) => `<option value="${g.id_grupo}">${esc(g.nombre_grupo)} · ${esc(g.nombre_materia)}${rol === "administrador" ? " · " + esc(g.nombre_maestro) : ""}</option>`).join("");
    const params = new URLSearchParams(location.search);
    if (params.get("grupo")) sel.value = params.get("grupo");
    sel.addEventListener("change", async () => { detenerTimers(); st.claveClase = null; await cargarMes(); abrirDia(st.dia); });

    await importarNavegador();
    const hoy = new Date();
    st.mes = { y: hoy.getFullYear(), m: hoy.getMonth() };
    await cargarMes();
    const f = st.hoy ? st.hoy.fecha : iso(st.mes.y, st.mes.m, hoy.getDate());
    abrirDia(f);

    $("#calGrid").addEventListener("click", (e) => { const c = e.target.closest(".cal-celda[data-fecha]"); if (c) abrirDia(c.dataset.fecha, true); });
    $("#btnMesAnt").addEventListener("click", () => moverMes(-1));
    $("#btnMesSig").addEventListener("click", () => moverMes(1));
    $("#btnHoy").addEventListener("click", async () => { const h = fechaObj(st.hoy.fecha); st.mes = { y: h.getFullYear(), m: h.getMonth() }; await cargarMes(); abrirDia(st.hoy.fecha, true); });
    $("#btnCerrarProyeccion").addEventListener("click", cerrarProyeccion);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#qrProyeccion").hidden) cerrarProyeccion(); });
    document.querySelectorAll("[data-cerrar]").forEach((b) => b.addEventListener("click", () => $("#" + b.dataset.cerrar).classList.remove("visible")));
    $("#btnGuardarReposicion").addEventListener("click", guardarReposicion);
  }
  async function moverMes(n) {
    let { y, m } = st.mes;
    m += n;
    if (m < 0) { m = 11; y--; }
    if (m > 11) { m = 0; y++; }
    st.mes = { y, m };
    detenerTimers();
    st.claveClase = null;
    await cargarMes();
    const primero = st.clases.length ? st.clases[0].fecha : iso(y, m, 1);
    abrirDia(st.hoy && st.hoy.fecha.startsWith(iso(y, m, 1).slice(0, 7)) ? st.hoy.fecha : primero);
  }

  iniciar();
})();
