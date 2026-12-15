// src/routes/shared/asistencia.js
// Calendario de clases y pase de lista (manual, QR o código rotativo).
//
// Reglas (acordadas con el usuario):
//   · El calendario sale del horario del grupo (días + hora de inicio y fin).
//   · Una clase se guarda en `sesion_clase` cuando se usa (tema, QR, lista),
//     cuando se cancela o cuando es una reposición.
//   · El alumno puede registrarse durante toda la clase con el código de 6
//     dígitos que cambia cada 30 s (el QR lo lleva dentro).
//   · Al terminar la clase, quien no tiene registro cuenta como Falta.
//   · Justificada cuenta como asistencia. El límite de faltas solo avisa.
const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const db = require("../../db");
const { verificarToken, maestroOAdmin } = require("../../middleware/auth");

const ZONA = "America/Mexico_City";
const PASO_SEG = 30; // el código cambia cada 30 s
const PASOS_VALIDOS = 4; // se acepta el código de los últimos 2 minutos
const DIAS = ["dom", "lun", "mar", "mie", "jue", "vie", "sab"];
const ESTADOS = ["Presente", "Falta", "Justificada"];

const q = (sql, params = []) =>
  new Promise((ok, fail) => db.query(sql, params, (e, r) => (e ? fail(e) : ok(r))));

const errorInterno = (res, e) => {
  console.error("[asistencia]", e && e.message);
  res.status(500).json({ error: "Error interno del servidor" });
};

// ── Fecha y hora en México ────────────────────────────────────────────────
function ahoraMX() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  const hora = (p.hour === "24" ? "00" : p.hour) + ":" + p.minute + ":" + p.second;
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora };
}
const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const esHora = (s) => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(String(s || ""));
const hhmmss = (h) => (String(h).length === 5 ? h + ":00" : String(h));
const diaSemana = (fecha) => DIAS[new Date(fecha + "T12:00:00Z").getUTCDay()];
function sumarDias(fecha, n) {
  const d = new Date(fecha + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// futura · en_curso · terminada
function momento(fecha, hi, hf, ahora = ahoraMX()) {
  if (fecha > ahora.fecha) return "futura";
  if (fecha < ahora.fecha) return "terminada";
  if (ahora.hora < hhmmss(hi)) return "futura";
  if (ahora.hora >= hhmmss(hf)) return "terminada";
  return "en_curso";
}

// ── Código rotativo (HOTP sobre pasos de 30 s) ───────────────────────────
function codigoPara(secreto, paso) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(paso));
  const h = crypto.createHmac("sha1", Buffer.from(secreto, "hex")).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, "0");
}
const pasoActual = () => Math.floor(Date.now() / 1000 / PASO_SEG);
function codigoValido(secreto, codigo) {
  const c = String(codigo || "").replace(/\D/g, "");
  if (c.length !== 6) return false;
  const p = pasoActual();
  for (let i = 0; i < PASOS_VALIDOS; i++) {
    const esperado = codigoPara(secreto, p - i);
    if (crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(c))) return true;
  }
  return false;
}

// ── Grupos que puede ver quien consulta ──────────────────────────────────
const SQL_GRUPO = `
  SELECT g.id_grupo, g.clave_materia, m.nombre_materia, g.rfc,
         CONCAT(COALESCE(m.clave_grupo, g.clave_materia), '-', COALESCE(g.letra, g.id_grupo)) AS nombre_grupo,
         CONCAT(mae.nombre, ' ', mae.apellido_paterno) AS nombre_maestro,
         g.dias_clase, TIME_FORMAT(g.hora_inicio, '%H:%i') AS hora_inicio,
         TIME_FORMAT(g.hora_fin, '%H:%i') AS hora_fin, g.limite_faltas, g.estatus,
         DATE_FORMAT(pe.fecha_inicio, '%Y-%m-%d') AS periodo_inicio,
         DATE_FORMAT(pe.fecha_fin, '%Y-%m-%d') AS periodo_fin,
         pe.descripcion AS periodo,
         (SELECT COUNT(*) FROM inscripcion i WHERE i.id_grupo = g.id_grupo AND i.estatus = 'Cursando') AS inscritos
    FROM grupo g
    JOIN materia m ON m.clave_materia = g.clave_materia
    JOIN maestro mae ON mae.rfc = g.rfc
    JOIN periodo_escolar pe ON pe.id_periodo = g.id_periodo`;

async function grupoVisible(req, id_grupo) {
  const rows = await q(SQL_GRUPO + " WHERE g.id_grupo = ?", [id_grupo]);
  if (!rows.length) return { error: 404 };
  const g = rows[0];
  const { rol, id_referencia } = req.usuario;
  if (rol === "administrador") return { grupo: g };
  if (rol === "maestro" && g.rfc === id_referencia) return { grupo: g };
  return { error: 403 };
}
async function sesionVisible(req, id_sesion) {
  const s = await q(
    `SELECT id_sesion, id_grupo, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha,
            TIME_FORMAT(hora_inicio, '%H:%i') AS hora_inicio, TIME_FORMAT(hora_fin, '%H:%i') AS hora_fin,
            tema, id_unidad, estado, origen, secreto
       FROM sesion_clase WHERE id_sesion = ?`,
    [id_sesion],
  );
  if (!s.length) return { error: 404 };
  const v = await grupoVisible(req, s[0].id_grupo);
  if (v.error) return v;
  return { sesion: s[0], grupo: v.grupo };
}
const responderAcceso = (res, e) =>
  res.status(e).json({ error: e === 404 ? "No encontrado" : "No tienes permiso para este grupo" });

// Unidad sugerida: la de la última clase del grupo, o la primera unidad
async function unidadSugerida(id_grupo) {
  const ult = await q(
    "SELECT id_unidad FROM sesion_clase WHERE id_grupo = ? AND id_unidad IS NOT NULL ORDER BY fecha DESC, hora_inicio DESC LIMIT 1",
    [id_grupo],
  );
  if (ult.length) return ult[0].id_unidad;
  const u = await q("SELECT id_unidad FROM grupo_unidad WHERE id_grupo = ? ORDER BY id_unidad LIMIT 1", [id_grupo]);
  return u.length ? u[0].id_unidad : null;
}

// Clases (guardadas + calculadas del horario) de una lista de grupos en un rango
async function clasesDeGrupos(grupos, desde, hasta) {
  if (!grupos.length) return [];
  const ids = grupos.map((g) => g.id_grupo);
  const guardadas = await q(
    `SELECT s.id_sesion, s.id_grupo, DATE_FORMAT(s.fecha, '%Y-%m-%d') AS fecha,
            TIME_FORMAT(s.hora_inicio, '%H:%i') AS hora_inicio, TIME_FORMAT(s.hora_fin, '%H:%i') AS hora_fin,
            s.tema, s.id_unidad, s.estado, s.origen,
            SUM(a.estado = 'Presente') AS presentes, SUM(a.estado = 'Justificada') AS justificadas,
            SUM(a.estado = 'Falta') AS faltas_marcadas
       FROM sesion_clase s
       LEFT JOIN asistencia a ON a.id_sesion = s.id_sesion
      WHERE s.id_grupo IN (?) AND s.fecha BETWEEN ? AND ?
      GROUP BY s.id_sesion`,
    [ids, desde, hasta],
  );
  const porClave = new Map(guardadas.map((s) => [`${s.id_grupo}|${s.fecha}|${s.hora_inicio}`, s]));
  const ahora = ahoraMX();
  const salida = [];
  const usadas = new Set();
  for (const g of grupos) {
    const dias = String(g.dias_clase || "").split(",").filter(Boolean);
    if (dias.length && g.hora_inicio && g.hora_fin) {
      const ini = desde > g.periodo_inicio ? desde : g.periodo_inicio;
      const fin = hasta < g.periodo_fin ? hasta : g.periodo_fin;
      for (let f = ini; f <= fin; f = sumarDias(f, 1)) {
        if (!dias.includes(diaSemana(f))) continue;
        const clave = `${g.id_grupo}|${f}|${g.hora_inicio}`;
        const s = porClave.get(clave);
        if (s) usadas.add(clave);
        salida.push(armarClase(g, s, f, g.hora_inicio, g.hora_fin, ahora));
      }
    }
  }
  for (const [clave, s] of porClave) {
    if (usadas.has(clave)) continue;
    const g = grupos.find((x) => x.id_grupo === s.id_grupo);
    salida.push(armarClase(g, s, s.fecha, s.hora_inicio, s.hora_fin, ahora));
  }
  salida.sort((a, b) => (a.fecha + a.hora_inicio).localeCompare(b.fecha + b.hora_inicio) || a.nombre_grupo.localeCompare(b.nombre_grupo));
  return salida;
}
function armarClase(g, s, fecha, hi, hf, ahora) {
  const hiR = s ? s.hora_inicio : hi;
  const hfR = s ? s.hora_fin : hf;
  const m = momento(fecha, hiR, hfR, ahora);
  const presentes = s ? Number(s.presentes || 0) : 0;
  const justificadas = s ? Number(s.justificadas || 0) : 0;
  const inscritos = Number(g.inscritos || 0);
  return {
    id_sesion: s ? s.id_sesion : null,
    id_grupo: g.id_grupo,
    nombre_grupo: g.nombre_grupo,
    materia: g.nombre_materia,
    maestro: g.nombre_maestro,
    fecha,
    hora_inicio: hiR,
    hora_fin: hfR,
    tema: s ? s.tema : null,
    id_unidad: s ? s.id_unidad : null,
    estado: s ? s.estado : "Programada",
    origen: s ? s.origen : "Horario",
    momento: m,
    inscritos,
    presentes,
    justificadas,
    // Al terminar la clase, quien no tiene registro cuenta como Falta
    faltas: s && m === "terminada" ? Math.max(0, inscritos - presentes - justificadas) : Number(s ? s.faltas_marcadas || 0 : 0),
    lista_pasada: Boolean(s),
  };
}

// ═════════════════════════════════════════════════════════════════════════
//  DOCENTE Y ADMINISTRACIÓN
// ═════════════════════════════════════════════════════════════════════════

// Grupos visibles (para filtros del calendario)
router.get("/grupos", maestroOAdmin, async (req, res) => {
  try {
    const { rol, id_referencia } = req.usuario;
    const where = rol === "maestro" ? " WHERE g.rfc = ? AND g.estatus <> 'Cancelado'" : " WHERE g.estatus <> 'Cancelado'";
    const rows = await q(SQL_GRUPO + where + " ORDER BY pe.fecha_inicio DESC, nombre_grupo", rol === "maestro" ? [id_referencia] : []);
    res.json(rows);
  } catch (e) { errorInterno(res, e); }
});

// Calendario: clases en un rango de fechas
router.get("/calendario", maestroOAdmin, async (req, res) => {
  try {
    const { desde, hasta, id_grupo } = req.query;
    if (!esFecha(desde) || !esFecha(hasta) || hasta < desde)
      return res.status(400).json({ error: "Rango de fechas no válido" });
    if ((new Date(hasta) - new Date(desde)) / 864e5 > 62)
      return res.status(400).json({ error: "El rango máximo es de dos meses" });
    const { rol, id_referencia } = req.usuario;
    const cond = ["g.estatus <> 'Cancelado'", "pe.fecha_inicio <= ?", "pe.fecha_fin >= ?"];
    const params = [hasta, desde];
    if (rol === "maestro") { cond.push("g.rfc = ?"); params.push(id_referencia); }
    if (id_grupo) { cond.push("g.id_grupo = ?"); params.push(id_grupo); }
    const grupos = await q(SQL_GRUPO + " WHERE " + cond.join(" AND "), params);
    res.json({ hoy: ahoraMX(), clases: await clasesDeGrupos(grupos, desde, hasta) });
  } catch (e) { errorInterno(res, e); }
});

// Detalle de una clase (guardada o calculada) con su lista
router.get("/clase", maestroOAdmin, async (req, res) => {
  try {
    let { id_sesion, id_grupo, fecha, hora_inicio } = req.query;
    let grupo, sesion = null;
    if (id_sesion) {
      const v = await sesionVisible(req, id_sesion);
      if (v.error) return responderAcceso(res, v.error);
      ({ grupo, sesion } = v);
    } else {
      if (!id_grupo || !esFecha(fecha) || !esHora(hora_inicio))
        return res.status(400).json({ error: "Faltan datos de la clase" });
      const v = await grupoVisible(req, id_grupo);
      if (v.error) return responderAcceso(res, v.error);
      grupo = v.grupo;
      const s = await q(
        `SELECT id_sesion FROM sesion_clase WHERE id_grupo = ? AND fecha = ? AND hora_inicio = ?`,
        [id_grupo, fecha, hhmmss(hora_inicio)],
      );
      if (s.length) sesion = (await sesionVisible(req, s[0].id_sesion)).sesion;
    }
    const f = sesion ? sesion.fecha : fecha;
    const hi = sesion ? sesion.hora_inicio : String(hora_inicio).slice(0, 5);
    const hf = sesion ? sesion.hora_fin : grupo.hora_fin;
    const m = momento(f, hi, hf || hi);
    const unidades = await q(
      `SELECT u.id_unidad, u.nombre_unidad FROM grupo_unidad gu JOIN unidad u ON u.id_unidad = gu.id_unidad
        WHERE gu.id_grupo = ? ORDER BY u.id_unidad`,
      [grupo.id_grupo],
    );
    const alumnos = await q(
      `SELECT a.no_control, a.nombre, a.apellido_paterno, a.apellido_materno,
              asi.estado, asi.origen, DATE_FORMAT(asi.registrado_en, '%H:%i') AS hora_registro
         FROM inscripcion i
         JOIN alumno a ON a.no_control = i.no_control
         LEFT JOIN asistencia asi ON asi.no_control = i.no_control AND asi.id_sesion = ?
        WHERE i.id_grupo = ? AND i.estatus = 'Cursando'
        ORDER BY a.apellido_paterno, a.apellido_materno, a.nombre`,
      [sesion ? sesion.id_sesion : 0, grupo.id_grupo],
    );
    const unidadClase = sesion ? sesion.id_unidad : await unidadSugerida(grupo.id_grupo);
    const resumen = unidadClase ? await resumenGrupo(grupo.id_grupo, unidadClase) : {};
    const ahora = ahoraMX();
    res.json({
      hoy: ahora,
      grupo: {
        id_grupo: grupo.id_grupo, nombre_grupo: grupo.nombre_grupo, materia: grupo.nombre_materia,
        maestro: grupo.nombre_maestro, limite_faltas: grupo.limite_faltas, periodo: grupo.periodo,
      },
      clase: {
        id_sesion: sesion ? sesion.id_sesion : null,
        fecha: f, hora_inicio: hi, hora_fin: hf,
        tema: sesion ? sesion.tema : null,
        id_unidad: unidadClase,
        estado: sesion ? sesion.estado : "Programada",
        origen: sesion ? sesion.origen : "Horario",
        momento: m,
      },
      unidades,
      alumnos: alumnos.map((a) => ({
        no_control: a.no_control,
        nombre: [a.apellido_paterno, a.apellido_materno, a.nombre].filter(Boolean).join(" "),
        estado: a.estado || (sesion && m === "terminada" ? "Falta" : null),
        automatico: !a.estado && Boolean(sesion) && m === "terminada",
        origen: a.origen || null,
        hora_registro: a.hora_registro || null,
        faltas_unidad: resumen[a.no_control] ? resumen[a.no_control].faltas : 0,
      })),
    });
  } catch (e) { errorInterno(res, e); }
});

// Crear (o recuperar) la clase guardada: al escribir tema, proyectar QR,
// pasar lista o registrar una reposición
router.post("/clase", maestroOAdmin, async (req, res) => {
  try {
    const { id_grupo, fecha, hora_inicio, hora_fin, reposicion } = req.body;
    if (!id_grupo || !esFecha(fecha) || !esHora(hora_inicio))
      return res.status(400).json({ error: "Faltan datos de la clase" });
    const v = await grupoVisible(req, id_grupo);
    if (v.error) return responderAcceso(res, v.error);
    const fin = hora_fin || v.grupo.hora_fin;
    if (!esHora(fin) || hhmmss(fin) <= hhmmss(hora_inicio))
      return res.status(400).json({ error: "La hora de fin debe ser posterior a la de inicio" });
    const unidad = await unidadSugerida(id_grupo);
    await q(
      `INSERT IGNORE INTO sesion_clase (id_grupo, fecha, hora_inicio, hora_fin, id_unidad, origen, secreto)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id_grupo, fecha, hhmmss(hora_inicio), hhmmss(fin), unidad, reposicion ? "Reposicion" : "Horario", crypto.randomBytes(20).toString("hex")],
    );
    const s = await q("SELECT id_sesion FROM sesion_clase WHERE id_grupo = ? AND fecha = ? AND hora_inicio = ?", [id_grupo, fecha, hhmmss(hora_inicio)]);
    res.status(201).json({ success: true, id_sesion: s[0].id_sesion });
  } catch (e) { errorInterno(res, e); }
});

// Editar tema, unidad o cancelar/reactivar la clase
router.put("/clase/:id", maestroOAdmin, async (req, res) => {
  try {
    const v = await sesionVisible(req, req.params.id);
    if (v.error) return responderAcceso(res, v.error);
    const campos = [], valores = [];
    if ("tema" in req.body) {
      const tema = String(req.body.tema || "").trim().slice(0, 200);
      campos.push("tema = ?"); valores.push(tema || null);
    }
    if ("id_unidad" in req.body) {
      const idU = req.body.id_unidad ? Number(req.body.id_unidad) : null;
      if (idU) {
        const ok = await q("SELECT 1 FROM grupo_unidad WHERE id_grupo = ? AND id_unidad = ?", [v.sesion.id_grupo, idU]);
        if (!ok.length) return res.status(400).json({ error: "La unidad no pertenece al grupo" });
      }
      campos.push("id_unidad = ?"); valores.push(idU);
    }
    if ("estado" in req.body) {
      if (!["Programada", "Cancelada"].includes(req.body.estado)) return res.status(400).json({ error: "Estado no válido" });
      campos.push("estado = ?"); valores.push(req.body.estado);
    }
    if (!campos.length) return res.status(400).json({ error: "Nada que actualizar" });
    await q(`UPDATE sesion_clase SET ${campos.join(", ")} WHERE id_sesion = ?`, [...valores, req.params.id]);
    res.json({ success: true });
  } catch (e) { errorInterno(res, e); }
});

// Eliminar una reposición (las clases del horario se cancelan, no se eliminan)
router.delete("/clase/:id", maestroOAdmin, async (req, res) => {
  try {
    const v = await sesionVisible(req, req.params.id);
    if (v.error) return responderAcceso(res, v.error);
    if (v.sesion.origen !== "Reposicion") return res.status(400).json({ error: "Solo se eliminan reposiciones; las clases del horario se cancelan" });
    await q("DELETE FROM sesion_clase WHERE id_sesion = ?", [req.params.id]);
    res.json({ success: true });
  } catch (e) { errorInterno(res, e); }
});

// Pase de lista manual: [{ no_control, estado: Presente|Falta|Justificada|null }]
router.put("/clase/:id/lista", maestroOAdmin, async (req, res) => {
  try {
    const v = await sesionVisible(req, req.params.id);
    if (v.error) return responderAcceso(res, v.error);
    const registros = Array.isArray(req.body.registros) ? req.body.registros : [];
    if (!registros.length) return res.status(400).json({ error: "Sin registros" });
    const inscritos = new Set((await q("SELECT no_control FROM inscripcion WHERE id_grupo = ? AND estatus = 'Cursando'", [v.sesion.id_grupo])).map((r) => r.no_control));
    let guardados = 0;
    for (const r of registros) {
      if (!inscritos.has(r.no_control)) continue;
      if (r.estado === null || r.estado === "") {
        await q("DELETE FROM asistencia WHERE id_sesion = ? AND no_control = ?", [req.params.id, r.no_control]);
      } else if (ESTADOS.includes(r.estado)) {
        await q(
          `INSERT INTO asistencia (id_sesion, no_control, estado, origen, registrado_por)
           VALUES (?, ?, ?, 'Manual', ?)
           ON DUPLICATE KEY UPDATE estado = VALUES(estado), origen = 'Manual', registrado_por = VALUES(registrado_por), registrado_en = CURRENT_TIMESTAMP`,
          [req.params.id, r.no_control, r.estado, req.usuario.id_referencia],
        );
      } else continue;
      guardados++;
    }
    res.json({ success: true, guardados });
  } catch (e) { errorInterno(res, e); }
});

// Código vigente para proyectar (solo docente del grupo o administración)
router.get("/clase/:id/codigo", maestroOAdmin, async (req, res) => {
  try {
    const v = await sesionVisible(req, req.params.id);
    if (v.error) return responderAcceso(res, v.error);
    const s = v.sesion;
    const ahoraSeg = Date.now() / 1000;
    res.json({
      codigo: codigoPara(s.secreto, pasoActual()),
      segundos_restantes: Math.ceil(PASO_SEG - (ahoraSeg % PASO_SEG)),
      momento: momento(s.fecha, s.hora_inicio, s.hora_fin),
      cancelada: s.estado === "Cancelada",
    });
  } catch (e) { errorInterno(res, e); }
});

// Límite de faltas por unidad (solo avisa)
router.put("/grupo/:id/limite", maestroOAdmin, async (req, res) => {
  try {
    const v = await grupoVisible(req, req.params.id);
    if (v.error) return responderAcceso(res, v.error);
    const n = req.body.limite_faltas === null || req.body.limite_faltas === "" ? null : Number(req.body.limite_faltas);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 60)) return res.status(400).json({ error: "El límite debe ser un número de 1 a 60" });
    await q("UPDATE grupo SET limite_faltas = ? WHERE id_grupo = ?", [n, req.params.id]);
    res.json({ success: true });
  } catch (e) { errorInterno(res, e); }
});

// Resumen por alumno de una unidad: lo usa la captura para la actividad «Asistencia»
async function resumenGrupo(id_grupo, id_unidad) {
  const ahora = ahoraMX();
  const sesiones = await q(
    `SELECT id_sesion, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, TIME_FORMAT(hora_inicio, '%H:%i') AS hi, TIME_FORMAT(hora_fin, '%H:%i') AS hf
       FROM sesion_clase WHERE id_grupo = ? AND id_unidad = ? AND estado = 'Programada'`,
    [id_grupo, id_unidad],
  );
  const cuentan = sesiones.filter((s) => momento(s.fecha, s.hi, s.hf, ahora) === "terminada").map((s) => s.id_sesion);
  const alumnos = await q("SELECT no_control FROM inscripcion WHERE id_grupo = ? AND estatus = 'Cursando'", [id_grupo]);
  const regs = cuentan.length
    ? await q("SELECT no_control, estado FROM asistencia WHERE id_sesion IN (?)", [cuentan])
    : [];
  const out = {};
  for (const a of alumnos) out[a.no_control] = { sesiones: cuentan.length, presentes: 0, justificadas: 0, faltas: 0, porcentaje: null };
  for (const r of regs) {
    if (!out[r.no_control]) continue;
    if (r.estado === "Presente") out[r.no_control].presentes++;
    if (r.estado === "Justificada") out[r.no_control].justificadas++;
  }
  for (const k of Object.keys(out)) {
    const o = out[k];
    o.faltas = o.sesiones - o.presentes - o.justificadas;
    o.porcentaje = o.sesiones ? Math.round(((o.presentes + o.justificadas) / o.sesiones) * 1000) / 10 : null;
  }
  return out;
}
router.get("/resumen/:id_grupo", maestroOAdmin, async (req, res) => {
  try {
    const v = await grupoVisible(req, req.params.id_grupo);
    if (v.error) return responderAcceso(res, v.error);
    if (!req.query.id_unidad) return res.status(400).json({ error: "Indica la unidad" });
    res.json({ limite_faltas: v.grupo.limite_faltas, alumnos: await resumenGrupo(req.params.id_grupo, req.query.id_unidad) });
  } catch (e) { errorInterno(res, e); }
});

// Importar lo guardado en el navegador por las páginas anteriores de asistencia
router.post("/importar", maestroOAdmin, async (req, res) => {
  try {
    const { id_grupo } = req.body;
    const registros = Array.isArray(req.body.registros) ? req.body.registros.slice(0, 20000) : [];
    const v = await grupoVisible(req, id_grupo);
    if (v.error) return responderAcceso(res, v.error);
    const inscritos = new Set((await q("SELECT no_control FROM inscripcion WHERE id_grupo = ?", [id_grupo])).map((r) => r.no_control));
    const hi = v.grupo.hora_inicio || "07:00", hf = v.grupo.hora_fin || "08:00";
    const sesionPorFecha = new Map();
    let importados = 0;
    for (const r of registros) {
      if (!esFecha(r.fecha) || !inscritos.has(r.no_control)) continue;
      const estado = String(r.estado).toLowerCase() === "presente" ? "Presente" : String(r.estado).toLowerCase() === "falta" ? "Falta" : null;
      if (!estado) continue;
      if (!sesionPorFecha.has(r.fecha)) {
        await q(
          `INSERT IGNORE INTO sesion_clase (id_grupo, fecha, hora_inicio, hora_fin, origen, secreto) VALUES (?, ?, ?, ?, 'Importada', ?)`,
          [id_grupo, r.fecha, hhmmss(hi), hhmmss(hf), crypto.randomBytes(20).toString("hex")],
        );
        const s = await q("SELECT id_sesion FROM sesion_clase WHERE id_grupo = ? AND fecha = ? AND hora_inicio = ?", [id_grupo, r.fecha, hhmmss(hi)]);
        sesionPorFecha.set(r.fecha, s[0].id_sesion);
      }
      const resIns = await q(
        `INSERT IGNORE INTO asistencia (id_sesion, no_control, estado, origen, registrado_por) VALUES (?, ?, ?, 'Importado', ?)`,
        [sesionPorFecha.get(r.fecha), r.no_control, estado, req.usuario.id_referencia],
      );
      importados += resIns.affectedRows || 0;
    }
    res.json({ success: true, importados, clases: sesionPorFecha.size });
  } catch (e) { errorInterno(res, e); }
});

// ═════════════════════════════════════════════════════════════════════════
//  ALUMNO
// ═════════════════════════════════════════════════════════════════════════
function soloAlumno(req, res, next) {
  verificarToken(req, res, () => {
    if (req.usuario.rol !== "alumno") return res.status(403).json({ error: "Acceso solo para alumnos" });
    next();
  });
}
async function gruposDelAlumno(no_control, soloPeriodoActual) {
  return q(
    SQL_GRUPO + ` JOIN inscripcion ins ON ins.id_grupo = g.id_grupo
      WHERE ins.no_control = ? AND ins.estatus = 'Cursando' AND g.estatus <> 'Cancelado'` +
      (soloPeriodoActual ? " AND pe.fecha_inicio <= ? AND pe.fecha_fin >= ?" : ""),
    soloPeriodoActual ? [no_control, soloPeriodoActual, soloPeriodoActual] : [no_control],
  );
}

// Clases de hoy del alumno, con su estado y si puede registrarse
router.get("/alumno/hoy", soloAlumno, async (req, res) => {
  try {
    const ahora = ahoraMX();
    const nc = req.usuario.id_referencia;
    const grupos = await gruposDelAlumno(nc, ahora.fecha);
    const clases = await clasesDeGrupos(grupos, ahora.fecha, ahora.fecha);
    const ids = clases.filter((c) => c.id_sesion).map((c) => c.id_sesion);
    const mios = ids.length ? await q("SELECT id_sesion, estado, DATE_FORMAT(registrado_en, '%H:%i') AS hora FROM asistencia WHERE no_control = ? AND id_sesion IN (?)", [nc, ids]) : [];
    const porSesion = new Map(mios.map((m) => [m.id_sesion, m]));
    res.json({
      hoy: ahora,
      clases: clases.filter((c) => c.estado !== "Cancelada" || c.id_sesion).map((c) => {
        const r = c.id_sesion ? porSesion.get(c.id_sesion) : null;
        return {
          id_sesion: c.id_sesion, id_grupo: c.id_grupo, nombre_grupo: c.nombre_grupo, materia: c.materia,
          hora_inicio: c.hora_inicio, hora_fin: c.hora_fin, tema: c.tema, estado_clase: c.estado, momento: c.momento,
          mi_estado: r ? r.estado : c.id_sesion && c.momento === "terminada" ? "Falta" : null,
          hora_registro: r ? r.hora : null,
          puede_registrar: c.estado === "Programada" && c.momento === "en_curso" && !r,
        };
      }),
    });
  } catch (e) { errorInterno(res, e); }
});

// Registrar asistencia con el código del salón (o el QR, que lo lleva dentro)
router.post("/registrar", soloAlumno, async (req, res) => {
  try {
    const nc = req.usuario.id_referencia;
    const { codigo, via } = req.body;
    let { id_sesion, id_grupo } = req.body;
    const ahora = ahoraMX();
    // Sin id_sesion (botón «Registrar asistencia»): la clase en curso del grupo
    if (!id_sesion && id_grupo) {
      const s = await q(
        `SELECT id_sesion FROM sesion_clase WHERE id_grupo = ? AND fecha = ? AND estado = 'Programada'
            AND hora_inicio <= ? AND hora_fin > ? LIMIT 1`,
        [id_grupo, ahora.fecha, ahora.hora, ahora.hora],
      );
      if (!s.length) return res.status(409).json({ error: "Tu docente aún no abre el pase de lista de esta clase." });
      id_sesion = s[0].id_sesion;
    }
    const s = await q(
      `SELECT s.id_sesion, s.id_grupo, DATE_FORMAT(s.fecha, '%Y-%m-%d') AS fecha, TIME_FORMAT(s.hora_inicio, '%H:%i') AS hi,
              TIME_FORMAT(s.hora_fin, '%H:%i') AS hf, s.estado, s.secreto
         FROM sesion_clase s WHERE s.id_sesion = ?`,
      [id_sesion],
    );
    if (!s.length) return res.status(404).json({ error: "La clase no existe." });
    const ses = s[0];
    const insc = await q("SELECT 1 FROM inscripcion WHERE id_grupo = ? AND no_control = ? AND estatus = 'Cursando'", [ses.id_grupo, nc]);
    if (!insc.length) return res.status(403).json({ error: "No estás inscrito en este grupo." });
    if (ses.estado !== "Programada") return res.status(409).json({ error: "Esta clase fue cancelada." });
    const m = momento(ses.fecha, ses.hi, ses.hf, ahora);
    if (m === "futura") return res.status(409).json({ error: `El pase de lista abre a las ${ses.hi}.` });
    if (m === "terminada") return res.status(409).json({ error: "La clase ya terminó; el pase de lista está cerrado." });
    if (!codigoValido(ses.secreto, codigo)) return res.status(400).json({ error: "El código no es válido o ya expiró. Usa el que está en pantalla." });
    const ya = await q("SELECT estado FROM asistencia WHERE id_sesion = ? AND no_control = ?", [ses.id_sesion, nc]);
    if (ya.length) return res.json({ success: true, ya_registrado: true, estado: ya[0].estado });
    await q(
      `INSERT INTO asistencia (id_sesion, no_control, estado, origen, registrado_por) VALUES (?, ?, 'Presente', ?, ?)`,
      [ses.id_sesion, nc, via === "qr" ? "QR" : "Codigo", nc],
    );
    res.status(201).json({ success: true, estado: "Presente", hora: ahora.hora.slice(0, 5) });
  } catch (e) { errorInterno(res, e); }
});

// Historial de asistencia del alumno por materia (periodo actual)
router.get("/alumno/historial", soloAlumno, async (req, res) => {
  try {
    const ahora = ahoraMX();
    const nc = req.usuario.id_referencia;
    const grupos = await gruposDelAlumno(nc, ahora.fecha);
    const out = [];
    for (const g of grupos) {
      const ses = await q(
        `SELECT s.id_sesion, DATE_FORMAT(s.fecha, '%Y-%m-%d') AS fecha, TIME_FORMAT(s.hora_inicio, '%H:%i') AS hi,
                TIME_FORMAT(s.hora_fin, '%H:%i') AS hf, s.tema, u.nombre_unidad, a.estado, DATE_FORMAT(a.registrado_en, '%H:%i') AS hora_registro
           FROM sesion_clase s
           LEFT JOIN unidad u ON u.id_unidad = s.id_unidad
           LEFT JOIN asistencia a ON a.id_sesion = s.id_sesion AND a.no_control = ?
          WHERE s.id_grupo = ? AND s.estado = 'Programada' AND s.fecha <= ?
          ORDER BY s.fecha DESC, s.hora_inicio DESC`,
        [nc, g.id_grupo, ahora.fecha],
      );
      const clases = ses
        .map((s) => {
          const m = momento(s.fecha, s.hi, s.hf, ahora);
          return { fecha: s.fecha, hora_inicio: s.hi, tema: s.tema, unidad: s.nombre_unidad, momento: m, estado: s.estado || (m === "terminada" ? "Falta" : null), hora_registro: s.hora_registro };
        })
        .filter((c) => c.estado || c.momento !== "futura");
      const cuentan = clases.filter((c) => c.momento === "terminada");
      const asist = cuentan.filter((c) => c.estado === "Presente" || c.estado === "Justificada").length;
      out.push({
        id_grupo: g.id_grupo, nombre_grupo: g.nombre_grupo, materia: g.nombre_materia, maestro: g.nombre_maestro,
        clases, total: cuentan.length, asistencias: asist, faltas: cuentan.length - asist,
        porcentaje: cuentan.length ? Math.round((asist / cuentan.length) * 1000) / 10 : null,
      });
    }
    res.json({ hoy: ahora, materias: out });
  } catch (e) { errorInterno(res, e); }
});

module.exports = router;
module.exports._interno = { codigoPara, codigoValido, momento, ahoraMX, pasoActual };
