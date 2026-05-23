// ===================================================
// GATEWAY RECEPTOR - LoRa + MQTT
// ESP32-S3  |  Identificado por MAC WiFi
// ===================================================
//
// TOPICS DINÁMICOS (prefijo = MAC del gateway sin ":"):
//   {MAC}/register                  → registro del gateway al arrancar
//   {MAC}/sensor/temperatura        → datos temperatura
//   {MAC}/sensor/humedad            → datos humedad
//   {MAC}/contenedor/{ID}/estado    → estado contenedor IR
//   {MAC}/mensajes                  → mensajes libres
//   {MAC}/stats                     → estadísticas globales
//   {MAC}/alertas                   → alertas de umbral
//   {MAC}/node/register             → registro de nuevo nodo LoRa detectado
//
// FORMATO LoRa esperado desde los nodos:
//   SENSOR|NID:NODE_01|T:24.50|H:65.30
//   IR|NID:NODE_02|ID:C2|ST:FULL|CH:1
//   MSG|NID:NODE_03|texto libre
// ===================================================

#include <SPI.h>
#include <LoRa.h>
#include <WiFi.h>
#include <PubSubClient.h>

// ── Pines LoRa ──────────────────────────────────────
#define NSS       10
#define RESET      9
#define DIO0      14
#define SCK_PIN   12
#define MISO_PIN  13
#define MOSI_PIN  11
#define LORA_FREQ 433E6

// ── Credenciales WiFi ────────────────────────────────
const char* ssid     = "LIZBETH_CASA 2.4";
const char* password = "@siul1307982026";

// ── Broker MQTT ──────────────────────────────────────
const char* mqtt_server = "68.211.177.185";
const int   mqtt_port   = 1883;
const char* mqtt_user   = "";
const char* mqtt_pass   = "";

// ── Versión firmware ─────────────────────────────────
#define FW_VERSION "1.2.0"

// ── Variables globales ───────────────────────────────
String gwMAC;       // ej: "A4CF12AB3D01"
String topicBase;   // ej: "A4CF12AB3D01/"

unsigned long totalRecibidos = 0;
unsigned long totalSensor    = 0;
unsigned long totalMensajes  = 0;
unsigned long totalIR        = 0;

// ── Registro de nodos vistos ─────────────────────────
struct NodoInfo {
  String nodeId;
  String tipo;          // "SENSOR", "IR", "MSG"
  long   rssi;
  unsigned long ultimaVez;
  bool   registrado;    // ya se envió register al broker
};
NodoInfo nodos[16];
int numNodos = 0;

// ── Estado contenedores IR ───────────────────────────
struct EstadoContenedor {
  String id;
  bool   full;
  long   rssi;
  unsigned long ultimaActualizacion;
};
EstadoContenedor contenedores[8];
int numContenedores = 0;

WiFiClient   wifiClient;
PubSubClient mqtt(wifiClient);

// ────────────────────────────────────────────────────
// Helpers de topic
// ────────────────────────────────────────────────────
String topic(const String& sufijo) {
  return topicBase + sufijo;
}

// ────────────────────────────────────────────────────
// WiFi  →  lee MAC real del chip
// ────────────────────────────────────────────────────
void conectarWiFi() {
  Serial.printf("\nConectando a WiFi: %s", ssid);
  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }

  // MAC limpia (sin ":") para usar en topics MQTT
  uint8_t mac[6];
  WiFi.macAddress(mac);
  gwMAC = "";
  for (int i = 0; i < 6; i++) {
    if (mac[i] < 0x10) gwMAC += "0";
    gwMAC += String(mac[i], HEX);
  }
  gwMAC.toUpperCase();
  topicBase = gwMAC + "/";

  Serial.printf("\nWiFi OK  IP: %s  MAC: %s\n",
    WiFi.localIP().toString().c_str(), gwMAC.c_str());
}

// ────────────────────────────────────────────────────
// MQTT
// ────────────────────────────────────────────────────
void conectarMQTT() {
  while (!mqtt.connected()) {
    Serial.print("Conectando MQTT...");
    // ClientId único basado en MAC → sin colisiones si hay varios gateways
    String clientId = "GW-" + gwMAC;
    bool ok = (strlen(mqtt_user) > 0)
      ? mqtt.connect(clientId.c_str(), mqtt_user, mqtt_pass)
      : mqtt.connect(clientId.c_str());

    if (ok) {
      Serial.println(" conectado.");
      registrarGateway();   // publica su presencia al conectar/reconectar
    } else {
      Serial.printf(" fallo rc=%d, reintento en 3s\n", mqtt.state());
      delay(3000);
    }
  }
}

// ────────────────────────────────────────────────────
// Publicar (con reconexión automática)
// ────────────────────────────────────────────────────
void publicar(const String& topico, const String& payload, bool retain = false) {
  if (!mqtt.connected()) conectarMQTT();
  mqtt.publish(topico.c_str(), payload.c_str(), retain);
  Serial.printf("     MQTT → %s : %s\n", topico.c_str(), payload.c_str());
}

// ────────────────────────────────────────────────────
// Registro del Gateway
// Topic: {MAC}/register   retain=true
// El backend escucha "+/register" y registra/actualiza
// el gateway usando mac_raw como clave única.
// ────────────────────────────────────────────────────
void registrarGateway() {
  // MAC con ":" para presentación en el backend
  String macPretty = "";
  for (int i = 0; i < gwMAC.length(); i += 2) {
    if (i > 0) macPretty += ":";
    macPretty += gwMAC.substring(i, i + 2);
  }

  String json = "{\"mac\":\""       + macPretty
              + "\",\"mac_raw\":\"" + gwMAC
              + "\",\"ip\":\""      + WiFi.localIP().toString()
              + "\",\"fw\":\""      + String(FW_VERSION)
              + "\",\"freq\":"      + String((long)LORA_FREQ)
              + ",\"online\":true}";

  // retain=true → el broker guarda el último estado conocido del gateway
  publicar(topic("register"), json, true);
  Serial.println("     [GW] Registro publicado.");
}

// ────────────────────────────────────────────────────
// Registro de Nodo LoRa
// Topic: {MAC}/node/register   retain=true
// Solo se publica la primera vez que se detecta el nodeId
// (o si el primer intento había fallado).
// El backend usa node_id como clave única del nodo.
// ────────────────────────────────────────────────────
void registrarNodo(const String& nodeId, const String& tipo, int rssi) {
  int idx = -1;

  // Buscar nodo existente
  for (int i = 0; i < numNodos; i++) {
    if (nodos[i].nodeId == nodeId) {
      idx = i;
      nodos[i].rssi      = rssi;
      nodos[i].ultimaVez = millis();
      break;
    }
  }

  // Nodo nuevo → añadir al array
  if (idx == -1 && numNodos < 16) {
    nodos[numNodos] = {nodeId, tipo, rssi, millis(), false};
    idx = numNodos++;
    Serial.printf("     [GW] Nuevo nodo detectado: %s tipo=%s\n",
      nodeId.c_str(), tipo.c_str());
  }

  if (idx == -1) return;  // array lleno

  // Publicar registro solo si no se ha hecho antes
  if (!nodos[idx].registrado) {
    String json = "{\"node_id\":\""  + nodeId
                + "\",\"tipo\":\""   + tipo
                + "\",\"gw_mac\":\"" + gwMAC
                + "\",\"rssi\":"     + String(rssi) + "}";

    publicar(topic("node/register"), json, true);
    nodos[idx].registrado = true;
  }
}

// ────────────────────────────────────────────────────
// Parser SENSOR → "SENSOR|NID:NODE_01|T:24.50|H:65.30"
// ────────────────────────────────────────────────────
void parsearSensor(const String& payload, int rssi, float snr) {
  Serial.println("     TIPO: SENSOR DHT11");

  String nodeId = extraerCampo(payload, "NID:", "|");
  int    idxT   = payload.indexOf("T:");
  int    idxH   = payload.indexOf("|H:");

  if (nodeId == "?" || idxT == -1 || idxH == -1) {
    Serial.println("     ERROR: formato inválido"); return;
  }

  float temperatura = payload.substring(idxT + 2, idxH).toFloat();
  float humedad     = payload.substring(idxH + 3).toFloat();

  Serial.printf("     Nodo: %s  Temp: %.1f°C  Hum: %.1f%%\n",
    nodeId.c_str(), temperatura, humedad);

  registrarNodo(nodeId, "SENSOR", rssi);

  String jTemp = "{\"node_id\":\"" + nodeId
               + "\",\"valor\":"   + String(temperatura, 1)
               + ",\"rssi\":"      + String(rssi)
               + ",\"snr\":"       + String(snr, 1) + "}";

  String jHum  = "{\"node_id\":\"" + nodeId
               + "\",\"valor\":"   + String(humedad, 1)
               + ",\"rssi\":"      + String(rssi)
               + ",\"snr\":"       + String(snr, 1) + "}";

  publicar(topic("sensor/temperatura"), jTemp);
  publicar(topic("sensor/humedad"),     jHum);

  if (temperatura > 35.0)
    publicar(topic("alertas"),
      "{\"node_id\":\"" + nodeId + "\",\"tipo\":\"TEMP_ALTA\",\"valor\":" + String(temperatura, 1) + "}");
  if (humedad > 80.0)
    publicar(topic("alertas"),
      "{\"node_id\":\"" + nodeId + "\",\"tipo\":\"HUM_ALTA\",\"valor\":" + String(humedad, 1) + "}");
}

// ────────────────────────────────────────────────────
// Parser IR → "IR|NID:NODE_02|ID:C2|ST:FULL|CH:1"
// ────────────────────────────────────────────────────
void parsearIR(const String& payload, int rssi) {
  Serial.println("     TIPO: SENSOR IR HW-201");

  String nodeId   = extraerCampo(payload, "NID:", "|");
  String idCont   = extraerCampo(payload, "ID:",  "|");
  String estado   = extraerCampo(payload, "ST:",  "|");
  String esCambio = extraerCampo(payload, "CH:",  "");

  bool full   = (estado == "FULL");
  bool cambio = (esCambio == "1");

  Serial.printf("     Nodo: %s  Contenedor: %s  Estado: %s  Cambio: %s\n",
    nodeId.c_str(), idCont.c_str(), estado.c_str(), cambio ? "SI" : "NO");

  registrarNodo(nodeId, "IR", rssi);

  String topico = topic("contenedor/" + idCont + "/estado");
  String json   = "{\"node_id\":\""  + nodeId
                + "\",\"id\":\""     + idCont
                + "\",\"estado\":\"" + estado
                + "\",\"cambio\":"   + (cambio ? "true" : "false")
                + ",\"rssi\":"       + String(rssi) + "}";

  publicar(topico, json, true);

  actualizarContenedor(idCont, full, rssi);
  imprimirResumenContenedores();
}

// ────────────────────────────────────────────────────
// Parser MSG → "MSG|NID:NODE_03|texto libre"
// ────────────────────────────────────────────────────
void parsearMensaje(const String& payload, int rssi) {
  Serial.println("     TIPO: MENSAJE MANUAL");

  String nodeId = extraerCampo(payload, "NID:", "|");

  // Extraer texto: todo lo que viene después de "NID:XXXX|"
  int idxNid = payload.indexOf("NID:");
  int idxSep = (idxNid != -1) ? payload.indexOf("|", idxNid) : -1;
  if (idxSep == -1) { Serial.println("     ERROR: formato inválido"); return; }

  String texto = payload.substring(idxSep + 1);
  texto.trim();

  Serial.printf("     Nodo: %s  Texto: \"%s\"\n", nodeId.c_str(), texto.c_str());

  registrarNodo(nodeId, "MSG", rssi);

  String json = "{\"node_id\":\"" + nodeId
              + "\",\"texto\":\"" + texto
              + "\",\"rssi\":"    + String(rssi) + "}";
  publicar(topic("mensajes"), json);
}

// ────────────────────────────────────────────────────
// Utilidades
// ────────────────────────────────────────────────────
String extraerCampo(const String& data, const String& clave, const String& fin) {
  int inicio = data.indexOf(clave);
  if (inicio == -1) return "?";
  inicio += clave.length();
  if (fin == "") return data.substring(inicio);
  int finIdx = data.indexOf(fin, inicio);
  return (finIdx == -1) ? data.substring(inicio) : data.substring(inicio, finIdx);
}

void actualizarContenedor(const String& id, bool full, int rssi) {
  for (int i = 0; i < numContenedores; i++) {
    if (contenedores[i].id == id) {
      contenedores[i].full = full;
      contenedores[i].rssi = rssi;
      contenedores[i].ultimaActualizacion = millis();
      return;
    }
  }
  if (numContenedores < 8)
    contenedores[numContenedores++] = {id, full, rssi, millis()};
}

void imprimirResumenContenedores() {
  if (!numContenedores) return;
  Serial.println("     --- Resumen contenedores ---");
  for (int i = 0; i < numContenedores; i++) {
    unsigned long segs = (millis() - contenedores[i].ultimaActualizacion) / 1000;
    Serial.printf("     %s: %s  RSSI=%lddBm  hace %lus\n",
      contenedores[i].id.c_str(),
      contenedores[i].full ? "[FULL ]" : "[EMPTY]",
      contenedores[i].rssi, segs);
  }
}

// ────────────────────────────────────────────────────
// setup / loop
// ────────────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  while (!Serial);
  Serial.println("=== Gateway LoRa+MQTT - ESP32-S3 ===");

  conectarWiFi();
  mqtt.setServer(mqtt_server, mqtt_port);
  mqtt.setBufferSize(512);
  conectarMQTT();   // también llama a registrarGateway()

  SPI.begin(SCK_PIN, MISO_PIN, MOSI_PIN, NSS);
  LoRa.setPins(NSS, RESET, DIO0);
  if (!LoRa.begin(LORA_FREQ)) {
    Serial.println("ERROR: No se pudo inicializar LoRa.");
    while (1);
  }
  LoRa.setSpreadingFactor(7);
  LoRa.setSignalBandwidth(125E3);
  LoRa.setCodingRate4(5);
  LoRa.setSyncWord(0x12);

  Serial.printf("Gateway listo. MAC=%s  Escuchando 433 MHz...\n\n", gwMAC.c_str());
}

void loop() {
  if (!mqtt.connected()) conectarMQTT();
  mqtt.loop();

  int packetSize = LoRa.parsePacket();
  if (!packetSize) return;

  String payload = "";
  while (LoRa.available()) payload += (char)LoRa.read();

  int   rssi = LoRa.packetRssi();
  float snr  = LoRa.packetSnr();
  totalRecibidos++;

  Serial.println("══════════════════════════════════════");
  Serial.printf("[GW:%s] Paquete #%lu\n", gwMAC.c_str(), totalRecibidos);
  Serial.printf("     RAW  : %s\n", payload.c_str());
  Serial.printf("     RSSI : %d dBm | SNR: %.1f dB\n", rssi, snr);

  if      (payload.startsWith("SENSOR|")) { totalSensor++;   parsearSensor(payload, rssi, snr); }
  else if (payload.startsWith("IR|"))     { totalIR++;       parsearIR(payload, rssi);          }
  else if (payload.startsWith("MSG|"))    { totalMensajes++; parsearMensaje(payload, rssi);     }
  else Serial.println("     TIPO : Desconocido");

  String stats = "{\"gw_mac\":\""  + gwMAC
               + "\",\"total\":"   + String(totalRecibidos)
               + ",\"dht\":"       + String(totalSensor)
               + ",\"ir\":"        + String(totalIR)
               + ",\"msg\":"       + String(totalMensajes) + "}";
  publicar(topic("stats"), stats);

  Serial.println("══════════════════════════════════════\n");
}
