#!/usr/bin/env bash
set -euo pipefail

CONTAINER_NAME="${FSPLIT_PG_CONTAINER:-fsplit-pg-dev}"
POSTGRES_IMAGE="${POSTGRES_IMAGE:-postgres:18-alpine}"
PG_PORT="${PG_PORT:-5432}"
ADMIN_PASSWORD="${PG_ADMIN_PASSWORD:-pgadmin-local-only}"
APP_DB="${FSPLIT_PG_DB:-fsplit}"
APP_USER="${FSPLIT_PG_USER:-fsplit}"
APP_SCHEMA="${FSPLIT_PG_SCHEMA:-$APP_USER}"
APP_PASSWORD="${FSPLIT_PG_PASSWORD:-fsplit-dev-pw}"

usage() {
  cat <<EOF
Usage: $0 [up|down]

Starts or removes an ephemeral local PostgreSQL container configured with a
dedicated database, an unprivileged application role, and an isolated schema.

Environment overrides:
  FSPLIT_PG_CONTAINER  Container name (default: fsplit-pg-dev)
  POSTGRES_IMAGE       PostgreSQL image (default: postgres:18-alpine)
  PG_PORT              Host port on 127.0.0.1 (default: 5432)
  FSPLIT_PG_DB         Application database name (default: fsplit)
  FSPLIT_PG_USER       Application role name (default: fsplit)
  FSPLIT_PG_SCHEMA     Application schema name (default: same as user)
  FSPLIT_PG_PASSWORD   Application role password (default: fsplit-dev-pw)
EOF
}

cmd="${1:-up}"

case "$cmd" in
  up)
    if docker container inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
      echo "Removing existing container '$CONTAINER_NAME'..."
      docker rm -f "$CONTAINER_NAME" >/dev/null
    fi

    echo "Starting $POSTGRES_IMAGE on 127.0.0.1:${PG_PORT}..."
    docker run -d --rm \
      --name "$CONTAINER_NAME" \
      -p "127.0.0.1:${PG_PORT}:5432" \
      -e POSTGRES_USER=postgres \
      -e POSTGRES_PASSWORD="$ADMIN_PASSWORD" \
      -e POSTGRES_DB=postgres \
      "$POSTGRES_IMAGE" >/dev/null

    printf "Waiting for PostgreSQL"
    ready=0
    for _ in $(seq 1 60); do
      # Check via 127.0.0.1 to wait past the socket-only initdb phase.
      if docker exec "$CONTAINER_NAME" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d postgres >/dev/null 2>&1; then
        ready=1
        echo " ready."
        break
      fi
      printf "."
      sleep 0.5
    done

    if [[ "$ready" -ne 1 ]]; then
      echo " timed out!" >&2
      docker logs "$CONTAINER_NAME" >&2 || true
      exit 1
    fi

    # 1) Create unprivileged role and dedicated database (not owned by the app role).
    docker exec -i "$CONTAINER_NAME" psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
      --set=app_user="$APP_USER" \
      --set=app_pass="$APP_PASSWORD" \
      --set=app_db="$APP_DB" <<'SQL' >/dev/null
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_pass'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;

CREATE DATABASE :"app_db";

REVOKE ALL ON DATABASE :"app_db" FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE :"app_db" TO :"app_user";
SQL

    # 2) Revoke public schema access and confine the app role to its own schema.
    docker exec -i "$CONTAINER_NAME" psql -U postgres -d "$APP_DB" -v ON_ERROR_STOP=1 \
      --set=app_user="$APP_USER" \
      --set=app_db="$APP_DB" \
      --set=app_schema="$APP_SCHEMA" <<'SQL' >/dev/null
REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA :"app_schema" AUTHORIZATION :"app_user";
ALTER ROLE :"app_user" IN DATABASE :"app_db" SET search_path = :"app_schema";
SQL

    cat <<EOF

PostgreSQL is running (container: ${CONTAINER_NAME}, image: ${POSTGRES_IMAGE}).
Least-privilege setup: role '${APP_USER}' has access only to schema '${APP_SCHEMA}' in database '${APP_DB}'.

Run Go tests including PostgreSQL store contract tests:
  FSPLIT_TEST_POSTGRES_DSN="postgres://${APP_USER}:${APP_PASSWORD}@127.0.0.1:${PG_PORT}/${APP_DB}?sslmode=disable" make test-go

Run the API server locally with a separate password variable:
  FSPLIT_POSTGRES_DSN="postgres://${APP_USER}@127.0.0.1:${PG_PORT}/${APP_DB}?sslmode=disable" \\
  FSPLIT_POSTGRES_PASSWORD="${APP_PASSWORD}" \\
  make dev-api

Stop and remove the container:
  $0 down
EOF
    ;;

  down)
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
    echo "Container '$CONTAINER_NAME' stopped and removed."
    ;;

  -h|--help)
    usage
    ;;

  *)
    usage >&2
    exit 1
    ;;
esac