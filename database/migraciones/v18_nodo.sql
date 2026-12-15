-- ─────────────────────────────────────────────────────────────────────────────
--  RCA · Migración v18 — Entrar con NODO y alta automática de alumnos
--
--  Ejecutar UNA sola vez en la base de producción (Hostinger → phpMyAdmin →
--  pestaña SQL) ANTES de subir el código que usa «Entrar con NODO».
--  No borra ni modifica datos existentes: solo agrega una columna y dos tablas.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Cuenta de NODO vinculada a cada usuario de RCA (una sola por usuario)
ALTER TABLE `usuario`
  ADD COLUMN `nodo_id` CHAR(36) NULL DEFAULT NULL
    COMMENT 'Identificador de la cuenta de NODO vinculada',
  ADD UNIQUE INDEX `uq_usuario_nodo` (`nodo_id`);

-- 2. Estado de la sincronización con NODO (una sola fila)
CREATE TABLE `nodo_sync` (
  `id`           TINYINT UNSIGNED NOT NULL,
  `cursor_nodo`  VARCHAR(80)  NULL DEFAULT NULL COMMENT 'Hasta dónde se leyó la lista de cuentas de NODO',
  `ultima_sync`  DATETIME     NULL DEFAULT NULL,
  `ultimo_error` VARCHAR(255) NULL DEFAULT NULL,
  `creadas`      INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Alumnos creados desde NODO (total)',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_spanish_ci
  COMMENT='Sincronización de cuentas con NODO';

INSERT INTO `nodo_sync` (`id`) VALUES (1);

-- 3. Cuentas de NODO que no se pudieron dar de alta solas (las revisa la administración)
CREATE TABLE `nodo_pendiente` (
  `nodo_id`    CHAR(36)     NOT NULL,
  `no_control` VARCHAR(8)   NULL DEFAULT NULL,
  `nombre`     VARCHAR(160) NOT NULL,
  `correo`     VARCHAR(120) NULL DEFAULT NULL,
  `carrera`    VARCHAR(120) NULL DEFAULT NULL COMMENT 'Como viene en NODO',
  `motivo`     ENUM('carrera','conflicto','sin_control') NOT NULL,
  `detalle`    VARCHAR(255) NULL DEFAULT NULL,
  `fecha`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`nodo_id`),
  INDEX `ix_nodo_pendiente_fecha` (`fecha`)
) ENGINE=InnoDB
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_spanish_ci
  COMMENT='Altas desde NODO que esperan revisión';
