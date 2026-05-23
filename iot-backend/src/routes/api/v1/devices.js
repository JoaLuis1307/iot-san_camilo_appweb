
export default async function (fastify, opts) {
  // Obtener todos los dispositivos
  fastify.get('/', async (request, reply) => {
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query('SELECT * FROM dispositivos ORDER BY created_at DESC');
      return rows;
    } catch (err) {
      fastify.log.error(`Error al obtener dispositivos: ${err.message}`);
      return reply.code(500).send({ error: 'Error al obtener dispositivos' });
    } finally {
      client.release();
    }
  });

  // Registrar un nuevo dispositivo
  fastify.post('/', async (request, reply) => {
    const client = await fastify.pg.connect();
    const { nombre, tipo, ubicacion, mac_address, activo, latitude, longitude } = request.body;
    try {
      const { rows } = await client.query(
        'INSERT INTO dispositivos (nombre, tipo, ubicacion, mac_address, activo, latitude, longitude) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
        [nombre, tipo, ubicacion, mac_address, activo !== undefined ? activo : true, latitude, longitude]
      );
      return reply.code(201).send(rows[0]);
    } catch (err) {
      fastify.log.error(`Error al guardar dispositivo: ${err.message}`);
      return reply.code(500).send({ error: 'Error al guardar dispositivo' });
    } finally {
      client.release();
    }
  });
}
