import pg from 'pg';
import * as dotenv from 'dotenv';
dotenv.config();

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

async function run() {
  try {
    await client.connect();
    await client.query("UPDATE devices SET name = 'Contenedor A1' WHERE device_id = 'NODE_01'");
    await client.query("UPDATE devices SET name = 'Contenedor A2' WHERE device_id = 'NODE_02'");
    await client.query("UPDATE devices SET name = 'Gateway A' WHERE device_id = '3CDC756BF99C'");
    console.log('Nombres actualizados en PostgreSQL');
  } catch (err) {
    console.error(err);
  } finally {
    await client.end();
  }
}

run();
