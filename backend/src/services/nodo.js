// src/services/nodo.js
// Conexión con NODO (la red de la comunidad del Tec): «Entrar con NODO» y alta automática de alumnos.
//
//  · Entrar con NODO: OAuth 2 con PKCE. NODO dice quién es la persona y RCA le abre su sesión de siempre (JWT).
//    Las contraseñas de NODO y de RCA son distintas; RCA nunca ve la de NODO.
//  · Alta automática: cada pocos minutos RCA pide a NODO las cuentas nuevas de estudiantes (ya registradas y con
//    su aviso aceptado) y crea su alumno y su usuario con el número de control real. Lo que no puede resolver solo
//    (carrera desconocida, número ya vinculado a otra cuenta) queda en
//    «nodo_pendiente» para que la administración lo revise.
//
// Variables (.env): NODO_API_URL, NODO_APP_URL, NODO_CLIENT_ID, NODO_CLIENT_SECRET, NODO_REDIRECT_URI
// y, opcional, NODO_SYNC_MINUTOS (5 por defecto; 0 la apaga).
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const db = require("../db");

const q = (sql, params = []) => db.promise().query(sql, params).then(([rows]) => rows);
const limpiarUrl = (u) => String(u || "").trim().replace(/\/+$/, "");

function cfg() {
  return {
    api: limpiarUrl(process.env.NODO_API_URL),
    app: limpiarUrl(process.env.NODO_APP_URL),
    clientId: (process.env.NODO_CLIENT_ID || "").trim(),
    secret: (process.env.NODO_CLIENT_SECRET || "").trim(),
    redirect: (process.env.NODO_REDIRECT_URI || "").trim(),
  };
}
const activo = () => {
  const c = cfg();
  return !!(c.api && c.app && c.clientId && c.secret && c.redirect);
};

// ── OAuth ─────────────────────────────────────────────────────────────────
const b64url = (buf) => Buffer.from(buf).toString("base64url");

function pkce() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge, state: b64url(crypto.randomBytes(16)) };
}

function urlAutorizar(state, challenge) {
  const c = cfg();
  const u = new URL(`${c.app}/autorizar`);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: c.clientId,
    redirect_uri: c.redirect,
    scope: "perfil academico correo",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

class ErrorNodo extends Error {
  constructor(clave, detalle) {
    super(detalle || clave);
    this.clave = clave;
  }
}

async function pedirToken(params) {
  const c = cfg();
  const res = await fetch(`${c.api}/oauth/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.secret)}`).toString("base64"),
    },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token)
    throw new ErrorNodo(data.error === "invalid_grant" ? "sesion" : "error", `NODO /oauth/token: ${data.error || res.status} ${data.error_description || ""}`);
  return data;
}

const canjearCodigo = (code, verifier) =>
  pedirToken({ grant_type: "authorization_code", code, redirect_uri: cfg().redirect, code_verifier: verifier });

async function getNodo(path, token) {
  const res = await fetch(`${cfg().api}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ErrorNodo("error", `NODO ${path}: ${data.error || res.status} ${data.error_description || ""}`);
  return data;
}

const quienEs = (token) => getNodo("/v1/me", token);

// Token de la app (para la lista de cuentas): se reutiliza hasta un minuto antes de que venza.
let tokenApp = null;
async function tokenDeApp() {
  if (tokenApp && tokenApp.vence > Date.now()) return tokenApp.valor;
  const t = await pedirToken({ grant_type: "client_credentials" });
  tokenApp = { valor: t.access_token, vence: Date.now() + (t.expires_in - 60) * 1000 };
  return tokenApp.valor;
}

// ── Datos ─────────────────────────────────────────────────────────────────
/**
 * «María José Pérez López» → nombre «María José», paterno «Pérez», materno «López». Las partículas van con su apellido
 * («Carolina de la Fuente Ortiz» → paterno «de la Fuente»). La administración puede corregirlo en Alumnos.
 */
const PARTICULAS = new Set(["de", "del", "la", "las", "los", "y", "san", "santa", "van", "von", "mac", "mc"]);
function tomarApellido(p) {
  const w = [p.pop()];
  while (p.length > 1 && PARTICULAS.has(p[p.length - 1].toLowerCase())) w.unshift(p.pop());
  return w.join(" ");
}
function dividirNombre(completo) {
  const p = String(completo || "").trim().split(/\s+/).filter(Boolean);
  if (p.length === 0) return { nombre: "Sin nombre", apellido_paterno: "", apellido_materno: null };
  if (p.length === 1) return { nombre: p[0], apellido_paterno: "", apellido_materno: null };
  if (p.length === 2) return { nombre: p[0], apellido_paterno: p[1], apellido_materno: null };
  let materno = tomarApellido(p), paterno = null;
  if (p.length >= 2) paterno = tomarApellido(p);
  else { paterno = materno; materno = null; }
  return { nombre: p.join(" "), apellido_paterno: paterno, apellido_materno: materno };
}

const normalizar = (s) =>
  String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const sinPrefijo = (s) => s.replace(/^(ingenieria|licenciatura|ing|lic)( en)? /, "");

/** La carrera de NODO («Ingeniería en Sistemas Computacionales») → id_carrera de RCA, por nombre o siglas. */
async function buscarCarrera(carreraNodo, cache) {
  const n = normalizar(carreraNodo);
  if (!n) return null;
  const carreras = cache || (await q("SELECT id_carrera, nombre_carrera, siglas FROM carrera"));
  const exacta = carreras.find((c) => normalizar(c.nombre_carrera) === n || (c.siglas && normalizar(c.siglas) === n));
  if (exacta) return exacta.id_carrera;
  const corta = sinPrefijo(n);
  const parecidas = carreras.filter((c) => sinPrefijo(normalizar(c.nombre_carrera)) === corta);
  return parecidas.length === 1 ? parecidas[0].id_carrera : null;
}

function correoInstitucional(no_control) {
  return `L${no_control}@veracruz.tecnm.mx`;
}

async function guardarPendiente(p, motivo, detalle) {
  const a = p.academico || {};
  await q(
    `INSERT INTO nodo_pendiente (nodo_id, no_control, nombre, correo, carrera, motivo, detalle)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE no_control = VALUES(no_control), nombre = VALUES(nombre), correo = VALUES(correo),
       carrera = VALUES(carrera), motivo = VALUES(motivo), detalle = VALUES(detalle), fecha = NOW()`,
    [p.id, a.numero_control ? String(a.numero_control).slice(0, 8) : null, String(p.perfil?.nombre || "Sin nombre").slice(0, 160),
      p.correo ? String(p.correo).slice(0, 120) : null, a.carrera ? String(a.carrera).slice(0, 120) : null, motivo, detalle ? String(detalle).slice(0, 255) : null],
  );
  return { pendiente: motivo };
}

/**
 * Asegura que el estudiante de NODO tenga su alumno y su usuario en RCA.
 *   p: la persona como la da NODO ({ id, tipo, perfil, academico, correo }).
 *   opciones.id_carrera: carrera elegida por la administración.
 * Devuelve { estado: 'existe' | 'vinculado' | 'creado', id_usuario } o { pendiente: motivo }.
 */
async function asegurarAlumno(p, opciones = {}, cacheCarreras) {
  const ya = await q("SELECT id_usuario FROM usuario WHERE nodo_id = ?", [p.id]);
  if (ya.length) return { estado: "existe", id_usuario: ya[0].id_usuario };

  const a = p.academico || {};
  const nc = String(a.numero_control || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{1,8}$/.test(nc))
    return guardarPendiente(p, "sin_control", nc ? `«${nc}» no cabe en RCA (máximo 8 caracteres)` : "Su cuenta de NODO no tiene número de control");
  // En NODO todos los números de control ya están confirmados: se usa tal cual.

  const usuarios = await q("SELECT id_usuario, nodo_id FROM usuario WHERE username = ? AND rol = 'alumno'", [nc]);
  if (usuarios.length) {
    const u = usuarios[0];
    if (u.nodo_id && u.nodo_id !== p.id) return guardarPendiente(p, "conflicto", `El alumno ${nc} ya está vinculado a otra cuenta de NODO`);
    await q("UPDATE usuario SET nodo_id = ? WHERE id_usuario = ? AND nodo_id IS NULL", [p.id, u.id_usuario]);
    await q("DELETE FROM nodo_pendiente WHERE nodo_id = ?", [p.id]);
    return { estado: "vinculado", id_usuario: u.id_usuario };
  }

  const alumnoPrevio = (await q("SELECT no_control FROM alumno WHERE no_control = ?", [nc])).length > 0;
  let id_carrera = opciones.id_carrera || null;
  if (!alumnoPrevio && !id_carrera) {
    id_carrera = await buscarCarrera(a.carrera, cacheCarreras);
    if (!id_carrera) return guardarPendiente(p, "carrera", a.carrera ? `No hay en RCA una carrera que coincida con «${a.carrera}»` : "Su cuenta de NODO no tiene carrera");
  }

  const n = dividirNombre(p.perfil?.nombre);
  const institucional = correoInstitucional(nc);
  const personal = p.correo && String(p.correo).toLowerCase() !== institucional.toLowerCase() ? String(p.correo).slice(0, 100) : null;
  // Contraseña al azar que nadie conoce: entra con NODO y, si quiere, crea su contraseña de RCA en su primer acceso.
  const pwd = await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 10);

  const conn = await db.promise().getConnection();
  try {
    await conn.beginTransaction();
    if (!alumnoPrevio)
      await conn.query(
        `INSERT INTO alumno (no_control, id_carrera, nombre, apellido_paterno, apellido_materno, correo_institucional, correo_personal)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [nc, id_carrera, n.nombre.slice(0, 80), n.apellido_paterno.slice(0, 50), n.apellido_materno ? n.apellido_materno.slice(0, 50) : null, institucional, personal],
      );
    const [r] = await conn.query(
      "INSERT INTO usuario (username, pwd, rol, id_referencia, activo, primer_acceso, nodo_id) VALUES (?, ?, 'alumno', ?, 1, 1, ?)",
      [nc, pwd, nc, p.id],
    );
    await conn.query("DELETE FROM nodo_pendiente WHERE nodo_id = ?", [p.id]);
    await conn.query("UPDATE nodo_sync SET creadas = creadas + 1 WHERE id = 1");
    await conn.commit();
    return { estado: "creado", id_usuario: r.insertId };
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e.code === "ER_DUP_ENTRY") return guardarPendiente(p, "conflicto", `Ya existe un usuario o alumno con ${nc}`);
    throw e;
  } finally {
    conn.release();
  }
}

/**
 * Docentes: nunca se crean desde NODO. La administración los da de alta en RCA (con su RFC) y la primera vez que entran
 * con NODO se vinculan por su correo institucional. Los administradores NUNCA entran ni se vinculan por NODO: sus roles
 * de NODO no llegan a RCA, y un administrador de RCA solo lo crea la administración de RCA (entra con su contraseña).
 */
async function vincularDocente(p) {
  const ya = await q("SELECT id_usuario, rol FROM usuario WHERE nodo_id = ?", [p.id]);
  if (ya.length) {
    if (ya[0].rol !== "maestro") throw new ErrorNodo("solo_password");
    return { id_usuario: ya[0].id_usuario };
  }
  const correo = String(p.correo || "").trim();
  if (!correo) throw new ErrorNodo("sin_cuenta");
  const filas = await q(
    `SELECT u.id_usuario, u.nodo_id FROM usuario u JOIN maestro m ON m.rfc = u.id_referencia
      WHERE u.rol = 'maestro' AND m.correo_institucional = ?`,
    [correo],
  );
  if (filas.length !== 1) throw new ErrorNodo("sin_cuenta");
  if (filas[0].nodo_id && filas[0].nodo_id !== p.id) throw new ErrorNodo("conflicto");
  await q("UPDATE usuario SET nodo_id = ? WHERE id_usuario = ? AND nodo_id IS NULL", [p.id, filas[0].id_usuario]);
  return { id_usuario: filas[0].id_usuario };
}

/** Quien entra con NODO → su id_usuario de RCA (lo crea o lo vincula si hace falta). */
async function usuarioDe(p) {
  if (p.tipo === "estudiante") {
    const r = await asegurarAlumno(p);
    if (r.pendiente) throw new ErrorNodo(r.pendiente);
    return r.id_usuario;
  }
  return (await vincularDocente(p)).id_usuario;
}

// ── Sincronización ────────────────────────────────────────────────────────
let corriendo = null;

/** Lee de NODO las cuentas nuevas de estudiantes y las da de alta. Si ya está corriendo, espera esa misma vuelta. */
function sincronizar() {
  if (!activo()) return Promise.resolve({ error: "La conexión con NODO no está configurada." });
  if (corriendo) return corriendo;
  corriendo = (async () => {
    const r = { revisadas: 0, creadas: 0, vinculadas: 0, pendientes: 0 };
    try {
      const token = await tokenDeApp();
      const carreras = await q("SELECT id_carrera, nombre_carrera, siglas FROM carrera");
      let [{ cursor_nodo: cursor } = {}] = await q("SELECT cursor_nodo FROM nodo_sync WHERE id = 1");
      for (let vuelta = 0; vuelta < 50; vuelta++) {
        const params = new URLSearchParams({ tipo: "estudiante", limite: "100" });
        if (cursor) params.set("cursor", cursor);
        const lote = await getNodo(`/v1/cuentas?${params}`, token);
        for (const p of lote.cuentas || []) {
          r.revisadas++;
          const x = await asegurarAlumno(p, {}, carreras);
          if (x.pendiente) r.pendientes++;
          else if (x.estado === "creado") r.creadas++;
          else if (x.estado === "vinculado") r.vinculadas++;
        }
        // Se guarda después de cada tanda: si algo falla, la siguiente vuelta sigue desde aquí.
        if (lote.cursor && lote.cursor !== cursor) {
          cursor = lote.cursor;
          await q("UPDATE nodo_sync SET cursor_nodo = ? WHERE id = 1", [cursor]);
        }
        if (!lote.hay_mas) break;
      }
      await q("UPDATE nodo_sync SET ultima_sync = NOW(), ultimo_error = NULL WHERE id = 1");
      return r;
    } catch (e) {
      tokenApp = null;
      console.error("[nodo] sincronización:", e.message);
      await q("UPDATE nodo_sync SET ultima_sync = NOW(), ultimo_error = ? WHERE id = 1", [String(e.message).slice(0, 255)]).catch(() => {});
      return { ...r, error: "No se pudo sincronizar con NODO. Revisa el registro del servidor." };
    } finally {
      corriendo = null;
    }
  })();
  return corriendo;
}

function iniciarSincronizacion() {
  const min = Number(process.env.NODO_SYNC_MINUTOS ?? 5);
  if (!activo() || !(min > 0)) return;
  setTimeout(() => void sincronizar(), 15_000).unref();
  setInterval(() => void sincronizar(), min * 60_000).unref();
  console.log(`[nodo] Alta automática desde NODO cada ${min} min`);
}

module.exports = {
  activo, pkce, urlAutorizar, canjearCodigo, quienEs, usuarioDe, asegurarAlumno, buscarCarrera,
  dividirNombre, sincronizar, iniciarSincronizacion, ErrorNodo,
};
