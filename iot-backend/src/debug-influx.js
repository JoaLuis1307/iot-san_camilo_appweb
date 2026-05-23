import { InfluxDB } from '@influxdata/influxdb-client';
import * as dotenv from 'dotenv';
dotenv.config();

const { INFLUX_URL, INFLUX_TOKEN, INFLUX_ORG, INFLUX_BUCKET } = process.env;
const queryApi = new InfluxDB({ url: INFLUX_URL, token: INFLUX_TOKEN }).getQueryApi(INFLUX_ORG);

async function debug() {
  const query = `
    from(bucket: "${INFLUX_BUCKET}") 
      |> range(start: -5m) 
      |> filter(fn: (r) => r.node_id == "NODE_01")
      |> filter(fn: (r) => r._measurement == "telemetry")
  `;
  try {
    const rows = await queryApi.collectRows(query);
    console.log('--- Last 5m Telemetry for NODE_01 ---');
    console.table(rows.map(r => ({
      time: r._time,
      field: r._field,
      value: r._value
    })));
  } catch (err) {
    console.error(err);
  }
}

debug();
