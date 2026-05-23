import Fastify from 'fastify';
import cors from '@fastify/cors';
import postgres from '@fastify/postgres';
import autoload from '@fastify/autoload';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import * as dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const fastify = Fastify({
  logger: {
    transport: {
      target: 'pino-pretty',
      options: {
        translateTime: 'HH:MM:ss Z',
        ignore: 'pid,hostname',
      },
    },
  },
});

// Register CORS
await fastify.register(cors, {
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
});

// Register Postgres
const dbUrl = process.env.DATABASE_URL || '';
const maskedUrl = dbUrl.replace(/:([^:@]+)@/, ':****@');
fastify.log.info(`Connecting to Database: ${maskedUrl}`);

await fastify.register(postgres, {
  connectionString: dbUrl,
});

// Register Plugins automatically
fastify.register(autoload, {
  dir: join(__dirname, 'plugins'),
});

// Register Routes automatically
fastify.register(autoload, {
  dir: join(__dirname, 'routes'),
});

// Run the server!
const start = async () => {
  try {
    await fastify.ready();
    console.log('--- Registered Routes ---');
    console.log(fastify.printRoutes());
    console.log('-------------------------');
    
    const port = process.env.PORT || 3001;
    await fastify.listen({ port, host: '0.0.0.0' });
    console.log(`Server listening on http://localhost:${port}`);

    // Migraciones Robustas
    fastify.log.info('Running database migrations...');
    let client;
    try {
      client = await fastify.pg.connect();
      
      // 1. Verificar/Crear tabla de dispositivos y columnas base
      await client.query(`
        ALTER TABLE devices 
        ADD COLUMN IF NOT EXISTS mac_address VARCHAR(50),
        ADD COLUMN IF NOT EXISTS registered BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS gateway_id VARCHAR(50)
      `).catch(e => console.log('Notice: mac_address/registered columns already handled or skipped'));

      // 2. Crear tabla de rutas
      await client.query(`
        CREATE TABLE IF NOT EXISTS routes (
          id SERIAL PRIMARY KEY,
          name VARCHAR(255) NOT NULL,
          district VARCHAR(100),
          path JSONB NOT NULL,
          distance FLOAT,
          duration FLOAT,
          color VARCHAR(20) DEFAULT '#3b82f6',
          created_at TIMESTAMP DEFAULT NOW()
        )
      `);

      // 3. Crear tabla de puntos en mapa
      await client.query(`
        CREATE TABLE IF NOT EXISTS map_points (
          id SERIAL PRIMARY KEY,
          name VARCHAR(255) NOT NULL,
          latitude DOUBLE PRECISION NOT NULL,
          longitude DOUBLE PRECISION NOT NULL,
          type VARCHAR(50) DEFAULT 'node',
          description TEXT,
          created_at TIMESTAMP DEFAULT NOW()
        )
      `);

      // 4. Vincular devices con map_points (si no existe la columna)
      await client.query(`
        ALTER TABLE devices ADD COLUMN IF NOT EXISTS map_point_id INTEGER REFERENCES map_points(id) ON DELETE SET NULL
      `);

      fastify.log.info('Database Schema Updated Successfully');
    } catch (dbErr) {
      fastify.log.error('Database migration failed: ' + dbErr.message);
    } finally {
      if (client) client.release();
    }
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();
