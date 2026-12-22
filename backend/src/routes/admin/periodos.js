const express = require("express");
const router = express.Router();
const db = require("../../db");
const { verificarToken, soloAdmin } = require("../../middleware/auth");

// ─── GET lista de periodos ────────────────────────────────────────────────
router.get("/", verificarToken, (req, res) => {
  db.query(
    `SELECT id_periodo, descripcion,
            YEAR(fecha_inicio) AS anio,
            fecha_inicio, fecha_fin, estatus
     FROM periodo_escolar ORDER BY fecha_inicio DESC`,
    (err, r) => {
      if (err) return res.status(500).json({ error: "Error interno del servidor" });
      res.json(r);
    }
  );
});

// ─── GET periodo vigente ──────────────────────────────────────────────────
router.get("/vigente", verificarToken, (req, res) => {
  db.query(
    `SELECT id_periodo, descripcion,
            YEAR(fecha_inicio) AS anio,
            fecha_inicio, fecha_fin, estatus
     FROM periodo_escolar WHERE estatus = 'Vigente' LIMIT 1`,
    (err, r) => {
      if (err) return res.status(500).json({ error: "Error interno del servidor" });
      res.json(r[0] || null);
    }
  );
});

// ─── POST crear periodo ───────────────────────────────────────────────────
router.post("/", soloAdmin, (req, res) => {
  const { descripcion, fecha_inicio, fecha_fin, estatus } = req.body;

  if (!descripcion || !fecha_inicio || !fecha_fin)
    return res.status(400).json({ error: "Faltan campos requeridos" });

  const fechaInicioDate = new Date(fecha_inicio + "T00:00:00");
  const fechaFinDate = new Date(fecha_fin + "T00:00:00");
  if (isNaN(fechaInicioDate.getTime()) || isNaN(fechaFinDate.getTime()))
    return res.status(400).json({ error: "Formato de fecha inválido. Usa YYYY-MM-DD." });

  if (fechaInicioDate >= fechaFinDate)
    return res.status(400).json({ error: "La fecha de inicio debe ser anterior a la de fin" });

  const anio = fechaInicioDate.getFullYear();

  db.query(
    `SELECT id_periodo FROM periodo_escolar
     WHERE descripcion = ? AND YEAR(fecha_inicio) = ?`,
    [descripcion, anio],
    (err, dup) => {
      if (err) return res.status(500).json({ error: "Error interno del servidor"});
      if (dup.length > 0)
        return res.status(409).json({ error: `Ya existe el periodo "${descripcion}" para el año ${anio}` });

      db.query(
        `SELECT id_periodo, descripcion, YEAR(fecha_inicio) AS anio
         FROM periodo_escolar
         WHERE ? < fecha_fin AND ? > fecha_inicio`,
        [fecha_inicio, fecha_fin],
        (err2, solapados) => {
          if (err2) return res.status(500).json({ error: "Error interno del servidor"});
          if (solapados.length > 0)
            return res.status(409).json({
              error: `Las fechas se solapan con: "${solapados[0].descripcion} ${solapados[0].anio}"`
            });
          db.query(
            "INSERT INTO periodo_escolar (descripcion, fecha_inicio, fecha_fin, estatus) VALUES (?,?,?,?)",
            [descripcion, fecha_inicio, fecha_fin, estatus || "Proximo"],
            (err3, r) => {
              if (err3) return res.status(500).json({ error: "Error interno del servidor"});
              res.status(201).json({ success: true, id_periodo: r.insertId });
            }
          );
        }
      );
    }
  );
});

// ─── PUT editar periodo ───────────────────────────────────────────────────
// Acepta solo { estatus } o también { descripcion, fecha_inicio, fecha_fin }.
router.put("/:id", soloAdmin, async (req, res) => {
  const id = req.params.id;
  const { estatus } = req.body;
  const q = (sql, params) => db.promise().query(sql, params).then(([r]) => r);

  if (estatus !== undefined && !["Vigente", "Concluido", "Proximo"].includes(estatus))
    return res.status(400).json({ error: "Estatus no válido. Use: Vigente, Concluido o Proximo" });
  const editaDatos = ["descripcion", "fecha_inicio", "fecha_fin"].some((k) => k in req.body);
  if (!editaDatos && !estatus)
    return res.status(400).json({ error: "Estatus no válido. Use: Vigente, Concluido o Proximo" });

  try {
    const [actual] = await q(
      `SELECT descripcion, estatus, DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
              DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
       FROM periodo_escolar WHERE id_periodo = ?`,
      [id],
    );
    if (!actual) return res.status(404).json({ error: "Periodo no encontrado" });

    const nuevo = {
      descripcion: "descripcion" in req.body ? String(req.body.descripcion ?? "").trim() : actual.descripcion,
      fecha_inicio: "fecha_inicio" in req.body ? req.body.fecha_inicio : actual.fecha_inicio,
      fecha_fin: "fecha_fin" in req.body ? req.body.fecha_fin : actual.fecha_fin,
      estatus: estatus || actual.estatus,
    };

    if (editaDatos) {
      const esFecha = (f) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f || ""))) return false;
        const d = new Date(f + "T00:00:00Z");
        return !isNaN(d) && d.toISOString().slice(0, 10) === f;
      };
      if (!nuevo.descripcion) return res.status(400).json({ error: "Elige el nombre del periodo" });
      if (nuevo.descripcion.length > 60) return res.status(400).json({ error: "El nombre no puede exceder 60 caracteres" });
      if (!esFecha(nuevo.fecha_inicio) || !esFecha(nuevo.fecha_fin))
        return res.status(400).json({ error: "Revisa las fechas de inicio y fin" });
      if (nuevo.fecha_inicio >= nuevo.fecha_fin)
        return res.status(400).json({ error: "La fecha de inicio debe ser anterior a la de fin" });

      const anio = Number(nuevo.fecha_inicio.slice(0, 4));
      const cambianFechas = nuevo.fecha_inicio !== actual.fecha_inicio || nuevo.fecha_fin !== actual.fecha_fin;
      if (cambianFechas || nuevo.descripcion !== actual.descripcion) {
        const dup = await q(
          "SELECT id_periodo FROM periodo_escolar WHERE descripcion = ? AND YEAR(fecha_inicio) = ? AND id_periodo <> ?",
          [nuevo.descripcion, anio, id],
        );
        if (dup.length) return res.status(409).json({ error: `Ya existe el periodo "${nuevo.descripcion}" para el año ${anio}` });
      }
      if (cambianFechas) {
        const solapados = await q(
          `SELECT descripcion, YEAR(fecha_inicio) AS anio FROM periodo_escolar
           WHERE ? < fecha_fin AND ? > fecha_inicio AND id_periodo <> ?`,
          [nuevo.fecha_inicio, nuevo.fecha_fin, id],
        );
        if (solapados.length)
          return res.status(409).json({ error: `Las fechas se solapan con: "${solapados[0].descripcion} ${solapados[0].anio}"` });
      }
    }

    if (estatus === "Vigente")
      await q("UPDATE periodo_escolar SET estatus = 'Concluido' WHERE estatus = 'Vigente' AND id_periodo != ?", [id]);
    await q(
      "UPDATE periodo_escolar SET descripcion = ?, fecha_inicio = ?, fecha_fin = ?, estatus = ? WHERE id_periodo = ?",
      [nuevo.descripcion, nuevo.fecha_inicio, nuevo.fecha_fin, nuevo.estatus, id],
    );
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// ─── DELETE eliminar periodo ──────────────────────────────────────────────
router.delete("/:id", soloAdmin, (req, res) => {
  const id = req.params.id;

  db.query(
    "SELECT COUNT(*) AS total FROM grupo WHERE id_periodo = ?",
    [id],
    (err, rows) => {
      if (err) return res.status(500).json({ error: "Error interno del servidor"});
      if (rows[0].total > 0)
        return res.status(409).json({
          error: `No se puede eliminar: el periodo tiene ${rows[0].total} grupo(s) asignado(s). Elimina los grupos primero.`
        });

      db.query(
        "DELETE FROM periodo_escolar WHERE id_periodo = ?",
        [id],
        (err2, r) => {
          if (err2) return res.status(500).json({ error: "Error interno del servidor"});
          if (r.affectedRows === 0) return res.status(404).json({ error: "Periodo no encontrado" });
          res.json({ success: true });
        }
      );
    }
  );
});


// ─── POST importar periodos desde CSV ──────────────────────────────────────
router.post("/csv", soloAdmin, async (req, res) => {
  const { periodos } = req.body;
  if (!Array.isArray(periodos) || periodos.length === 0)
    return res.status(400).json({ error: "No se recibieron datos" });

  const errores = [];
  let insertados = 0;

  for (const p of periodos) {
    const s = (v) => (v != null && String(v).trim() !== "" ? String(v).trim() : null);
    const descripcion  = s(p.descripcion);
    const fecha_inicio = s(p.fecha_inicio);
    const fecha_fin    = s(p.fecha_fin);
    const estatus      = s(p.estatus) || "Proximo";

    if (!descripcion || !fecha_inicio || !fecha_fin) {
      errores.push({ fila: descripcion || "?", motivo: "Faltan campos requeridos (descripcion, fecha_inicio, fecha_fin)" });
      continue;
    }

    if (new Date(fecha_inicio) >= new Date(fecha_fin)) {
      errores.push({ fila: descripcion, motivo: "fecha_inicio debe ser anterior a fecha_fin" });
      continue;
    }

    try {
      await new Promise((ok, fail) =>
        db.query(
          `INSERT INTO periodo_escolar (descripcion, fecha_inicio, fecha_fin, estatus)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             fecha_inicio = VALUES(fecha_inicio),
             fecha_fin    = VALUES(fecha_fin),
             estatus      = VALUES(estatus)`,
          [descripcion, fecha_inicio, fecha_fin, estatus],
          (err) => (err ? fail(err) : ok())
        )
      );
      insertados++;
    } catch (e) {
      errores.push({ fila: descripcion, motivo: e.message });
    }
  }

  res.json({
    success: true,
    insertados,
    errores,
    mensaje: `${insertados} periodo(s) importados. ${errores.length} con errores.`,
  });
});

module.exports = router;
