#!/bin/sh
set -eu
node /app/api/src/seed.js
exec node /app/api/src/server.js
