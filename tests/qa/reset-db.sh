#!/usr/bin/env bash
# QA: İzole MySQL'de (varsayılan 127.0.0.1:3307, kimlik doğrulamasız root soketi) boş bir test veritabanı kurar.
# Kullanım: bash tests/qa/reset-db.sh qa_<alan>_test
# Gerçek veritabanlarına (3306, ulgen, ulgen_test) DOKUNMAZ; adı qa_ ile başlamayan ve _test ile bitmeyen DB'yi reddeder.
set -euo pipefail
export LC_ALL=C  # tr_TR yerel ayarında [a-z] aralığı farklı davranır
DB="${1:?Kullanım: reset-db.sh qa_<alan>_test}"
[[ "$DB" =~ ^qa_[a-z0-9_]+_test$ ]] || { echo "HATA: DB adı qa_<alan>_test biçiminde olmalı"; exit 1; }
SOCK="${QA_MYSQL_SOCKET:-/tmp/claude-1000/u3307.sock}"
APP_USER="${QA_APP_USER:-ulgen_app}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
M=(mysql --socket="$SOCK" -uroot)
[ "$("${M[@]}" -N -e 'SELECT @@port')" = "3306" ] && { echo "HATA: 3306 gerçek sunucu; izole sunucu kullanın"; exit 1; }
"${M[@]}" -e "DROP DATABASE IF EXISTS \`$DB\`; CREATE DATABASE \`$DB\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
  GRANT SELECT, INSERT, UPDATE, DELETE ON \`$DB\`.* TO '$APP_USER'@'127.0.0.1';
  GRANT SELECT, INSERT, UPDATE, DELETE ON \`$DB\`.* TO '$APP_USER'@'localhost';"
"${M[@]}" "$DB" < "$ROOT/database/schema.sql"
for f in "$ROOT"/database/migrations/0{03,04,05,06,07,08,09,10,11,12,13,14,15}_*.sql; do "${M[@]}" "$DB" < "$f"; done
echo "✓ $DB: $("${M[@]}" -N -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB'") tablo, son geçiş: $("${M[@]}" -N "$DB" -e 'SELECT MAX(version) FROM schema_migrations')"
