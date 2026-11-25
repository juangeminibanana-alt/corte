#!/usr/bin/env bash
# Auditoría local en la VM de CUTGC. No lee filas SQLite, claves ni contenido de archivos.
set -euo pipefail
set +x
export LC_ALL=C
montaje=/mnt/disks/corte
datos=$montaje/data
dispositivo=/dev/disk/by-id/google-corte-data
if ! mountpoint -q "$montaje" || [[ ! -b "$dispositivo" || ! -d "$datos" || -L "$datos" ]]; then
  echo 'Falta el montaje de datos de CUTGC.' >&2
  exit 1
fi
uuid_montado=$(findmnt -n -o UUID --target "$datos")
uuid_disco=$(blkid -s UUID -o value "$dispositivo")
if [[ -z "$uuid_montado" || "$uuid_montado" != "$uuid_disco" ]]; then
  echo 'El directorio no corresponde al disco de CUTGC.' >&2
  exit 1
fi
# Si las descargas o el WAL cambian durante el recorrido, se repite la medición en la ventana de corte.
medir() { du -x -s -B1 "$@" "$datos" 2>/dev/null | awk '{print $1}'; }
asignados=$(medir)
logicos=$(medir --apparent-size --count-links)
# Las bases se verifican una a una; reservar además su copia de trabajo, journal y posible crecimiento del WAL.
temporal=$(find "$datos" -xdev -type f -name '*.sqlite' -exec bash -c '
  set -eu
  for db do
    bytes=$(stat -c %s -- "$db")
    for suf in -wal -journal; do
      if [[ -f "$db$suf" ]]; then bytes=$((bytes + 2 * $(stat -c %s -- "$db$suf"))); fi
    done
    printf "%s\n" "$bytes"
  done' _ {} + 2>/dev/null | awk 'BEGIN {m=0} $1>m {m=$1} END {printf "%.0f\n",m}')
escritor=$(systemctl show corte.service --property=ActiveState --value)
subestado=$(systemctl show corte.service --property=SubState --value)
contenedor=$(docker ps --filter 'name=^/corte$' --format '{{.Names}}' | wc -l)
printf 'datos_asignados_bytes=%s\ndatos_logicos_bytes=%s\nreserva_verificacion_sqlite_bytes=%s\n' "$asignados" "$logicos" "$temporal"
printf 'servicio=%s\nsubestado=%s\ncontenedores_corte_en_ejecucion=%d\n' "$escritor" "$subestado" "$contenedor"
