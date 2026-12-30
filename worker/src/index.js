// Función de pago de Bisel Norte.
// 1) POST /checkout: recibe los códigos del carrito y los datos del cliente,
//    calcula el total con la lista de precios publicada (catalog.json),
//    firma el cobro con el secreto de integridad de Wompi y devuelve la URL
//    del checkout de Wompi. El navegador nunca decide el precio.
// 2) GET /estado?id=...: consulta en Wompi el estado de una transacción.
// 3) POST /wompi-evento: aviso de Wompi (verificado con el secreto de eventos).
//    Si el pago quedó aprobado, las piezas pagadas pasan a «agotadas».
// 4) GET /agotados: lista de piezas agotadas, que la página muestra como
//    «Bajo pedido» (se consultan por WhatsApp) hasta que se repongan.
//    Para reponer una pieza: en catalog.json se le pone "repuesto" con una
//    fecha posterior a la venta.
//
// Variables: WOMPI_PUBLIC_KEY, CATALOG_URL, SITE_ORIGIN, REDIRECT_URL.
// Secretos (solo en el panel de Cloudflare): WOMPI_INTEGRITY, WOMPI_EVENTS.
// Almacén KV: AGOTADOS (espacio biselnorte-agotados; una sola clave «agotados» con {código: fecha de venta}).
// 5) Mercado Libre (ml.js): /ml/conectar, /ml/callback, /ml/notificaciones, /ml/estado y un cron cada 15 minutos.
//    Al marcar piezas vendidas aquí, también se pausan en Mercado Libre.

import * as ML from './ml.js';

const CHECKOUT = 'https://checkout.wompi.co/p/';

const cors = (env, req) => {
  const o = req.headers.get('Origin') || '';
  const ok = o === env.SITE_ORIGIN || /^http:\/\/localhost(:\d+)?$/.test(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : env.SITE_ORIGIN,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
};
const json = (data, status, h) =>
  new Response(JSON.stringify(data), { status, headers: { ...h, 'Content-Type': 'application/json; charset=utf-8' } });

const sha256 = async s => {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
};

const api = key => (key || '').startsWith('pub_prod_')
  ? 'https://production.wompi.co/v1' : 'https://sandbox.wompi.co/v1';

const KEY_AG = 'agotados';
const leerVentas = async (env, fresco) => env.AGOTADOS
  ? (await env.AGOTADOS.get(KEY_AG, fresco ? { type: 'json' } : { type: 'json', cacheTtl: 60 })) || {} : {};

// Piezas agotadas: vendidas después de su última reposición.
export function agotados(cat, ventas) {
  const rep = Object.fromEntries(cat.items.map(i => [i.id, Date.parse(i.repuesto || '') || 0]));
  return Object.keys(ventas).filter(id => id in rep && Date.parse(ventas[id]) > rep[id]);
}
// Aplica las agotadas a la lista: pasan a «b» (Bajo pedido, consultar por WhatsApp).
export function conAgotados(cat, ids) {
  const set = new Set(ids);
  return { ...cat, items: cat.items.map(i => set.has(i.id) && i.estado === 'd' ? { ...i, estado: 'b' } : i) };
}
// Códigos comprados según la referencia BN-AAAAMMDD-xxxxxx-p30_p22; los combos se abren en sus relojes.
export function piezasDeReferencia(cat, reference) {
  const m = /^BN-\d{8}-[a-z0-9]+-([a-z0-9_]+)$/i.exec(reference || '');
  if (!m) return [];
  const combos = Object.fromEntries(cat.combos.map(c => [c.id, c.componentes]));
  const items = new Set(cat.items.map(i => i.id));
  return [...new Set(m[1].split('_').flatMap(id => combos[id] || [id]))].filter(id => items.has(id));
}
async function marcarVendidas(env, cat, reference, cuando) {
  if (!env.AGOTADOS) throw new Error('Almacén de agotados sin conectar');
  const piezas = piezasDeReferencia(cat, reference);
  if (!piezas.length) return [];
  const ventas = await leerVentas(env, true);
  let cambio = false;
  for (const id of piezas) if (!ventas[id] || Date.parse(ventas[id]) < Date.parse(cuando)) { ventas[id] = cuando; cambio = true; }
  if (cambio) await env.AGOTADOS.put(KEY_AG, JSON.stringify(ventas));
  return piezas;
}
// Marca como vendidas piezas sueltas (ventas en Mercado Libre).
async function marcarCodigos(env, piezas, cuando) {
  const ventas = await leerVentas(env, true);
  let cambio = false;
  for (const id of piezas) if (!ventas[id] || Date.parse(ventas[id]) < Date.parse(cuando)) { ventas[id] = cuando; cambio = true; }
  if (cambio) await env.AGOTADOS.put(KEY_AG, JSON.stringify(ventas));
}
// La pausa en Mercado Libre nunca frena ni rompe el pago.
const pausarML = (env, ctx, piezas) => { if (ctx && piezas && piezas.length) ctx.waitUntil(ML.pausarPiezas(env, piezas).catch(() => {})); };
const leerCatalogo = async env => {
  const r = await fetch(env.CATALOG_URL, { cf: { cacheTtl: 60 } });
  if (!r.ok) throw new Error('No pude leer la lista de precios');
  return r.json();
};

// Reglas de venta en línea (las mismas que usa la página):
// solo piezas «Disponible», combos con todas sus piezas disponibles,
// y un total que no pase el tope por pago.
// Promoción con código (catalog.json → promo): descuento por pieza, solo relojes
// sueltos «Disponible», solo entre inicio y fin. La hora la pone esta función, no el navegador.
export function promoVigente(cat, ahora = Date.now()) {
  const p = cat.promo;
  if (!p || !p.codigo || !p.descuentos) return null;
  const ini = Date.parse(p.inicio), fin = Date.parse(p.fin);
  return ahora >= ini && ahora <= fin ? p : null;
}
export function precioConCodigo(it, promo) {
  const d = promo && promo.descuentos[it.id];
  return Number.isInteger(d) && d > 0 && d <= 30 ? Math.round(it.precio * (100 - d) / 100) : it.precio;
}

export function priceCart(cat, ids, codigo = '', ahora = Date.now()) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20) throw new Error('Carrito vacío o inválido');
  const uniq = [...new Set(ids)];
  if (uniq.length !== ids.length) throw new Error('Cada pieza va una sola vez');
  const items = Object.fromEntries(cat.items.map(i => [i.id, i]));
  const combos = Object.fromEntries(cat.combos.map(c => [c.id, c]));
  let promo = null;
  const cod = String(codigo || '').trim().toUpperCase();
  if (cod) {
    promo = promoVigente(cat, ahora);
    if (!promo || cod !== String(promo.codigo).toUpperCase()) throw new Error(`El código ${cod.slice(0, 20)} no es válido o no está vigente`);
  }
  let total = 0, descuento = 0; const lines = []; const usados = new Set();
  const usar = (ids, nombre) => {
    for (const x of ids) { if (usados.has(x)) throw new Error(`${nombre} repite un reloj que ya está en el carrito`); usados.add(x); }
  };
  for (const id of uniq) {
    if (items[id]) {
      const it = items[id];
      if (it.estado !== 'd') throw new Error(`${it.nombre} no está disponible para pago en línea`);
      usar([id], it.nombre);
      const precio = precioConCodigo(it, promo);
      total += precio; descuento += it.precio - precio;
      lines.push(precio < it.precio ? { id, nombre: it.nombre, precio, precio_lista: it.precio } : { id, nombre: it.nombre, precio });
    } else if (combos[id]) {
      const c = combos[id];
      if (!c.componentes.every(x => items[x] && items[x].estado === 'd')) throw new Error(`${c.nombre} no está disponible para pago en línea`);
      usar(c.componentes, c.nombre);
      total += c.precio; lines.push({ id, nombre: c.nombre, precio: c.precio });
    } else throw new Error('Código desconocido: ' + id);
  }
  let envio = 0;
  if (cat.envio && Number.isInteger(cat.envio.precio)) envio = cat.envio.precio;
  total += envio;
  if (cat.tope_por_pago && total > cat.tope_por_pago) throw new Error('El total pasa el tope por pago');
  return { lines, envio, total, descuento, codigo: promo ? promo.codigo : null };
}

const clean = (v, n) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

async function checkout(req, env, h) {
  if (!env.WOMPI_PUBLIC_KEY || !env.WOMPI_INTEGRITY) return json({ error: 'Pago no configurado todavía' }, 503, h);
  let body; try { body = await req.json(); } catch { return json({ error: 'Solicitud inválida' }, 400, h); }
  let cat; try { cat = await leerCatalogo(env); } catch (e) { return json({ error: e.message }, 502, h); }
  cat = conAgotados(cat, agotados(cat, await leerVentas(env, true)));
  let priced; try { priced = priceCart(cat, body.items, body.codigo); } catch (e) { return json({ error: e.message }, 400, h); }

  const c = body.cliente || {};
  const cliente = {
    nombre: clean(c.nombre, 80), email: clean(c.email, 120), celular: clean(c.celular, 15).replace(/\D/g, ''),
    direccion: clean(c.direccion, 120), ciudad: clean(c.ciudad, 60), departamento: clean(c.departamento, 60),
  };
  if (!cliente.nombre || !/^\S+@\S+\.\S+$/.test(cliente.email) || cliente.celular.length < 10 || !cliente.direccion || !cliente.ciudad)
    return json({ error: 'Faltan datos del cliente' }, 400, h);
  const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (cat.envio && cat.envio.ciudad && norm(cliente.ciudad) !== norm(cat.envio.ciudad))
    return json({ error: `Por ahora solo enviamos a ${cat.envio.ciudad}` }, 400, h);

  // La referencia lleva la fecha, un sufijo aleatorio y los códigos comprados,
  // para saber qué se pagó al verla en el panel de Wompi.
  const d = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
  const rnd = [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 6);
  const reference = `BN-${d}-${rnd}-${priced.lines.map(l => l.id).join('_')}`;
  const amount = priced.total * 100;
  const currency = 'COP';
  const signature = await sha256(`${reference}${amount}${currency}${env.WOMPI_INTEGRITY}`);

  const p = new URLSearchParams({
    'public-key': env.WOMPI_PUBLIC_KEY,
    currency, 'amount-in-cents': String(amount), reference,
    'signature:integrity': signature,
    'redirect-url': env.REDIRECT_URL,
    'customer-data:email': cliente.email,
    'customer-data:full-name': cliente.nombre,
    'customer-data:phone-number': cliente.celular,
    'customer-data:phone-number-prefix': '+57',
    'shipping-address:address-line-1': cliente.direccion,
    'shipping-address:city': cliente.ciudad,
    'shipping-address:region': cliente.departamento || cliente.ciudad,
    'shipping-address:country': 'CO',
    'shipping-address:phone-number': cliente.celular,
    'shipping-address:name': cliente.nombre,
  });
  return json({ url: CHECKOUT + '?' + p.toString(), reference, total: priced.total, lines: priced.lines, envio: priced.envio, descuento: priced.descuento, codigo: priced.codigo }, 200, h);
}

async function estado(url, env, h, ctx) {
  const id = url.searchParams.get('id') || '';
  if (!/^[\w-]{5,64}$/.test(id)) return json({ error: 'Id inválido' }, 400, h);
  const r = await fetch(`${api(env.WOMPI_PUBLIC_KEY)}/transactions/${id}`);
  if (!r.ok) return json({ error: 'Transacción no encontrada' }, 404, h);
  const t = (await r.json()).data || {};
  // Respaldo del aviso de Wompi: si el pago está aprobado, se marcan las piezas.
  if (t.status === 'APPROVED' && env.AGOTADOS) {
    try { pausarML(env, ctx, await marcarVendidas(env, await leerCatalogo(env), t.reference, t.finalized_at || t.created_at || new Date().toISOString())); } catch {}
  }
  return json({ status: t.status, reference: t.reference, total: (t.amount_in_cents || 0) / 100, metodo: t.payment_method_type }, 200, h);
}

// Aviso de Wompi. Firma: SHA256 de los valores de signature.properties
// (dentro de data), el timestamp y el secreto de eventos.
export async function eventoValido(ev, secreto) {
  const sig = ev && ev.signature;
  if (!secreto || !sig || !Array.isArray(sig.properties) || !sig.checksum || ev.timestamp == null) return false;
  const val = path => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ev.data);
  const base = sig.properties.map(p => { const v = val(p); return v == null ? '' : String(v); }).join('') + String(ev.timestamp) + secreto;
  return (await sha256(base)) === String(sig.checksum).toLowerCase();
}

async function evento(req, env, ctx) {
  let ev; try { ev = await req.json(); } catch { return new Response('json', { status: 400 }); }
  if (!(await eventoValido(ev, env.WOMPI_EVENTS))) return new Response('firma', { status: 401 });
  const t = ev.data && ev.data.transaction;
  if (ev.event !== 'transaction.updated' || !t || t.status !== 'APPROVED') return new Response('ok');
  try {
    const cuando = ev.sent_at || new Date(Number(ev.timestamp) * 1000).toISOString();
    pausarML(env, ctx, await marcarVendidas(env, await leerCatalogo(env), t.reference, cuando));
  } catch (e) { return new Response('error', { status: 500 }); } // Wompi reintenta
  return new Response('ok');
}

async function listaAgotados(env, h) {
  let ids = [];
  try { const cat = await leerCatalogo(env); ids = agotados(cat, await leerVentas(env, false)); } catch {}
  return json({ agotados: ids }, 200, { ...h, 'Cache-Control': 'max-age=30' });
}

export default {
  async fetch(req, env, ctx) {
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/checkout') return checkout(req, env, h);
    if (req.method === 'GET' && url.pathname === '/estado') return estado(url, env, h, ctx);
    if (req.method === 'POST' && url.pathname === '/wompi-evento') return evento(req, env, ctx);
    if (req.method === 'GET' && url.pathname === '/ml/conectar') return ML.conectar(req, env);
    if (req.method === 'GET' && url.pathname === '/ml/callback') return ML.callback(req, env);
    if (req.method === 'GET' && url.pathname === '/ml/estado') return ML.estado(env);
    if (req.method === 'POST' && url.pathname === '/ml/notificaciones') return ML.notificacion(req, env, ctx, (p, c) => marcarCodigos(env, p, c));
    if (req.method === 'GET' && url.pathname === '/agotados') return listaAgotados(env, h);
    // Diagnóstico sin revelar claves: solo dice qué está configurado.
    const pk = env.WOMPI_PUBLIC_KEY || '', sec = env.WOMPI_INTEGRITY || '';
    return json({ ok: true, servicio: 'Bisel Norte · pagos', version: 4,
      llave_publica: pk ? (pk.startsWith('pub_test_') ? 'pruebas' : pk.startsWith('pub_prod_') ? 'produccion' : 'desconocida') : 'falta',
      secreto_integridad: sec ? (/test/i.test(sec.slice(0, 12)) ? 'pruebas' : /prod/i.test(sec.slice(0, 12)) ? 'produccion' : 'presente') : 'falta',
      secreto_eventos: env.WOMPI_EVENTS ? (/test/i.test(env.WOMPI_EVENTS.slice(0, 12)) ? 'pruebas' : /prod/i.test(env.WOMPI_EVENTS.slice(0, 12)) ? 'produccion' : 'presente') : 'falta',
      almacen_agotados: env.AGOTADOS ? 'conectado' : 'falta',
      mercado_libre: ML.mlConfigurado(env) ? 'configurado' : 'falta' },
      url.pathname === '/' ? 200 : 404, h);
  },
  // Cron cada 15 minutos: sincroniza con Mercado Libre (no hace nada si no está configurado).
  async scheduled(evt, env, ctx) {
    ctx.waitUntil((async () => {
      let ids = [];
      try { const cat = await leerCatalogo(env); ids = agotados(cat, await leerVentas(env, true)); } catch {}
      try { await ML.sincronizar(env, ids); } catch {}
      try { await ML.guardarEnGitHub(env); } catch {}
    })());
  },
};
