const express = require("express");
const router = express.Router();
const bcrypt = require("bcrypt");
const db = require("../../db");
const { soloAdmin, verificarToken } = require("../../middleware/auth");

// ─── GET estadísticas generales del sistema ───────────────────────────────
router.get("/stats", soloAdmin, (req, res) => {
  const queries = {
    alumnos: "SELECT COUNT(*) AS total FROM alumno",
    maestros: "SELECT COUNT(*) AS total FROM maestro",
    grupos_activos:
      "SELECT COUNT(*) AS total FROM grupo WHERE estatus = 'Activo'",
    materias: "SELECT COUNT(*) AS total FROM materia",
    inscripciones:
      "SELECT COUNT(*) AS total FROM inscripcion WHERE estatus = 'Cursando'",
    usuarios_activos: "SELECT COUNT(*) AS total FROM usuario WHERE activo = 1",
    periodos_vigentes:
      "SELECT COUNT(*) AS total FROM periodo_escolar WHERE estatus = 'Vigente'",
    calificaciones_pendientes: `
      SELECT COUNT(DISTINCT i.no_control, i.id_grupo) AS total
      FROM inscripcion i
      LEFT JOIN calificacion_final cf ON cf.no_control = i.no_control AND cf.id_grupo = i.id_grupo
      WHERE i.estatus = 'Cursando' AND cf.calificacion_oficial IS NULL
    `,
  };
  const keys = Object.keys(queries);
  const results = {};
  let done = 0;
  keys.forEach((key) => {
    db.query(queries[key], (err, rows) => {
      results[key] = err ? 0 : (rows[0]?.total ?? 0);
      if (++done === keys.length) res.json(results);
    });
  });
});

// ─── GET todos los usuarios del sistema ───────────────────────────────────
router.get("/usuarios", soloAdmin, (req, res) => {
  db.query(
    `SELECT id_usuario, username, rol, id_referencia, activo, fecha_creacion, ultimo_acceso
     FROM usuario ORDER BY rol, username`,
    (err, results) => {
      if (err)
        return res.status(500).json({ error: "Error interno del servidor" });
      res.json(results);
    },
  );
});

// ─── POST crear usuario para cualquier rol ────────────────────────────────
router.post("/usuarios", soloAdmin, async (req, res) => {
  const { username, password, rol, id_referencia } = req.body;
  if (!username || !password || !rol || !id_referencia)
    return res.status(400).json({ error: "Faltan campos requeridos" });
  if (!["administrador", "maestro", "alumno"].includes(rol))
    return res.status(400).json({ error: "Rol inválido" });
  try {
    const hash = await bcrypt.hash(password, 10);
    db.query(
      "INSERT INTO usuario (username, pwd, rol, id_referencia) VALUES (?, ?, ?, ?)",
      [username, hash, rol, id_referencia],
      (err, result) => {
        if (err) {
          if (err.code === "ER_DUP_ENTRY")
            return res.status(409).json({ error: "El username ya existe" });
          return res.status(500).json({ error: "Error interno del servidor" });
        }
        res.status(201).json({
          success: true,
          mensaje: "Usuario creado",
          id_usuario: result.insertId,
        });
      },
    );
  } catch {
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// ─── PUT activar/desactivar usuario ───────────────────────────────────────
router.put("/usuarios/:id/estatus", soloAdmin, (req, res) => {
  const { activo } = req.body;
  if (activo === undefined)
    return res.status(400).json({ error: "El campo activo es requerido" });

  db.query(
    "UPDATE usuario SET activo = ? WHERE id_usuario = ?",
    [activo ? 1 : 0, req.params.id],
    (err, result) => {
      if (err)
        return res.status(500).json({ error: "Error interno del servidor" });
      if (!result.affectedRows)
        return res.status(404).json({ error: "Usuario no encontrado" });

      db.query(
        "SELECT rol, id_referencia FROM usuario WHERE id_usuario = ?",
        [req.params.id],
        (err2, rows) => {
          if (!err2 && rows.length && rows[0].rol === "administrador") {
            db.query(
              "UPDATE administrador SET activo = ? WHERE rfc = ?",
              [activo ? 1 : 0, rows[0].id_referencia],
              () => {},
            );
          }
          res.json({
            success: true,
            mensaje: `Usuario ${activo ? "activado" : "desactivado"}`,
          });
        },
      );
    },
  );
});

// ─── PUT resetear contraseña de usuario ───────────────────────────────────
router.put("/usuarios/:id/password", soloAdmin, async (req, res) => {
  const { nuevaPassword } = req.body;
  if (!nuevaPassword)
    return res.status(400).json({ error: "La nueva contraseña es requerida" });
  try {
    const hash = await bcrypt.hash(nuevaPassword, 10);
    db.query(
      "UPDATE usuario SET pwd = ? WHERE id_usuario = ?",
      [hash, req.params.id],
      (err, result) => {
        if (err)
          return res.status(500).json({ error: "Error interno del servidor" });
        if (!result.affectedRows)
          return res.status(404).json({ error: "Usuario no encontrado" });
        res.json({ success: true, mensaje: "Contraseña actualizada" });
      },
    );
  } catch {
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// ── ADMINISTRADORES ────────────────────────────────────────────────────────────

// ─── GET todos los administradores ────────────────────────────────────────
router.get("/administradores", soloAdmin, (req, res) => {
  db.query(
    `SELECT rfc, nombre, apellido_paterno, apellido_materno,
            correo_institucional, correo_personal, tel_celular, activo
     FROM administrador ORDER BY activo DESC, nombre`,
    (err, results) => {
      if (err)
        return res.status(500).json({ error: "Error interno del servidor" });
      res.json(results);
    },
  );
});

// ─── POST crear administrador + usuario ───────────────────────────────────
router.post("/administradores", soloAdmin, async (req, res) => {
  const {
    rfc,
    username,
    nombre,
    apellido_paterno,
    apellido_materno,
    correo_institucional,
    correo_personal,
    tel_celular,
    password,
  } = req.body;

  if (
    !rfc ||
    !username ||
    !nombre ||
    !apellido_paterno ||
    !correo_institucional ||
    !password
  )
    return res.status(400).json({
      error:
        "Faltan campos requeridos (rfc, username, nombre, apellido_paterno, correo_institucional, password)",
    });

  if (rfc.length < 12 || rfc.length > 13)
    return res
      .status(400)
      .json({ error: "El RFC debe tener entre 12 y 13 caracteres" });

  try {
    const hash = await bcrypt.hash(password, 10);
    const rfcUpper = rfc.toUpperCase();
    const usernameTrimmed = username.trim();

    db.query(
      `INSERT INTO administrador
         (rfc, nombre, apellido_paterno, apellido_materno,
          correo_institucional, correo_personal, tel_celular)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        rfcUpper,
        nombre,
        apellido_paterno,
        apellido_materno ?? null,
        correo_institucional,
        correo_personal ?? null,
        tel_celular ?? null,
      ],
      (err) => {
        if (err) {
          if (err.code === "ER_DUP_ENTRY")
            return res
              .status(409)
              .json({ error: "Ya existe un administrador con ese RFC" });
          return res.status(500).json({ error: "Error interno del servidor" });
        }
        db.query(
          "INSERT INTO usuario (username, pwd, rol, id_referencia) VALUES (?, ?, 'administrador', ?)",
          [usernameTrimmed, hash, rfcUpper],
          (err2) => {
            if (err2) {
              if (err2.code === "ER_DUP_ENTRY")
                return res
                  .status(409)
                  .json({ error: "El nombre de usuario ya está en uso" });
              return res
                .status(500)
                .json({ error: "Error interno del servidor" });
            }
            res.status(201).json({
              success: true,
              mensaje: "Administrador creado",
              rfc: rfcUpper,
            });
          },
        );
      },
    );
  } catch {
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// ─── PUT editar administrador ─────────────────────────────────────────────
router.put("/administradores/:id", soloAdmin, (req, res) => {
  const {
    nombre,
    apellido_paterno,
    apellido_materno,
    correo_institucional,
    correo_personal,
    tel_celular,
  } = req.body;

  if (!nombre || !apellido_paterno || !correo_institucional)
    return res.status(400).json({ error: "Faltan campos requeridos" });

  db.query(
    `UPDATE administrador
     SET nombre=?, apellido_paterno=?, apellido_materno=?,
         correo_institucional=?, correo_personal=?, tel_celular=?
     WHERE rfc=?`,
    [
      nombre,
      apellido_paterno,
      apellido_materno ?? null,
      correo_institucional,
      correo_personal ?? null,
      tel_celular ?? null,
      req.params.id,
    ],
    (err, r) => {
      if (err)
        return res.status(500).json({ error: "Error interno del servidor" });
      if (!r.affectedRows)
        return res.status(404).json({ error: "Administrador no encontrado" });
      res.json({ success: true, mensaje: "Administrador actualizado" });
    },
  );
});

// ─── DELETE desactivar administrador ──────────────────────────────────────
router.delete("/administradores/:id", soloAdmin, (req, res) => {
  if (String(req.usuario.id_referencia) === String(req.params.id))
    return res
      .status(400)
      .json({ error: "No puedes desactivar tu propia cuenta" });

  db.query(
    "UPDATE administrador SET activo=0 WHERE rfc=?",
    [req.params.id],
    (err, r) => {
      if (err)
        return res.status(500).json({ error: "Error interno del servidor" });
      if (!r.affectedRows)
        return res.status(404).json({ error: "Administrador no encontrado" });
      db.query(
        "UPDATE usuario SET activo=0 WHERE id_referencia=? AND rol='administrador'",
        [req.params.id],
        () => res.json({ success: true, mensaje: "Administrador desactivado" }),
      );
    },
  );
});

// ── RESPALDO ───────────────────────────────────────────────────────────────────

// Tablas del respaldo, de las que no dependen de nadie a las que dependen de otras.
// Quedan fuera nodo_sync y nodo_pendiente: se vuelven a llenar al sincronizar con NODO.
const TABLAS_RESPALDO = [
  { clave: "carreras", tabla: "carrera" },
  { clave: "periodos", tabla: "periodo_escolar" },
  { clave: "materias", tabla: "materia" },
  { clave: "unidades", tabla: "unidad" },
  { clave: "alumnos", tabla: "alumno" },
  { clave: "maestros", tabla: "maestro" },
  { clave: "administradores", tabla: "administrador" },
  { clave: "usuarios", tabla: "usuario" },
  { clave: "reticula", tabla: "reticula" },
  { clave: "tipo_actividad", tabla: "tipo_actividad" },
  { clave: "unidad_tipo_actividad", tabla: "unidad_tipo_actividad" },
  { clave: "materia_actividad", tabla: "materia_actividad" },
  { clave: "grupos", tabla: "grupo" },
  { clave: "grupo_unidad", tabla: "grupo_unidad" },
  { clave: "grupo_unidad_layout", tabla: "grupo_unidad_layout" },
  { clave: "config_evaluacion_unidad", tabla: "config_evaluacion_unidad" },
  { clave: "inscripciones", tabla: "inscripcion" },
  { clave: "actividades", tabla: "actividad" },
  { clave: "resultado_actividad", tabla: "resultado_actividad" },
  { clave: "calificaciones_unidad", tabla: "calificacion_unidad" },
  { clave: "calificaciones_final", tabla: "calificacion_final" },
  { clave: "bonus_unidad", tabla: "bonusunidad" },
  { clave: "bonus_final", tabla: "bonusfinal" },
  { clave: "modificaciones_final", tabla: "modificacionfinal" },
  { clave: "clases", tabla: "sesion_clase" },
  { clave: "asistencia", tabla: "asistencia" },
];

// ─── GET exportar respaldo completo del sistema ────────────────────────────
router.get("/backup", soloAdmin, async (req, res) => {
  console.log(`[BACKUP] ${new Date().toISOString()} — usuario: ${req.usuario.username} (${req.usuario.id_referencia}) descargó el respaldo del sistema`);
  let conn;
  try {
    conn = await db.promise().getConnection();
    // Todas las tablas se leen en el mismo instante
    await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");
    const datos = {};
    for (const { clave, tabla } of TABLAS_RESPALDO) {
      try {
        // dateStrings: fechas y horas tal como están guardadas, sin pasar por la zona horaria
        [datos[clave]] = await conn.query({ sql: `SELECT * FROM \`${tabla}\``, dateStrings: true });
      } catch (e) {
        if (e.code !== "ER_NO_SUCH_TABLE") throw e; // base sin alguna migración
        datos[clave] = [];
      }
    }
    await conn.query("COMMIT");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="rca_backup_${new Date().toISOString().slice(0, 10)}.json"`,
    );
    res.json({
      sistema: "RCA",
      version: "1.2",
      fecha_backup: new Date().toISOString(),
      datos,
    });
  } catch (e) {
    console.error("[BACKUP]", e.message);
    if (conn) await conn.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: "No se pudo generar el respaldo" });
  } finally {
    if (conn) conn.release();
  }
});

// ─── POST importar respaldo JSON ──────────────────────────────────────────
// Reemplaza los registros que ya existen por los del archivo; lo que no está en el archivo se conserva.
router.post("/backup/restore", soloAdmin, async (req, res) => {
  const { datos, sistema } = req.body || {};

  if (!datos || sistema !== "RCA")
    return res
      .status(400)
      .json({ error: "El archivo no es un respaldo válido del sistema RCA" });

  // Los respaldos 1.1 traen las fechas en UTC («2026-12-17T06:00:00.000Z»): se regresan a la hora local
  const p2 = (n) => String(n).padStart(2, "0");
  const valor = (v) => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) return v;
    const d = new Date(v);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  };
  const LOTE = 200;
  const resumen = {};
  let conn;

  try {
    // Una sola conexión: FOREIGN_KEY_CHECKS vale por conexión, y sin él REPLACE borraría en cascada
    conn = await db.promise().getConnection();
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    await conn.beginTransaction();

    for (const { clave, tabla } of TABLAS_RESPALDO) {
      const filas = Array.isArray(datos[clave]) ? datos[clave] : [];
      let insertadas = 0,
        omitidas = 0;

      for (let i = 0; i < filas.length; i += LOTE) {
        const lote = filas.slice(i, i + LOTE);
        const cols = Object.keys(lote[0] || {});
        const insertar = (grupo) =>
          conn.query("REPLACE INTO ?? (??) VALUES ?", [tabla, cols, grupo.map((f) => cols.map((c) => valor(f[c])))]);
        try {
          await insertar(lote);
          insertadas += lote.length;
        } catch (e) {
          if (e.fatal) throw e;
          // Alguna fila del lote no entra: se intentan una por una
          for (const fila of lote) {
            try {
              await insertar([fila]);
              insertadas++;
            } catch (e2) {
              if (e2.fatal) throw e2;
              omitidas++;
            }
          }
        }
      }

      resumen[clave] = { insertadas, omitidas };
    }

    await conn.commit();
    console.log(`[RESTORE] ${new Date().toISOString()} — usuario: ${req.usuario.username} (${req.usuario.id_referencia}) restauró un respaldo`);
    return res.json({
      success: true,
      mensaje: "Respaldo restaurado correctamente",
      resumen,
    });
  } catch (err) {
    console.error("[RESTORE]", err.message);
    if (conn) await conn.rollback().catch(() => {});
    return res
      .status(500)
      .json({ error: "Error al restaurar el respaldo. No se cambió nada." });
  } finally {
    if (conn) {
      try {
        await conn.query("SET FOREIGN_KEY_CHECKS = 1");
        conn.release();
      } catch {
        conn.destroy();
      }
    }
  }
});

// ── PERFIL PROPIO ──────────────────────────────────────────────────────────────

// ─── PUT cambiar contraseña del usuario autenticado ────────────────────────
router.put("/mi-password", verificarToken, async (req, res) => {
  const { passwordActual, nuevaPassword } = req.body;

  if (!passwordActual || !nuevaPassword)
    return res.status(400).json({ error: "Faltan campos requeridos" });
  if (nuevaPassword.length < 6)
    return res
      .status(400)
      .json({ error: "La contraseña debe tener al menos 6 caracteres" });

  db.query(
    "SELECT id_usuario, pwd FROM usuario WHERE id_usuario = ?",
    [req.usuario.id_usuario],
    async (err, rows) => {
      if (err || !rows.length)
        return res.status(404).json({ error: "Usuario no encontrado" });

      const valida = await bcrypt.compare(passwordActual, rows[0].pwd);
      if (!valida)
        return res.status(401).json({ error: "Contraseña actual incorrecta" });

      const hash = await bcrypt.hash(nuevaPassword, 10);
      db.query(
        "UPDATE usuario SET pwd = ? WHERE id_usuario = ?",
        [hash, req.usuario.id_usuario],
        (e) => {
          if (e) return res.status(500).json({ error: "Error interno" });
          res.json({
            success: true,
            mensaje: "Contraseña actualizada correctamente",
          });
        },
      );
    },
  );
});

module.exports = router;
