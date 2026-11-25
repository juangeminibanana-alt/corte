# Diseño de CUTGC

Para este proyecto la referencia de interacción es TikTok para Android. Usa la identidad propia de CUTGC en el acceso, los videos, el catálogo y el estudio. La preferencia general Base Clara queda desactivada en CUTGC.

Las dos distribuciones vigentes, Windows y Android, empaquetan la interfaz de `ui/`. Los cambios de pantallas y flujos de usuario se hacen allí. Para una entrega conjunta usa `scripts/build_apps.ps1` y verifica ambos paquetes contra la misma compilación. `client_flutter/` conserva las versiones anteriores.

Antes de modificar una interfaz de CUTGC, abre la [biblioteca de diseño](design-system/index.html). Se puede consultar en producción en [CUTGC · Diseño](https://corte-e-book-21589.web.app/diseno/).

- Usa los valores semánticos de [tokens.json](design-system/tokens.json) para color, tipografía, espaciado, radios, elevación y movimiento. Edita esa fuente para cambiar un valor compartido. Regenera los estilos web, las constantes Dart, los recursos Android y la firma de las páginas de estado con `python design-system/generate_tokens.py` y comprueba su estado con `python design-system/generate_tokens.py --check`.
- En Flutter aplica el tema y los componentes de `client_flutter/lib/ui/`. En React usa los componentes de `ui/src/componentes/` y los tokens que ya importa la aplicación. Conserva las variantes de estado, tema oscuro y foco con teclado.
- Toma las dos diagonales de [isotipo.svg](spec/assets/isotipo.svg). Usa los recursos de la biblioteca para las aplicaciones, documentación y piezas de comunicación. Conserva los nombres accesibles de acciones e iconos.
- En el contenido aplica Barlow Condensed a titulares y cifras protagonistas y Mona Sans a la lectura. En Pedidos presenta foto, producto, referencia corta, estado y comisión estimada o liquidada. El detalle conserva el número completo.
- En la pantalla de acceso, la frase «Tu estudio de creación» lleva Mona Sans, como en la referencia original aprobada. El logotipo CUTGC conserva sus letras vectoriales y las dos diagonales coral y cian.
- En las apps instaladas, «Continuar con Google» lleva a elegir la cuenta y regresa a CUTGC automáticamente. Android usa el selector del sistema. Windows usa Google en Microsoft Edge con retorno local. Comprueba en cada entrega que una sesión vigente abre el estudio directamente. Una instalación con Google configurado omite el registro web, los códigos de emparejamiento y la aprobación manual de dispositivos. En Android de desarrollo sin el cliente OAuth, la portada ofrece la autorización del teléfono en el sitio oficial de CUTGC con Google y PKCE. La aprobación debe ser explícita y el intento ha de poder cancelarse o reabrirse sin duplicarse.
- Al cambiar una regla visual, actualiza su muestra en la biblioteca, contrástala con las [vistas interiores](design-system/index.html#pantallas) y revisa la pantalla en móvil y escritorio, con texto ampliado y movimiento reducido.
