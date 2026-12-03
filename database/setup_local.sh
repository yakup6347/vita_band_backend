#!/usr/bin/env bash
# ÜLGEN yerel veritabanı kurulumu / güncellemesi (v2 şema + 003 + schema_migrations ile 004 ve sonrası).
#
#   bash database/setup_local.sh
#
# Ne yapar:
#   1. MySQL yönetici (root) şifresini bir kez sorar; hiçbir dosyaya kalıcı yazmaz.
#   2. .env'deki DB_NAME veritabanının durumunu algılar: yok/boş, v1, v2 veya v2.1 (güncel).
#   3. Değişiklikten önce dolu veritabanının yedeğini alır: ~/ulgen_yedek/<db>_<tarih>.sql
#   4. Yalnızca gereken dosyaları sırayla ve bir kez uygular (hata olursa durur).
#   5. .env'deki DB_USER kullanıcısını .env şifresiyle oluşturur/eşitler; yalnızca
#      SELECT/INSERT/UPDATE/DELETE yetkisi verir (şema değiştiremez).
#   6. Testler için ayrı <db>_test veritabanını (yoksa) kurar.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_DIR="$ROOT_DIR/database"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"

env_get() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
[ -f "$ENV_FILE" ] || { echo "HATA: $ENV_FILE yok (cp .env.example .env)"; exit 1; }
DB_HOST="$(env_get DB_HOST)"; DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="$(env_get DB_PORT)"; DB_PORT="${DB_PORT:-3306}"
DB_NAME="$(env_get DB_NAME)"; DB_USER="$(env_get DB_USER)"; DB_PASSWORD="$(env_get DB_PASSWORD)"
TEST_DB="${DB_NAME}_test"
for v in DB_NAME DB_USER DB_PASSWORD; do [ -n "${!v}" ] || { echo "HATA: .env içinde $v boş"; exit 1; }; done
[[ "$DB_NAME" =~ ^[A-Za-z0-9_]+$ && "$DB_USER" =~ ^[A-Za-z0-9_]+$ ]] || { echo "HATA: DB_NAME/DB_USER yalnızca harf, rakam, _ içermeli"; exit 1; }
case "$DB_PASSWORD" in *"'"*|*"\\"*) echo "HATA: DB_PASSWORD içinde ' veya \\ kullanmayın"; exit 1;; esac

ADMIN_USER="${MYSQL_ADMIN_USER:-root}"
read -r -s -p "MySQL '$ADMIN_USER' şifresi ($DB_HOST:$DB_PORT): " ADMIN_PASS; echo
CNF="$(mktemp)"; chmod 600 "$CNF"; trap 'rm -f "$CNF"' EXIT
printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n' "$DB_HOST" "$DB_PORT" "$ADMIN_USER" "$ADMIN_PASS" > "$CNF"
unset ADMIN_PASS

my() { mysql --defaults-extra-file="$CNF" --batch --skip-column-names "$@"; }
q() { my -e "$1"; }
apply() { echo "  → $(basename "$2") ($1)"; my "$1" < "$2"; }

my -e "SELECT 1" >/dev/null || { echo "HATA: MySQL'e yönetici olarak bağlanılamadı."; exit 1; }
echo "MySQL $(q 'SELECT VERSION()') — hedef veritabanı: $DB_NAME"

col_exists() { q "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='$1' AND TABLE_NAME='$2' AND COLUMN_NAME='$3'"; }
table_count() { q "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$1'"; }
db_state() {
  local db="$1"
  if [ "$(q "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$db'")" = 0 ]; then echo none; return; fi
  local n; n="$(table_count "$db")"
  if [ "$n" = 0 ]; then echo empty
  elif [ "$(col_exists "$db" devices active_activity_code)" = 1 ]; then echo v21
  elif [ "$(col_exists "$db" thresholds config_version)" = 1 ]; then echo v2
  elif [ "$n" = 9 ] && [ "$(col_exists "$db" measurements sample_id)" = 1 ]; then echo v1
  else echo "unknown($n tablo)"; fi
}

backup() {
  local db="$1" dir="$HOME/ulgen_yedek"; mkdir -p "$dir"; chmod 700 "$dir"
  local file="$dir/${db}_$(date +%Y%m%d_%H%M%S).sql"
  (umask 077; mysqldump --defaults-extra-file="$CNF" --single-transaction --no-tablespaces --routines "$db" > "$file")
  echo "  ✓ Yedek: $file"
}

preflight_v1() {
  local db="$1" bad
  bad="$(q "USE \`$db\`;
    SELECT (SELECT COUNT(*) FROM thresholds WHERE is_enabled=1)
         + (SELECT COUNT(*) FROM measurements WHERE (heart_rate_bpm IS NOT NULL AND (heart_rate_bpm<=0 OR heart_rate_valid=0)) OR (spo2_percent IS NOT NULL AND spo2_valid=0))
         + (SELECT COUNT(*) FROM events e JOIN devices d ON d.id=e.device_id WHERE e.user_id<>d.user_id)
         + (SELECT COUNT(*) FROM events e JOIN measurements m ON m.id=e.measurement_id WHERE e.device_id<>m.device_id)")"
  if [ "$bad" != 0 ]; then
    echo "HATA: preflight $bad uyumsuz kayıt buldu. Ayrıntı: mysql $db < database/preflight.sql"
    echo "      (etkin eski eşikler veya v2 kurallarına uymayan ölçümler). Hiçbir değişiklik yapılmadı."
    exit 1
  fi
  echo "  ✓ preflight: uyumsuz kayıt yok"
}

has_migration() {
  [ "$(q "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$1' AND TABLE_NAME='schema_migrations'")" = 1 ] &&
    [ "$(q "SELECT COUNT(*) FROM \`$1\`.schema_migrations WHERE version='$2'")" = 1 ]
}

latest_migration() {
  if [ "$(q "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$1' AND TABLE_NAME='schema_migrations'")" = 1 ]; then
    q "SELECT MAX(version) FROM \`$1\`.schema_migrations"
  else
    echo "-"
  fi
}

# 004 ve sonrası: schema_migrations'ta kaydı olmayan geçişleri numara sırasıyla uygular.
apply_pending() {
  local db="$1" backed="$2" f v num
  for f in "$DB_DIR"/migrations/[0-9]*.sql; do
    v="$(basename "$f" .sql)"; num="${v%%_*}"
    [[ "$num" =~ ^[0-9]+$ ]] && (( 10#$num >= 4 )) || continue
    has_migration "$db" "$v" && continue
    if [ "$backed" != yes ]; then backup "$db"; backed=yes; fi
    apply "$db" "$f"
  done
}

upgrade() {
  local db="$1" state backed=no; state="$(db_state "$db")"
  echo "[$db] durum: $state, son geçiş: $(latest_migration "$db")"
  case "$state" in
    none)  q "CREATE DATABASE \`$db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
           apply "$db" "$DB_DIR/schema.sql"; apply "$db" "$DB_DIR/migrations/003_api_v1_2_device_event_fields.sql"; backed=yes ;;
    empty) apply "$db" "$DB_DIR/schema.sql"; apply "$db" "$DB_DIR/migrations/003_api_v1_2_device_event_fields.sql"; backed=yes ;;
    v1)    preflight_v1 "$db"; backup "$db"; backed=yes
           apply "$db" "$DB_DIR/migrations/002_activity_thresholds_and_telemetry.sql"
           apply "$db" "$DB_DIR/migrations/003_api_v1_2_device_event_fields.sql" ;;
    v2)    backup "$db"; backed=yes; apply "$db" "$DB_DIR/migrations/003_api_v1_2_device_event_fields.sql" ;;
    v21)   ;;
    *)     echo "HATA: $db tanınmayan durumda ($state). Elle inceleyin; hiçbir değişiklik yapılmadı."; exit 1 ;;
  esac
  apply_pending "$db" "$backed"
  echo "  ✓ $db: $(table_count "$db") tablo, son geçiş: $(latest_migration "$db")"
}

grant_app_user() {
  for h in localhost 127.0.0.1; do
    q "CREATE USER IF NOT EXISTS '$DB_USER'@'$h' IDENTIFIED BY '$DB_PASSWORD';
       ALTER USER '$DB_USER'@'$h' IDENTIFIED BY '$DB_PASSWORD';
       GRANT SELECT, INSERT, UPDATE, DELETE ON \`$DB_NAME\`.* TO '$DB_USER'@'$h';
       GRANT SELECT, INSERT, UPDATE, DELETE ON \`$TEST_DB\`.* TO '$DB_USER'@'$h';"
  done
  echo "  ✓ '$DB_USER' kullanıcısı .env şifresiyle eşitlendi (SELECT/INSERT/UPDATE/DELETE: $DB_NAME, $TEST_DB)"
}

upgrade "$DB_NAME"
upgrade "$TEST_DB"
grant_app_user

echo
echo "Bitti. Uygulama bağlantısını denemek için: npm start"
echo "Testler (yalnızca $TEST_DB'yi temizler): DB_NAME=$TEST_DB npm test"
