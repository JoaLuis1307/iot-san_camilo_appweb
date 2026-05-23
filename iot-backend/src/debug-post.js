async function test() {
  const payload = {
    device_id: '3CDC756BF99C',
    name: 'Gateway Lora Andres Avelino caceres',
    type: 'gateway',
    map_point_id: null
  };

  try {
    const res = await fetch('http://localhost:3001/api/v1/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.text();
    console.log('Status:', res.status);
    console.log('Data:', data);
  } catch (err) {
    console.error('Error:', err.message);
  }
}

test();
