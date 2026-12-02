#!/bin/bash
cd "$(dirname "$0")"
bun M0-pglite-reopen.ts ./data1 write > write.log 2>&1 &
W=$!
sleep 12
kill -9 $W
sleep 1
tail -2 write.log
timeout 120 bun M0-pglite-reopen.ts ./data1 plan 2>&1 | grep -E 'j:|c:|count|closed|rror'
