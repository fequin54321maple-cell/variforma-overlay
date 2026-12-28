# Variforma Overlay CAD

App web estática para superponer el perfil de un rin (`.stp` / `.step`) con la envolvente de contacto real del rodillo de un programa NC Variforma (`.ncd` / `.nc` / `.txt`) y comparar espesores contra la hoja de control dimensional de Spinning (`.xls` / `.xlsx`).

Todo se procesa localmente en el navegador: ningún archivo se sube a servidores. Los offsets F2, radios de nariz y preferencias se guardan en `localStorage`.

## Funciones

- Lectura de STEP (sección meridiana) y separación interior (mandril) / exterior (rodillo).
- Simulación del NC con offsets F2 por herramienta y radio de nariz; pasadas P1, P2, ... activables.
- **Auto-alinear Z** (ΔZ y volteo de Z), ajuste fino ΔZ e inversión de Z.
- Espesor CAD, espesor formado y sobrante en el cursor; tabla comparativa ①–⑪ con semáforo.
- Foto de plantilla opcional con opacidad, tamaño, giro y espejo.
- **Plano claro (CAD)**, exportación **PNG** de alta resolución y **DXF 1:1** (X = Z, Y = ØX en mm) para Variforma Studio v2.
- Botón **Demo genérica** con perfil y NC inventados.
- **Plano (PDF / Imagen) → DXF 1:1**: abre PDF multipágina o imágenes PNG/JPG/WebP, recorta, calibra y extrae el contorno con Varita Mágica o trazado manual. PDF.js y sus recursos se sirven localmente.

## Desarrollo

```bash
npm ci
npm run dev
npm run build
```
