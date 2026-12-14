# Validación física Android — SERIAL DATA V2

Usar un dispositivo de pruebas y un inventario de ejemplo. Exportar una copia de los datos antes de instalar; no desinstalar la versión existente para forzar una actualización.

| Caso | Resultado esperado |
|---|---|
| S/N, SN, Serial Number, Número de serie | Registrar únicamente el serial correcto |
| Rótulo y valor en líneas separadas | Registrar el serial alineado |
| Modelo, P/N, IMEI y UPC junto al serial | No registrar códigos ajenos con filtro activo |
| Dos códigos equidistantes | No elegir por proximidad ambigua |
| Texto sin código de barras | Confirmar dos lecturas OCR concordantes |
| Pausar y cambiar de aplicación | No registrar lecturas tardías |
| Volver a la aplicación | Reanudar sin duplicar automáticamente |
| Importar Excel y escanear duplicados | Verificar estados y exportación |
| Reiniciar aplicación | Conservar inventario y configuración |
| Icono y arranque | Verificar Android 11 y 12+ cuando estén disponibles |

Registrar modelo, versión Android, tiempo de lectura, falsos positivos y consumo durante 15 minutos con pantalla activa y 15 minutos en segundo plano. Comparar con la versión anterior bajo las mismas condiciones. No aprobar para producción hasta verificar los casos críticos.
