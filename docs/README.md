# Sistema RCA — Registro y Cálculo de Resultados Académicos

> Sistema de gestión académica para planteles del TecNM: los maestros capturan sus actividades por unidad, RCA calcula las calificaciones con las reglas del lineamiento de evaluación y los alumnos consultan sus resultados y registran su asistencia.

[![Estado](https://img.shields.io/badge/estado-activo-brightgreen)]()
[![Node.js](https://img.shields.io/badge/Node.js-≥18-green)]()
[![MySQL](https://img.shields.io/badge/MySQL-≥8.0-blue)]()
[![Licencia](https://img.shields.io/badge/licencia-todos%20los%20derechos%20reservados-red)](../LICENSE)

En uso en el **Instituto Tecnológico de Veracruz**. Sitio: <https://rca.elprofecoss.tech/>

---

## Descripción

RCA automatiza y valida el proceso de evaluación académica. Cada rol tiene su propio portal:

- **Administración:** catálogos del plantel, periodos, grupos con horario, inscripciones y cuentas.
- **Maestros:** configuración de actividades por unidad, captura de calificaciones, bonus, reportes y Calendario con pase de lista.
- **Alumnos:** consulta de calificaciones por materia y unidad, registro de asistencia y su historial.

### Qué incluye

- Registro de alumnos, maestros, carreras, materias, periodos y grupos.
- Estructura de evaluación por grupo: actividades con ponderaciones que deben sumar 100 %.
- Cálculo automático de promedios por unidad, calificación final y puntos extra con tope.
- **Calendario y pase de lista:** asistencia por clase, manual o con un código QR que cambia cada 30 segundos.
- **Entrar con NODO:** inicio de sesión con la cuenta de NODO y alta automática de alumnos.
- Modificación de la calificación final con justificación obligatoria, que queda registrada.
- Reportes y estadísticas, con exportación a CSV.
- Importación masiva desde CSV de los catálogos de inicio de periodo.

---

## Arquitectura

```
Sistema_RCA/
├── backend/                      # Node.js + Express (sirve también el frontend)
│   ├── server.js                 # Servidor, seguridad (helmet, CORS, límites) y rutas
│   ├── package.json
│   ├── .env.example              # Plantilla de variables de entorno
│   ├── src/
│   │   ├── db.js                 # Conexión MySQL
│   │   ├── middleware/auth.js    # Verificación de JWT y de roles
│   │   ├── services/             # calculo.js (reglas de cálculo), nodo.js (integración con NODO)
│   │   └── routes/               # API: admin/, maestro/, shared/ y nodo.js
│   └── frontend/                 # HTML + CSS + JavaScript sin framework
│       ├── landing/              # Página pública
│       ├── admin/  maestro/  alumno/   # Páginas y scripts de cada portal
│       └── shared/               # Login, Calendario, reportes, estilos (rca.css, rca-app.css), iconos y sidebar
│
├── database/
│   ├── rca_sistema_v16.sql       # Esquema base
│   └── migraciones/              # Cambios posteriores, en orden: v17 (calendario), v18 (NODO)
│
└── docs/
    └── README.md
```

### Stack

**Backend:** Node.js, Express 5, MySQL (`mysql2`), JWT, `bcrypt`, `helmet`, `express-rate-limit`.

**Frontend:** HTML5, CSS3 y JavaScript sin framework. Un solo sistema de diseño (`shared/css/rca.css` y `rca-app.css`), con modo claro y oscuro, y iconos propios.

---

## Instalación local

### Requisitos

- Node.js 18 o superior
- MySQL 8.0 o superior (la migración v17 usa funciones de ventana)

### 1. Clonar

```bash
git clone https://github.com/Alvqrez/Sistema_RCA.git
cd Sistema_RCA
```

### 2. Crear la base de datos

El esquema no crea la base: créala primero, importa el esquema y aplica las migraciones **en orden**.

```bash
mysql -u root -p -e "CREATE DATABASE rca_sistema CHARACTER SET utf8mb4 COLLATE utf8mb4_spanish_ci"
mysql -u root -p rca_sistema < database/rca_sistema_v16.sql
mysql -u root -p rca_sistema < database/migraciones/v17_calendario_asistencia.sql
mysql -u root -p rca_sistema < database/migraciones/v18_nodo.sql
```

Cada migración se ejecuta **una sola vez** por base de datos. En producción, córrela antes de subir el código que la usa.

### 3. Configurar el backend

```bash
cd backend
npm install
cp .env.example .env     # en Windows: copy .env.example .env
```

Edita `.env` con tus datos (ver [Variables de entorno](#variables-de-entorno)) y arranca:

```bash
npm start
```

### 4. Crear la primera cuenta de administrador

El esquema no trae usuarios. Crea el primer administrador insertando una fila en `administrador` y otra en `usuario` (`rol = 'administrador'`, `id_referencia` = su RFC y `pwd` con la contraseña cifrada con bcrypt). Después, desde su sesión, da de alta al resto de las cuentas o impórtalas desde CSV.

### 5. Entrar

Con el backend en marcha, abre <http://localhost:3000/> (landing) o <http://localhost:3000/login> (acceso al sistema).

El frontend decide solo a qué API apuntar ([config.js](../backend/frontend/shared/js/config.js)): en local usa el mismo servidor y nunca toca la base de producción.

---

## Variables de entorno

Plantilla completa en [backend/.env.example](../backend/.env.example). El archivo `.env` real **no se sube al repositorio**.

| Variable | Obligatoria | Para qué sirve |
|---|---|---|
| `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Sí | Conexión a MySQL |
| `PORT` | No | Puerto del servidor (3000 por defecto) |
| `JWT_SECRET` | Sí | Firma de las sesiones. Sin él, el servidor no arranca |
| `CORS_ORIGIN` | No | Orígenes permitidos, separados por coma. Sin ella se aceptan solo los locales (3000, 5500, 5173) |
| `NODO_API_URL`, `NODO_APP_URL`, `NODO_CLIENT_ID`, `NODO_CLIENT_SECRET`, `NODO_REDIRECT_URI` | Solo con NODO | Conexión con NODO (ver abajo) |
| `NODO_SYNC_MINUTOS` | No | Cada cuántos minutos se buscan alumnos nuevos en NODO (`0` = solo con «Sincronizar ahora») |

---

## Funciones principales

### Evaluación y cálculo

- Unidades por materia y actividades evaluables por unidad y grupo.
- Las ponderaciones de cada unidad deben sumar **100 %** antes de calcular.
- Una actividad no presentada (**NP**) vale 0.
- Los puntos extra suben la unidad con un tope de **100**.
- La calificación final es el **promedio de todas las unidades**.
- El redondeo del TecNM se aplica **solo al final**: desde .5 sube al entero siguiente.
- Aprobatoria: **70**.

### Calendario y pase de lista

- Cada grupo tiene un nombre como `4J4-A`: la clave de la materia más una letra automática por materia y periodo.
- La administración captura el horario del grupo (días y hora); el Calendario genera las clases del periodo.
- El maestro abre la clase, pone el tema, la liga a una unidad y pasa lista a mano o proyecta el **QR con un código de 6 dígitos que cambia cada 30 segundos**.
- El alumno registra su asistencia en RCA con ese código. Al terminar la clase, quien no se registró queda en **Falta**.
- Estados: Presente, Falta o Justificada. La justificada cuenta como asistencia.
- El porcentaje de asistencia (asistencias entre pases de lista) llena la actividad **Asistencia** de la captura. El maestro puede corregirlo.
- El límite de faltas solo avisa al maestro. El alumno consulta su historial clase por clase.

### Entrar con NODO

- Botón «Entrar con NODO» en el login (flujo OAuth con PKCE).
- Alta automática de alumnos desde NODO; las cuentas que no se pueden dar de alta solas quedan como pendientes para que la administración las apruebe o las descarte.
- Panel de la conexión en el portal de administración, con «Sincronizar ahora».
- Es opcional: sin las variables `NODO_*`, RCA funciona con su login normal.

### Reportes

- Aprobación por grupo, materia y maestro, con exportación a CSV.
- Estadísticas del periodo.

---

## Roles y permisos

| Rol | Puede |
|---|---|
| **Administrador** | Gestionar carreras, materias, periodos, maestros, alumnos, grupos (con horario) e inscripciones; importar catálogos en CSV; desactivar cuentas; ver todo el Calendario; administrar la conexión con NODO |
| **Maestro** | Configurar actividades y ponderaciones de **sus** grupos; capturar calificaciones; asignar bonus; llevar el Calendario y el pase de lista; modificar la final de sus alumnos con justificación; generar reportes de sus grupos |
| **Alumno** | Ver sus calificaciones y su asistencia; registrar su asistencia con el código; cambiar su contraseña |

Los permisos se validan **en el servidor** en cada petición; ocultar un botón en pantalla no protege una ruta.

---

## Reglas de integridad

- Suma de ponderaciones por unidad = 100 %.
- Un alumno solo puede estar en **un grupo** de la misma materia en el mismo periodo.
- Calificaciones en el rango 0–100.
- El maestro solo opera sobre sus propios grupos.
- El alumno solo recibe calificaciones (y puede registrar asistencia) si está inscrito en el grupo.
- Cambiar una calificación final exige una justificación de hasta 500 caracteres.

---

## Seguridad

- Contraseñas cifradas con **bcrypt**.
- Sesión con **JWT de 8 horas**, que se borra al cerrar la pestaña.
- **«Mantener sesión iniciada»** (opcional): una cookie `HttpOnly` recuerda el equipo 7 días desde la última entrada. Deja de valer al cerrar sesión, cambiar la contraseña o desactivar la cuenta.
- Límite de **5 intentos por minuto** en el login y límites en el cambio de contraseña y en la API.
- Cabeceras de seguridad con `helmet` (CSP) y CORS con lista explícita de orígenes.
- Consultas parametrizadas contra inyección SQL.
- Código de asistencia firmado con un secreto por clase, de vida corta.
- Acceso por NODO con PKCE; el pase de un solo uso nunca viaja en la URL de los registros.
- Cuentas desactivables sin perder su historial.

---

## API

Todas las rutas `/api/*` piden `Authorization: Bearer <token>`, salvo el login. Cada ruta valida el rol.

| Prefijo | Quién | Para qué |
|---|---|---|
| `POST /login` | Público | Iniciar sesión |
| `POST /sesion/recordar`, `/sesion/renovar`, `/sesion/olvidar` | Con sesión / cookie | Mantener la sesión iniciada en el equipo |
| `/api/alumnos`, `/api/maestros`, `/api/carreras`, `/api/materias`, `/api/periodos`, `/api/inscripciones` | Admin | Catálogos y matrícula |
| `/api/admin` | Admin | Cuentas y contraseña |
| `/api/grupos` | Admin / maestro | Grupos, letra, horario y límite de faltas |
| `/api/actividades`, `/api/config-evaluacion`, `/api/unidades`, `/api/tipo-actividades`, `/api/materia-actividades` | Maestro | Estructura de evaluación |
| `/api/calificaciones`, `/api/resultado-actividad`, `/api/bonus` | Maestro | Captura y bonus |
| `/api/modificacion-final` | Admin / maestro | Cambio de finales con justificación |
| `/api/reportes` | Todos los roles | Reportes y estadísticas, limitados a lo que cada rol puede ver |
| `/api/asistencia/calendario`, `/clase`, `/resumen`, `/importar` | Admin / maestro | Calendario, pase de lista y resumen |
| `/api/asistencia/registrar`, `/alumno/hoy`, `/alumno/historial` | Alumno | Registro de asistencia e historial |
| `/auth/nodo`, `/auth/nodo/callback`, `/auth/nodo/canjear` | Público | Entrar con NODO |
| `/api/nodo/*` | Admin | Estado, sincronización y pendientes de NODO |

---

## Solución de problemas

**El servidor no arranca: «JWT_SECRET no está definido»**
Falta `JWT_SECRET` en `backend/.env`.

**Error 400 o «CORS rechazado para el origen»**
Abre la página desde `http://localhost:3000`, o agrega tu origen a `CORS_ORIGIN` (por ejemplo `http://localhost:3000`).

**«Demasiadas solicitudes» al iniciar sesión**
El login permite 5 intentos por minuto. Espera un minuto.

**La sesión se cierra sola**
La sesión dura 8 horas y se borra al cerrar la pestaña. Marca «Mantener sesión iniciada» en el login para que RCA la recuerde 7 días en tu equipo.

**Errores de conexión a MySQL**
Revisa las credenciales de `.env` y que MySQL esté corriendo.

**Error en `grupos` o en el Calendario tras actualizar**
Falta aplicar las migraciones `v17` (y `v18` para NODO) en la base de datos.

---

## Estado del proyecto

- [x] Esquema de base de datos y migraciones
- [x] Autenticación por roles
- [x] Catálogos, grupos con horario e inscripciones
- [x] Captura y cálculo de calificaciones, bonus y redondeo TecNM
- [x] Modificación de finales con justificación
- [x] Reportes y estadísticas con exportación a CSV
- [x] Importación masiva desde CSV
- [x] Portales de administración, maestro y alumno
- [x] Calendario y pase de lista con QR
- [x] Entrar con NODO y alta automática de alumnos
- [x] Rediseño de la interfaz y landing pública

---

## Contribuir

El código es de uso reservado, así que por ahora no se reciben Pull Requests. Para reportar un error o proponer una mejora, abre un [Issue](https://github.com/Alvqrez/Sistema_RCA/issues).

---

## Licencia

Copyright © 2026 Leonardo Alvarez Díaz. **Todos los derechos reservados.** Ver [LICENSE](../LICENSE).

Que el código sea visible en GitHub no concede permiso de uso, copia, modificación ni distribución sin autorización por escrito del autor.

---

<div align="center">

Instituto Tecnológico de Veracruz — 2026

</div>
