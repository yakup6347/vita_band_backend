/*
  VitaBand / GuardianBand - birlesik firmware (15.12.2026)

  Kaynak: guardianband_serial_algorithm.ino (ana firmware, DEGISTIRILMEDI) + 12-15 Aralik testleri.
  Bu bir prototip; nabiz, SpO2, GSR ve dusme ciktilari klinik olarak dogrulanmamistir.

  Donanim: ESP32-WROOM-32, MPU6050 klonu (WHO_AM_I 0x72, lib/ icindeki yamali kutuphane),
           MAX30102 (I2C 21/22), Grove GSR (GPIO34), SOS butonu (GPIO27-GND), kart LED'i (GPIO2).

  Ozet:
   1. Aktivite: 50 Hz MPU, 2 sn pencere, karar agaci v2, 3 pencere cogunlugu, emin degilse 255.
   2. Dusme: serbest dusus -> darbe -> 5 sn hareketsizlik. Esikler aktivite sinifina gore secilir.
   3. Nabiz: FIFO dogru okunur (getFIFOIR), 8 sn otokorelasyon, ritim < 0.5 ise -1.
   4. SpO2: Maxim algoritmasi, yalnizca nabiz penceresi gecerliyken. On kolda dogrulanmadi.
   5. GSR: kisisel baza gore mutlak % degisim, her durumda gonderilir (baz olusana kadar -1).
   6. SOS butonu: kisa basis = SOS. 5 sn basili tutma = IYIYIM (acik olay varsa), yoksa SOS.
   7. Olaylar (SOS/FALL/OK) NVS kuyrugunda, SOS oncelikli (OK iptal ettigi olayin hemen arkasindan), uygulama ACK gonderene kadar tekrar.
   8. BLE ve seri port ayni komutlari kabul eder (BEGIN/HR/O2/GS/F1/F2/SB/COMMIT/GCAL/ACK/STATUS).
*/
#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include "DevLab_MAX30102.h"
#include "spo2_algorithm.h"
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <BLESecurity.h>
#include <esp_gap_ble_api.h>
#include <Preferences.h>
#include <esp_system.h>

// ---------------------------------------------------------------- pinler, BLE
constexpr int I2C_SDA_PIN = 21;
constexpr int I2C_SCL_PIN = 22;
constexpr int GSR_PIN = 34;
constexpr int SOS_BUTTON_PIN = 27;
constexpr int BLE_BUTTON_PIN = 26;  // Bluetooth ac/kapat; 10 sn basili = kayitli telefonu unut (diger bacagi GND)
constexpr int STATUS_LED_PIN = 2;   // DevKit kart LED'i: SOS/IYIYIM geri bildirimi

const char* BLE_DEVICE_NAME = "GuardianBand";
const char* BLE_SERVICE_UUID = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
const char* BLE_DATA_UUID = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
const char* BLE_CONFIG_UUID = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
const char* BLE_STATUS_UUID = "6e400004-b5a3-f393-e0a9-e50e24dcca9e";

// ---------------------------------------------------------------- aktivite kodlari (sozlesme)
constexpr uint8_t ACT_REST = 0, ACT_SLOW_WALK = 1, ACT_FAST_WALK = 2, ACT_SIT_STAND = 3,
                  ACT_CARRY = 4, ACT_STAIRS = 5, ACT_UNKNOWN = 255;
constexpr int FALL_SLOTS = 7;   // 0..5 siniflari + 6 = genel (255)
int fallSlot(uint8_t act) { return act <= 5 ? act : 6; }

const char* actName(uint8_t id) {
  switch (id) {
    case ACT_REST: return "dinlenme";
    case ACT_SLOW_WALK: return "yavas_yurume";
    case ACT_FAST_WALK: return "hizli_yurume";
    case ACT_SIT_STAND: return "otur_kalk";
    case ACT_CARRY: return "kol_sallama";
    case ACT_STAIRS: return "merdiven";
    default: return "belirsiz";
  }
}

// ---------------------------------------------------------------- ayarlar
struct FallThresholds {
  float freefall;    // |a| bunun altina inerse serbest dusus adayi (m/s2)
  float impact;      // serbest dusustan sonra 1.5 sn icinde bunun ustu = darbe (m/s2)
  float stillStd;    // 20 ornek (0.4 sn) |a| std bunun altinda = hareketsiz (m/s2)
  uint32_t quietMs;  // darbeden sonra kesintisiz hareketsizlik suresi
};

struct DeviceConfig {
  uint8_t schema;
  char version[24];
  float hrCL, hrWL, hrWH, hrCH;   // uygulamanin gonderdigi profil esikleri (saklanir, backend degerlendirir)
  float o2CL, o2WL;
  float gsrW, gsrH;
  FallThresholds fall[FALL_SLOTS];
  uint32_t sosHoldMs;             // IYIYIM icin basili tutma suresi
};

constexpr uint8_t CONFIG_SCHEMA = 2;

DeviceConfig defaultConfig() {
  DeviceConfig c{};
  c.schema = CONFIG_SCHEMA;
  strncpy(c.version, "varsayilan", sizeof(c.version) - 1);
  c.hrCL = 50; c.hrWL = 60; c.hrWH = 100; c.hrCH = 120;
  c.o2CL = 91; c.o2WL = 95;
  c.gsrW = 10; c.gsrH = 20;
  // Darbe esikleri: her sinifta normal harekette olculen en yuksek |a| degerinin ustu.
  //  dinlenme 11.3 -> 18 | yavas 17.5 -> 20 | hizli 22.1 -> 24 | otur-kalk 16.3 -> 20
  //  kol sallama 17.4 -> 20 | merdiven 21.2 -> 24 | belirsiz -> 20 (backend varsayilani)
  const float impact[FALL_SLOTS] = {18, 20, 24, 20, 20, 24, 20};
  for (int i = 0; i < FALL_SLOTS; i++) {
    // Serbest dusus 5.5: kolu yataga birakma denemesinde |a| en fazla 4.1'e indi, 3.0 kaciriyordu.
    c.fall[i] = {5.5f, impact[i], 1.4f, 5000};
  }
  c.sosHoldMs = 5000;
  return c;
}

bool validFall(const FallThresholds& f) {
  return f.freefall >= 0.5f && f.freefall <= 8.0f &&
         f.impact >= 10.0f && f.impact <= 60.0f && f.impact > f.freefall + 5.0f &&
         f.stillStd >= 0.1f && f.stillStd <= 5.0f &&
         f.quietMs >= 300 && f.quietMs <= 10000;
}

bool validConfig(const DeviceConfig& c) {
  if (!(c.hrCL >= 30 && c.hrCL < c.hrWL && c.hrWL < c.hrWH && c.hrWH < c.hrCH && c.hrCH <= 220)) return false;
  if (!(c.o2CL >= 70 && c.o2CL < c.o2WL && c.o2WL <= 100)) return false;
  if (!(c.gsrW >= 1 && c.gsrW < c.gsrH && c.gsrH <= 999)) return false;
  for (int i = 0; i < FALL_SLOTS; i++) if (!validFall(c.fall[i])) return false;
  return c.sosHoldMs >= 2000 && c.sosHoldMs <= 15000;
}

DeviceConfig activeConfig = defaultConfig();
DeviceConfig pendingConfig;
bool txOpen = false;
uint32_t txMask = 0;
constexpr uint32_t TX_REQUIRED = (1u << 17) - 1;  // HR, O2, GS + 7 F1 + 7 F2
Preferences store;

void saveConfig() {
  store.begin("vb_cfg", false);
  store.putBytes("cfg", &activeConfig, sizeof(activeConfig));
  store.end();
}

void loadConfig() {
  store.begin("vb_cfg", true);
  DeviceConfig c;
  const bool ok = store.getBytesLength("cfg") == sizeof(c) && store.getBytes("cfg", &c, sizeof(c)) == sizeof(c);
  store.end();
  if (ok && c.schema == CONFIG_SCHEMA && validConfig(c)) {
    c.version[sizeof(c.version) - 1] = 0;
    activeConfig = c;
    Serial.printf("INFO,AYAR_NVS_YUKLENDI,%s\n", activeConfig.version);
  } else {
    Serial.println("INFO,AYAR_VARSAYILAN");
  }
}

// ---------------------------------------------------------------- BLE
BLECharacteristic* bleData = nullptr;
BLECharacteristic* bleStatus = nullptr;
BLE2902* dataCccd = nullptr;     // telefon veri kanalina abone mi (bildirim acik mi)
BLE2902* statusCccd = nullptr;
volatile bool bleConnected = false;
volatile uint32_t bleConnectedAt = 0;
volatile bool bootReported = false;
bool bleEnabled = false;               // acilista kapali; GPIO26 ile acilir/kapanir, SOS acar
volatile bool bleSecure = false;       // baglanti sifrelendi ve kayitli telefon dogrulandi
volatile bool authDone = false, authOk = false;   // BLE gorevinden loop()'a haber
volatile bool authAddrValid = false;
uint8_t authAddr[6];
bool phoneSaved = false;               // eslesmis telefon var mi (NVS: vb_ble)
uint8_t phoneAddr[6] = {0};
BLEServer* bleServer = nullptr;   // her baglantida bir kez BOOT bildirilir

// BLE callback'i ayri gorevde calisir: komutlar kuyruga alinip loop() icinde islenir.
constexpr int CMDQ = 24, CMD_LEN = 72;
char cmdQueue[CMDQ][CMD_LEN];
int cmdHead = 0, cmdTail = 0;
portMUX_TYPE cmdMux = portMUX_INITIALIZER_UNLOCKED;

void pushCommand(const char* s) {
  portENTER_CRITICAL(&cmdMux);
  const int next = (cmdHead + 1) % CMDQ;
  if (next != cmdTail) {
    strncpy(cmdQueue[cmdHead], s, CMD_LEN - 1);
    cmdQueue[cmdHead][CMD_LEN - 1] = 0;
    cmdHead = next;
  }
  portEXIT_CRITICAL(&cmdMux);
}

bool popCommand(char* out) {
  bool got = false;
  portENTER_CRITICAL(&cmdMux);
  if (cmdTail != cmdHead) {
    memcpy(out, cmdQueue[cmdTail], CMD_LEN);
    cmdTail = (cmdTail + 1) % CMDQ;
    got = true;
  }
  portEXIT_CRITICAL(&cmdMux);
  return got;
}

// Bir yazma birden fazla satir icerebilir (\n veya ; ile ayrilmis).
void pushCommandLines(const char* text) {
  char line[CMD_LEN];
  int n = 0;
  for (const char* p = text;; p++) {
    const char ch = *p;
    if (ch == '\n' || ch == '\r' || ch == ';' || ch == 0) {
      line[n] = 0;
      if (n > 0) pushCommand(line);
      n = 0;
      if (ch == 0) break;
    } else if (n < CMD_LEN - 1) {
      line[n++] = ch;
    }
  }
}

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer*) override {
    bleConnected = true;
    bleSecure = false;          // sifreleme/eslesme bitene kadar veri gonderilmez
    bleConnectedAt = millis();
    bootReported = false;
  }
  void onDisconnect(BLEServer*) override {
    // Kutuphane abonelik bilgisini baglanti kopunca sifirlamiyor: bir sonraki baglanti temiz baslasin
    if (dataCccd) dataCccd->setNotifications(false);
    if (statusCccd) statusCccd->setNotifications(false);
    bleConnected = false;
    bleSecure = false;
    if (bleEnabled) BLEDevice::startAdvertising();   // acik kaldikca telefon butonsuz geri baglanir
  }
};

class ConfigCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    auto raw = c->getValue();
    pushCommandLines(raw.c_str());
  }
};

void notifyStatus(const char* msg) {
  Serial.printf("STATUS,%s\n", msg);
  if (bleStatus == nullptr) return;
  bleStatus->setValue((uint8_t*)msg, strlen(msg));
  if (bleConnected) bleStatus->notify();
}

// Abone olmasi icin uygulamaya 1.5 sn tanin
bool bleReady() { return bleConnected && bleSecure && bleData != nullptr && millis() - bleConnectedAt > 1500; }

void notifyData(const char* msg) {
  bleData->setValue((uint8_t*)msg, strlen(msg));
  bleData->notify();
}

// ---------------------------------------------------------------- durum LED'i
uint32_t ledOffAt = 0;
void ledPulse(uint32_t now, uint32_t ms) {
  digitalWrite(STATUS_LED_PIN, HIGH);
  ledOffAt = now + ms;
}
void serviceLed(uint32_t now) {
  if (ledOffAt && (int32_t)(now - ledOffAt) >= 0) { digitalWrite(STATUS_LED_PIN, LOW); ledOffAt = 0; }
}

// ---------------------------------------------------------------- Bluetooth ac/kapat + tek telefon eslesmesi (GPIO26)
// Acilista kapali. Kisa basis: ac / kapat. Acikken baglanti koparsa bileklik gorunur kalir,
// kayitli telefon butonsuz geri baglanir. Ilk baglanan telefonla sifresiz (Just Works) eslesilir
// ve kalici hafizaya yazilir; sonra yalnizca o telefon kabul edilir. 10 sn basili: telefonu unut.
constexpr uint32_t BLE_TOGGLE_MAX_MS = 2000;    // bundan kisa basis = ac/kapat
constexpr uint32_t BLE_FORGET_MS = 10000;       // bu kadar basili = kayitli telefonu sil
constexpr uint32_t BLE_AUTH_TIMEOUT_MS = 15000; // dogrulanmayan baglanti koparilir

void addrStr(const uint8_t* a, char* out) {
  sprintf(out, "%02X:%02X:%02X:%02X:%02X:%02X", a[0], a[1], a[2], a[3], a[4], a[5]);
}

void removeAllBonds() {
  int n = esp_ble_get_bond_device_num();
  if (n <= 0) return;
  esp_ble_bond_dev_t* list = (esp_ble_bond_dev_t*)malloc(sizeof(esp_ble_bond_dev_t) * n);
  if (!list) return;
  esp_ble_get_bond_device_list(&n, list);
  for (int i = 0; i < n; i++) esp_ble_remove_bond_device(list[i].bd_addr);
  free(list);
}

// Kayitli telefon disindaki eslesmeleri sil; baska eslesme vardiysa true
bool removeForeignBonds() {
  int n = esp_ble_get_bond_device_num();
  if (n <= 1) return false;
  esp_ble_bond_dev_t* list = (esp_ble_bond_dev_t*)malloc(sizeof(esp_ble_bond_dev_t) * n);
  if (!list) return false;
  esp_ble_get_bond_device_list(&n, list);
  bool removed = false;
  for (int i = 0; i < n; i++) {
    if (memcmp(list[i].bd_addr, phoneAddr, 6) != 0) { esp_ble_remove_bond_device(list[i].bd_addr); removed = true; }
  }
  free(list);
  return removed;
}

void loadPhone() {
  store.begin("vb_ble", true);
  phoneSaved = store.getBool("saved", false);
  if (phoneSaved) store.getBytes("addr", phoneAddr, 6);
  store.end();
  // Kalici hafiza ile Bluetooth eslesme listesi uyumsuzsa (or. eslesme silinmis) kayit yok say
  if (phoneSaved && esp_ble_get_bond_device_num() <= 0) phoneSaved = false;
  // Kayitli telefon yokken kalmis eski eslesmeler temizlenir: ilk eslesme tek ve temiz olsun
  if (!phoneSaved) removeAllBonds();
  if (phoneSaved) {
    char a[18]; addrStr(phoneAddr, a);
    Serial.printf("INFO,KAYITLI_TELEFON,%s\n", a);
  } else {
    Serial.println("INFO,KAYITLI_TELEFON,YOK(ilk baglanan telefonla eslesilir)");
  }
}

void savePhone(const uint8_t* a) {
  memcpy(phoneAddr, a, 6);
  phoneSaved = true;
  store.begin("vb_ble", false);
  store.putBool("saved", true);
  store.putBytes("addr", phoneAddr, 6);
  store.end();
}

void dropConnection() {
  if (bleConnected && bleServer) bleServer->disconnect(bleServer->getConnId());
}

void setBle(bool on, uint32_t now) {
  if (on == bleEnabled) return;
  bleEnabled = on;
  if (on) {
    BLEDevice::startAdvertising();
    ledPulse(now, 800);                     // uzun yanma: Bluetooth acildi
  } else {
    BLEDevice::getAdvertising()->stop();
    dropConnection();
    ledPulse(now, 100);                     // cok kisa yanma: Bluetooth kapandi
  }
  Serial.printf("INFO,BLE,%s\n", on ? "ACIK" : "KAPALI");
}

void forgetPhone(uint32_t now) {
  dropConnection();
  removeAllBonds();
  phoneSaved = false;
  store.begin("vb_ble", false);
  store.clear();
  store.end();
  Serial.println("INFO,KAYITLI_TELEFON_SILINDI(yeni telefon baglanabilir)");
  ledPulse(now, 3000);
  if (!bleEnabled) setBle(true, now);
}

class SecurityCallbacks : public BLESecurityCallbacks {
  uint32_t onPassKeyRequest() override { return 0; }
  void onPassKeyNotify(uint32_t) override {}
  bool onConfirmPIN(uint32_t) override { return true; }
  // Telefon yeni eslesme istiyor: yalnizca kayitli telefon yokken kabul
  bool onSecurityRequest() override { return !phoneSaved; }
  void onAuthenticationComplete(esp_ble_auth_cmpl_t c) override {
    memcpy(authAddr, c.bd_addr, 6);
    authAddrValid = true;
    authOk = c.success;
    authDone = true;
  }
};

// BLE gorevinden gelen eslesme sonucunu loop() icinde isle (NVS yazimi, seri cikti, koparma)
void serviceBleSecurity(uint32_t now) {
  if (authDone) {
    authDone = false;
    char a[18]; addrStr(authAddr, a);
    if (!authOk) {
      Serial.printf("INFO,BLE,ESLESME_REDDEDILDI,%s\n", a);
      dropConnection();
    } else if (!phoneSaved) {
      // Ilk eslesme: Bluetooth listesindeki kalici adresi kaydet (telefon adresini degistirse de taninir)
      uint8_t id[6];
      memcpy(id, authAddr, 6);
      int n = esp_ble_get_bond_device_num();
      if (n == 1) {
        esp_ble_bond_dev_t d;
        esp_ble_get_bond_device_list(&n, &d);
        memcpy(id, d.bd_addr, 6);
      }
      savePhone(id);
      addrStr(id, a);
      bleSecure = true;
      Serial.printf("INFO,TELEFON_KAYDEDILDI,%s\n", a);
      ledPulse(now, 1500);
    } else if (removeForeignBonds()) {
      // Kayitli telefon varken yeni bir eslesme olusmus: baska bir telefon, kabul etme
      Serial.printf("INFO,BLE,YABANCI_TELEFON_REDDEDILDI,%s\n", a);
      dropConnection();
    } else {
      bleSecure = true;
      Serial.printf("INFO,KAYITLI_TELEFON_BAGLANDI,%s\n", a);
    }
  }
  // Eslesmeyen/sifrelemeyen baglanti tek baglanti yerini tutmasin
  if (bleConnected && !bleSecure && now - bleConnectedAt > BLE_AUTH_TIMEOUT_MS) {
    Serial.println("INFO,BLE,DOGRULANMADI_KOPARILDI");
    dropConnection();
    bleConnectedAt = now;   // tekrar tekrar yazmasin
  }
}

bool bleBtnRaw = false, bleBtnStable = false, bleForgetDone = false;
uint32_t bleBtnChangedAt = 0, bleBtnPressedAt = 0;

void handleBleButton(uint32_t now) {
  const bool reading = digitalRead(BLE_BUTTON_PIN) == LOW;
  if (reading != bleBtnRaw) { bleBtnRaw = reading; bleBtnChangedAt = now; }
  if (now - bleBtnChangedAt >= 35 && reading != bleBtnStable) {
    bleBtnStable = reading;
    if (bleBtnStable) {                       // basildi
      bleBtnPressedAt = now;
      bleForgetDone = false;
    } else {                                  // birakildi
      const uint32_t held = now - bleBtnPressedAt;
      if (held < BLE_TOGGLE_MAX_MS) setBle(!bleEnabled, now);
    }
  }
  if (bleBtnStable && !bleForgetDone && now - bleBtnPressedAt >= BLE_FORGET_MS) {
    bleForgetDone = true;
    forgetPhone(now);
  }
  serviceBleSecurity(now);
}

// ---------------------------------------------------------------- olay kuyrugu (NVS)
enum EventType : uint8_t { EV_SOS = 1, EV_FALL = 2, EV_OK = 3 };
struct StoredEvent {
  uint32_t id;
  uint32_t uptimeMs;
  uint32_t refId;     // OK icin: iptal edilen olayin kimligi
  uint8_t type;
  uint8_t activity;
  uint8_t delayed;
  uint8_t pad;
};
constexpr int EVENT_CAP = 12;
constexpr uint32_t EVENT_RESEND_MS = 3000;
StoredEvent events[EVENT_CAP];
int eventCount = 0;
uint32_t nextEventId = 1;
uint32_t inFlightId = 0, lastEventSendAt = 0;

const char* evName(uint8_t t) { return t == EV_SOS ? "SOS" : t == EV_FALL ? "FALL" : "OK"; }

void saveEvents() {
  store.begin("vb_evq", false);
  store.putUInt("n", eventCount);
  store.putUInt("next", nextEventId);
  if (eventCount > 0) store.putBytes("ev", events, sizeof(StoredEvent) * eventCount);
  else store.remove("ev");
  store.end();
}

void loadEvents() {
  store.begin("vb_evq", true);
  nextEventId = store.getUInt("next", 1);
  int n = store.getUInt("n", 0);
  if (n < 0 || n > EVENT_CAP) n = 0;
  if (n > 0 && store.getBytes("ev", events, sizeof(StoredEvent) * n) != sizeof(StoredEvent) * n) n = 0;
  store.end();
  eventCount = n;
  // Onceki acilistan kalan olaylar her zaman gecikmeli
  for (int i = 0; i < eventCount; i++) events[i].delayed = 1;
  if (eventCount) Serial.printf("INFO,KUYRUKTA_BEKLEYEN_OLAY,%d\n", eventCount);
}

void removeEventAt(int i) {
  for (int k = i + 1; k < eventCount; k++) events[k - 1] = events[k];
  eventCount--;
}

uint32_t addEvent(uint8_t type, uint8_t activity, uint32_t refId, uint32_t now) {
  if (eventCount >= EVENT_CAP) {
    // Yer ac: once en eski FALL, sonra en eski OK, en son en eski SOS
    int victim = -1;
    for (uint8_t t : {(uint8_t)EV_FALL, (uint8_t)EV_OK, (uint8_t)EV_SOS}) {
      for (int i = 0; i < eventCount && victim < 0; i++) if (events[i].type == t) victim = i;
      if (victim >= 0) break;
    }
    Serial.printf("INFO,KUYRUK_DOLU_SILINDI,%s,%lu\n", evName(events[victim].type), (unsigned long)events[victim].id);
    removeEventAt(victim);
  }
  StoredEvent e{};
  e.id = nextEventId++;
  e.uptimeMs = now;
  e.refId = refId;
  e.type = type;
  e.activity = activity;
  e.delayed = (bleConnected && bleSecure) ? 0 : 1;
  if (type == EV_SOS && !bleEnabled) setBle(true, now);   // SOS: Bluetooth kapaliysa ac
  events[eventCount++] = e;
  saveEvents();
  Serial.printf("EVENT,%s,%lu,%lu,%u,%u,%lu\n", evName(type), (unsigned long)e.id, (unsigned long)now,
                e.delayed, activity, (unsigned long)refId);
  return e.id;
}

void ackEvent(uint32_t id) {
  for (int i = 0; i < eventCount; i++) {
    if (events[i].id == id) {
      removeEventAt(i);
      saveEvents();
      if (inFlightId == id) inFlightId = 0;
      Serial.printf("INFO,ACK_ALINDI,%lu\n", (unsigned long)id);
      return;
    }
  }
  Serial.printf("INFO,ACK_BILINMEYEN_OLAY,%lu\n", (unsigned long)id);
}

void serviceEventQueue(uint32_t now) {
  if (!bleReady() || eventCount == 0) { if (!bleConnected) inFlightId = 0; return; }
  int pick = -1;
  // 1) Iptal ettigi olay artik kuyrukta olmayan (telefona ulasmis) OK: hemen gonder.
  //    Iptal ettigi olay hala kuyruktaysa OK onun hemen arkasindan gider (SOS -> OK sirasi bozulmaz).
  for (int i = 0; i < eventCount && pick < 0; i++) {
    if (events[i].type != EV_OK) continue;
    bool refQueued = false;
    for (int k = 0; k < eventCount; k++) if (events[k].id == events[i].refId) { refQueued = true; break; }
    if (!refQueued) pick = i;
  }
  // 2) SOS once, 3) sonra en eski
  for (int i = 0; i < eventCount && pick < 0; i++) if (events[i].type == EV_SOS) pick = i;
  if (pick < 0) pick = 0;
  StoredEvent& e = events[pick];
  if (e.id == inFlightId && now - lastEventSendAt < EVENT_RESEND_MS) return;
  char msg[64];
  if (e.type == EV_OK)
    snprintf(msg, sizeof(msg), "E,OK,%lu,%lu,%u,%u,%lu", (unsigned long)e.id, (unsigned long)e.uptimeMs,
             e.delayed, e.activity, (unsigned long)e.refId);
  else
    snprintf(msg, sizeof(msg), "E,%s,%lu,%lu,%u,%u", evName(e.type), (unsigned long)e.id,
             (unsigned long)e.uptimeMs, e.delayed, e.activity);
  notifyData(msg);
  Serial.printf("TX,%s\n", msg);
  inFlightId = e.id;
  lastEventSendAt = now;
}

// ---------------------------------------------------------------- sensorler
Adafruit_MPU6050 mpu;
DevLab_MAX30102 ppg;
bool mpuOk = false, ppgOk = false;

// ---------------------------------------------------------------- aktivite siniflandirici v2
constexpr uint32_t MPU_PERIOD_MS = 20;  // 50 Hz
constexpr int FS = 50, WIN = 100, HOP = 50, LAG_MIN = 15, LAG_MAX = 75, VOTE = 3;
float gyroBias[3] = {-0.1116f, 0.0422f, 0.0316f};  // dinlenmede olculen kayma; acilista yeniden olculur
float bufA[3][WIN], bufG[3][WIN];
int bufHead = 0, bufCount = 0, sinceDecision = 0;
uint8_t votes[VOTE];
int voteCount = 0;
uint8_t activity = ACT_UNKNOWN;

struct Features { float aStd, sx, cadenceHz, rhythm, gMean, gsy, jerk; };

float meanOf(const float* x, int n) { float m = 0; for (int i = 0; i < n; i++) m += x[i]; return m / n; }
float stdOf(const float* x, int n) {
  const float m = meanOf(x, n);
  float v = 0;
  for (int i = 0; i < n; i++) v += (x[i] - m) * (x[i] - m);
  return sqrtf(v / n);
}

Features computeFeatures() {
  static float a[3][WIN], g[3][WIN], mag[WIN], d[WIN], gy2[WIN];
  for (int i = 0; i < WIN; i++) {
    const int k = (bufHead + i) % WIN;
    for (int c = 0; c < 3; c++) { a[c][i] = bufA[c][k]; g[c][i] = bufG[c][k]; }
    mag[i] = sqrtf(a[0][i] * a[0][i] + a[1][i] * a[1][i] + a[2][i] * a[2][i]);
  }
  Features f;
  f.aStd = stdOf(mag, WIN);
  f.sx = stdOf(a[0], WIN);

  const float m = meanOf(mag, WIN);
  float var = 0;
  for (int i = 0; i < WIN; i++) { d[i] = mag[i] - m; var += d[i] * d[i]; }
  f.rhythm = 0; f.cadenceHz = 0;
  if (var >= 1e-6f) {
    float best = -1; int bestLag = 0;
    for (int lag = LAG_MIN; lag < min(LAG_MAX, WIN - 10); lag++) {
      float r = 0;
      for (int i = 0; i < WIN - lag; i++) r += d[i] * d[i + lag];
      r /= var;
      if (r > best) { best = r; bestLag = lag; }
    }
    f.rhythm = best;
    f.cadenceHz = bestLag ? (float)FS / bestLag : 0;
  }

  float jerkSum = 0;
  for (int i = 1; i < WIN; i++) jerkSum += fabsf(mag[i] - mag[i - 1]);
  f.jerk = jerkSum / (WIN - 1) * FS;

  // Vucudun kendi etrafinda donmesi (yercekimi ekseni etrafindaki gyro) cikarilir
  float ux = meanOf(a[0], WIN), uy = meanOf(a[1], WIN), uz = meanOf(a[2], WIN);
  const float un = sqrtf(ux * ux + uy * uy + uz * uz);
  ux /= un; uy /= un; uz /= un;
  float gmagSum = 0;
  for (int i = 0; i < WIN; i++) {
    const float yaw = g[0][i] * ux + g[1][i] * uy + g[2][i] * uz;
    const float x = g[0][i] - yaw * ux, y = g[1][i] - yaw * uy, z = g[2][i] - yaw * uz;
    gmagSum += sqrtf(x * x + y * y + z * z);
    gy2[i] = y;
  }
  f.gMean = gmagSum / WIN;
  f.gsy = stdOf(gy2, WIN);
  return f;
}

uint8_t classify(const Features& f) {
  if (f.aStd <= 1.097f) {
    if (f.aStd <= 0.234f) return ACT_REST;
    if (f.cadenceHz <= 1.755f) return f.sx <= 1.516f ? ACT_SLOW_WALK : ACT_SIT_STAND;
    if (f.rhythm <= 0.233f) return f.gMean <= 0.377f ? ACT_STAIRS : ACT_SIT_STAND;
    return ACT_FAST_WALK;
  }
  if (f.gsy <= 0.115f) return f.gMean <= 0.456f ? ACT_STAIRS : ACT_FAST_WALK;
  if (f.jerk <= 26.95f && f.cadenceHz <= 1.696f) return f.rhythm <= 0.26f ? ACT_STAIRS : ACT_SLOW_WALK;
  return ACT_FAST_WALK;
}

uint8_t majorityVote(uint8_t raw) {
  if (voteCount < VOTE) votes[voteCount++] = raw;
  else { for (int i = 1; i < VOTE; i++) votes[i - 1] = votes[i]; votes[VOTE - 1] = raw; }
  if (voteCount < VOTE) return ACT_UNKNOWN;
  for (int i = 0; i < VOTE; i++) {
    int c = 0;
    for (int j = 0; j < VOTE; j++) if (votes[j] == votes[i]) c++;
    if (c * 2 > VOTE) return votes[i];
  }
  return ACT_UNKNOWN;
}

void calibrateGyro() {
  constexpr int N = 100;
  float sum[3] = {0, 0, 0}, sq[3] = {0, 0, 0};
  for (int i = 0; i < N; i++) {
    sensors_event_t a, g, t;
    mpu.getEvent(&a, &g, &t);
    const float v[3] = {g.gyro.x, g.gyro.y, g.gyro.z};
    for (int c = 0; c < 3; c++) { sum[c] += v[c]; sq[c] += v[c] * v[c]; }
    delay(MPU_PERIOD_MS);
  }
  bool still = true;
  for (int c = 0; c < 3; c++) {
    const float m = sum[c] / N;
    if (sqrtf(fmaxf(sq[c] / N - m * m, 0)) > 0.02f) still = false;
  }
  if (still) for (int c = 0; c < 3; c++) gyroBias[c] = sum[c] / N;
  Serial.printf("INFO,GYRO_KALIBRASYON,%s,%.4f,%.4f,%.4f\n", still ? "OLCULDU" : "KAYITLI_DEGER",
                gyroBias[0], gyroBias[1], gyroBias[2]);
}

// ---------------------------------------------------------------- dusme
enum FallStage : uint8_t { FALL_NORMAL, FALL_FREEFALL, FALL_IMPACT };
FallStage fallStage = FALL_NORMAL;
FallThresholds latched;           // dusme basladiginda gecerli sinifin esikleri
uint8_t latchedActivity = ACT_UNKNOWN;
uint32_t fallStageAt = 0, quietStartedAt = 0, fallAlertUntil = 0;
bool fallCandidate = false;
float magWin[20];
int magCount = 0, magWrite = 0;
float magMaxSecond = 0;

uint32_t openEventId = 0, openEventAt = 0;     // IYIYIM ile kapatilabilecek son SOS/FALL
constexpr uint32_t OPEN_EVENT_MS = 5UL * 60UL * 1000UL;

void openEvent(uint32_t id, uint32_t now) { openEventId = id; openEventAt = now; }

void updateFall(float mag, uint32_t now) {
  magWin[magWrite] = mag;
  magWrite = (magWrite + 1) % 20;
  if (magCount < 20) magCount++;
  if (mag > magMaxSecond) magMaxSecond = mag;

  if ((int32_t)(now - fallAlertUntil) < 0) { fallCandidate = true; return; }
  fallCandidate = false;

  const FallThresholds& current = activeConfig.fall[fallSlot(activity)];
  if (mag < (fallStage == FALL_NORMAL ? current.freefall : latched.freefall)) {
    if (fallStage == FALL_NORMAL) { latched = current; latchedActivity = activity; }
    fallStage = FALL_FREEFALL;
    fallStageAt = now;
    return;
  }

  if (fallStage == FALL_FREEFALL) {
    if (now - fallStageAt <= 1500 && mag > latched.impact) {
      fallStage = FALL_IMPACT;
      fallStageAt = now;
      quietStartedAt = 0;
    } else if (now - fallStageAt > 1500) {
      fallStage = FALL_NORMAL;
    }
  } else if (fallStage == FALL_IMPACT && now - fallStageAt > 500 + latched.quietMs + 1500) {
    // Ana firmware'de bu sure sabit 3 sn idi; 5 sn hareketsizlik hic tamamlanamiyordu.
    fallStage = FALL_NORMAL;
    quietStartedAt = 0;
  }

  if (fallStage != FALL_IMPACT) return;
  float m = 0, v = 0;
  for (int i = 0; i < magCount; i++) m += magWin[i];
  m /= magCount;
  for (int i = 0; i < magCount; i++) v += (magWin[i] - m) * (magWin[i] - m);
  const float sd = sqrtf(v / magCount);
  if (magCount >= 18 && sd < latched.stillStd && now - fallStageAt >= 500) {
    if (quietStartedAt == 0) quietStartedAt = now;
    if (now - quietStartedAt >= latched.quietMs) {
      fallAlertUntil = now + 8000;
      fallCandidate = true;
      fallStage = FALL_NORMAL;
      openEvent(addEvent(EV_FALL, latchedActivity, 0, now), now);
      ledPulse(now, 300);
    }
  } else {
    quietStartedAt = 0;
  }
}

void readMpu(uint32_t now) {
  sensors_event_t a, g, t;
  mpu.getEvent(&a, &g, &t);
  const float ax = a.acceleration.x, ay = a.acceleration.y, az = a.acceleration.z;
  bufA[0][bufHead] = ax; bufA[1][bufHead] = ay; bufA[2][bufHead] = az;
  bufG[0][bufHead] = g.gyro.x - gyroBias[0];
  bufG[1][bufHead] = g.gyro.y - gyroBias[1];
  bufG[2][bufHead] = g.gyro.z - gyroBias[2];
  bufHead = (bufHead + 1) % WIN;
  if (bufCount < WIN) bufCount++;

  updateFall(sqrtf(ax * ax + ay * ay + az * az), now);

  if (bufCount == WIN && ++sinceDecision >= HOP) {
    sinceDecision = 0;
    activity = majorityVote(classify(computeFeatures()));
  }
}

// ---------------------------------------------------------------- nabiz / SpO2
// v3: ADC araligi 4096 -> 16384 (4 kat genis). Ayni LED'de okunan sayi 4'te 1'e iner,
// boylece LED 4 kata kadar guclu yakilabilir (kolda daha cok isik = daha temiz nabiz dalgasi).
// 17.12: kolda LED 180/ADC 16384 daha iyi degildi (dinlenmede nabiz %9-21) -> ilk ayar (LED 60/ADC 4096, %25) geri.
// Parmakta tavana carparsa otomatik LED ayari kisar.
constexpr int PPG_ADC_RANGE = 4096;
constexpr uint8_t LED_REF = 0x3C;          // esiklerin olculdugu LED seviyesi (ADC 4096'da)
constexpr uint32_t ADC_DIV = PPG_ADC_RANGE / 4096;  // 4096 icin 1
constexpr uint8_t LED_START = 0x3C;        // kolda IR ~200-245 bin; parmakta otomatik kisilir
constexpr uint8_t LED_MIN = 0x06, LED_MAX = 0x7F;
constexpr int PPG_FS = 25;                 // 100 Hz, 4 ortalama
constexpr int HR_WIN = 8 * PPG_FS;         // 8 sn
constexpr int HR_HOP = 2 * PPG_FS;         // 2 sn'de bir degerlendirme
constexpr int SPO2_WIN = 100;              // Maxim algoritmasi 4 sn / 100 ornek ister
constexpr uint32_t IR_CONTACT_AT_REF = 100000 / ADC_DIV;  // LED 0x3C + ADC 4096 olcumu 100 bin idi; havada ~2-3 bin, masada ~60 bin, kolda 180-245 bin
constexpr uint32_t IR_SAT = 262143;        // 18 bit tavan
constexpr uint32_t IR_HIGH = 235000;       // bunun ustu tavana cok yakin: LED kisilir
constexpr uint32_t IR_LOW = 120000;        // temas varken bunun alti: LED acilir
constexpr float RHYTHM_MIN = 0.5f;         // testlerde parmak 0.77, iyi kol 0.6-0.8, kotu kol <= 0.25
constexpr uint32_t VITAL_HOLD_MS = 6000;   // son gecerli pencere bu kadar eskiyse -1

// Nabiz neden olculemedi (DEBUG paketinde gonderilir)
enum PpgReason : uint8_t { PPG_OK = 0, PPG_NO_CONTACT = 1, PPG_SATURATED = 2, PPG_FILLING = 3, PPG_WEAK = 4 };

uint32_t irBuf[HR_WIN], redBuf[HR_WIN];
int ppgHead = 0, ppgCount = 0, ppgSince = 0;
uint32_t lastIr = 0;
float hrBpm = NAN, spo2Pct = NAN, lastRhythm = 0;
uint32_t hrValidAt = 0, spo2ValidAt = 0;
bool hrEver = false, spo2Ever = false;
uint8_t ledAmp = LED_START;
uint8_t ppgReason = PPG_FILLING;
uint32_t hopSum = 0;          // son 2 sn'nin IR toplami (LED ayari icin)
int hopN = 0, hopSat = 0;
uint32_t hopMean = 0;
bool debugBle = false;

// Temas esigi LED gucuyle orantili: LED kisilince yansiyan isik da azalir
uint32_t contactThreshold() { return (uint32_t)((uint64_t)IR_CONTACT_AT_REF * ledAmp / LED_REF); }

void setLed(uint8_t amp) {
  ledAmp = amp;
  ppg.setPulseAmplitudeIR(ledAmp);
  ppg.setPulseAmplitudeRed(ledAmp);
  // Isik seviyesi degisti: eski ornekler yeni seviyeyle karismasin
  ppgCount = 0;
  ppgSince = 0;
  ppgReason = PPG_FILLING;
}

// Her 2 sn: tavana carpiyorsa LED'i kis, temas var ama sinyal dusukse ac
void adjustLed() {
  if (hopN == 0) return;
  hopMean = hopSum / hopN;
  const bool saturated = hopSat * 50 > hopN;               // %2'den fazla tavan
  const bool contact = hopMean >= contactThreshold() / 3;  // kabaca temas (havada cok dusuk)
  uint8_t next = ledAmp;
  if (saturated || hopMean > IR_HIGH) next = max<int>(LED_MIN, ledAmp * 3 / 4);
  else if (contact && hopMean < IR_LOW && ledAmp < LED_MAX) next = min<int>(LED_MAX, ledAmp * 4 / 3 + 1);
  if (next != ledAmp) {
    Serial.printf("INFO,LED,%u->%u,ir=%lu\n", ledAmp, next, (unsigned long)hopMean);
    setLed(next);
  }
}

void evaluatePpg(uint32_t now) {
  static float w[HR_WIN], ma[HR_WIN];
  static uint32_t irS[SPO2_WIN], redS[SPO2_WIN];
  int sat = 0;
  bool contact = true;
  const uint32_t threshold = contactThreshold();
  for (int i = 0; i < HR_WIN; i++) {
    const uint32_t v = irBuf[(ppgHead + i) % HR_WIN];
    if (v < threshold) contact = false;
    if (v >= IR_SAT) sat++;
    w[i] = (float)v;
  }
  lastRhythm = 0;
  if (!contact) { ppgReason = PPG_NO_CONTACT; return; }
  if (sat * 20 > HR_WIN) { ppgReason = PPG_SATURATED; return; }  // %5'ten fazla doygun

  // 1 sn kayan ortalama cikar (nefes ve baski kaymalarini atar)
  for (int i = 0; i < HR_WIN; i++) {
    const int lo = max(0, i - 12), hi = min(HR_WIN - 1, i + 12);
    float s = 0;
    for (int k = lo; k <= hi; k++) s += w[k];
    ma[i] = s / (hi - lo + 1);
  }
  float var = 0;
  for (int i = 0; i < HR_WIN; i++) { w[i] -= ma[i]; var += w[i] * w[i]; }
  if (var <= 0) { ppgReason = PPG_WEAK; return; }

  // Otokorelasyon: gecikme 7..38 ornek = 214..39 BPM
  float r[40];
  for (int L = 7; L <= 38; L++) {
    float s = 0;
    for (int i = 0; i < HR_WIN - L; i++) s += w[i] * w[i + L];
    r[L] = s / var;
  }
  int best = 8;
  for (int L = 9; L <= 37; L++) if (r[L] > r[best]) best = L;
  const float y0 = r[best - 1], y1 = r[best], y2 = r[best + 1], den = y0 - 2 * y1 + y2;
  float off = den != 0 ? 0.5f * (y0 - y2) / den : 0;
  off = fmaxf(-0.5f, fminf(0.5f, off));
  const float bpm = 60.0f * PPG_FS / (best + off);
  lastRhythm = y1;
  if (y1 < RHYTHM_MIN || bpm < 40 || bpm > 180) { ppgReason = PPG_WEAK; return; }
  ppgReason = PPG_OK;

  hrBpm = (hrEver && now - hrValidAt <= 10000) ? 0.5f * bpm + 0.5f * hrBpm : bpm;
  hrValidAt = now;
  hrEver = true;

  // SpO2 yalnizca ritmi temiz pencerede, son 4 sn ile
  for (int i = 0; i < SPO2_WIN; i++) {
    const int k = (ppgHead + HR_WIN - SPO2_WIN + i) % HR_WIN;
    irS[i] = irBuf[k];
    redS[i] = redBuf[k];
  }
  int32_t calcSpo2, calcHr;
  int8_t okSpo2, okHr;
  maxim_heart_rate_and_oxygen_saturation(irS, SPO2_WIN, redS, &calcSpo2, &okSpo2, &calcHr, &okHr);
  if (okSpo2 && calcSpo2 >= 70 && calcSpo2 <= 100) {
    spo2Pct = (spo2Ever && now - spo2ValidAt <= 10000) ? 0.3f * calcSpo2 + 0.7f * spo2Pct : calcSpo2;
    spo2ValidAt = now;
    spo2Ever = true;
  }
}

void sendDebug();

void readPpg(uint32_t now) {
  ppg.check();
  while (ppg.available()) {
    // Ana firmware getIR()/getRed() kullaniyordu: en son olcumu dondurur, FIFO'yu atlar.
    const uint32_t ir = ppg.getFIFOIR();
    const uint32_t red = ppg.getFIFORed();
    ppg.nextSample();
    lastIr = ir;
    irBuf[ppgHead] = ir;
    redBuf[ppgHead] = red;
    ppgHead = (ppgHead + 1) % HR_WIN;
    if (ppgCount < HR_WIN) ppgCount++;
    hopSum += ir;
    hopN++;
    if (ir >= IR_SAT) hopSat++;
    if (hopN >= HR_HOP) {
      // Once nabzi degerlendir (pencere doluysa), sonra LED'i ayarla
      if (ppgCount == HR_WIN) evaluatePpg(now);
      else ppgReason = PPG_FILLING;
      adjustLed();
      sendDebug();
      hopSum = 0; hopN = 0; hopSat = 0;
    }
  }
}

int hrOut(uint32_t now) { return hrEver && now - hrValidAt <= VITAL_HOLD_MS ? (int)lroundf(hrBpm) : -1; }
int spo2Out(uint32_t now) {
  return hrOut(now) >= 0 && spo2Ever && now - spo2ValidAt <= VITAL_HOLD_MS ? (int)lroundf(spo2Pct) : -1;
}

// ---------------------------------------------------------------- GSR
constexpr uint32_t GSR_CALIBRATION_MS = 30000;
float gsrBaseline = 0, gsrFiltered = 0, gsrChangePct = NAN;
bool gsrCalibrated = false;
uint32_t gsrStartedAt = 0;

void startGsrCalibration(uint32_t now) {
  gsrCalibrated = false;
  gsrBaseline = 0;
  gsrChangePct = NAN;
  gsrStartedAt = now;
}

void updateGsr(uint32_t now) {
  const int raw = analogRead(GSR_PIN);
  gsrFiltered = gsrFiltered == 0 ? raw : 0.2f * raw + 0.8f * gsrFiltered;
  if (!gsrCalibrated) {
    gsrBaseline = gsrBaseline == 0 ? gsrFiltered : 0.02f * gsrFiltered + 0.98f * gsrBaseline;
    if (now - gsrStartedAt >= GSR_CALIBRATION_MS && gsrBaseline > 1) {
      gsrCalibrated = true;
      gsrChangePct = 0;   // ilk raporda NAN gitmesin
    }
    return;
  }
  gsrChangePct = fabsf(gsrFiltered - gsrBaseline) * 100.0f / gsrBaseline;
  // Baz yalnizca baza yakinken yavasca uyum saglar; uzun sureli degisim hemen "ogrenilmez"
  if (gsrChangePct < activeConfig.gsrW) gsrBaseline = 0.002f * gsrFiltered + 0.998f * gsrBaseline;
}

int gsrOut() { return gsrCalibrated && !isnan(gsrChangePct) ? constrain((int)lroundf(gsrChangePct), 0, 999) : -1; }

// ---------------------------------------------------------------- SOS / IYIYIM butonu
bool btnRaw = false, btnStable = false, holdHandled = false;
uint32_t btnChangedAt = 0, pressStartedAt = 0, btnTick = 0;

void raiseSos(uint32_t now) {
  openEvent(addEvent(EV_SOS, activity, 0, now), now);
  ledPulse(now, 300);
}

void sayImOk(uint32_t now) {
  addEvent(EV_OK, activity, openEventId, now);
  openEventId = 0;
  fallAlertUntil = 0;     // dusme adayi gostergesini kapat
  fallCandidate = false;
  ledPulse(now, 1500);
}

void handleButton(uint32_t now) {
  const bool reading = digitalRead(SOS_BUTTON_PIN) == LOW;
  if (reading != btnRaw) { btnRaw = reading; btnChangedAt = now; }
  if (now - btnChangedAt >= 35 && reading != btnStable) {
    btnStable = reading;
    if (btnStable) { pressStartedAt = now; holdHandled = false; btnTick = 0; Serial.printf("BTN,BASILDI,%lu\n", (unsigned long)now); }
    else {
      Serial.printf("BTN,BIRAKILDI,%lu,%lu\n", (unsigned long)now, (unsigned long)(now - pressStartedAt));
      if (!holdHandled) raiseSos(now);             // sure dolmadan birakildi = SOS
    }
  }
  // Basili tutarken her saniye kisa yanip soner; sure dolunca SOS'ta kisa, IYIYIM'de 1.5 sn yanar
  if (btnStable && !holdHandled) {
    const uint32_t sec = (now - pressStartedAt) / 1000;
    if (sec >= 1 && sec != btnTick) { btnTick = sec; ledPulse(now, 150); }
  }
  if (btnStable && !holdHandled && now - pressStartedAt >= activeConfig.sosHoldMs) {
    holdHandled = true;
    const bool eventOpen = openEventId != 0 && now - openEventAt <= OPEN_EVENT_MS;
    if (eventOpen) sayImOk(now);
    else raiseSos(now);                             // acik olay yokken uzun basis da SOS
  }
}

// ---------------------------------------------------------------- komutlar
void printConfig() {
  const DeviceConfig& c = activeConfig;
  Serial.printf("INFO,AYAR,%s,HR,%.0f,%.0f,%.0f,%.0f,O2,%.0f,%.0f,GS,%.0f,%.0f,SOS_TUT_MS,%lu\n", c.version,
                c.hrCL, c.hrWL, c.hrWH, c.hrCH, c.o2CL, c.o2WL, c.gsrW, c.gsrH, (unsigned long)c.sosHoldMs);
  for (int i = 0; i < FALL_SLOTS; i++) {
    const uint8_t act = i < 6 ? i : ACT_UNKNOWN;
    Serial.printf("INFO,DUSME_ESIK,%u,%s,serbest<%.1f,darbe>%.1f,std<%.2f,sessiz=%lums\n", act, actName(act),
                  c.fall[i].freefall, c.fall[i].impact, c.fall[i].stillStd, (unsigned long)c.fall[i].quietMs);
  }
}

int slotFromActivity(int act) {
  if (act >= 0 && act <= 5) return act;
  if (act == 255) return 6;
  return -1;
}

void processCommand(const char* s, uint32_t now) {
  char msg[48];
  if (!strcmp(s, "GCAL")) { startGsrCalibration(now); notifyStatus("GSR_CAL_STARTED"); return; }
  if (!strcmp(s, "STATUS") || !strcmp(s, "h")) { printConfig(); return; }
  if (!strcmp(s, "DEBUG,1") || !strcmp(s, "DEBUG,0")) {
    debugBle = s[6] == '1';
    Serial.printf("INFO,DEBUG,%d\n", debugBle ? 1 : 0);
    return;
  }
  if (!strcmp(s, "QCLEAR")) {   // test icin: bekleyen tum olaylari sil
    eventCount = 0; inFlightId = 0; openEventId = 0;
    saveEvents();
    Serial.println("INFO,KUYRUK_TEMIZLENDI");
    return;
  }
  if (!strncasecmp(s, "ACK", 3)) {   // ACK,47 (sozlesme); ACK47 / ACK 47 / ack,47 de kabul
    const char* p = s + 3;
    while (*p == ',' || *p == ' ' || *p == ':') p++;
    unsigned long id;
    if (sscanf(p, "%lu", &id) == 1) ackEvent(id);
    else Serial.println("INFO,ACK_NUMARASIZ");
    return;
  }
  if (!strncmp(s, "BEGIN", 5)) {
    const char* v = s[5] == ',' ? s + 6 : "";
    if (!*v) { notifyStatus("CFG_ERR,NO_VERSION"); return; }
    pendingConfig = activeConfig;
    memset(pendingConfig.version, 0, sizeof(pendingConfig.version));
    strncpy(pendingConfig.version, v, sizeof(pendingConfig.version) - 1);
    txOpen = true;
    txMask = 0;
    snprintf(msg, sizeof(msg), "CFG_READY,%s", pendingConfig.version);
    notifyStatus(msg);
    return;
  }
  if (!strcmp(s, "COMMIT")) {
    if (!txOpen) { notifyStatus("CFG_ERR,NO_BEGIN"); return; }
    txOpen = false;
    if (txMask != TX_REQUIRED) { notifyStatus("CFG_ERR,MISSING"); return; }
    if (!validConfig(pendingConfig)) { notifyStatus("CFG_ERR,RANGE"); return; }
    activeConfig = pendingConfig;
    saveConfig();
    fallStage = FALL_NORMAL;
    snprintf(msg, sizeof(msg), "CFG_OK,%s", activeConfig.version);
    notifyStatus(msg);
    printConfig();
    return;
  }
  if (!txOpen) { notifyStatus("CFG_ERR,NO_BEGIN"); return; }

  float a, b, c, d;
  int act;
  unsigned long ul;
  if (!strncmp(s, "HR,", 3) && sscanf(s, "HR,%f,%f,%f,%f", &a, &b, &c, &d) == 4) {
    pendingConfig.hrCL = a; pendingConfig.hrWL = b; pendingConfig.hrWH = c; pendingConfig.hrCH = d;
    txMask |= 1u << 0;
  } else if (!strncmp(s, "O2,", 3) && sscanf(s, "O2,%f,%f", &a, &b) == 2) {
    pendingConfig.o2CL = a; pendingConfig.o2WL = b;
    txMask |= 1u << 1;
  } else if (!strncmp(s, "GS,", 3) && sscanf(s, "GS,%f,%f", &a, &b) == 2) {
    pendingConfig.gsrW = a; pendingConfig.gsrH = b;
    txMask |= 1u << 2;
  } else if (!strncmp(s, "F1,", 3) && sscanf(s, "F1,%d,%f,%f", &act, &a, &b) == 3) {
    const int slot = slotFromActivity(act);
    if (slot < 0) { notifyStatus("CFG_ERR,ACTIVITY"); return; }
    pendingConfig.fall[slot].freefall = a; pendingConfig.fall[slot].impact = b;
    txMask |= 1u << (3 + slot);
  } else if (!strncmp(s, "F2,", 3) && sscanf(s, "F2,%d,%f,%lu", &act, &a, &ul) == 3) {
    const int slot = slotFromActivity(act);
    if (slot < 0) { notifyStatus("CFG_ERR,ACTIVITY"); return; }
    pendingConfig.fall[slot].stillStd = a; pendingConfig.fall[slot].quietMs = ul;
    txMask |= 1u << (10 + slot);
  } else if (!strncmp(s, "SB,", 3) && sscanf(s, "SB,%lu", &ul) == 1) {
    pendingConfig.sosHoldMs = ul;   // istege bagli; gonderilmezse mevcut deger kalir
  } else {
    notifyStatus("CFG_ERR,COMMAND");
    return;
  }
  Serial.printf("INFO,AYAR_ALINDI,%s\n", s);
}

void readSerialCommands() {
  static char line[CMD_LEN];
  static int n = 0;
  while (Serial.available()) {
    const char ch = (char)Serial.read();
    if (ch == '\n' || ch == '\r') {
      line[n] = 0;
      if (n > 0) pushCommand(line);
      n = 0;
    } else if (n < CMD_LEN - 1) {
      line[n++] = ch;
    }
  }
}

// ---------------------------------------------------------------- cikti
const char* resetReasonName() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "GUC_ACILDI";      // guc geldi ya da EN butonu
    case ESP_RST_BROWNOUT: return "DUSUK_VOLTAJ";   // besleme gerilimi coktu (batarya/baglanti)
    case ESP_RST_PANIC: return "YAZILIM_HATASI";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "BEKCI_ZAMANLAYICI";
    case ESP_RST_SW: return "YAZILIM_RESET";
    case ESP_RST_EXT: return "HARICI_RESET";
    case ESP_RST_DEEPSLEEP: return "UYKUDAN";
    default: return "BILINMIYOR";
  }
}

// DEBUG,1 ile acilir: D,<ir_ortalama>,<ritim x100>,<led>,<sebep>
// sebep: 0 olcum var, 1 temas yok, 2 tavana carpiyor, 3 pencere doluyor, 4 ritim zayif
void sendDebug() {
  if (!debugBle || !bleReady()) return;
  char msg[40];
  snprintf(msg, sizeof(msg), "D,%lu,%d,%u,%u", (unsigned long)hopMean, (int)lroundf(lastRhythm * 100), ledAmp, ppgReason);
  notifyData(msg);
}

void reportBoot(uint32_t now) {
  if (bootReported || !bleReady()) return;
  bootReported = true;
  char msg[48];
  snprintf(msg, sizeof(msg), "BOOT,%s,%lu", resetReasonName(), (unsigned long)(now / 1000));
  notifyStatus(msg);
}
void sendTelemetry(uint32_t now) {
  char msg[40];
  snprintf(msg, sizeof(msg), "M,%d,%d,%d,%d,%u", hrOut(now), spo2Out(now), gsrOut(), fallCandidate ? 1 : 0, activity);
  if (bleReady()) notifyData(msg);
  Serial.printf("S,%lu,%s,%u,%s,%d,%d,%d,%.0f,%d,%.1f,%u,%lu,%.2f,%d,%d,%u,%u\n", (unsigned long)now, msg, activity,
                actName(activity), hrOut(now), spo2Out(now), gsrOut(), gsrFiltered, fallCandidate ? 1 : 0,
                magMaxSecond, fallStage, (unsigned long)lastIr, lastRhythm, eventCount, !bleEnabled ? 2 : (bleSecure ? 1 : 0),
                ledAmp, ppgReason);
  magMaxSecond = 0;
}

// ---------------------------------------------------------------- abonelik teshisi
// Telefon bildirimleri acmazsa olcum ve olay paketleri telefona hic akmaz.
void watchSubscriptions(uint32_t now) {
  static int lastData = -1, lastStatus = -1;
  static uint32_t lastWarnAt = 0;
  const int d = bleConnected && dataCccd && dataCccd->getNotifications() ? 1 : 0;
  const int st = bleConnected && statusCccd && statusCccd->getNotifications() ? 1 : 0;
  if (d != lastData || st != lastStatus) {
    if (bleConnected) Serial.printf("INFO,BILDIRIM,veri=%d,durum=%d\n", d, st);
    lastData = d; lastStatus = st;
  }
  if (bleConnected && !d && now - bleConnectedAt > 5000 && now - lastWarnAt >= 10000) {
    lastWarnAt = now;
    Serial.println("INFO,UYARI,TELEFON_VERI_KANALINA_ABONE_DEGIL(6e400003 bildirim acilmali)");
  }
}

// ---------------------------------------------------------------- setup / loop
uint32_t lastMpuAt = 0, lastGsrAt = 0, lastReportAt = 0;

void setupBle() {
  BLEDevice::init(BLE_DEVICE_NAME);
  // Sifresiz (Just Works) eslesme + kalici bag; telefonun kimlik anahtari (IRK) alinir,
  // boylece telefon adresini degistirse de taninir.
  BLEDevice::setEncryptionLevel(ESP_BLE_SEC_ENCRYPT);
  BLEDevice::setSecurityCallbacks(new SecurityCallbacks());
  BLESecurity* sec = new BLESecurity();
  sec->setAuthenticationMode(ESP_LE_AUTH_REQ_SC_BOND);
  sec->setCapability(ESP_IO_CAP_NONE);
  sec->setInitEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
  sec->setRespEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
  loadPhone();
  BLEDevice::setMTU(185);  // olay paketi 20 bayttan uzun; uygulama MTU istemeli
  BLEServer* server = BLEDevice::createServer();
  bleServer = server;
  server->setCallbacks(new ServerCallbacks());
  BLEService* service = server->createService(BLE_SERVICE_UUID);
  bleData = service->createCharacteristic(BLE_DATA_UUID, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  bleData->setAccessPermissions(ESP_GATT_PERM_READ_ENCRYPTED);
  dataCccd = new BLE2902();
  dataCccd->setAccessPermissions(ESP_GATT_PERM_READ_ENCRYPTED | ESP_GATT_PERM_WRITE_ENCRYPTED);
  bleData->addDescriptor(dataCccd);
  bleData->setValue("READY");
  BLECharacteristic* cfg = service->createCharacteristic(BLE_CONFIG_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  cfg->setAccessPermissions(ESP_GATT_PERM_WRITE_ENCRYPTED);   // sifresiz baglanti komut yazamaz
  cfg->setCallbacks(new ConfigCallbacks());
  bleStatus = service->createCharacteristic(BLE_STATUS_UUID, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  bleStatus->setAccessPermissions(ESP_GATT_PERM_READ_ENCRYPTED);
  statusCccd = new BLE2902();
  statusCccd->setAccessPermissions(ESP_GATT_PERM_READ_ENCRYPTED | ESP_GATT_PERM_WRITE_ENCRYPTED);
  bleStatus->addDescriptor(statusCccd);
  bleStatus->setValue("READY");
  service->start();
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(BLE_SERVICE_UUID);
  adv->setScanResponse(true);
  // Acilista yayin yok: GPIO26'ya basinca acilir
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println();
  Serial.println("INFO,VitaBand birlesik firmware 2026-12-16 v4-ble-eslesme (prototip, tibbi cihaz degil)");
  Serial.printf("INFO,ACILIS_SEBEBI,%s\n", resetReasonName());
  pinMode(SOS_BUTTON_PIN, INPUT_PULLUP);
  pinMode(BLE_BUTTON_PIN, INPUT_PULLUP);
  pinMode(STATUS_LED_PIN, OUTPUT);
  digitalWrite(STATUS_LED_PIN, LOW);
  analogReadResolution(12);
  analogSetPinAttenuation(GSR_PIN, ADC_11db);
  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
  Wire.setClock(400000);

  loadConfig();
  loadEvents();

  // Bir sensor arizali olsa bile SOS butonu ve BLE calismaya devam eder.
  mpuOk = mpu.begin(0x68, &Wire);
  if (mpuOk) {
    mpu.setAccelerometerRange(MPU6050_RANGE_8_G);
    mpu.setGyroRange(MPU6050_RANGE_500_DEG);
    mpu.setFilterBandwidth(MPU6050_BAND_21_HZ);
    Serial.println("INFO,MPU6050 OK");
    calibrateGyro();
  } else {
    Serial.println("INFO,MPU6050 YOK - aktivite ve dusme kapali");
  }

  ppgOk = ppg.begin(Wire, I2C_SPEED_FAST);
  if (ppgOk) {
    ppg.setup(LED_START, 4, 2, 100, 411, PPG_ADC_RANGE);
    ppg.setPulseAmplitudeRed(LED_START);
    ppg.setPulseAmplitudeIR(LED_START);
    ppg.setPulseAmplitudeGreen(0);
    Serial.println("INFO,MAX30102 OK");
  } else {
    Serial.println("INFO,MAX30102 YOK - nabiz/SpO2 -1");
  }

  setupBle();
  printConfig();
  Serial.println("INFO,BLE kapali: acmak/kapatmak icin GPIO26, 10 sn basili = telefonu unut. Seri porttan da komut verilebilir: STATUS, ACK,<id>, BEGIN,<ver> ...");
  Serial.println("S,ms,paket,aktivite_id,aktivite,hr,spo2,gsr_pct,gsr_adc,dusme_aday,amag_max,asama,ir,ritim,kuyruk,ble(0 acik_bagli_degil/1 bagli/2 kapali),led,nabiz_sebep");

  const uint32_t now = millis();
  startGsrCalibration(now);
  lastMpuAt = lastGsrAt = lastReportAt = now;
}

void loop() {
  const uint32_t now = millis();

  readSerialCommands();
  char cmd[CMD_LEN];
  while (popCommand(cmd)) {
    Serial.printf("RX,%s\n", cmd);   // telefondan/seri porttan gelen her komut (teshis)
    processCommand(cmd, now);
  }

  handleButton(now);
  handleBleButton(now);
  if (ppgOk) readPpg(now);

  if (mpuOk && now - lastMpuAt >= MPU_PERIOD_MS) {
    lastMpuAt += MPU_PERIOD_MS;
    if (now - lastMpuAt > 5 * MPU_PERIOD_MS) lastMpuAt = now;  // uzun gecikmede yetismeye calisma
    readMpu(now);
  }
  if (now - lastGsrAt >= 100) { lastGsrAt = now; updateGsr(now); }
  if (now - lastReportAt >= 1000) { lastReportAt = now; sendTelemetry(now); }

  reportBoot(now);
  watchSubscriptions(now);
  serviceEventQueue(now);
  serviceLed(now);
}
