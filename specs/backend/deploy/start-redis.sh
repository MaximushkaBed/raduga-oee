#!/bin/sh
set -eu
# Временная конфигурация позволяет не передавать пароль через argv redis-server.
umask 077
password="$(cat /run/secrets/redis_password)"
case "$password" in
    ''|*[!0-9a-fA-F]*) echo 'redis_password должен быть шестнадцатеричной строкой' >&2; exit 1 ;;
esac
[ "${#password}" -ge 64 ] || { echo 'Требуется минимум 32 случайных байта' >&2; exit 1; }
cat > /tmp/raduga-redis.conf <<EOFCONF
bind 0.0.0.0
protected-mode yes
requirepass $password
dir /data
appendonly yes
appendfsync everysec
save ""
maxmemory 256mb
maxmemory-policy noeviction
EOFCONF
unset password
exec redis-server /tmp/raduga-redis.conf
