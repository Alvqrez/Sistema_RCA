// src/routes/nodo.js
// «Entrar con NODO» y el panel de la conexión (ver src/services/nodo.js).
//
//   GET  /auth/nodo            manda a la persona a NODO (PKCE; el state y el verificador van en una cookie firmada)
//   GET  /auth/nodo/callback   NODO regresa aquí: se canjea el código, se identifica a la persona y se manda al
//                              login con un pase de un solo uso en el fragmento (#nodo=…), que nunca llega a los registros
//   POST /auth/nodo/canjear    el login cambia el pase por la sesión normal de RCA (mismo JWT que /login)
//   POST /auth/nodo/password   primer acceso por NODO: crea su contraseña de RCA sin pedir la «actual»
//   /api/nodo/…                administración: estado, «Sincronizar ahora» y pendientes
const express = require("express");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
const rateLimit = require("express-rate-limit");
const db = require("../db");
const nodo = require("../services/nodo");
const { verificarToken, soloAdmin } = require("../middleware/auth");

const q = (sql, params = []) => db.promise().query(sql, params).then(([rows]) => rows);
const COOKIE = "rca_nodo";
const LOGIN = "/shared/pages/login.html";

const limitador = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Demasiados intentos. Espera un minuto." },
});

function leerCookie(req, nombre) {
  for (const parte of String(req.headers.cookie || "").split(";")) {
    const i = parte.indexOf("=");
    if (i > 0 && parte.slice(0, i).trim() === nombre) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return null;
}
function ponerCookie(req, res, valor, maxAge) {
  const segura = req.secure ? "; Secure" : "";
  res.append("Set-Cookie", `${COOKIE}=${encodeURIComponent(valor)}; Path=/auth/nodo; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${segura}`);
}
const alLogin = (res, error) => res.redirect(302, `${LOGIN}#nodo_error=${encodeURIComponent(error)}`);

// Pases ya usados (un pase dura 60 s; con esto no se puede canjear dos veces).
const usados = new Map();
function marcarUsado(jti) {
  const ahora = Date.now();
  for (const [k, vence] of usados) if (vence < ahora) usados.delete(k);
  if (usados.has(jti)) return false;
  usados.set(jti, ahora + 120_000);
  return true;
}

/** Nombre para mostrar (igual que /login). */
async function nombreDe(u) {
  const tabla = { alumno: ["alumno", "no_control"], maestro: ["maestro", "rfc"], administrador: ["administrador", "rfc"] }[u.rol];
  if (!tabla) return null;
  const [p] = await q(`SELECT nombre, apellido_paterno FROM ${tabla[0]} WHERE ${tabla[1]} = ?`, [u.id_referencia]);
  return p ? `${p.nombre} ${p.apellido_paterno}`.trim() : null;
}

module.exports = function montarNodo(app) {
  const r = express.Router();

  r.get("/", limitador, (req, res) => {
    if (!nodo.activo()) return alLogin(res, "apagado");
    const { verifier, challenge, state } = nodo.pkce();
    ponerCookie(req, res, jwt.sign({ s: state, v: verifier }, process.env.JWT_SECRET, { expiresIn: "10m" }), 600);
    res.redirect(302, nodo.urlAutorizar(state, challenge));
  });

  r.get("/callback", limitador, async (req, res) => {
    const guardado = leerCookie(req, COOKIE);
    ponerCookie(req, res, "", 0);
    if (req.query.error) return alLogin(res, req.query.error === "access_denied" ? "cancelado" : "error");
    let sesion;
    try {
      sesion = jwt.verify(guardado || "", process.env.JWT_SECRET);
    } catch {
      return alLogin(res, "sesion");
    }
    if (!req.query.code || req.query.state !== sesion.s) return alLogin(res, "sesion");
    try {
      const t = await nodo.canjearCodigo(String(req.query.code), sesion.v);
      const persona = await nodo.quienEs(t.access_token);
      const id_usuario = await nodo.usuarioDe(persona);
      const pase = jwt.sign({ pase: 1, id_usuario }, process.env.JWT_SECRET, { expiresIn: "60s", jwtid: require("crypto").randomUUID() });
      res.set("Cache-Control", "no-store");
      res.redirect(302, `${LOGIN}#nodo=${encodeURIComponent(pase)}`);
    } catch (e) {
      if (e instanceof nodo.ErrorNodo) {
        if (e.clave === "error") console.error("[nodo] entrar:", e.message);
        return alLogin(res, e.clave);
      }
      console.error("[nodo] entrar:", e.message);
      alLogin(res, "error");
    }
  });

  r.post("/canjear", limitador, async (req, res) => {
    let pase;
    try {
      pase = jwt.verify(String(req.body?.codigo || ""), process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ success: false, message: "El enlace de NODO venció. Vuelve a entrar con NODO." });
    }
    if (!pase.pase || !pase.jti || !marcarUsado(pase.jti))
      return res.status(401).json({ success: false, message: "Ese enlace ya se usó. Vuelve a entrar con NODO." });
    try {
      const [u] = await q("SELECT * FROM usuario WHERE id_usuario = ?", [pase.id_usuario]);
      if (!u || u.activo !== 1) return res.status(403).json({ success: false, message: "Tu cuenta de RCA está desactivada. Escribe a la administración." });
      // Los administradores solo entran con su contraseña de RCA, nunca por NODO.
      if (u.rol !== "alumno" && u.rol !== "maestro") return res.status(403).json({ success: false, message: "Las cuentas de administración entran con su usuario y contraseña de RCA." });
      const nombre = await nombreDe(u);
      if (!nombre) return res.status(401).json({ success: false, message: "Error de perfil: no se encontró información del usuario." });
      await q("UPDATE usuario SET ultimo_acceso = NOW() WHERE id_usuario = ?", [u.id_usuario]);
      const token = jwt.sign(
        { id_usuario: u.id_usuario, id_referencia: u.id_referencia, username: u.username, rol: u.rol, via: "nodo" },
        process.env.JWT_SECRET,
        { expiresIn: "8h" },
      );
      res.json({ success: true, token, rol: u.rol, nombre, primer_acceso: u.primer_acceso === 1, via_nodo: true });
    } catch (e) {
      console.error("[nodo] canjear:", e.message);
      res.status(500).json({ success: false, message: "Error interno del servidor" });
    }
  });

  // Primer acceso por NODO: ya se identificó con NODO, así que no se le pide la contraseña «actual» (no la conoce).
  r.post("/password", limitador, verificarToken, async (req, res) => {
    const nueva = String(req.body?.password_nuevo || "");
    if (req.usuario.via !== "nodo") return res.status(403).json({ error: "Solo para quien entró con NODO." });
    if (nueva.length < 8) return res.status(400).json({ error: "La contraseña debe tener al menos 8 caracteres." });
    try {
      const [u] = await q("SELECT primer_acceso FROM usuario WHERE id_usuario = ?", [req.usuario.id_usuario]);
      if (!u) return res.status(404).json({ error: "Usuario no encontrado" });
      if (u.primer_acceso !== 1) return res.status(409).json({ error: "Ya tienes contraseña de RCA. Cámbiala desde tu cuenta." });
      await q("UPDATE usuario SET pwd = ?, primer_acceso = 0 WHERE id_usuario = ?", [await bcrypt.hash(nueva, 10), req.usuario.id_usuario]);
      res.json({ success: true, mensaje: "Contraseña creada" });
    } catch (e) {
      console.error("[nodo] password:", e.message);
      res.status(500).json({ error: "Error interno del servidor" });
    }
  });

  app.use("/auth/nodo", express.json(), r);

  // ── Administración ──────────────────────────────────────────────────────
  const adm = express.Router();

  adm.get("/estado", soloAdmin, async (req, res) => {
    try {
      const [s] = await q("SELECT ultima_sync, ultimo_error, creadas FROM nodo_sync WHERE id = 1");
      const [{ n }] = await q("SELECT COUNT(*) AS n FROM usuario WHERE nodo_id IS NOT NULL");
      const pendientes = await q("SELECT nodo_id, no_control, nombre, correo, carrera, motivo, detalle, fecha FROM nodo_pendiente ORDER BY fecha DESC LIMIT 500");
      const carreras = await q("SELECT id_carrera, nombre_carrera FROM carrera ORDER BY nombre_carrera");
      res.json({ activo: nodo.activo(), ultima_sync: s?.ultima_sync ?? null, ultimo_error: s?.ultimo_error ?? null, creadas: s?.creadas ?? 0, vinculados: n, pendientes, carreras });
    } catch (e) {
      console.error("[nodo] estado:", e.message);
      res.status(500).json({ error: "No se pudo leer el estado. ¿Ya corriste la migración v18?" });
    }
  });

  adm.post("/sincronizar", soloAdmin, async (req, res) => {
    const r = await nodo.sincronizar();
    res.status(r.error ? 502 : 200).json(r);
  });

  // La administración revisó un pendiente: se crea (o vincula) con la carrera elegida.
  adm.post("/pendientes/:id/aprobar", soloAdmin, async (req, res) => {
    try {
      const [p] = await q("SELECT * FROM nodo_pendiente WHERE nodo_id = ?", [req.params.id]);
      if (!p) return res.status(404).json({ error: "Ese pendiente ya no existe." });
      if (p.motivo === "conflicto" || p.motivo === "sin_control") return res.status(409).json({ error: "Este caso se resuelve a mano: no se puede aprobar." });
      const id_carrera = req.body?.id_carrera ? String(req.body.id_carrera) : null;
      if (id_carrera && !(await q("SELECT 1 FROM carrera WHERE id_carrera = ?", [id_carrera])).length)
        return res.status(400).json({ error: "Esa carrera no existe." });
      const persona = { id: p.nodo_id, tipo: "estudiante", perfil: { nombre: p.nombre }, correo: p.correo,
        academico: { numero_control: p.no_control, carrera: p.carrera } };
      const r = await nodo.asegurarAlumno(persona, { id_carrera });
      if (r.pendiente) {
        const [x] = await q("SELECT detalle FROM nodo_pendiente WHERE nodo_id = ?", [p.nodo_id]);
        return res.status(409).json({ error: x?.detalle || "No se pudo dar de alta." });
      }
      res.json({ success: true, estado: r.estado });
    } catch (e) {
      console.error("[nodo] aprobar:", e.message);
      res.status(500).json({ error: "Error interno del servidor" });
    }
  });

  adm.delete("/pendientes/:id", soloAdmin, async (req, res) => {
    try {
      await q("DELETE FROM nodo_pendiente WHERE nodo_id = ?", [req.params.id]);
      res.json({ success: true });
    } catch {
      res.status(500).json({ error: "Error interno del servidor" });
    }
  });

  app.use("/api/nodo", adm);
  nodo.iniciarSincronizacion();
};
