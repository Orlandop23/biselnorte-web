# Bisel Norte

Página web de Bisel Norte, relojería en Cartagena. Una marca de OZD Technologies.

Sitio: https://biselnorte.ozdtechnologies.com

## Carrito y pago (en prueba)
- `catalog.json`: única lista de precios y estados. La página y la función de pago la leen.
- `cart.js` y `cart.css`: carrito en el navegador.
- `prueba/`: página de prueba con carrito (no enlazada, `noindex`) y página de resultado del pago.
- `wrangler.toml` (raíz) y `worker/`: función de Cloudflare Workers que calcula el total y firma el cobro de Wompi.
  El secreto de integridad se guarda solo en Cloudflare (`WOMPI_INTEGRITY`), nunca en este repositorio.


## Precios y estados (desde el 24-dic-2026)
La página y la función de pago leen precios, estados (d = Disponible, p = Preventa, b = Bajo pedido) y combos solo de `catalog.json`. Para cambiar un precio o un estado se edita ese archivo; `index.html` ya no tiene la lista.

## Piezas agotadas (desde el 24-dic-2026)
Cuando Wompi aprueba un pago, la función de Cloudflare anota las piezas pagadas (los combos se abren en sus relojes) y la página las muestra como «Bajo pedido», con consulta por WhatsApp, hasta que se repongan. El cobro en línea de esas piezas queda bloqueado.
Para reponer una pieza se agrega en `catalog.json`, en esa pieza, `"repuesto": "AAAA-MM-DDTHH:MM:SS-05:00"` con la fecha de la reposición (posterior a la venta).

## Mercado Libre (worker/src/ml.js)
- `ml/cola.json`: publicaciones para Mercado Libre. La función publica cada 15 minutos las que tengan `"aprobado": true` y pausa las agotadas o con `"pausar": true`.
- Configuración (una vez): `ML_APP_ID` en `wrangler.toml` ([vars]), Secret Key (Client Secret, no el Client ID) como secreto `ML_SECRET` en el panel de Cloudflare; después de guardarlo, volver a desplegar para que no se suelte el KV `AGOTADOS`, URL de retorno de la app: `https://biselnorte-pagos.orlando-bfc.workers.dev/ml/callback`, notificaciones (tema orders_v2): `https://biselnorte-pagos.orlando-bfc.workers.dev/ml/notificaciones`. Después se abre una vez `/ml/conectar`.
- Estado: `/ml/estado` en la función. Opcional: secreto `GH_TOKEN` para copiarlo en la rama `ml-estado`.
- Una venta por Wompi pausa la pieza en Mercado Libre; una venta en Mercado Libre la marca agotada en la página.
- Las publicaciones se reconocen solas por su SKU (atributo SELLER_SKU = el de `ml/cola.json`), incluidas las copias de catálogo que crea Mercado Libre. Al agotarse una pieza se pausan todas sus publicaciones. Por eso el SKU de cada publicación tiene que ser el de la pieza correcta.

## Buscadores e IA (SEO, desde el 30-dic-2026)
- `tools/build.py` escribe en `index.html`, desde `catalog.json`, el catálogo, los combos, las preguntas frecuentes (`tools/faq.json`) y los datos estructurados (JSON-LD), y genera `sitemap.xml`. Así los buscadores y los asistentes de IA, que no ejecutan JavaScript, leen cada reloj con su precio.
- **Después de cambiar `catalog.json` o `tools/faq.json`, correr `python3 tools/build.py`** (si existe la acción de GitHub `build-seo`, lo hace sola al subir el cambio).
- `robots.txt`, `llms.txt` y los íconos (`img/favicon.svg`, `img/icon-*.png`).
