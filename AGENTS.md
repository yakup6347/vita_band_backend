# AGENTS.md — ajan ve geliştirici kuralları

ÜLGEN backend: Node.js + Express (saf JS, ES Modules) + MySQL (mysql2). Kullanıcıya Türkçe yanıt verin.

## Bilgi nerede?

| Soru | Dosya |
|---|---|
| Bir uç nasıl çalışır, hangi alanları döner? | `endpoint.md` (koddaki `endpoint.md §x` yorumları bu bölümlere başvurur) |
| Tablo, migration, veri kuralı, kurulum | `database/README.md` |
| Proje nerede kaldı, açık işler, kararlar, geçmiş | `GELISTIRME_DURUMU.md` |
| Kurulum ve komutlar | `README.md` |

Yeni bir oturuma başlarken önce `GELISTIRME_DURUMU.md` dosyasının başını ve §2 açık işleri okuyun.

Başka `.md` dosyası açmayın. Yeni bilgi yukarıdaki dosyalardan uygun olanına eklenir.

## Kesin kurallar

- `.env` içeriğini yazdırmayın, kopyalamayın, hiçbir dosyaya ya da çıktıya koymayın. MySQL root şifresi, token ve sağlayıcı kimlik bilgileri dosyalara veya commit'e yazılmaz.
- Testleri yalnızca `ulgen_test` (adında `test` geçen) veritabanında çalıştırın. `ulgen` üzerinde test çalıştırmayın; testler tabloları boşaltır.
- QA paketleri (`tests/qa/`) yalnızca izole MySQL örneğinde (port 3307) ve `qa_<alan>_test` veritabanlarında çalışır (README §Test, GELISTIRME_DURUMU.md §5).
- Gerçek veritabanına migration yalnızca `bash database/setup_local.sh` ile uygulanır (önce yedek alır). Yeni migration önce izole bir MySQL örneğinde denenir (GELISTIRME_DURUMU.md §5).
- `database/schema.sql` ve uygulanmış migration dosyaları değiştirilmez. Şema değişikliği yeni numaralı bir dosyayla yapılır: `database/migrations/0NN_ad.sql`, sonunda `INSERT INTO schema_migrations`.
- Özel aktarım paketi (`*OZEL*.zip`), veritabanı dökümleri ve `uploads/` GitHub'a gönderilmez.
- Commit ve push yalnızca kullanıcı isteyince yapılır.

## Değişiklik akışı (yeni uç veya davranış)

1. Gerekirse migration yazın: CHECK ve FK ile veri bütünlüğü sağlanır; mevcut veri korunur, bilinmeyen değer uydurulmaz.
2. Kodu yazın:
   - Kilit sırası `users` → `devices` → `profiles` → diğer tablolar olmalıdır (`lockUserRow` ile başlayın). Transaction için `withTransaction` kullanın.
   - `withTransaction` deadlock'ta işlevi baştan yeniden çalıştırır: işlev içinde dosya, e-posta veya dışarıdaki değişkenlere yan etki yazmayın; bunları commit sonrasına koyun.
   - Alan doğrulama `utils/validation.js` (`FieldErrors` → 422) ile yapılır. Kimlikler string döner, zamanlar ISO 8601 UTC olur.
3. `tests/api.test.js` dosyasına yeni test grubu ekleyin. Grup ayrı kullanıcılarla çalışmalı, önceki grupların verisine güvenmemelidir.
4. Şu dosyaları güncelleyin:
   - `endpoint.md`: bölüm ve JSON örnekleri. GET örnekleri `tests/contract.check.mjs` ile canlı yanıtla karşılaştırılır.
   - `src/config/swagger.js`
   - `.env.example`: yeni ortam değişkeni varsa.
5. Sürümü artırın (`1.x.0`) ve aynı sürümü şu yerlere yazın:
   - `package.json`, `package-lock.json`
   - `src/app.js`, `src/routes/index.js`, `src/config/swagger.js`
   - testteki sürüm kontrolleri (`tests/api.test.js`, `tests/qa/endpoints/auth.test.mjs`)
   - `endpoint.md` başlığı
6. Doğrulayın: `npm test` ve `node tests/contract.check.mjs` (komutlar README'de), etkilenen `tests/qa/endpoints/*` paketleri, endpoint.md JSON blokları geçerli olmalı, `git diff --check` temiz olmalı.
   - Yeni migration eklenince `tests/qa/reset-db.sh` içindeki dosya listesini ve `tests/qa/load/integrity.test.mjs` (I3) son sürüm beklentisini güncelleyin.
7. `GELISTIRME_DURUMU.md` dosyasını güncelleyin: adım tablosu, açık işler, adım notu ve sürüm geçmişi. Migration varsa `database/README.md` §3'ü de güncelleyin.
