# Sistema de diseño de CUTGC

CUTGC reúne las prioridades de publicación, las muestras de prendas y los resultados de ventas. Usa la [guía navegable](index.html) para probar estados y descargar recursos.

## Fuentes y mantenimiento

- Edita [tokens.json](tokens.json) para cambiar un valor compartido. Ejecuta `python design-system/generate_tokens.py` desde la raíz.
- La generación sincroniza [tokens.css](tokens.css), `client_flutter/lib/ui/design_tokens.g.dart`, los colores y la firma de Android, la identidad de las páginas de estado del hub y las copias de SVG, iconos, fuente y licencias con sus originales. Corre `python design-system/generate_tokens.py --check` para detectar divergencias.
- En React y en esta guía, usa las variables `--cutgc-*` en el documento raíz. El atributo `data-theme="dark"` activa la paleta oscura. Flutter usa `CutgcDesignTokens` a través de `CorteColors`, `CortePalette` y las clases de espaciado y movimiento de su tema.
- Sirve esta carpeta como `/diseno/` y conserva las rutas relativas. La guía usa HTML, CSS, JavaScript y activos locales.

## Decisiones de interfaz

1. Empieza por la tarea. Hoy reúne prioridades, Prendas concentra muestras, tiendas y productos, y Dinero reúne resultados, pedidos y videos.
2. Conserva la identidad. En cada fila de muestra se ven variante y etapa antes de abrir su plan o detalle. Usa el enlace al detalle para el avance, el historial y el mensaje.
3. Explica cambios y bloqueos con texto. Mantén los datos introducidos si falla la validación y coloca el mensaje junto al control.
4. En Chat IA, integra el menú del historial, el título del hilo y la acción de empezar otro chat en la barra superior de CUTGC. Al abrir un chat vacío, reúne la bienvenida, el editor y las sugerencias. Tras el primer mensaje, alinea mensajes y editor en una columna de hasta 720 px y deja el editor al pie. El historial se abre sobre la conversación y conserva su posición de lectura.
5. En teléfono, Hoy, Chat, Prendas y Dinero tienen acceso directo. Más reúne Estudio IA, Tiendas, Videos, Productos y Configuración. En escritorio, los destinos se encuentran en el lateral y la sección activa sigue indicada al cambiar de pantalla.

## Color y accesibilidad

- `brand-coral` y `brand-cyan` se reservan para el signo y acentos de marca. El coral funcional `action` usa blanco encima con una relación de contraste de 5.10:1. El blanco sobre el coral de marca obtiene 3.68:1 y sirve únicamente en tamaños de texto grandes conforme a WCAG AA.
- Usa `ink` y `muted` para contenido, `line` para divisores e `input-border` cuando un borde delimite un control. `action-ink` se adapta al fondo del tema. Da nombre a los estados, añade texto a los avisos y usa `focus` para indicar navegación por teclado.
- Usa áreas táctiles de al menos 44 px. Comprueba texto normal a 4.5:1 y texto grande o controles a 3:1. Prueba tema claro, oscuro, texto ampliado y orden del foco.

## Tipografía, espaciado y superficies

- Barlow Condensed Bold (`CUTGCDisplay`) da forma a los títulos y al importe principal de cada vista. Usa Mona Sans para las acciones, las descripciones, el estado y los identificadores de pedido. Los códigos que necesitan una fuente monoespaciada emplean la del dispositivo.
- La escala compartida usa 64 px para la cifra protagonista, 48 px para página, 28 px para sección, 18 px para un título de panel, 15 px para lectura, 14 px para controles y 12 px para metadatos. Ajusta el importe al ancho disponible manteniendo visible el valor completo.
- Hoy abre con la fecha y el resultado económico del período. En escritorio, la prenda que requiere una acción y los pedidos recientes aparecen lado a lado. En móvil, cada sección usa todo el ancho.
- Hoy y Dinero comparten la banda de comisión. Para un mismo período, ambos muestran el mismo importe con dos decimales. Usa «Comisión del período» para el total de comisiones liquidadas, pendientes y retenidas. Usa «Comisión estimada» cuando la fuente sólo ofrece una previsión.
- En Pedidos, usa únicamente la foto asociada al producto. Muestra el nombre corto, la referencia abreviada, la fecha, el estado y la comisión correspondiente. La referencia completa y los artículos adicionales están en el detalle. Un identificador o un enlace de TikTok nunca sustituye el nombre del artículo.
- Escala de espacio de 4, 8, 12, 16, 24, 32, 48 y 64 px. Usa 24 px como margen interior habitual de escritorio y agrupa controles con 8 o 12 px.
- Los controles tienen radio de 8 px, los paneles de 12 px y los diálogos de 16 px. Separa paneles con borde de 1 px y reserva la sombra para superposiciones.

Consulta [CUTGC en uso](index.html#pantallas) para ver estos componentes en las pantallas de trabajo con datos de ejemplo. Al cambiar una pantalla, contrasta su cabecera, navegación, controles y estados con la guía en escritorio y teléfono.

## Componentes y movimiento

- Los botones nombran una acción. Los cambios de pestaña conservan la ruta y los controles de su vista. Los estados visibles incluyen etiqueta de texto.
- Al planear una publicación, vincula el editor con la muestra de la variante correspondiente, valida la fecha para «Planeada» y devuelve el foco al cerrar. Ofrece «Ver muestra y mensaje» para el historial y los datos del detalle.
- Selección y cambios de control en 160 ms. Entrada de vista en 220 ms, con desplazamiento máximo de 6 px. La entrada al estudio dura 1.1 segundos. Las dos diagonales se encuentran y dan paso al contenido al abrir la aplicación, incluso con una sesión iniciada. La animación deja los controles disponibles. Curva común de salida `cubic-bezier(.2, .7, .1, 1)`. Con movimiento reducido el estado final se aplica inmediatamente.

## Marca y activos

- El signo y las letras trazadas viven en `spec/assets/isotipo.svg` y `spec/assets/letras.svg`. Conserva bordes rectos, proporciones, inclinación y orientación.
- Usa `logotipo.svg` sobre cromo, `logotipo-sobre-claro.svg` sobre fondos claros y `logotipo-mono.svg` o `logotipo-mono-blanco.svg` para aplicaciones a una tinta.
- Tras actualizar los maestros, ejecuta `node ui/scripts/render_iconos.mjs` y `python design-system/generate_tokens.py`. Las versiones publicadas, los iconos y la lámina salen de los mismos trazados.
- El icono de aplicación proviene de `spec/assets/icon.svg`. La copia de 512 px es la exportación de `branding/png/icono-512.png`.
- La copia local de CUTGCWebSans y su licencia provienen de `client_flutter/assets/fonts/`. Los iconos de ejemplo emplean trazos de la familia Lucide y se distribuyen junto a su licencia.
