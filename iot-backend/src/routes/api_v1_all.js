export default async function (fastify, opts) {
  // GET /api/v1/devices
  fastify.get('/api/v1/devices', async (request, reply) => {
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query('SELECT * FROM devices ORDER BY name ASC, device_id ASC');
      return rows;
    } catch (err) {
      fastify.log.error('DB Error: ' + err.message);
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // POST /api/v1/devices (Registro/Edición de Dispositivos)
  fastify.post('/api/v1/devices', async (request, reply) => {
    const { device_id, name, type, map_point_id } = request.body;
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query(`
        INSERT INTO devices (device_id, name, type, map_point_id, registered, status, last_seen)
        VALUES ($1, $2, $3, $4, TRUE, 'Online', NOW())
        ON CONFLICT (device_id) DO UPDATE SET 
          name = EXCLUDED.name,
          type = EXCLUDED.type,
          map_point_id = EXCLUDED.map_point_id,
          registered = TRUE,
          last_seen = NOW()
        RETURNING *
      `, [device_id, name, type || 'node', map_point_id]);
      return rows[0];
    } catch (err) {
      fastify.log.error('Error registering device: ' + err.message);
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // DELETE /api/v1/devices/:device_id
  fastify.delete('/api/v1/devices/:device_id', async (request, reply) => {
    const { device_id } = request.params;
    const client = await fastify.pg.connect();
    try {
      await client.query('DELETE FROM devices WHERE device_id = $1', [device_id]);
      return { success: true };
    } catch (err) {
      fastify.log.error('Error deleting device: ' + err.message);
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // PATCH /api/v1/devices/:device_id (Desvincular o editar)
  fastify.patch('/api/v1/devices/:device_id', async (request, reply) => {
    const { device_id } = request.params;
    const { registered, map_point_id, name } = request.body;
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query(`
        UPDATE devices SET 
          registered = COALESCE($1, registered),
          map_point_id = $2,
          name = COALESCE($3, name)
        WHERE device_id = $4
        RETURNING *
      `, [registered, map_point_id, name, device_id]);
      return rows[0];
    } catch (err) {
      fastify.log.error('Error updating device: ' + err.message);
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // GET /api/v1/telemetry/latest
  fastify.get('/api/v1/telemetry/latest', async (request, reply) => {
    const { InfluxDB } = await import('@influxdata/influxdb-client');
    const { INFLUX_URL, INFLUX_TOKEN, INFLUX_ORG, INFLUX_BUCKET } = process.env;
    
    const influxDB = new InfluxDB({ url: INFLUX_URL, token: INFLUX_TOKEN });
    const queryApi = influxDB.getQueryApi(INFLUX_ORG);

    const fluxQuery = `
      from(bucket: "${INFLUX_BUCKET}")
        |> range(start: -24h)
        |> filter(fn: (r) => r._measurement == "telemetry")
        |> last()
    `;

    try {
      const rows = await queryApi.collectRows(fluxQuery);
      
      const devicesTelemetry = {};

      rows.forEach(row => {
        const deviceId = row.node_id || row.gw_mac || row.device_id;
        if (!deviceId) return;

        if (!devicesTelemetry[deviceId]) {
          devicesTelemetry[deviceId] = {};
        }

        let fieldName = row._field;
        
        // Bloquear humedad/temperatura para Gateways (solo permitidos para Nodos)
        const isNode = !!row.node_id || row.type === 'node' || (row.device_id && row.device_id.startsWith('NODE'));
        const isSensorField = ['humidity', 'hum', 'humedad', 'temperature', 'temp', 'temperatura'].includes(fieldName);
        if (!isNode && isSensorField) {
          fastify.log.debug(`Blocking sensor field ${fieldName} for non-node device ${deviceId}`);
          return;
        }

        // Normalización de campos para el frontend
        if (['humidity', 'hum', 'humedad'].includes(fieldName)) fieldName = 'humedad';
        if (['temperature', 'temp', 'temperatura'].includes(fieldName)) fieldName = 'temperatura';
        if (['battery', 'batt', 'bateria'].includes(fieldName)) fieldName = 'battery';

        const currentTime = new Date(row._time).getTime();
        
        // Si el campo ya existe, solo sobreescribir si el dato es más reciente
        if (devicesTelemetry[deviceId][fieldName] === undefined || currentTime >= (devicesTelemetry[deviceId].last_update_ts || 0)) {
          devicesTelemetry[deviceId][fieldName] = row._value;
          devicesTelemetry[deviceId].last_update_ts = currentTime;
          devicesTelemetry[deviceId].last_update = row._time;
        }
      });

      fastify.log.debug({ msg: 'Sending telemetry to frontend', data: devicesTelemetry });
      return devicesTelemetry;
    } catch (err) {
      fastify.log.error('Error querying InfluxDB: ' + err.message);
      return reply.code(500).send({ error: 'InfluxDB Error: ' + err.message });
    }
  });

  // GET /api/v1/telemetry/history?device_id=ID&range=24h
  fastify.get('/api/v1/telemetry/history', async (request, reply) => {
    const { device_id, range = '24h' } = request.query;
    if (!device_id) return reply.code(400).send({ error: 'device_id is required' });

    const { InfluxDB } = await import('@influxdata/influxdb-client');
    const { INFLUX_URL, INFLUX_TOKEN, INFLUX_ORG, INFLUX_BUCKET } = process.env;
    
    const influxDB = new InfluxDB({ url: INFLUX_URL, token: INFLUX_TOKEN });
    const queryApi = influxDB.getQueryApi(INFLUX_ORG);

    const fluxQuery = `
      from(bucket: "${INFLUX_BUCKET}")
        |> range(start: -${range})
        |> filter(fn: (r) => r._measurement == "telemetry")
        |> filter(fn: (r) => r.node_id == "${device_id}" or r.gw_mac == "${device_id}" or r.device_id == "${device_id}")
        |> pivot(rowKey:["_time"], columnKey: ["_field"], valueColumn: "_value")
    `;

    try {
      const rows = await queryApi.collectRows(fluxQuery);
      
      // Normalización para el frontend
      const history = rows.map(row => ({
        time: row._time,
        temperatura: row.temperature ?? row.temp ?? row.temperatura,
        humedad: row.humidity ?? row.hum ?? row.humedad,
        bateria: row.battery ?? row.bat ?? row.bateria ?? row.batt,
        rssi: row.rssi
      })).filter(point => point.temperatura !== undefined || point.humedad !== undefined || point.bateria !== undefined);

      return history;
    } catch (err) {
      fastify.log.error('Error querying InfluxDB History: ' + err.message);
      return reply.code(500).send({ error: 'InfluxDB History Error: ' + err.message });
    }
  });

  // GET /api/v1/routes
  fastify.get('/api/v1/routes', async (request, reply) => {
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query('SELECT * FROM routes ORDER BY created_at DESC');
      return rows;
    } catch (err) {
      fastify.log.error('Error fetching routes: ' + err.message);
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // POST /api/v1/routes
  fastify.post('/api/v1/routes', async (request, reply) => {
    const { name, district, points, distance, duration, color } = request.body;
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query(`
        INSERT INTO routes (name, district, points, distance, duration, color)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *
      `, [name, district, JSON.stringify(points), distance, duration, color || '#3b82f6']);
      return rows[0];
    } catch (err) {
      fastify.log.error({ msg: 'Error saving route', error: err.message, body: request.body });
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // DELETE /api/v1/routes/:id
  fastify.delete('/api/v1/routes/:id', async (request, reply) => {
    const { id } = request.params;
    const client = await fastify.pg.connect();
    try {
      await client.query('DELETE FROM routes WHERE id = $1', [id]);
      return { success: true };
    } catch (err) {
      fastify.log.error('Error deleting route: ' + err.message);
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // --- MAP POINTS ROUTES ---

  // GET /api/v1/map-points
  fastify.get('/api/v1/map-points', async (request, reply) => {
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query('SELECT * FROM map_points ORDER BY created_at DESC');
      return rows;
    } catch (err) {
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // POST /api/v1/map-points
  fastify.post('/api/v1/map-points', async (request, reply) => {
    const { name, latitude, longitude, type, description } = request.body;
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query(`
        INSERT INTO map_points (name, latitude, longitude, type, description)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
      `, [name, latitude, longitude, type || 'node', description]);
      return rows[0];
    } catch (err) {
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // PUT /api/v1/map-points/:id
  fastify.put('/api/v1/map-points/:id', async (request, reply) => {
    const { id } = request.params;
    const { name, latitude, longitude, type, description } = request.body;
    const client = await fastify.pg.connect();
    try {
      const { rows } = await client.query(`
        UPDATE map_points SET 
          name = COALESCE($1, name),
          latitude = COALESCE($2, latitude),
          longitude = COALESCE($3, longitude),
          type = COALESCE($4, type),
          description = COALESCE($5, description)
        WHERE id = $6
        RETURNING *
      `, [name, latitude, longitude, type, description, id]);
      return rows[0];
    } catch (err) {
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // DELETE /api/v1/map-points/:id
  fastify.delete('/api/v1/map-points/:id', async (request, reply) => {
    const { id } = request.params;
    const client = await fastify.pg.connect();
    try {
      await client.query('DELETE FROM map_points WHERE id = $1', [id]);
      return { success: true };
    } catch (err) {
      return reply.code(500).send({ error: err.message });
    } finally {
      client.release();
    }
  });

  // Helper for debugging DB errors
  fastify.setErrorHandler((error, request, reply) => {
    fastify.log.error(error);
    reply.status(500).send({ error: error.message });
  });
}
