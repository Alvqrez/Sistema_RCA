// frontend/admin/js/nodo.js
// Conexión con NODO: estado de la alta automática y altas por revisar (nodo_pendiente).

(function () {
  if (localStorage.getItem("rol") !== "administrador")
    window.location.href = "../../shared/pages/login.html";
})();

const tk = () => localStorage.getItem("token");
const MOTIVOS = {
  carrera: "Carrera sin coincidencia",
  conflicto: "Ya vinculado a otra cuenta",
  sin_control: "Número de control inválido",
};
let estado = null;

function toast(msg, tipo = "success") {
  const c = document.getElementById("toast-container");
  if (!c) return;
  const t = document.createElement("div");
  t.className = `toast toast-${tipo}`;
  t.innerHTML = `<iconify-icon icon="${tipo === "error" ? "lucide:x-circle" : "lucide:check-circle"}"></iconify-icon>${esc(msg)}`;
  c.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

async function api(path, opciones = {}) {
  const res = await fetch(`${API_URL}/api/nodo${path}`, {
    ...opciones,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tk()}` },
  });
  if (res.status === 401 || res.status === 403) {
    window.location.href = "../../shared/pages/login.html";
    throw new Error("Sesión vencida");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Error del servidor");
  return data;
}

const fecha = (iso) =>
  iso ? new Date(iso).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "nunca";

async function cargar() {
  try {
    estado = await api("/estado");
  } catch (e) {
    document.getElementById("tablaBody").innerHTML =
      `<tr><td colspan="4" style="text-align:center;padding:30px;color:var(--danger,#ef4444)">${esc(e.message)}</td></tr>`;
    return;
  }
  document.getElementById("statEstado").textContent = estado.activo ? "Conectado" : "Sin configurar";
  document.getElementById("statUltima").textContent = `Última sincronización: ${fecha(estado.ultima_sync)}`;
  document.getElementById("statCreadas").textContent = estado.creadas;
  document.getElementById("statVinculados").textContent = estado.vinculados;
  document.getElementById("statPendientes").textContent = estado.pendientes.length;
  document.getElementById("btnSincronizar").disabled = !estado.activo;

  const aviso = document.getElementById("avisoError");
  if (!estado.activo) {
    aviso.hidden = false;
    aviso.textContent = "Falta configurar NODO_API_URL, NODO_APP_URL, NODO_CLIENT_ID, NODO_CLIENT_SECRET y NODO_REDIRECT_URI en el .env del servidor.";
  } else if (estado.ultimo_error) {
    aviso.hidden = false;
    aviso.textContent = `La última sincronización falló: ${estado.ultimo_error}`;
  } else aviso.hidden = true;

  const opcionesCarrera = estado.carreras
    .map((c) => `<option value="${esc(c.id_carrera)}">${esc(c.nombre_carrera)}</option>`)
    .join("");
  const filas = estado.pendientes.map((p) => {
    const acciones = [];
    if (p.motivo === "carrera")
      acciones.push(`<select data-carrera="${esc(p.nodo_id)}" aria-label="Carrera para ${esc(p.nombre)}"><option value="">Elige su carrera…</option>${opcionesCarrera}</select>`);
    if (p.motivo === "carrera")
      acciones.push(`<button class="btn btn-primary btn-sm" data-aprobar="${esc(p.nodo_id)}">Dar de alta</button>`);
    acciones.push(`<button class="btn btn-ghost btn-sm" data-descartar="${esc(p.nodo_id)}">Descartar</button>`);
    return `<tr>
      <td><b>${esc(p.nombre)}</b><small>${esc(p.correo || "")}${p.carrera ? ` · ${esc(p.carrera)}` : ""}</small></td>
      <td class="nodo-mono">${esc(p.no_control || "—")}</td>
      <td><span class="nodo-motivo m-${esc(p.motivo)}">${esc(MOTIVOS[p.motivo] || p.motivo)}</span><small>${esc(p.detalle || "")} · ${fecha(p.fecha)}</small></td>
      <td><div class="nodo-acciones">${acciones.join("")}</div></td>
    </tr>`;
  });
  document.getElementById("tablaBody").innerHTML = filas.length
    ? filas.join("")
    : `<tr><td colspan="4" style="text-align:center;padding:30px;color:var(--text-muted)">Nada por revisar: todas las cuentas de NODO se dieron de alta solas.</td></tr>`;
}

async function sincronizar() {
  const btn = document.getElementById("btnSincronizar");
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  try {
    const r = await api("/sincronizar", { method: "POST" });
    toast(r.revisadas
      ? `Listo: ${r.creadas} creados, ${r.vinculadas} vinculados, ${r.pendientes} por revisar (de ${r.revisadas} cuentas nuevas).`
      : "Listo: no hay cuentas nuevas en NODO.");
  } catch (e) {
    toast(e.message, "error");
  } finally {
    btn.removeAttribute("aria-busy");
    await cargar();
  }
}

document.getElementById("tablaBody").addEventListener("click", async (e) => {
  const aprobar = e.target.closest("[data-aprobar]");
  const descartar = e.target.closest("[data-descartar]");
  if (!aprobar && !descartar) return;
  const id = (aprobar || descartar).dataset.aprobar || (aprobar || descartar).dataset.descartar;
  const p = estado.pendientes.find((x) => x.nodo_id === id);
  try {
    if (aprobar) {
      const sel = document.querySelector(`[data-carrera="${CSS.escape(id)}"]`);
      if (sel && !sel.value) return toast("Elige su carrera primero.", "error");
      aprobar.disabled = true;
      const r = await api(`/pendientes/${encodeURIComponent(id)}/aprobar`, { method: "POST", body: JSON.stringify({ id_carrera: sel ? sel.value : null }) });
      toast(r.estado === "vinculado" ? `${p.nombre} quedó vinculado a su alumno.` : `${p.nombre} quedó dado de alta.`);
    } else {
      if (!confirm(`¿Descartar a ${p.nombre}? Si vuelve a entrar con NODO, aparecerá de nuevo.`)) return;
      await api(`/pendientes/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("Descartado.");
    }
  } catch (err) {
    toast(err.message, "error");
  }
  await cargar();
});

document.getElementById("btnSincronizar").addEventListener("click", sincronizar);
document.addEventListener("DOMContentLoaded", cargar);
