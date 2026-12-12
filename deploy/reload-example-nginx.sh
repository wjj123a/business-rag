#!/bin/sh
# Example only. Adapt hosts, paths and service accounts to your environment.
set -eu
[ "$RENEWED_LINEAGE" = /etc/letsencrypt/live/shop.example.com ] || exit 0
nginx=/usr/sbin/nginx
conf=/etc/nginx/nginx.conf
"$nginx" -c "$conf" -t
"$nginx" -c "$conf" -s reload
