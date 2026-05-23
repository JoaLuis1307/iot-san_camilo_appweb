// ===========================
// TRANSMISOR - DHT11 + LoRa
// ESP32 DevKit V1
// NSS=5 | RESET=2 | DIO0=4
// SCK=18 | MISO=19 | MOSI=23
// DHT11 → GPIO15
// ===========================
#include <SPI.h>
#include <LoRa.h>
#include <DHT.h>

#define NSS       5
#define RESET     2
#define DIO0      4
#define SCK_PIN   18
#define MISO_PIN  19
#define MOSI_PIN  23

#define DHTPIN    15
#define DHTTYPE   DHT11
#define LORA_FREQ 433E6
#define INTERVALO 5000

// ── Identidad del nodo ───────────────────────────────
#define NODE_ID  "NODE_01"   // ← cambia si tienes más nodos sensor
// ────────────────────────────────────────────────────

DHT dht(DHTPIN, DHTTYPE);
unsigned long ultimoEnvio = 0;

void setup() {
  Serial.begin(115200);
  while (!Serial);
  Serial.println("=== Transmisor LoRa + DHT11 ===");
  Serial.printf("    NODE_ID : %s\n", NODE_ID);

  dht.begin();

  // SPI explícito para que el Ra-01 arranque correctamente
  SPI.begin(SCK_PIN, MISO_PIN, MOSI_PIN, NSS);
  LoRa.setPins(NSS, RESET, DIO0);

  Serial.print("    Iniciando LoRa 433 MHz...");
  int intentos = 0;
  while (!LoRa.begin(LORA_FREQ)) {
    intentos++;
    Serial.printf(" fallo (%d/5)\n", intentos);
    if (intentos >= 5) {
      Serial.println("\nERROR FATAL: Revisa cableado SX1278");
      Serial.println("  SCK→18  MISO→19  MOSI→23  NSS→5  RST→2  DIO0→4");
      while (1) delay(1000);
    }
    delay(1000);
    Serial.print("    Reintentando...");
  }

  LoRa.setSpreadingFactor(7);
  LoRa.setSignalBandwidth(125E3);
  LoRa.setCodingRate4(5);
  LoRa.setSyncWord(0x12);

  Serial.println(" OK");
  Serial.println("- Sensor cada 5 seg.");
  Serial.println("- Escribe un mensaje y presiona Enter.\n");
}

void loop() {
  // ── 1. Envío automático DHT11 cada 5 segundos ───────
  if (millis() - ultimoEnvio >= INTERVALO) {
    ultimoEnvio = millis();

    float humedad     = dht.readHumidity();
    float temperatura = dht.readTemperature();

    if (isnan(humedad) || isnan(temperatura)) {
      Serial.println("ERROR: No se pudo leer el DHT11.");
    } else {
      // Formato NUEVO (compatible con gateway):
      // "SENSOR|NID:NODE_01|T:24.50|H:65.30"
      String mensaje = "SENSOR|NID:" + String(NODE_ID)
                     + "|T:"         + String(temperatura, 2)
                     + "|H:"         + String(humedad, 2);

      Serial.print("[TX] Sensor: ");
      Serial.println(mensaje);

      LoRa.beginPacket();
      LoRa.print(mensaje);
      LoRa.endPacket();

      Serial.println("Enviado OK\n");
    }
  }

  // ── 2. Envío manual por Serial Monitor ──────────────
  if (Serial.available()) {
    String mensaje = Serial.readStringUntil('\n');
    mensaje.trim();
    if (mensaje.length() > 0) {
      // Formato NUEVO: "MSG|NID:NODE_01|texto libre"
      String paquete = "MSG|NID:" + String(NODE_ID) + "|" + mensaje;

      Serial.print("[TX] Manual: ");
      Serial.println(paquete);

      LoRa.beginPacket();
      LoRa.print(paquete);
      LoRa.endPacket();

      Serial.println("Enviado OK\n");
    }
  }
}
