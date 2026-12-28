#!/bin/sh
# Some hosts mount the data disk owned by root. Fix ownership, then run as the unprivileged user.
set -e
if [ "$(id -u)" = 0 ]; then
  chown -R node:node "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
