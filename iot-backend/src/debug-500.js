async function test() {
  try {
    const res = await fetch('http://localhost:3001/api/v1/telemetry/latest');
    const data = await res.text();
    console.log('Status:', res.status);
    console.log('Data:', data);
  } catch (err) {
    console.error('Error:', err.message);
  }
}

test();
