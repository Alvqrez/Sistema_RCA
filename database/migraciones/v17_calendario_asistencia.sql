-- ─────────────────────────────────────────────────────────────────────────────
--  RCA · Migración v17 — Calendario y pase de lista
--
--  Ejecutar UNA sola vez en la base de producción (Hostinger → phpMyAdmin →
--  pestaña SQL) ANTES de subir el código que usa el módulo «Calendario».
--  No borra ni modifica datos existentes: solo agrega columnas y tablas, y
--  asigna la letra (A, B, C…) a los grupos que ya existen.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Clave corta de la materia para nombrar grupos (ej. «4J4» → «4J4-A»)
ALTER TABLE `materia`
  ADD COLUMN `clave_grupo` VARCHAR(10) NULL DEFAULT NULL
    COMMENT 'Prefijo del nombre de grupo, ej. 4J4'
    AFTER `nombre_materia`;

-- 2. Letra y horario del grupo
ALTER TABLE `grupo`
  ADD COLUMN `letra`         VARCHAR(3)  NULL DEFAULT NULL
    COMMENT 'A, B, C… por materia y periodo; no se reutiliza'
    AFTER `clave_materia`,
  ADD COLUMN `dias_clase`    SET('lun','mar','mie','jue','vie','sab') NULL DEFAULT NULL
    COMMENT 'Días en que se imparte',
  ADD COLUMN `hora_inicio`   TIME NULL DEFAULT NULL,
  ADD COLUMN `hora_fin`      TIME NULL DEFAULT NULL,
  ADD COLUMN `limite_faltas` TINYINT UNSIGNED NULL DEFAULT NULL
    COMMENT 'Aviso al docente al superar estas faltas por unidad (no reprueba)';

-- Letras para los grupos existentes, por orden de creación dentro de cada
-- materia y periodo (el primero A, el segundo B…)
UPDATE `grupo` g
  JOIN (
    SELECT id_grupo,
           ROW_NUMBER() OVER (PARTITION BY clave_materia, id_periodo ORDER BY id_grupo) AS rn
      FROM `grupo`
  ) x ON x.id_grupo = g.id_grupo
   SET g.letra = CHAR(64 + x.rn)
 WHERE g.letra IS NULL;

-- 3. Clases (sesiones) del calendario. Solo se guardan las que se usaron
--    (tema, QR, pase de lista), las canceladas y las reposiciones; los demás
--    días se calculan a partir del horario del grupo.
CREATE TABLE IF NOT EXISTS `sesion_clase` (
  `id_sesion`      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `id_grupo`       INT UNSIGNED NOT NULL,
  `fecha`          DATE         NOT NULL,
  `hora_inicio`    TIME         NOT NULL,
  `hora_fin`       TIME         NOT NULL,
  `tema`           VARCHAR(200) NULL DEFAULT NULL,
  `id_unidad`      INT UNSIGNED NULL DEFAULT NULL,
  `estado`         ENUM('Programada','Cancelada') NOT NULL DEFAULT 'Programada',
  `origen`         ENUM('Horario','Reposicion','Importada') NOT NULL DEFAULT 'Horario',
  `secreto`        CHAR(40)     NOT NULL COMMENT 'Semilla del código rotativo del QR',
  `creado_en`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` DATETIME     NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_sesion`),
  UNIQUE KEY `uq_sesion_grupo_fecha_hora` (`id_grupo`, `fecha`, `hora_inicio`),
  INDEX `idx_sesion_fecha` (`fecha`),
  CONSTRAINT `fk_Sesion_Grupo`  FOREIGN KEY (`id_grupo`)  REFERENCES `grupo`  (`id_grupo`)  ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_Sesion_Unidad` FOREIGN KEY (`id_unidad`) REFERENCES `unidad` (`id_unidad`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_spanish_ci
  COMMENT='Clase impartida (o cancelada) de un grupo en una fecha';

-- 4. Pase de lista. Sin fila al terminar la clase = Falta.
CREATE TABLE IF NOT EXISTS `asistencia` (
  `id_sesion`      INT UNSIGNED NOT NULL,
  `no_control`     VARCHAR(8)   NOT NULL,
  `estado`         ENUM('Presente','Falta','Justificada') NOT NULL,
  `origen`         ENUM('QR','Codigo','Manual','Importado') NOT NULL DEFAULT 'Manual',
  `registrado_en`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `registrado_por` VARCHAR(20)  NULL DEFAULT NULL COMMENT 'RFC o no. de control de quien registró',
  PRIMARY KEY (`id_sesion`, `no_control`),
  INDEX `idx_asistencia_alumno` (`no_control`),
  CONSTRAINT `fk_Asis_Sesion` FOREIGN KEY (`id_sesion`)  REFERENCES `sesion_clase` (`id_sesion`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_Asis_Alumno` FOREIGN KEY (`no_control`) REFERENCES `alumno`       (`no_control`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_spanish_ci
  COMMENT='Registro de asistencia por alumno y clase';
