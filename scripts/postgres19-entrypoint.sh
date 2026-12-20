#!/bin/sh
# Normal startup never provisions a database. The operator publishes activation
# only after the migration or fresh initialization has been verified.
set -eu

data_root=/var/lib/postgresql
expected_pgdata=$data_root/19/docker
marker=$data_root/.litterbox-activation

refuse() {
    echo "PostgreSQL 19 startup blocked: $1. Run the documented PostgreSQL preflight/prepare/activate procedure." >&2
    exit 2
}

verify_activation() {
    [ "${PGDATA:-}" = "$expected_pgdata" ] || refuse 'unexpected PGDATA'
    [ ! -L "$data_root/19" ] && [ ! -L "$PGDATA" ] || refuse 'unexpected data directory link'
    [ -f "$PGDATA/PG_VERSION" ] && [ ! -L "$PGDATA/PG_VERSION" ] || refuse 'target is not initialized'
    [ "$(cat "$PGDATA/PG_VERSION")" = 19 ] || refuse 'target database is not PostgreSQL 19'
    [ -f "$marker" ] && [ ! -L "$marker" ] || refuse 'missing activation marker'
    [ "$(wc -c < "$marker")" -le 4096 ] || refuse 'invalid activation marker'
    printf '%s\n' "${LITTERBOX_PROJECT:-}" | grep -Eq '^[a-z0-9][a-z0-9_-]*$' || refuse 'missing or invalid project identity'
    printf '%s\n' "${POSTGRES19_VOLUME:-}" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9_.-]*$' || refuse 'missing or invalid volume identity'

    # Keep the identifier as text. It is an unsigned 64-bit value and numeric
    # coercion in AWK or JavaScript can silently truncate it.
    control_data=$(LC_ALL=C pg_controldata "$PGDATA" 2>/dev/null) || refuse 'cannot inspect target cluster'
    system_identifier=$(printf '%s\n' "$control_data" | awk -F ': *' '$1 == "Database system identifier" { print $2 }')
    printf '%s\n' "$system_identifier" | grep -Eq '^[0-9]+$' || refuse 'cannot identify target cluster'

    # The marker is data, never shell code. Every field must occur exactly
    # once, and the project, volume, major and cluster must agree.
    LC_ALL=C awk -F '=' -v project="$LITTERBOX_PROJECT" -v volume="$POSTGRES19_VOLUME" \
        -v system_identifier="$system_identifier" '
        NF != 2 || seen[$1]++ { invalid = 1; next }
        $1 == "version" { if ("x" $2 != "x1") invalid = 1; next }
        $1 == "project" { if ("x" $2 != "x" project) invalid = 1; next }
        $1 == "volume" { if ("x" $2 != "x" volume) invalid = 1; next }
        $1 == "system_identifier" { if ("x" $2 != "x" system_identifier) invalid = 1; next }
        $1 == "run_id" {
            if ($2 !~ /^[0-9a-fA-F-]+$/ || length($2) != 36 || substr($2, 9, 1) != "-" ||
                substr($2, 14, 1) != "-" || substr($2, 19, 1) != "-" || substr($2, 24, 1) != "-") invalid = 1
            id = $2; if (gsub(/-/, "", id) != 4) invalid = 1
            next
        }
        $1 == "activated_at" {
            if ($2 !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9](\.[0-9]+)?Z$/) invalid = 1
            next
        }
        $1 == "major" { if ("x" $2 != "x19") invalid = 1; next }
        { invalid = 1 }
        END { if (invalid || NR != 7) exit 1 }
    ' "$marker" || refuse 'activation marker does not match target cluster'
}

verify_activation

[ "$#" -gt 0 ] || set -- postgres
case "$1" in
    check-ready)
        [ "$#" -eq 1 ] || refuse 'unexpected check-ready arguments'
        printf '%s\n' 'PostgreSQL 19 target activation verified'
        ;;
    health)
        [ "$#" -eq 1 ] || refuse 'unexpected health arguments'
        [ -n "${POSTGRES_PASSWORD:-}" ] || exit 1
        result=$(PGPASSWORD="$POSTGRES_PASSWORD" PGCONNECT_TIMEOUT=3 psql -X -w -Atq \
            -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
            -c "SELECT current_setting('server_version_num')::integer / 10000" 2>/dev/null) || exit 1
        [ "$result" = 19 ]
        ;;
    *)
        exec /usr/local/bin/docker-entrypoint.sh "$@"
        ;;
esac
