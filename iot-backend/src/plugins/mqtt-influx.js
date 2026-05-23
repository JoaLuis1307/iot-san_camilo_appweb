import mqtt from 'mqtt';
import { InfluxDB, Point } from '@influxdata/influxdb-client';

export default async function (fastify, opts) {
  const { MQTT_URL, INFLUX_URL, INFLUX_TOKEN, INFLUX_ORG, INFLUX_BUCKET } = process.env;

  const influxDB = new InfluxDB({ url: INFLUX_URL, token: INFLUX_TOKEN });
  const writeApi = influxDB.getWriteApi(INFLUX_ORG, INFLUX_BUCKET);
  const client = mqtt.connect(MQTT_URL);

  client.on('connect', () => {
    fastify.log.info('Connected to MQTT Broker');
    client.subscribe('gateway/#');
  });

  client.on('message', async (topic, message) => {
    try {
      const topicParts = topic.split('/');
      if (topicParts[0] !== 'gateway') return;

      const gwMac = topicParts[1];
      const data = JSON.parse(message.toString());
      const point = new Point('telemetry').tag('topic', topic).tag('gw_mac', gwMac);
      
      let deviceId = null;
      let deviceType = 'node';
      let deviceName = 'Nuevo Contenedor';
      let gatewayId = gwMac; // Por defecto el gateway que lo reporta
      
      // Mapeo flexible de campos comunes
      let batteryLevel = data.batt ?? data.battery ?? data.bateria ?? null;
      let rssi = data.rssi ?? data.signal ?? null;
      let snr = data.snr ?? null;

      // --- IDENTIFICACIÓN DE DISPOSITIVOS ---
      if (topicParts[2] === 'register') {
        deviceId = data.mac_raw || gwMac;
        deviceType = 'gateway';
        deviceName = `Gateway ${deviceId.slice(-4)}`;
        gatewayId = null; // Un gateway no pertenece a otro
      } 
      else if (topicParts[2] === 'estado' && !topic.includes('nodo')) {
        deviceId = gwMac;
        deviceType = 'gateway';
        gatewayId = null;
      }
      else if (topicParts[2] === 'nodo') {
        deviceId = data.node_id || topicParts[3];
        deviceType = 'node';
        if (topicParts[4] === 'register') {
          deviceName = `Contenedor ${deviceId}`;
        }
      }
      else if (topicParts[2] === 'stats') {
        deviceId = gwMac;
        deviceType = 'gateway';
        gatewayId = null;
      }

      if (!deviceId) return;

      // Añadir tags de identificación al punto
      point.tag('device_id', deviceId);
      point.tag('type', deviceType);
      if (deviceType === 'node') {
        point.tag('node_id', deviceId);
      }

      // --- AUTO-REGISTRO EN POSTGRES ---
      try {
        const pgClient = await fastify.pg.connect();
        await pgClient.query(`
          INSERT INTO devices (device_id, name, type, status, signal_strength, battery_level, mac_address, registered, last_seen, gateway_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE, NOW(), $8)
          ON CONFLICT (device_id) DO UPDATE SET 
            status = 'Online',
            signal_strength = COALESCE($5, devices.signal_strength),
            battery_level = COALESCE($6, devices.battery_level),
            mac_address = COALESCE($7, devices.mac_address),
            last_seen = NOW(),
            gateway_id = COALESCE($8, devices.gateway_id)
        `, [deviceId, deviceName, deviceType, 'Online', rssi, batteryLevel, deviceType === 'gateway' ? deviceId : gwMac, gatewayId]);
        pgClient.release();
        fastify.log.info(`PG Updated: ${deviceId} status=Online`);
      } catch (pgErr) {
        fastify.log.error('PG Auto-reg error: ' + pgErr.message);
      }

      // --- TELEMETRÍA EN INFLUXDB ---
      if (rssi !== null) point.intField('rssi', rssi);
      if (snr !== null) point.floatField('snr', snr);
      if (batteryLevel !== null) point.intField('battery', batteryLevel);

      if (topicParts[2] === 'stats') {
        point.intField('total_received', data.total || 0)
             .intField('dht_count', data.dht || 0)
             .intField('ir_count', data.ir || 0)
             .intField('msg_count', data.msg || 0);
      } 
      else if (topic.includes('/estado') || topic.includes('/status')) {
        const statusVal = (data.estado || data.status || data.valor || message.toString()).toUpperCase();
        const isFull = ['FULL', 'LLENO', '1', 'TRUE'].some(v => statusVal.includes(v));
        
        point.stringField('status_text', isFull ? 'FULL' : 'DISPONIBLE')
             .intField('is_full', isFull ? 1 : 0);
        
        fastify.log.info(`Status Update: ${deviceId} -> ${statusVal} (isFull=${isFull})`);
      }
      else if (topic.includes('/sensor') && deviceType === 'node') {
        let sensorType = topicParts[topicParts.length - 1];
        
        // Normalización de nombres de sensores
        if (['humidity', 'hum', 'humedad'].includes(sensorType)) sensorType = 'humedad';
        if (['temperature', 'temp', 'temperatura'].includes(sensorType)) sensorType = 'temperatura';
        if (['battery', 'batt', 'bateria'].includes(sensorType)) sensorType = 'battery';

        const val = data.valor ?? data.value ?? data[sensorType];
        if (val !== undefined) {
          point.floatField(sensorType, parseFloat(val));
          fastify.log.info(`Influx Field: ${deviceId} -> ${sensorType}=${val}`);
        }
      }

      writeApi.writePoint(point);
      await writeApi.flush();
      fastify.log.info(`Influx Flushed: ${topic}`);

    } catch (err) {
      fastify.log.error(`Error processing MQTT ${topic}: ${err.message}`);
    }
  });

  fastify.addHook('onClose', async () => {
    await writeApi.close();
    client.end();
  });
}

