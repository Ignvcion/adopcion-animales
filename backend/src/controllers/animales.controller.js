// Controlador del módulo de animales (gestión por fundaciones y catálogo).
// CU11 — Publicar animal en adopción.
// CU12 — Editar ficha de animal.
// CU13 — Archivar / cambiar estado de publicación de animal.
// CU14 — Subir y ordenar fotos del animal.
// CU15 — Ver catálogo público de animales disponibles.
// CU16 — Filtrar catálogo de animales.
// CU17 — Ver ficha completa del animal.
// Una foto puede ser un enlace (máx. 500 caracteres) o una imagen subida desde el equipo,
// que el navegador comprime y envía como data URL (jpeg/png/webp, máx. ~1,5 MB).
const MAX_FOTO_SUBIDA = 1_500_000;
function fotoValida(url) {
  if (/^data:image\/(jpeg|png|webp);base64,/.test(url)) return url.length <= MAX_FOTO_SUBIDA;
  return url.length <= 500;
}

const { pool } = require('../config/db');

const ESPECIES_VALIDAS = ['perro', 'gato', 'otro'];
const RANGOS_EDAD_VALIDOS = ['cachorro', 'joven', 'adulto', 'senior'];
const SEXOS_VALIDOS = ['macho', 'hembra'];
const TAMANOS_VALIDOS = ['pequeno', 'mediano', 'grande'];
const ESTADOS_VALIDOS = ['disponible', 'en_proceso', 'adoptado', 'archivado'];
const MAX_FOTOS = 5;

const texto = (valor) => (typeof valor === 'string' ? valor.trim() : '');

/**
 * Busca la fundación aprobada asociada al usuario autenticado.
 */
async function obtenerFundacionAprobada(usuarioId) {
  const [filas] = await pool.execute(
    'SELECT fundacion_id, estado FROM fundacion WHERE usuario_id = ? LIMIT 1',
    [usuarioId]
  );
  return filas[0] || null;
}

/**
 * Verifica que el animal exista y pertenezca a la fundación indicada.
 */
async function verificarPropiedadAnimal(animalId, fundacionId) {
  const [filas] = await pool.execute(
    'SELECT animal_id, fundacion_id FROM animal WHERE animal_id = ? LIMIT 1',
    [animalId]
  );
  const animal = filas[0];
  if (!animal) return { status: 404, error: 'Animal no encontrado' };
  if (animal.fundacion_id !== fundacionId) {
    return { status: 403, error: 'No puedes modificar animales de otra fundación' };
  }
  return { animal };
}

/**
 * Obtiene la galería ordenada de un animal.
 */
async function obtenerFotosDeAnimal(conexion, animalId) {
  const [fotos] = await conexion.execute(
    `SELECT foto_animal_id, animal_id, url, es_principal, orden, creado_en
       FROM foto_animal
      WHERE animal_id = ?
      ORDER BY es_principal DESC, orden ASC, foto_animal_id ASC`,
    [animalId]
  );
  return fotos;
}

/**
 * Valida y normaliza los campos comunes de publicar (CU11) y editar (CU12).
 */
function validarDatosAnimal(body) {
  const nombre = texto(body?.nombre);
  const especie = texto(body?.especie).toLowerCase();
  const raza = texto(body?.raza) || null;
  const edadAprox = texto(body?.edad_aprox);
  const rangoEdad = texto(body?.rango_edad).toLowerCase();
  const sexo = texto(body?.sexo).toLowerCase();
  const tamano = texto(body?.tamano).toLowerCase();
  const comuna = texto(body?.comuna);
  const descripcion = texto(body?.descripcion);
  const estadoSalud = texto(body?.estado_salud) || null;
  const requisitosAdopcion = texto(body?.requisitos_adopcion) || null;

  if (!nombre || !especie || !edadAprox || !rangoEdad || !sexo || !tamano || !comuna || !descripcion) {
    return {
      error: 'Nombre, especie, edad aproximada, rango de edad, sexo, tamaño, comuna y descripción son obligatorios',
    };
  }
  if (nombre.length > 100) {
    return { error: 'El nombre no puede superar los 100 caracteres' };
  }
  if (raza && raza.length > 100) {
    return { error: 'La raza no puede superar los 100 caracteres' };
  }
  if (edadAprox.length > 50) {
    return { error: 'La edad aproximada no puede superar los 50 caracteres' };
  }
  if (comuna.length > 80) {
    return { error: 'La comuna no puede superar los 80 caracteres' };
  }
  if (estadoSalud && estadoSalud.length > 255) {
    return { error: 'El estado de salud no puede superar los 255 caracteres' };
  }
  if (!ESPECIES_VALIDAS.includes(especie)) {
    return { error: 'La especie debe ser perro, gato u otro' };
  }
  if (!RANGOS_EDAD_VALIDOS.includes(rangoEdad)) {
    return { error: 'El rango de edad debe ser cachorro, joven, adulto o senior' };
  }
  if (!SEXOS_VALIDOS.includes(sexo)) {
    return { error: 'El sexo debe ser macho o hembra' };
  }
  if (!TAMANOS_VALIDOS.includes(tamano)) {
    return { error: 'El tamaño debe ser pequeno, mediano o grande' };
  }

  return {
    datos: {
      nombre,
      especie,
      raza,
      edadAprox,
      rangoEdad,
      sexo,
      tamano,
      comuna,
      descripcion,
      estadoSalud,
      requisitosAdopcion,
    },
  };
}

/**
 * POST /api/animales (CU11)
 */
async function publicarAnimal(req, res, next) {
  try {
    const fundacion = await obtenerFundacionAprobada(req.usuario.id);
    if (!fundacion || fundacion.estado !== 'aprobada') {
      return res.status(403).json({
        error: 'Tu fundación debe estar aprobada para publicar animales',
      });
    }

    const { error, datos } = validarDatosAnimal(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    const fotos = Array.isArray(req.body?.fotos)
      ? req.body.fotos.map((url) => texto(url)).filter(Boolean)
      : [];

    if (fotos.length > MAX_FOTOS) {
      return res.status(400).json({
        error: `Se permite un máximo de ${MAX_FOTOS} fotos por animal`,
      });
    }
    if (fotos.some((url) => !fotoValida(url))) {
      return res.status(400).json({
        error: 'Cada foto debe ser un enlace de hasta 500 caracteres o una imagen de hasta 1,5 MB',
      });
    }

    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();

      const [resultado] = await conexion.execute(
        `INSERT INTO animal (
           fundacion_id, nombre, especie, raza, edad_aprox, rango_edad, sexo, tamano,
           comuna, descripcion, estado_salud, requisitos_adopcion, estado
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'disponible')`,
        [
          fundacion.fundacion_id,
          datos.nombre,
          datos.especie,
          datos.raza,
          datos.edadAprox,
          datos.rangoEdad,
          datos.sexo,
          datos.tamano,
          datos.comuna,
          datos.descripcion,
          datos.estadoSalud,
          datos.requisitosAdopcion,
        ]
      );

      const animalId = resultado.insertId;

      for (let i = 0; i < fotos.length; i += 1) {
        await conexion.execute(
          `INSERT INTO foto_animal (animal_id, url, es_principal, orden)
           VALUES (?, ?, ?, ?)`,
          [animalId, fotos[i], i === 0 ? 1 : 0, i + 1]
        );
      }

      await conexion.commit();

      return res.status(201).json({
        mensaje: 'Animal publicado correctamente',
        animal: {
          animal_id: animalId,
          fundacion_id: fundacion.fundacion_id,
          nombre: datos.nombre,
          especie: datos.especie,
          raza: datos.raza,
          edad_aprox: datos.edadAprox,
          rango_edad: datos.rangoEdad,
          sexo: datos.sexo,
          tamano: datos.tamano,
          comuna: datos.comuna,
          descripcion: datos.descripcion,
          estado_salud: datos.estadoSalud,
          requisitos_adopcion: datos.requisitosAdopcion,
          estado: 'disponible',
          fotos,
        },
      });
    } catch (err) {
      await conexion.rollback();
      throw err;
    } finally {
      conexion.release();
    }
  } catch (error) {
    return next(error);
  }
}

/**
 * PUT /api/animales/:id (CU12)
 */
async function editarAnimal(req, res, next) {
  try {
    const animalId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(animalId) || animalId <= 0) {
      return res.status(400).json({ error: 'ID de animal inválido' });
    }

    const fundacion = await obtenerFundacionAprobada(req.usuario.id);
    if (!fundacion || fundacion.estado !== 'aprobada') {
      return res.status(403).json({ error: 'No tienes una fundación aprobada' });
    }

    const propiedad = await verificarPropiedadAnimal(animalId, fundacion.fundacion_id);
    if (propiedad.error) {
      return res.status(propiedad.status).json({ error: propiedad.error });
    }

    const { error, datos } = validarDatosAnimal(req.body);
    if (error) {
      return res.status(400).json({ error });
    }

    await pool.execute(
      `UPDATE animal
          SET nombre = ?, especie = ?, raza = ?, edad_aprox = ?, rango_edad = ?,
              sexo = ?, tamano = ?, comuna = ?, descripcion = ?, estado_salud = ?,
              requisitos_adopcion = ?
        WHERE animal_id = ?`,
      [
        datos.nombre,
        datos.especie,
        datos.raza,
        datos.edadAprox,
        datos.rangoEdad,
        datos.sexo,
        datos.tamano,
        datos.comuna,
        datos.descripcion,
        datos.estadoSalud,
        datos.requisitosAdopcion,
        animalId,
      ]
    );

    return res.json({
      mensaje: 'Ficha del animal actualizada',
      animal: {
        animal_id: animalId,
        nombre: datos.nombre,
        especie: datos.especie,
        raza: datos.raza,
        edad_aprox: datos.edadAprox,
        rango_edad: datos.rangoEdad,
        sexo: datos.sexo,
        tamano: datos.tamano,
        comuna: datos.comuna,
        descripcion: datos.descripcion,
        estado_salud: datos.estadoSalud,
        requisitos_adopcion: datos.requisitosAdopcion,
      },
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * PATCH /api/animales/:id/estado (CU13, CU18)
 */
async function cambiarEstadoAnimal(req, res, next) {
  const animalId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(animalId) || animalId <= 0) {
    return res.status(400).json({ error: 'ID de animal inválido' });
  }

  const nuevoEstado = req.body?.estado
    ? texto(req.body.estado).toLowerCase()
    : 'archivado';

  if (!ESTADOS_VALIDOS.includes(nuevoEstado)) {
    return res.status(400).json({
      error: 'El estado debe ser disponible, en_proceso, adoptado o archivado',
    });
  }

  let conexion;
  try {
    conexion = await pool.getConnection();

    const [fundaciones] = await conexion.execute(
      'SELECT fundacion_id, estado FROM fundacion WHERE usuario_id = ? LIMIT 1',
      [req.usuario.id]
    );
    const fundacion = fundaciones[0];
    if (!fundacion || fundacion.estado !== 'aprobada') {
      return res.status(403).json({ error: 'No tienes una fundación aprobada' });
    }

    const [animales] = await conexion.execute(
      'SELECT animal_id, fundacion_id, nombre, estado FROM animal WHERE animal_id = ? LIMIT 1',
      [animalId]
    );
    const animal = animales[0];
    if (!animal) {
      return res.status(404).json({ error: 'Animal no encontrado' });
    }
    if (animal.fundacion_id !== fundacion.fundacion_id) {
      return res.status(403).json({ error: 'No puedes modificar animales de otra fundación' });
    }

    await conexion.beginTransaction();

    await conexion.execute(
      'UPDATE animal SET estado = ? WHERE animal_id = ?',
      [nuevoEstado, animalId]
    );

    let solicitudesCerradas = 0;

    if (nuevoEstado === 'adoptado') {
      const [pendientes] = await conexion.execute(
        `SELECT solicitud_id, usuario_id
           FROM solicitud
          WHERE animal_id = ?
            AND estado IN ('pendiente', 'en_revision')`,
        [animalId]
      );

      if (pendientes.length > 0) {
        await conexion.execute(
          `UPDATE solicitud
              SET estado = 'rechazada',
                  comentario_fundacion = 'El animal ya fue adoptado por otro postulante'
            WHERE animal_id = ?
              AND estado IN ('pendiente', 'en_revision')`,
          [animalId]
        );

        for (const sol of pendientes) {
          await conexion.execute(
            `INSERT INTO notificacion (usuario_id, animal_id, solicitud_id, tipo, titulo, mensaje)
             VALUES (?, ?, ?, 'adopcion', ?, ?)`,
            [
              sol.usuario_id,
              animalId,
              sol.solicitud_id,
              `${animal.nombre} ya fue adoptado`,
              `Te informamos que ${animal.nombre} ya fue adoptado por otro postulante, por lo que tu solicitud fue cerrada automáticamente.`,
            ]
          );
        }
        solicitudesCerradas = pendientes.length;
      }
    }

    await conexion.commit();

    return res.json({
      mensaje: 'Estado del animal actualizado',
      animal_id: animalId,
      estado: nuevoEstado,
      solicitudes_cerradas: solicitudesCerradas,
    });
  } catch (error) {
    if (conexion) await conexion.rollback();
    return next(error);
  } finally {
    if (conexion) conexion.release();
  }
}

/**
 * POST /api/animales/:id/fotos (CU14)
 * Agrega una foto (por URL o ruta) a la galería del animal, respetando el límite de 5.
 * Body: { url: string, es_principal?: boolean }
 */
async function agregarFotoAnimal(req, res, next) {
  try {
    const animalId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(animalId) || animalId <= 0) {
      return res.status(400).json({ error: 'ID de animal inválido' });
    }

    const url = texto(req.body?.url);
    if (!url) {
      return res.status(400).json({ error: 'La URL de la foto es obligatoria' });
    }
    if (!fotoValida(url)) {
      return res.status(400).json({ error: 'La foto debe ser un enlace de hasta 500 caracteres o una imagen de hasta 1,5 MB' });
    }

    const fundacion = await obtenerFundacionAprobada(req.usuario.id);
    if (!fundacion || fundacion.estado !== 'aprobada') {
      return res.status(403).json({ error: 'No tienes una fundación aprobada' });
    }

    const propiedad = await verificarPropiedadAnimal(animalId, fundacion.fundacion_id);
    if (propiedad.error) {
      return res.status(propiedad.status).json({ error: propiedad.error });
    }

    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();

      const actuales = await obtenerFotosDeAnimal(conexion, animalId);
      if (actuales.length >= MAX_FOTOS) {
        await conexion.rollback();
        return res.status(400).json({
          error: `El animal ya tiene el máximo de ${MAX_FOTOS} fotos permitidas`,
        });
      }

      const marcarPrincipal = actuales.length === 0 || Boolean(req.body?.es_principal);
      if (marcarPrincipal) {
        await conexion.execute(
          'UPDATE foto_animal SET es_principal = 0 WHERE animal_id = ?',
          [animalId]
        );
      }

      const nuevoOrden = actuales.length + 1;
      await conexion.execute(
        `INSERT INTO foto_animal (animal_id, url, es_principal, orden)
         VALUES (?, ?, ?, ?)`,
        [animalId, url, marcarPrincipal ? 1 : 0, nuevoOrden]
      );

      const fotos = await obtenerFotosDeAnimal(conexion, animalId);
      await conexion.commit();

      return res.status(201).json({
        mensaje: 'Foto agregada correctamente',
        fotos,
      });
    } catch (err) {
      await conexion.rollback();
      throw err;
    } finally {
      conexion.release();
    }
  } catch (error) {
    return next(error);
  }
}

/**
 * PUT /api/animales/:id/fotos/orden (CU14)
 * Reordena las fotos de un animal y define como principal la primera de la lista.
 * Body: { ordenIds: number[] }
 */
async function ordenarFotosAnimal(req, res, next) {
  try {
    const animalId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(animalId) || animalId <= 0) {
      return res.status(400).json({ error: 'ID de animal inválido' });
    }

    const ordenIds = Array.isArray(req.body?.ordenIds)
      ? req.body.ordenIds.map((id) => Number.parseInt(id, 10))
      : [];

    if (ordenIds.length === 0 || ordenIds.some((id) => !Number.isInteger(id) || id <= 0)) {
      return res.status(400).json({ error: 'Debes enviar una lista válida de IDs de fotos' });
    }

    const idsUnicos = new Set(ordenIds);
    if (idsUnicos.size !== ordenIds.length) {
      return res.status(400).json({ error: 'La lista de orden contiene IDs duplicados' });
    }

    const fundacion = await obtenerFundacionAprobada(req.usuario.id);
    if (!fundacion || fundacion.estado !== 'aprobada') {
      return res.status(403).json({ error: 'No tienes una fundación aprobada' });
    }

    const propiedad = await verificarPropiedadAnimal(animalId, fundacion.fundacion_id);
    if (propiedad.error) {
      return res.status(propiedad.status).json({ error: propiedad.error });
    }

    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();

      const actuales = await obtenerFotosDeAnimal(conexion, animalId);
      if (actuales.length !== ordenIds.length) {
        await conexion.rollback();
        return res.status(400).json({
          error: 'Debes incluir todas las fotos actuales del animal para reordenarlas',
        });
      }

      const idsActuales = new Set(actuales.map((f) => f.foto_animal_id));
      if (ordenIds.some((id) => !idsActuales.has(id))) {
        await conexion.rollback();
        return res.status(400).json({
          error: 'Alguna de las fotos indicadas no pertenece a este animal',
        });
      }

      for (let i = 0; i < ordenIds.length; i += 1) {
        await conexion.execute(
          `UPDATE foto_animal
              SET orden = ?, es_principal = ?
            WHERE foto_animal_id = ? AND animal_id = ?`,
          [i + 1, i === 0 ? 1 : 0, ordenIds[i], animalId]
        );
      }

      const fotos = await obtenerFotosDeAnimal(conexion, animalId);
      await conexion.commit();

      return res.json({
        mensaje: 'Orden de fotos actualizado',
        fotos,
      });
    } catch (err) {
      await conexion.rollback();
      throw err;
    } finally {
      conexion.release();
    }
  } catch (error) {
    return next(error);
  }
}

/**
 * DELETE /api/animales/:id/fotos/:fotoId (CU14)
 * Elimina una foto de la galería y reajusta el orden y la foto principal si corresponde.
 */
async function eliminarFotoAnimal(req, res, next) {
  try {
    const animalId = Number.parseInt(req.params.id, 10);
    const fotoId = Number.parseInt(req.params.fotoId, 10);
    if (!Number.isInteger(animalId) || animalId <= 0 || !Number.isInteger(fotoId) || fotoId <= 0) {
      return res.status(400).json({ error: 'ID de animal o foto inválido' });
    }

    const fundacion = await obtenerFundacionAprobada(req.usuario.id);
    if (!fundacion || fundacion.estado !== 'aprobada') {
      return res.status(403).json({ error: 'No tienes una fundación aprobada' });
    }

    const propiedad = await verificarPropiedadAnimal(animalId, fundacion.fundacion_id);
    if (propiedad.error) {
      return res.status(propiedad.status).json({ error: propiedad.error });
    }

    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();

      const [resultado] = await conexion.execute(
        'DELETE FROM foto_animal WHERE foto_animal_id = ? AND animal_id = ?',
        [fotoId, animalId]
      );

      if (resultado.affectedRows === 0) {
        await conexion.rollback();
        return res.status(404).json({ error: 'Foto no encontrada para este animal' });
      }

      const restantes = await obtenerFotosDeAnimal(conexion, animalId);
      for (let i = 0; i < restantes.length; i += 1) {
        await conexion.execute(
          'UPDATE foto_animal SET orden = ?, es_principal = ? WHERE foto_animal_id = ?',
          [i + 1, i === 0 ? 1 : 0, restantes[i].foto_animal_id]
        );
      }

      const fotos = await obtenerFotosDeAnimal(conexion, animalId);
      await conexion.commit();

      return res.json({
        mensaje: 'Foto eliminada correctamente',
        fotos,
      });
    } catch (err) {
      await conexion.rollback();
      throw err;
    } finally {
      conexion.release();
    }
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/animales (CU15–CU16)
 * Lista los animales disponibles de fundaciones aprobadas con filtros opcionales:
 * ?especie=&tamano=&rango_edad=&sexo=&comuna=&q=
 */
async function listarCatalogoAnimales(req, res, next) {
  try {
    const especie = texto(req.query?.especie).toLowerCase();
    const tamano = texto(req.query?.tamano).toLowerCase();
    const rangoEdad = texto(req.query?.rango_edad).toLowerCase();
    const sexo = texto(req.query?.sexo).toLowerCase();
    const comuna = texto(req.query?.comuna).toLowerCase();
    const busqueda = texto(req.query?.q).toLowerCase();

    if (especie && !ESPECIES_VALIDAS.includes(especie)) {
      return res.status(400).json({ error: 'Filtro de especie inválido' });
    }
    if (tamano && !TAMANOS_VALIDOS.includes(tamano)) {
      return res.status(400).json({ error: 'Filtro de tamaño inválido' });
    }
    if (rangoEdad && !RANGOS_EDAD_VALIDOS.includes(rangoEdad)) {
      return res.status(400).json({ error: 'Filtro de rango de edad inválido' });
    }
    if (sexo && !SEXOS_VALIDOS.includes(sexo)) {
      return res.status(400).json({ error: 'Filtro de sexo inválido' });
    }

    const condiciones = ["a.estado = 'disponible'", "f.estado = 'aprobada'"];
    const parametros = [];

    if (especie) {
      condiciones.push('a.especie = ?');
      parametros.push(especie);
    }
    if (tamano) {
      condiciones.push('a.tamano = ?');
      parametros.push(tamano);
    }
    if (rangoEdad) {
      condiciones.push('a.rango_edad = ?');
      parametros.push(rangoEdad);
    }
    if (sexo) {
      condiciones.push('a.sexo = ?');
      parametros.push(sexo);
    }
    if (comuna) {
      condiciones.push('LOWER(a.comuna) LIKE ?');
      parametros.push(`%${comuna}%`);
    }
    if (busqueda) {
      condiciones.push("(LOWER(a.nombre) LIKE ? OR LOWER(COALESCE(a.raza, '')) LIKE ?)");
      parametros.push(`%${busqueda}%`, `%${busqueda}%`);
    }

    const [filas] = await pool.execute(
      `SELECT a.animal_id,
              a.fundacion_id,
              a.nombre,
              a.especie,
              a.raza,
              a.edad_aprox,
              a.rango_edad,
              a.sexo,
              a.tamano,
              a.comuna,
              a.descripcion,
              a.estado_salud,
              a.requisitos_adopcion,
              a.estado,
              a.creado_en,
              f.nombre AS fundacion_nombre,
              (
                SELECT fa.url
                  FROM foto_animal fa
                 WHERE fa.animal_id = a.animal_id
                 ORDER BY fa.es_principal DESC, fa.orden ASC, fa.foto_animal_id ASC
                 LIMIT 1
              ) AS foto_url
         FROM animal a
         INNER JOIN fundacion f ON f.fundacion_id = a.fundacion_id
        WHERE ${condiciones.join(' AND ')}
        ORDER BY a.creado_en DESC, a.animal_id DESC`,
      parametros
    );

    return res.json({ animales: filas });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/animales/:id/fotos (CU14)
 * Devuelve la galería ordenada de fotos de un animal.
 */
async function listarFotosAnimal(req, res, next) {
  try {
    const animalId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(animalId) || animalId <= 0) {
      return res.status(400).json({ error: 'ID de animal inválido' });
    }

    const fotos = await obtenerFotosDeAnimal(pool, animalId);
    return res.json({ fotos });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/animales/:id (CU17)
 * Devuelve la ficha completa de un animal junto con su galería de fotos y datos de la fundación.
 */
async function obtenerDetalleAnimal(req, res, next) {
  try {
    const animalId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(animalId) || animalId <= 0) {
      return res.status(400).json({ error: 'ID de animal inválido' });
    }

   const [filas] = await pool.execute(
      `SELECT a.animal_id,
              a.fundacion_id,
              a.nombre,
              a.especie,
              a.raza,
              a.edad_aprox,
              a.rango_edad,
              a.sexo,
              a.tamano,
              a.comuna,
              a.descripcion,
              a.estado_salud,
              a.requisitos_adopcion,
              a.estado,
              a.creado_en,
              f.nombre AS fundacion_nombre,
              f.comuna AS fundacion_comuna,
              f.descripcion AS fundacion_descripcion,
              f.telefono AS fundacion_telefono,
              u.email AS fundacion_correo
         FROM animal a
         INNER JOIN fundacion f ON f.fundacion_id = a.fundacion_id
         INNER JOIN usuario u ON u.usuario_id = f.usuario_id
        WHERE a.animal_id = ?
          AND a.estado <> 'archivado'
          AND f.estado = 'aprobada'
        LIMIT 1`,
      [animalId]
    );

    const animal = filas[0];
    if (!animal) {
      return res.status(404).json({ error: 'Animal no encontrado' });
    }

    const fotos = await obtenerFotosDeAnimal(pool, animalId);
    const fotoPrincipal = fotos[0]?.url || null;

    return res.json({
      animal: {
        ...animal,
        foto_url: fotoPrincipal,
        fotos,
      },
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/animales/mis-publicaciones (CU19)
 * Lista todos los animales de la fundación autenticada (con filtro opcional ?estado=).
 */
async function listarMisPublicaciones(req, res, next) {
  try {
    const fundacion = await obtenerFundacionAprobada(req.usuario.id);
    if (!fundacion || fundacion.estado !== 'aprobada') {
      return res.status(403).json({
        error: 'Tu fundación debe estar aprobada para ver tus publicaciones',
      });
    }

    const estado = texto(req.query?.estado).toLowerCase();
    if (estado && !ESTADOS_VALIDOS.includes(estado)) {
      return res.status(400).json({
        error: 'El estado debe ser disponible, en_proceso, adoptado o archivado',
      });
    }

    const condiciones = ['a.fundacion_id = ?'];
    const parametros = [fundacion.fundacion_id];

    if (estado) {
      condiciones.push('a.estado = ?');
      parametros.push(estado);
    }

    const [filas] = await pool.execute(
      `SELECT a.animal_id,
              a.fundacion_id,
              a.nombre,
              a.especie,
              a.raza,
              a.edad_aprox,
              a.rango_edad,
              a.sexo,
              a.tamano,
              a.comuna,
              a.descripcion,
              a.estado_salud,
              a.requisitos_adopcion,
              a.estado,
              a.creado_en,
              (
                SELECT fa.url
                  FROM foto_animal fa
                 WHERE fa.animal_id = a.animal_id
                 ORDER BY fa.es_principal DESC, fa.orden ASC, fa.foto_animal_id ASC
                 LIMIT 1
              ) AS foto_url
         FROM animal a
        WHERE ${condiciones.join(' AND ')}
        ORDER BY a.creado_en DESC, a.animal_id DESC`,
      parametros
    );

    return res.json({ animales: filas });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listarCatalogoAnimales,
  listarMisPublicaciones,
  listarFotosAnimal,
  obtenerDetalleAnimal,
  publicarAnimal,
  editarAnimal,
  cambiarEstadoAnimal,
  agregarFotoAnimal,
  ordenarFotosAnimal,
  eliminarFotoAnimal,
};