// Integración de Bisel Norte con Mercado Libre Colombia (API oficial, plan gratis de Cloudflare).
//
// Qué hace:
// 1) GET /ml/conectar: lleva a Orlando a autorizar la app en Mercado Libre (una sola vez).
//    GET /ml/callback: Mercado Libre vuelve aquí con un código; se cambia por un permiso
//    que se guarda en el almacén KV y se renueva solo.
// 2) Cada 15 minutos (cron) lee la cola pública /ml/cola.json del sitio y publica las piezas
//    con "aprobado": true que aún no estén publicadas. Antes de publicar, las pasa por el
//    validador de Mercado Libre. Con "pausar": true, pausa la publicación.
// 3) Si una pieza está agotada (pago por Wompi o venta en Mercado Libre), la pausa en Mercado Libre.
// 4) POST /ml/notificaciones: Mercado Libre avisa de una venta; la pieza pasa a agotada en la página.
// 5) GET /ml/estado: qué se publicó, qué se pausó y los errores (sin claves).
//
// Variables: ML_APP_ID (App ID, no es secreto), SITE_ORIGIN.
// Secretos (solo en el panel de Cloudflare): ML_SECRET (Secret Key de la app).
// Opcional: GH_TOKEN (token de GitHub con permiso de escribir contenido solo en este repositorio)
// para guardar el estado en la rama ml-estado, donde Claude lo puede leer.
// Almacén: el mismo KV AGOTADOS, con claves que empiezan por "ml_".

const API = 'https://api.mercadolibre.com';
const AUTH = 'https://auth.mercadolibre.com.co/authorization';
const SITE = 'MCO';
const K_TOKEN = 'ml_token', K_MAPA = 'ml_mapa', K_ESTADO = 'ml_estado', K_STATE = 'ml_state_';

const jsonR = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const html = (msg, status = 200) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:24px;max-width:560px">${msg}</body>`, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

export const mlConfigurado = env => Boolean(env.ML_APP_ID && env.ML_SECRET && env.AGOTADOS);
const redirectUri = req => new URL('/ml/callback', req.url).origin + '/ml/callback';

const getJ = async (env, k) => (await env.AGOTADOS.get(k, { type: 'json' })) || null;
const putJ = (env, k, v, opts) => env.AGOTADOS.put(k, JSON.stringify(v), opts);

// ---------- Estado (bitácora corta de lo que pasó) ----------
async function anotar(env, cambios) {
  const e = (await getJ(env, K_ESTADO)) || { eventos: [] };
  Object.assign(e, cambios.campos || {});
  if (cambios.evento) e.eventos = [{ cuando: new Date().toISOString(), ...cambios.evento }, ...e.eventos].slice(0, 40);
  e.actualizado = new Date().toISOString();
  await putJ(env, K_ESTADO, e);
  return e;
}

// ---------- Permiso (OAuth) ----------
async function token(env) {
  const t = await getJ(env, K_TOKEN);
  if (!t) throw new Error('Mercado Libre sin conectar: falta abrir /ml/conectar');
  if (Date.now() < t.vence - 10 * 60e3) return t;
  const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: env.ML_APP_ID, client_secret: env.ML_SECRET, refresh_token: t.refresh_token });
  const r = await fetch(`${API}/oauth/token`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('No pude renovar el permiso de Mercado Libre: ' + (d.message || r.status));
  const n = { access_token: d.access_token, refresh_token: d.refresh_token || t.refresh_token, user_id: d.user_id || t.user_id, vence: Date.now() + (d.expires_in || 10800) * 1000 };
  await putJ(env, K_TOKEN, n);
  return n;
}

async function ml(env, method, path, body) {
  const t = await token(env);
  const r = await fetch(API + path, {
    method, headers: { Authorization: `Bearer ${t.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await r.text();
  let d = null; try { d = txt ? JSON.parse(txt) : null; } catch { d = txt; }
  return { ok: r.ok, status: r.status, data: d };
}

export async function conectar(req, env) {
  if (!mlConfigurado(env)) return html('Falta configurar la app de Mercado Libre (App ID y Secret Key).', 503);
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  await env.AGOTADOS.put(K_STATE + state, '1', { expirationTtl: 900 });
  const u = new URL(AUTH);
  u.search = new URLSearchParams({ response_type: 'code', client_id: env.ML_APP_ID, redirect_uri: redirectUri(req), state }).toString();
  return Response.redirect(u.toString(), 302);
}

export async function callback(req, env) {
  if (!mlConfigurado(env)) return html('Falta configurar la app de Mercado Libre.', 503);
  const url = new URL(req.url);
  const code = url.searchParams.get('code'), state = url.searchParams.get('state') || '';
  if (!code || !/^[a-f0-9]{32}$/.test(state) || !(await env.AGOTADOS.get(K_STATE + state))) return html('Enlace vencido o inválido. Vuelve a abrir /ml/conectar.', 400);
  await env.AGOTADOS.delete(K_STATE + state);
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: env.ML_APP_ID, client_secret: env.ML_SECRET, code, redirect_uri: redirectUri(req) });
  const r = await fetch(`${API}/oauth/token`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) return html('Mercado Libre no aceptó la autorización: ' + String(d.message || r.status).replace(/[<>]/g, ''), 400);
  const previo = await getJ(env, K_TOKEN);
  // Solo la cuenta que se conectó primero puede volver a conectarse.
  if (previo && previo.user_id && String(previo.user_id) !== String(d.user_id)) return html('Esta función ya está conectada a otra cuenta de Mercado Libre.', 403);
  await putJ(env, K_TOKEN, { access_token: d.access_token, refresh_token: d.refresh_token, user_id: d.user_id, vence: Date.now() + (d.expires_in || 10800) * 1000 });
  await anotar(env, { campos: { conectado: true, usuario_ml: d.user_id }, evento: { tipo: 'conexion', detalle: 'Cuenta de Mercado Libre conectada' } });
  return html('<h2>Listo</h2><p>Bisel Norte quedó conectado a Mercado Libre. Ya puedes cerrar esta pestaña.</p>');
}

// ---------- Publicar ----------
async function categoria(env, it) {
  if (it.categoria) return it.categoria;
  const q = encodeURIComponent(it.buscar_categoria || it.titulo);
  const r = await fetch(`${API}/sites/${SITE}/domain_discovery/search?limit=1&q=${q}`);
  const d = await r.json().catch(() => []);
  if (!Array.isArray(d) || !d[0] || !d[0].category_id) throw new Error('No encontré la categoría para ' + it.id);
  return d[0].category_id;
}

export function cuerpoItem(it, categoryId, origen, modeloUP) {
  const fotos = (it.fotos || []).map(f => ({ source: /^https:\/\//.test(f) ? f : origen + '/' + f.replace(/^\//, '') }));
  const b = {
    category_id: categoryId,
    price: it.precio,
    currency_id: 'COP',
    available_quantity: it.cantidad || 1,
    buying_mode: 'buy_it_now',
    listing_type_id: it.tipo || 'gold_pro',
    condition: 'new',
    pictures: fotos,
    attributes: Object.entries(it.atributos || {}).map(([id, value_name]) => ({ id, value_name: String(value_name) })),
  };
  if (it.garantia) b.sale_terms = [{ id: 'WARRANTY_TYPE', value_name: it.garantia_tipo || 'Garantía del vendedor' }, { id: 'WARRANTY_TIME', value_name: it.garantia }];
  if (modeloUP) b.family_name = it.familia || it.titulo; else b.title = it.titulo;
  return b;
}

const textoError = d => typeof d === 'string' ? d.slice(0, 400)
  : [d && d.message, ...((d && d.cause) || []).map(c => c.message || c.code)].filter(Boolean).join(' · ').slice(0, 600);

async function publicar(env, it, origen) {
  const cat = await categoria(env, it);
  // Primero el modelo clásico (con título); si Mercado Libre pide family_name, se usa el modelo nuevo.
  let up = false;
  let v = await ml(env, 'POST', '/items/validate', cuerpoItem(it, cat, origen, up));
  if (!v.ok && /family_name/i.test(JSON.stringify(v.data))) { up = true; v = await ml(env, 'POST', '/items/validate', cuerpoItem(it, cat, origen, up)); }
  if (!v.ok) throw new Error('Validación: ' + textoError(v.data));
  const r = await ml(env, 'POST', '/items', cuerpoItem(it, cat, origen, up));
  if (!r.ok || !r.data || !r.data.id) throw new Error('Publicación: ' + textoError(r.data));
  if (it.descripcion) {
    const dsc = await ml(env, 'POST', `/items/${r.data.id}/description`, { plain_text: it.descripcion });
    if (!dsc.ok) await anotar(env, { evento: { tipo: 'aviso', pieza: it.id, detalle: 'Publicada sin descripción: ' + textoError(dsc.data) } });
  }
  return { item: r.data.id, link: r.data.permalink || null, categoria: cat };
}

async function pausar(env, itemId) {
  const r = await ml(env, 'PUT', `/items/${itemId}`, { status: 'paused' });
  if (!r.ok) throw new Error('Pausa: ' + textoError(r.data));
}

// Lista de publicaciones de una pieza (acepta el formato viejo con un solo "item").
const itemsDe = m => [...new Set([...(m.items || []), ...(m.item ? [m.item] : [])])];

// Pausa todas las publicaciones activas de una pieza que aún no estén pausadas.
async function pausarTodas(env, pieza, m, motivo) {
  m.pausados = m.pausados || [];
  let hubo = false;
  for (const id of itemsDe(m)) {
    if (m.pausados.includes(id)) continue;
    try { await pausar(env, id); m.pausados.push(id); hubo = true; await anotar(env, { evento: { tipo: 'pausa', pieza, detalle: `${id}: ${motivo}` } }); }
    catch (e) {
      const prev = (await getJ(env, K_ESTADO)) || { eventos: [] };
      const det = `${id}: ${e.message}`;
      if (!prev.eventos.some(x => x.pieza === pieza && x.detalle === det)) await anotar(env, { evento: { tipo: 'error', pieza, detalle: det } });
    }
  }
  if (m.estado === 'active') { m.estado = 'paused'; m.pausada = new Date().toISOString(); hubo = true; }
  return hubo;
}

// Pausa en Mercado Libre las piezas indicadas (se llama al confirmarse un pago en la página).
export async function pausarPiezas(env, piezas) {
  if (!mlConfigurado(env) || !piezas || !piezas.length) return;
  const mapa = (await getJ(env, K_MAPA)) || {};
  let cambios = false;
  for (const p of piezas) {
    const m = mapa[p];
    if (!m || m.estado === 'vendida') continue;
    if (await pausarTodas(env, p, m, 'venta en la página')) cambios = true;
  }
  if (cambios) await putJ(env, K_MAPA, mapa);
}

// Busca las publicaciones activas de la cuenta que llevan este SKU (propias y copias de catálogo).
async function buscarPorSku(env, sku) {
  const t = await token(env);
  const r = await ml(env, 'GET', `/users/${t.user_id}/items/search?seller_sku=${encodeURIComponent(sku)}&status=active&limit=50`);
  if (!r.ok) throw new Error('Búsqueda por SKU ' + sku + ': ' + textoError(r.data));
  return (r.data && r.data.results) || [];
}

// Ciclo del cron: reconoce las publicaciones por SKU, publica lo aprobado y pausa lo agotado o lo marcado para pausar.
export async function sincronizar(env, agotadosIds) {
  if (!mlConfigurado(env)) return { omitido: 'sin configurar' };
  if (!(await getJ(env, K_TOKEN))) return { omitido: 'sin conectar' };
  const origen = env.SITE_ORIGIN;
  const r = await fetch(origen + '/ml/cola.json', { cf: { cacheTtl: 60 } });
  if (!r.ok) return { omitido: 'sin cola' };
  const cola = await r.json();
  const mapa = (await getJ(env, K_MAPA)) || {};
  const agot = new Set(agotadosIds || []);
  const exc = Object.fromEntries(Object.entries(cola.excepciones || {}).filter(([k, v]) => v && v.pieza));
  await putJ(env, 'ml_excepciones', exc);
  let cambios = false;
  for (const it of cola.items || []) {
    try {
      let m = mapa[it.id];
      // 1) Reconocer publicaciones: por SKU y, si la cola lo trae, por código item_ml.
      const sku = it.atributos && it.atributos.SELLER_SKU;
      const manuales = [].concat(it.item_ml || []);
      const propias = Object.entries(exc).filter(([, v]) => v.pieza === it.id).map(([k]) => k);
      // Las excepciones (SKU equivocado) van solo a la pieza que se indica en la cola.
      const halladas = [...manuales, ...propias, ...(sku ? await buscarPorSku(env, sku) : [])].filter(id => !exc[id] || exc[id].pieza === it.id);
      if (m) { const fuera = itemsDe(m).filter(id => exc[id] && exc[id].pieza !== it.id); if (fuera.length) { m.items = itemsDe(m).filter(id => !fuera.includes(id)); delete m.item; cambios = true; } }
      const nuevas = halladas.filter(id => !m || !itemsDe(m).includes(id));
      if (nuevas.length) {
        if (!m) m = mapa[it.id] = { items: [], estado: 'active', precio: it.precio };
        m.items = [...itemsDe(m), ...nuevas]; delete m.item;
        cambios = true;
        await anotar(env, { evento: { tipo: 'adoptada', pieza: it.id, detalle: nuevas.join(', ') + (sku ? ` (SKU ${sku})` : '') } });
      }
      // 2) Publicar lo aprobado que no exista todavía en Mercado Libre.
      if (!m && it.aprobado && !it.pausar && !agot.has(it.id)) {
        const p = await publicar(env, it, origen);
        mapa[it.id] = { items: [p.item], link: p.link, categoria: p.categoria, estado: 'active', publicada: new Date().toISOString(), precio: it.precio };
        cambios = true;
        await anotar(env, { evento: { tipo: 'publicada', pieza: it.id, detalle: `${p.item} · $${it.precio}` } });
        continue;
      }
      // 3) Pausar todas las publicaciones de una pieza agotada o marcada para pausar (incluye copias nuevas).
      if (m && m.estado !== 'vendida' && (it.pausar || agot.has(it.id))) {
        if (await pausarTodas(env, it.id, m, agot.has(it.id) ? 'pieza agotada' : 'pausa pedida en la cola')) cambios = true;
      } else if (m && m.estado === 'vendida' && agot.has(it.id)) {
        if (await pausarTodas(env, it.id, m, 'vendida en Mercado Libre')) cambios = true;
      }
    } catch (e) {
      // Cada error se anota una vez por cambio de texto, para no llenar la bitácora cada 15 minutos.
      const prev = (await getJ(env, K_ESTADO)) || { eventos: [] };
      if (!prev.eventos.some(x => x.pieza === it.id && x.detalle === e.message)) await anotar(env, { evento: { tipo: 'error', pieza: it.id, detalle: e.message } });
    }
  }
  if (cambios) await putJ(env, K_MAPA, mapa);
  return { ok: true };
}

// Aviso de Mercado Libre (venta). Se responde rápido y se procesa aparte.
export async function notificacion(req, env, ctx, marcarAgotadas) {
  let n; try { n = await req.json(); } catch { return new Response('json', { status: 400 }); }
  if (!mlConfigurado(env) || String(n.application_id) !== String(env.ML_APP_ID)) return new Response('ok');
  if (n.topic !== 'orders_v2' || !/^\/orders\/\d+$/.test(n.resource || '')) return new Response('ok');
  ctx.waitUntil((async () => {
    try {
      const t = await getJ(env, K_TOKEN);
      if (!t || String(t.user_id) !== String(n.user_id)) return;
      const o = await ml(env, 'GET', n.resource);
      if (!o.ok || !o.data || o.data.status !== 'paid') return;
      const mapa = (await getJ(env, K_MAPA)) || {};
      const porItem = Object.fromEntries(Object.entries(mapa).flatMap(([pieza, m]) => itemsDe(m).map(id => [id, pieza])));
      const exc = (await getJ(env, 'ml_excepciones')) || {};
      const dudosas = (o.data.order_items || []).map(x => x.item && x.item.id).filter(id => exc[id] && exc[id].confirmar_venta);
      if (dudosas.length) await anotar(env, { evento: { tipo: 'confirmar', detalle: `Venta en ${dudosas.join(', ')} (SKU equivocado): preguntar a Orlando si fue el 8927OB negro o el 8928OB azul. No se marcó ninguna pieza.` } });
      const piezas = (o.data.order_items || []).filter(x => !(x.item && dudosas.includes(x.item.id))).map(x => porItem[x.item && x.item.id]).filter(Boolean);
      if (!piezas.length) return;
      await marcarAgotadas(piezas, o.data.date_closed || o.data.date_created || new Date().toISOString());
      const vendidas = new Set((o.data.order_items || []).map(x => x.item && x.item.id));
      for (const p of piezas) { mapa[p].estado = 'vendida'; mapa[p].vendida = new Date().toISOString(); mapa[p].pausados = [...new Set([...(mapa[p].pausados || []), ...itemsDe(mapa[p]).filter(id => vendidas.has(id))])]; }
      await putJ(env, K_MAPA, mapa);
      await anotar(env, { evento: { tipo: 'venta', detalle: `Venta en Mercado Libre: ${piezas.join(', ')}` } });
    } catch (e) { await anotar(env, { evento: { tipo: 'error', detalle: 'Aviso de venta: ' + e.message } }); }
  })());
  return new Response('ok');
}

export async function estado(env) {
  if (!env.AGOTADOS) return jsonR({ error: 'Almacén sin conectar' }, 503);
  const t = await getJ(env, K_TOKEN);
  const e = (await getJ(env, K_ESTADO)) || { eventos: [] };
  return jsonR({
    app: env.ML_APP_ID ? 'configurada' : 'falta App ID', secreto: env.ML_SECRET ? 'presente' : 'falta',
    conectado: Boolean(t), usuario_ml: t ? t.user_id : null,
    publicaciones: (await getJ(env, K_MAPA)) || {}, eventos: e.eventos, actualizado: e.actualizado || null,
  });
}

// Copia del estado en la rama ml-estado del repositorio (solo si existe GH_TOKEN).
export async function guardarEnGitHub(env) {
  if (!env.GH_TOKEN || !env.AGOTADOS) return;
  const repo = env.GH_REPO || 'Orlandop23/biselnorte-web', ruta = 'ml/estado.json', rama = 'ml-estado';
  const contenido = JSON.stringify({ publicaciones: (await getJ(env, K_MAPA)) || {}, ...((await getJ(env, K_ESTADO)) || {}) }, null, 2);
  const ult = await env.AGOTADOS.get('ml_gh_ultimo');
  if (ult === contenido) return;
  const h = { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'biselnorte-pagos' };
  const base = `https://api.github.com/repos/${repo}`;
  let sha;
  const g = await fetch(`${base}/contents/${ruta}?ref=${rama}`, { headers: h });
  if (g.ok) sha = (await g.json()).sha;
  else if (g.status === 404) {
    const ref = await fetch(`${base}/git/ref/heads/${rama}`, { headers: h });
    if (ref.status === 404) {
      const main = await (await fetch(`${base}/git/ref/heads/main`, { headers: h })).json();
      await fetch(`${base}/git/refs`, { method: 'POST', headers: h, body: JSON.stringify({ ref: `refs/heads/${rama}`, sha: main.object.sha }) });
    }
  } else return;
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(contenido)));
  const p = await fetch(`${base}/contents/${ruta}`, { method: 'PUT', headers: h, body: JSON.stringify({ message: 'Estado de Mercado Libre', content: b64, branch: rama, sha }) });
  if (p.ok) await env.AGOTADOS.put('ml_gh_ultimo', contenido);
}
