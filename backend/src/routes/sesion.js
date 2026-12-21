// src/routes/sesion.js
// «Mantener sesión iniciada»: recordar la sesión en este equipo durante 7 días.
//
//   POST /sesion/recordar   recién iniciada la sesión (token normal): deja la cookie en este equipo
//   POST /sesion/renovar    el login cambia la cookie por una sesión normal (mismo JWT de 8 h que /login)
//   POST /sesion/olvidar    al cerrar sesión: borra la cookie
//
// La cookie es HttpOnly y va firmada con una clave distinta a la de las sesiones, así que no sirve como token
// de la API. Lleva una huella de la contraseña: si la contraseña cambia o la cuenta se desactiva, deja de valer.
const crypto = require("crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const db = require("../db");
const { verificarToken } = require("../middleware/auth");

const q = (sql, params = []) => db.promise().query(sql, params).then(([rows]) => rows);
const COOKIE = "rca_recordar";
const SIETE_DIAS = 7 * 24 * 60 * 60;
const RECIEN_INICIADA = 15 * 60; // segundos: un token viejo no puede convertirse en una sesión recordada
const CLAVE = crypto.createHmac("sha256", process.env.JWT_SECRET).update("rca-sesion-recordada").digest("hex");
const VERIFICAR = { algorithms: ["HS256"] };

// Holgado a propósito: muchos equipos del plantel salen a internet con la misma IP.
const limitador = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Demasiados intentos. Espera un minuto." },
});

const huella = (pwd) => crypto.createHmac("sha256", CLAVE).update(String(pwd)).digest("hex");

function leerCookie(req) {
  for (const parte of String(req.headers.cookie || "").split(";")) {
    const i = parte.indexOf("=");
    if (i > 0 && parte.slice(0, i).trim() === COOKIE) return parte.slice(i + 1).trim();
  }
  return "";
}
function ponerCookie(req, res, valor, maxAge) {
  const segura = req.secure ? "; Secure" : "";
  res.append("Set-Cookie", `${COOKIE}=${valor}; Path=/sesion; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${segura}`);
}
function recordar(req, res, u, via) {
  const datos = { id_usuario: u.id_usuario, huella: huella(u.pwd) };
  if (via === "nodo") datos.via = "nodo";
  ponerCookie(req, res, jwt.sign(datos, CLAVE, { expiresIn: SIETE_DIAS }), SIETE_DIAS);
}

async function nombreDe(u) {
  const tabla = { alumno: ["alumno", "no_control"], maestro: ["maestro", "rfc"], administrador: ["administrador", "rfc"] }[u.rol];
  if (!tabla) return null;
  const [p] = await q(`SELECT nombre, apellido_paterno FROM ${tabla[0]} WHERE ${tabla[1]} = ?`, [u.id_referencia]);
  return p ? `${p.nombre} ${p.apellido_paterno}`.trim() : null;
}

const r = express.Router();
r.use(limitador, (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

r.post("/recordar", verificarToken, async (req, res) => {
  if (Date.now() / 1000 - req.usuario.iat > RECIEN_INICIADA)
    return res.status(403).json({ success: false, message: "Vuelve a iniciar sesión para mantenerla abierta." });
  try {
    const [u] = await q("SELECT id_usuario, pwd, activo FROM usuario WHERE id_usuario = ?", [req.usuario.id_usuario]);
    if (!u || u.activo !== 1) return res.status(403).json({ success: false, message: "Cuenta desactivada." });
    recordar(req, res, u, req.usuario.via);
    res.json({ success: true });
  } catch (e) {
    console.error("[sesion] recordar:", e.message);
    res.status(500).json({ success: false, message: "Error interno del servidor" });
  }
});

r.post("/renovar", async (req, res) => {
  const terminar = () => {
    ponerCookie(req, res, "", 0);
    res.status(401).json({ success: false, message: "Tu sesión terminó. Vuelve a entrar." });
  };
  let guardada;
  try {
    guardada = jwt.verify(leerCookie(req), CLAVE, VERIFICAR);
  } catch {
    return terminar();
  }
  try {
    const [u] = await q("SELECT * FROM usuario WHERE id_usuario = ?", [guardada.id_usuario]);
    if (!u || u.activo !== 1 || guardada.huella !== huella(u.pwd)) return terminar();
    const nombre = await nombreDe(u);
    if (!nombre) return terminar();
    await q("UPDATE usuario SET ultimo_acceso = NOW() WHERE id_usuario = ?", [u.id_usuario]);
    const datos = { id_usuario: u.id_usuario, id_referencia: u.id_referencia, username: u.username, rol: u.rol };
    if (guardada.via === "nodo") datos.via = "nodo";
    const token = jwt.sign(datos, process.env.JWT_SECRET, { expiresIn: "8h" });
    recordar(req, res, u, guardada.via); // los 7 días cuentan desde la última entrada
    res.json({ success: true, token, rol: u.rol, nombre });
  } catch (e) {
    console.error("[sesion] renovar:", e.message);
    res.status(500).json({ success: false, message: "Error interno del servidor" });
  }
});

r.post("/olvidar", (req, res) => {
  ponerCookie(req, res, "", 0);
  res.json({ success: true });
});

module.exports = r;
