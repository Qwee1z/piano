#!/bin/sh
# Качает Electron в 16 потоков (GitHub режет скорость одного соединения), сверяет SHA-256 и распаковывает.
# Запуск: sh scripts/fetch-electron.sh <временная папка>
set -e
T="$1"; N=16
V=$(node -p "require('./node_modules/electron/package.json').version")
F="electron-v$V-win32-x64.zip"
U="https://github.com/electron/electron/releases/download/v$V/$F"
SUM=$(node -p "require('./node_modules/electron/checksums.json')['$F']")
SIZE=$(curl -sIL -m 30 "$U" | tr -d '\r' | awk 'tolower($1)=="content-length:"{s=$2} END{print s}')
PART=$((SIZE / N + 1))
mkdir -p "$T"
i=0
while [ $i -lt $N ]; do
  S=$((i * PART)); E=$((S + PART - 1)); [ $E -ge $SIZE ] && E=$((SIZE - 1))
  (
    P="$T/part$i"; WANT=$((E - S + 1)); [ -f "$P" ] || : > "$P"; K=0
    while HAVE=$(wc -c < "$P"); [ "$HAVE" -lt "$WANT" ] && [ $K -lt 40 ]; do
      curl -sL --speed-time 20 --speed-limit 2000 -r $((S + HAVE))-$E "$U" >> "$P" || true; K=$((K + 1))
    done
  ) &
  i=$((i + 1))
done
wait
i=0; : > "$T/$F"
while [ $i -lt $N ]; do cat "$T/part$i" >> "$T/$F"; i=$((i + 1)); done
echo "$SUM  $T/$F" | sha256sum -c -
mkdir -p node_modules/electron/dist
unzip -qo "$T/$F" -d node_modules/electron/dist
printf 'electron.exe' > node_modules/electron/path.txt
echo "Electron $V готов"
