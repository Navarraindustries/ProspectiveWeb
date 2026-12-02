# Vía rápida de urgencia: pasada visual y arreglos de la prueba en navegador — diseño

Fecha: 2026-12-01 · Estado: aprobado por el dueño («hazlo, conservando el estilo y la identidad visual que ya tiene la herramienta»)
Maqueta aprobada: https://claude.ai/artifact/W1rquzQURy1mX28NXFTff8 (privada). Diseño base: `2026-11-30-via-rapida-design.md`.

## 1. Intención

En la prueba en navegador del 30-11/01-12 el flujo funcionó de punta a punta, pero la pantalla de urgencia
es «casi texto plano» (dueño) y aparecieron nueve fallos. Esta tanda deja la pantalla con el aspecto de la
maqueta **usando las piezas y el estilo que ya tiene Prospective** y corrige los fallos.

## 2. Regla de estilo (obligatoria)

- Nada de estilos nuevos inventados: se reutilizan `Button`, `Badge`, `Metric`, `Pastillas`, `PanelHead`,
  `ProgressBar`, `EstadoVacio`, `glass()` (`styles/glass.ts`), el aspecto del carril de pasos `StepDock`
  (`components/stepper/StepDock.tsx`), los tokens de `styles/tokens/*.css` (colores, radios, `--font-mono`
  para cifras y estado) y el HUD del visor.
- Tema claro y oscuro, y anchos estrecho/tableta, como el resto de la app (`useEstrecho`, `useTableta`).
- La maqueta fija la disposición y la jerarquía, no colores ni medidas propias: donde difiera de los tokens, mandan los tokens.

## 3. Pasada visual (de la maqueta)

- **Barra de etapas** Subida → Segmentación → Detección → Confirmar → Resumen, con el aspecto de `StepDock`
  (hecha ✓ / en curso con progreso / pendiente) y una línea corta de estado («En cola», «Segmentando…»).
  **Tiempo transcurrido** desde que se abrió la urgencia en la cabecera.
- **Visor siempre a la izquierda y grande**: en la espera muestra el estudio en cuanto está subido (corte o MIP,
  lo que el visor ya sabe pintar sin malla); al confirmar, la malla con los candidatos; en el resumen, el saco confirmado.
- **Formulario clínico táctil** con `Pastillas` (o su mismo estilo): Roto/No roto (roto en tono destructivo),
  WFNS I–V y Fisher 1–4 (con «Sin dato» posible), edad como `Input`.
- **Confirmar**: candidatos como botones grandes sobre el visor («1 · 11,8 mm»), localización con pastillas de
  `siteOptions` (incluida «Desconocida»).
- **Resumen**: medidas como tarjetas `Metric` con cifra grande y margen; la que falta dice por qué y cómo
  medirla («No medido · márcalo en el flujo completo»); **recomendación destacada** en cristal con su etiqueta,
  sitio y estado, y sus motivos; franja «Paciente sin identificar» con «Asignar paciente» dentro.

## 4. Arreglos de la prueba

1. Arrastrar una **carpeta** falla y dice «el servidor no responde»: aceptar carpetas arrastradas y un botón
   «Elegir carpeta» reutilizando la lectura de carpetas de `UploadPanel.tsx` (extraída, no copiada); un fallo
   leyendo ficheros dice lo que pasó.
2. **Visor de altura 0** (arreglado en el árbol, sin commit): commit con test.
3. Cuello/DNR/AR sin medir: explicarlo (pantalla e informe corto).
4. **Recomendación con datos incompletos**: aviso visible usando `missing_inputs` del resultado del motor
   («Con datos incompletos: falta localización y cuello»), en pantalla y en el informe corto.
5. La localización **«Desconocida» se pierde** al reabrir: debe volver como «Desconocida», distinta de «sin elegir».
6. **Una sola hora**: la de apertura de la urgencia, en cabecera, lista, etiqueta e informe corto (hoy mezcla
   apertura y primer guardado). Se guarda en la sesión al primer guardado y no cambia.
7. **«Descartar» bloqueado 24 h** tras «Abrir»: si la sesión viva que lo impide es del propio usuario (salió de
   esa guardada), descartar la cierra también; si es de otra persona, se mantiene el bloqueo con mensaje claro.
8. Error de consola «`Infinity` is an invalid value for the `left` css style property»: encontrar la causa y corregirla.
9. **Informe corto**: identificador del caso (etiqueta «Urgencia dd/mm hh:mm» y código corto de sesión), hora de
   apertura además de la de generación, **imagen** del aneurisma confirmado (captura del visor, como hace el informe
   completo con `screenshot_png_b64`), explicación de lo no medido, aviso de datos incompletos y una maquetación
   más cuidada con la identidad del informe completo (cabecera, recomendación destacada).

## 5. No objetivos

Cambiar la lógica del flujo, el motor de decisión o los permisos; nuevas escalas; varios aneurismas.
