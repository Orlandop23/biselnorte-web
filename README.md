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
