export default async function (fastify, opts) {
  fastify.get('/', async (request, reply) => {
    return { status: 'IoT Backend is running', timestamp: new Date().toISOString() };
  });

  fastify.get('/health', async (request, reply) => {
    try {
      const client = await fastify.pg.connect();
      const { rows } = await client.query('SELECT now()');
      client.release();
      return { status: 'ok', db: 'connected', time: rows[0].now };
    } catch (err) {
      return reply.code(500).send({ status: 'error', db: 'disconnected', message: err.message });
    }
  });
}
