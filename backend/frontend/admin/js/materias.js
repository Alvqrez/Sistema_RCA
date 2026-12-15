soloPermitido("administrador");

function toast(msg, tipo = "success") {
  const c = document.getElementById("toast-container");
  if (!c) return;
  const t = document.createElement("div");
  t.className = `rca-toast rca-toast-${tipo === "error" ? "error" : tipo === "info" ? "warning" : "success"}`;
  t.textContent = msg;
  c.appendChild(t);
  requestAnimationFrame(() => t.classList.add("visible"));
  setTimeout(() => { t.classList.remove("visible"); setTimeout(() => t.remove(), 400); }, 3500);
}

let materiaEditando = null;
let carrerasDisponibles = []; // catálogo completo de carreras
let carrerasPendientes = []; // carreras a vincular al guardar (nuevas)
let carrerasEliminar = []; // carreras a desvincular al guardar
let todasMaterias = []; // caché para filtrado

const form = document.getElementById("formMateria");
const tabla = document.getElementById("tablaMaterias");

// ── Inicialización ────────────────────────────────────────────────────────
(async () => {
  await cargarCarrerasCatalogo();
  await cargarMaterias();
})();

async function cargarCarrerasCatalogo() {
  const token = localStorage.getItem("token");
  try {
    const r = await fetch(`${API_URL}/api/carreras?soloAceptadas=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    carrerasDisponibles = await r.json();
    const sel = document.getElementById("selCarrera");
    if (!sel) return;
    sel.innerHTML = '<option value="">-- Selecciona --</option>';
    carrerasDisponibles.forEach((c) => {
      sel.innerHTML += `<option value="${c.id_carrera}">${c.nombre_carrera} (${c.id_carrera})</option>`;
    });
  } catch {}
}

// ── Tabla de materias ──────────────────────────────────────────────────────
function abrirModalMateria() {
  document.getElementById("modalMateria").classList.add("visible");
}

function cerrarModalMateria() {
  document.getElementById("modalMateria").classList.remove("visible");
  cancelarEdicion();
}

async function cargarMaterias() {
  const token = localStorage.getItem("token");
  const response = await fetch(`${API_URL}/api/materias`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 401 || response.status === 403) {
    window.location.href = "../../shared/pages/login.html";
    return;
  }
  todasMaterias = await response.json();
  // Poblar filtro de carreras
  const filtroCarrera = document.getElementById("filtroCarreraMateria");
  if (filtroCarrera) {
    const carrerasEnUso = new Map();
    todasMaterias.forEach((m) => {
      (m.carreras || []).forEach((c) => {
        if (!carrerasEnUso.has(c.id_carrera))
          carrerasEnUso.set(c.id_carrera, c.nombre_carrera || c.id_carrera);
      });
    });
    filtroCarrera.innerHTML = '<option value="">Todas las carreras</option>';
    [...carrerasEnUso.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .forEach(([id, nombre]) => {
        filtroCarrera.innerHTML += `<option value="${id}">${id} — ${nombre}</option>`;
      });
  }
  filtrarMaterias();
}

function filtrarMaterias() {
  const q = (
    document.getElementById("filtroNombreMateria")?.value || ""
  ).toLowerCase();
  const carrera = document.getElementById("filtroCarreraMateria")?.value || "";
  let lista = todasMaterias;
  if (q)
    lista = lista.filter(
      (m) =>
        m.clave_materia.toLowerCase().includes(q) ||
        m.nombre_materia.toLowerCase().includes(q)
    );
  if (carrera)
    lista = lista.filter((m) =>
      (m.carreras || []).some((c) => c.id_carrera === carrera)
    );
  renderTablaMaterias(lista);
}

function renderTablaMaterias(materias) {
  tabla.innerHTML = "";
  if (!materias.length) {
    tabla.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:20px;">Sin materias encontradas</td></tr>`;
    return;
  }
  const rol = localStorage.getItem("rol");
  materias.forEach((m) => {
    const carrerasBadges =
      (m.carreras || [])
        .map(
          (c) =>
            `<span class="badge-unidad" title="Semestre ${c.semestre || "?"}" style="font-size:.7rem">${c.id_carrera}</span>`
        )
        .join(" ") ||
      '<span style="color:var(--text-muted);font-size:.8rem">—</span>';

    tabla.innerHTML += `
      <tr>
        <td>${m.clave_materia}</td>
        <td>${m.nombre_materia}</td>
        <td>${carrerasBadges}</td>
        <td>${m.no_unidades}</td>
        <td style="text-align:center">
          ${
            rol === "administrador"
              ? `<div class="table-actions" style="justify-content:center"><button class="btn-icon" title="Editar" onclick="editarMateria('${m.clave_materia}')"><iconify-icon icon="lucide:pencil"></iconify-icon></button><button class="btn-icon btn-del" title="Eliminar" onclick="eliminarMateria('${m.clave_materia}')"><iconify-icon icon="lucide:trash-2"></iconify-icon></button></div>`
              : "—"
          }
        </td>
      </tr>`;
  });
}

// ── Chips de carreras en el modal ─────────────────────────────────────────
let carrerasActuales = [];

function renderChips() {
  const wrap = document.getElementById("carrerasChips");
  if (!wrap) return;
  const todas = [...carrerasActuales, ...carrerasPendientes];
  if (!todas.length) {
    wrap.innerHTML = `<span style="font-size:.78rem;color:var(--text-muted)">Sin carreras vinculadas</span>`;
    return;
  }
  wrap.innerHTML = todas
    .map(
      (c) => `
    <span style="display:inline-flex;align-items:center;gap:5px;background:var(--primary-light,rgba(37,99,235,.1));
                 color:var(--primary);border:1px solid var(--primary);border-radius:99px;
                 padding:2px 10px;font-size:.78rem;font-weight:600">
      ${c.id_carrera} · Sem ${c.semestre || 1}
      <button type="button" onclick="quitarCarrera('${c.id_carrera}')"
        style="background:none;border:none;cursor:pointer;color:var(--primary);font-size:.85rem;padding:0;line-height:1"><iconify-icon icon="lucide:x"></iconify-icon></button>
    </span>
  `
    )
    .join("");
}

function agregarCarreraLocal() {
  const sel = document.getElementById("selCarrera");
  const semInput = document.getElementById("selSemestre");
  const id = sel.value;
  if (!id) {
    mostrarMensaje("Selecciona una carrera primero", "error");
    return;
  }

  const yaEsta = [...carrerasActuales, ...carrerasPendientes].some(
    (c) => c.id_carrera === id
  );
  if (yaEsta) {
    mostrarMensaje("Esa carrera ya está vinculada", "error");
    return;
  }

  const carrera = carrerasDisponibles.find((c) => c.id_carrera === id);
  const semestre = parseInt(semInput.value) || 1;

  carrerasEliminar = carrerasEliminar.filter((x) => x !== id);
  carrerasPendientes.push({
    id_carrera: id,
    nombre_carrera: carrera?.nombre_carrera || id,
    semestre,
  });

  sel.value = "";
  semInput.value = "1";
  renderChips();
}

function quitarCarrera(id_carrera) {
  const eraActual = carrerasActuales.some((c) => c.id_carrera === id_carrera);
  if (eraActual) carrerasEliminar.push(id_carrera);
  carrerasActuales = carrerasActuales.filter(
    (c) => c.id_carrera !== id_carrera
  );
  carrerasPendientes = carrerasPendientes.filter(
    (c) => c.id_carrera !== id_carrera
  );
  renderChips();
}

// ── Guardar materia + carreras ─────────────────────────────────────────────
form.addEventListener("submit", async function (e) {
  e.preventDefault();
  const token = localStorage.getItem("token");

  const materia = {
    clave_materia: document.getElementById("claveMateria").value.trim(),
    nombre_materia: document.getElementById("nombreMateria").value.trim(),
    no_unidades: parseInt(document.getElementById("noUnidades").value) || 0,
    clave_grupo: document.getElementById("claveGrupo").value.trim(),
  };

  if (!materia.nombre_materia) {
    mostrarMensaje("El nombre de la materia es requerido.", "error");
    return;
  }

  let url = `${API_URL}/api/materias`;
  let method = "POST";
  if (materiaEditando) {
    url = `${API_URL}/api/materias/${materiaEditando}`;
    method = "PUT";
    delete materia.clave_materia;
  } else {
    if (!materia.clave_materia) {
      mostrarMensaje("La clave es requerida.", "error");
      return;
    }
  }

  try {
    const r = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(materia),
    });
    const data = await r.json();
    if (!data.success) {
      mostrarMensaje(data.error || "Error al guardar.", "error");
      return;
    }

    const clave = materiaEditando || materia.clave_materia;

    for (const c of carrerasEliminar) {
      await fetch(`${API_URL}/api/materias/${clave}/carreras/${c}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
    }
    for (const c of carrerasPendientes) {
      await fetch(`${API_URL}/api/materias/${clave}/carreras`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          id_carrera: c.id_carrera,
          semestre: c.semestre,
        }),
      });
    }

    mostrarMensaje(data.mensaje || "Guardado correctamente.", "ok");
    cerrarModalMateria();
    await cargarMaterias();
  } catch {
    mostrarMensaje("Error de conexión con el servidor.", "error");
  }
});

// ── Editar materia ─────────────────────────────────────────────────────────
async function editarMateria(clave) {
  const token = localStorage.getItem("token");
  try {
    const res = await fetch(`${API_URL}/api/materias/${clave}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error();
    const data = await res.json();

    materiaEditando = clave;
    carrerasActuales = data.carreras || [];
    carrerasPendientes = [];
    carrerasEliminar = [];

    document.getElementById("claveMateria").value = data.clave_materia;
    document.getElementById("claveMateria").disabled = true;
    document.getElementById("nombreMateria").value = data.nombre_materia;
    document.getElementById("noUnidades").value = data.no_unidades;
    document.getElementById("claveGrupo").value = data.clave_grupo || "";
    renderChips();

    document.getElementById("tituloFormMateria").textContent = "Editar materia";
    const btnSubmit = document.querySelector("#formMateria [type='submit']");
    if (btnSubmit) btnSubmit.textContent = "Actualizar";
    abrirModalMateria();
  } catch {
    toast("Error al cargar datos de la materia.", "error");
    materiaEditando = null;
  }
}

function cancelarEdicion() {
  materiaEditando = null;
  carrerasActuales = [];
  carrerasPendientes = [];
  carrerasEliminar = [];
  form.reset();
  renderChips();
  document.getElementById("claveMateria").disabled = false;
  document.getElementById("tituloFormMateria").textContent =
    "Registrar materia";
  const btnSubmit = document.querySelector("#formMateria [type='submit']");
  if (btnSubmit) btnSubmit.textContent = "Guardar";
  mostrarMensaje("", "");
}

async function eliminarMateria(clave) {
  const errEl = document.getElementById("eliminarMateriaError");
  errEl.style.display = "none";
  document.getElementById("nombreEliminarMateria").textContent = clave;
  document.getElementById("modalEliminarMateria").classList.add("visible");
  document.getElementById("btnConfirmarEliminarMateria").onclick = async () => {
    errEl.style.display = "none";
    const token = localStorage.getItem("token");
    try {
      const res = await fetch(`${API_URL}/api/materias/${clave}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        cerrarModalEliminarMateria();
        cargarMaterias();
      } else {
        errEl.textContent = data.error || "Error al eliminar.";
        errEl.style.display = "block";
      }
    } catch {
      errEl.textContent = "Error de conexión con el servidor.";
      errEl.style.display = "block";
    }
  };
}

function mostrarMensaje(texto, tipo) {
  const el = document.getElementById("mensajeMateria");
  if (!el) return;
  el.textContent = texto;
  el.style.color = tipo === "error" ? "#ef4444" : "#22c55e";
  if (texto)
    setTimeout(() => {
      el.textContent = "";
    }, 4000);
}

// ── CSV ───────────────────────────────────────────────────────────────────
let csvMateriasData = [];

function abrirModalCSVMaterias() {
  csvMateriasData = [];
  document.getElementById("csvMateriasPreview").innerHTML = "";
  document.getElementById("btnImportarMaterias").disabled = true;
  document.getElementById("inputCSVMaterias").value = "";
  document.getElementById("modalImportMaterias").classList.add("visible");
}
function cerrarModalCSVMaterias() {
  document.getElementById("modalImportMaterias").classList.remove("visible");
}
function dragOverMaterias(e) {
  e.preventDefault();
  document.getElementById("dropZoneMaterias").classList.add("drag-over");
}
function soltarCSVMaterias(e) {
  e.preventDefault();
  document.getElementById("dropZoneMaterias").classList.remove("drag-over");
  const file = e.dataTransfer.files[0];
  if (file) procesarCSVMaterias(file);
}
function leerCSVMaterias(e) {
  const file = e.target.files[0];
  if (file) procesarCSVMaterias(file);
}

function procesarCSVMaterias(file) {
  leerArchivo(file, (headers, rows) => {
    if (!rows.length) {
      const el = document.getElementById("csvMateriasPreview");
      if (el)
        el.innerHTML =
          "<p style='color:var(--danger);font-size:.85rem;margin-top:8px'>Archivo vacío o sin datos.</p>";
      return;
    }
    csvMateriasData = rows;
    mostrarPreviewCSVMaterias(headers, csvMateriasData);
    const btn = document.getElementById("btnImportarMaterias");
    if (btn) btn.disabled = !csvMateriasData.length;
  });
}

function mostrarPreviewCSVMaterias(headers, data) {
  const muestra = data.slice(0, 5);
  const preview = document.getElementById("csvMateriasPreview");
  if (!data.length) {
    preview.innerHTML =
      "<p style='color:var(--danger);font-size:.85rem;margin-top:8px'>Sin datos válidos.</p>";
    return;
  }

  // Detectar si el CSV incluye columnas de retícula
  const tieneCarrera = headers.includes("id_carrera");

  preview.innerHTML = `
    <p style="font-size:.8rem;color:var(--text-muted);margin:10px 0 4px">
      ${data.length} registros detectados — vista previa (primeros 5):
    </p>
    ${tieneCarrera
      ? `<p style="font-size:.78rem;color:var(--success,#22c55e);margin:0 0 6px">
           <iconify-icon icon="lucide:check-circle" style="vertical-align:middle"></iconify-icon>
           Columnas <strong>id_carrera</strong> y <strong>semestre</strong> detectadas — se vincularán automáticamente en la retícula.
         </p>`
      : `<p style="font-size:.78rem;color:var(--text-muted);margin:0 0 6px">
           <iconify-icon icon="lucide:info" style="vertical-align:middle"></iconify-icon>
           Sin columna <strong>id_carrera</strong> — las materias se importarán sin carrera asociada.
         </p>`
    }
    <div class="csv-preview"><table>
      <thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
      <tbody>${muestra
        .map((r) => `<tr>${headers.map((h) => `<td>${r[h] ?? ""}</td>`).join("")}</tr>`)
        .join("")}</tbody>
    </table></div>`;
}

async function importarCSVMaterias() {
  if (!csvMateriasData.length) return;
  const token = localStorage.getItem("token");
  const btn = document.getElementById("btnImportarMaterias");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> Importando…`;
  try {
    const r = await fetch(`${API_URL}/api/materias/csv`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ materias: csvMateriasData }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "Error al importar");
    // Toast unificado — un solo mensaje con el resumen completo
    const partes = [`${data.insertados} materia(s) importadas`];
    if (data.reticulas > 0) partes.push(`${data.reticulas} vínculo(s) de carrera`);
    if (data.errores?.length) partes.push(`${data.errores.length} error(es)`);
    toast(partes.join(" · "), data.errores?.length ? "info" : "success");
    if (data.errores?.length) console.table(data.errores);
    cerrarModalCSVMaterias();
    cargarMaterias();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<iconify-icon icon="lucide:upload"></iconify-icon> Importar`;
  }
}

// ── Exportar CSV incluyendo retícula ──────────────────────────────────────
// Una materia con N carreras genera N filas en el CSV.
// Una materia sin carrera genera 1 fila con id_carrera y semestre vacíos.
async function exportarCSVMaterias() {
  const token = localStorage.getItem("token");
  try {
    const r = await fetch(`${API_URL}/api/materias`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const materias = await r.json();
    if (!materias.length) {
      toast("No hay materias para exportar.", "error");
      return;
    }

    // Expandir cada materia en tantas filas como carreras tenga
    const filas = [];
    materias.forEach((m) => {
      if (m.carreras && m.carreras.length > 0) {
        m.carreras.forEach((c) => {
          filas.push({
            clave_materia: m.clave_materia,
            nombre_materia: m.nombre_materia,
            no_unidades: m.no_unidades,
            id_carrera: c.id_carrera,
            semestre: c.semestre ?? "",
          });
        });
      } else {
        // Sin carrera vinculada → fila con campos vacíos
        filas.push({
          clave_materia: m.clave_materia,
          nombre_materia: m.nombre_materia,
          no_unidades: m.no_unidades,
          id_carrera: "",
          semestre: "",
        });
      }
    });

    const cols = ["clave_materia", "nombre_materia", "no_unidades", "id_carrera", "semestre"];
    exportarXLSX(cols, cols, filas, "materias_RCA");
    toast("Exportado correctamente");
  } catch {
    toast("Error al exportar materias.", "error");
  }
}

document.addEventListener("click", (e) => {
  if (e.target.id === "modalImportMaterias") cerrarModalCSVMaterias();
});
