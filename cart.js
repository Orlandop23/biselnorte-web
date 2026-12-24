// Carrito de Bisel Norte. Lee la lista de precios de catalog.json; la función
// de pago vuelve a calcular el total, así que el precio no depende del navegador.
window.BNCart = (() => {
  const KEY = 'bn_cart';
  let cat = null, cfg = {};
  const fmt = n => '$' + n.toLocaleString('es-CO').replace(/,/g, '.');
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
  const save = ids => { localStorage.setItem(KEY, JSON.stringify(ids)); paint(); };
  const find = id => cat.items.find(i => i.id === id) || cat.combos.find(c => c.id === id);
  const parts = id => { const c = cat.combos.find(x => x.id === id); return c ? c.componentes : [id]; };
  const status = id => {
    const x = find(id); if (!x) return 'no';
    const comps = parts(id).map(p => cat.items.find(i => i.id === p));
    if (!comps.every(i => i && i.estado === 'd')) return 'no';
    const envio = cat.envio && Number.isInteger(cat.envio.precio) ? cat.envio.precio : 0;
    if (cat.tope_por_pago && x.precio + envio > cat.tope_por_pago) return 'tope';
    return 'ok';
  };
  const conflict = (ids, id) => {
    const used = new Set(ids.flatMap(parts));
    return parts(id).some(p => used.has(p));
  };
  const totals = ids => {
    const sub = ids.reduce((s, id) => s + (find(id)?.precio || 0), 0);
    const envio = cat.envio && Number.isInteger(cat.envio.precio) ? cat.envio.precio : null;
    return { sub, envio, total: sub + (envio || 0) };
  };

  function toggle(id) {
    const ids = load();
    if (ids.includes(id)) return save(ids.filter(x => x !== id));
    if (conflict(ids, id)) { open(`«${find(id).nombre}» repite un reloj que ya tienes en el carrito. Si quieres los dos, escríbenos por WhatsApp.`); return; }
    const t = totals([...ids, id]);
    if (cat.tope_por_pago && t.total > cat.tope_por_pago) { open(`Con «${find(id).nombre}» el total pasaría de ${fmt(cat.tope_por_pago)}, el máximo por pago en línea. Paga primero lo que tienes o escríbenos por WhatsApp.`); return; }
    save([...ids, id]);
  }

  function paint() {
    const ids = load();
    document.querySelectorAll('[data-count]').forEach(e => e.textContent = ids.length);
    document.querySelectorAll('button[data-add]').forEach(b => {
      const on = ids.includes(b.dataset.add);
      b.setAttribute('aria-pressed', on);
      b.textContent = on ? 'En el carrito ✓' : 'Agregar al carrito';
    });
    const dlg = document.getElementById('cart'); if (dlg && dlg.open) draw();
  }

  function draw(note) {
    const ids = load(), t = totals(ids), b = document.getElementById('cartBody');
    if (!ids.length) { b.innerHTML = `${note ? `<p class="msg">${note}</p>` : ''}<p>Tu carrito está vacío.</p>`; return; }
    const ready = !!cfg.pagos;
    b.innerHTML = `${note ? `<p class="msg">${note}</p>` : ''}
<ul>${ids.map(id => { const x = find(id); const img = (cfg.img || 'img/') + id + '.jpg';
      return `<li><img src="${img}" alt=""><div><b>${x.nombre}</b><span>${fmt(x.precio)}</span></div><button type="button" data-rm="${id}">Quitar</button></li>`; }).join('')}</ul>
<div class="sum"><span>Subtotal</span><span>${fmt(t.sub)}</span>
<span>Envío</span><span>${t.envio === null ? 'Por definir' : t.envio === 0 ? 'Gratis' : fmt(t.envio)}</span>
<span class="tot">Total</span><span class="tot">${fmt(t.total)}</span></div>
${cat.envio && cat.envio.texto ? `<p class="safe">${cat.envio.texto}</p>` : ''}
<form id="payForm" novalidate>
<label>Nombre completo<input name="nombre" autocomplete="name" required maxlength="80"></label>
<label>Correo<input name="email" type="email" autocomplete="email" required maxlength="120"></label>
<label>Celular<input name="celular" type="tel" inputmode="numeric" autocomplete="tel-national" required maxlength="15" placeholder="3001234567"></label>
<label>Dirección de entrega<input name="direccion" autocomplete="street-address" required maxlength="120"></label>
${cat.envio && cat.envio.ciudad ? `<label>Ciudad<input name="ciudad" value="${cat.envio.ciudad}" readonly></label>` : `<label>Ciudad<input name="ciudad" autocomplete="address-level2" required maxlength="60"></label>
<label>Departamento<input name="departamento" autocomplete="address-level1" maxlength="60"></label>`}
<label class="chk"><input type="checkbox" name="ok" required><span>Acepto la ${cfg.terminos ? `<a href="${cfg.terminos}" target="_blank" rel="noopener">política de tratamiento de datos</a>` : 'política de tratamiento de datos'} para procesar y entregar mi pedido.</span></label>
<p class="msg err" id="payErr" hidden></p>
<button class="btn pay" type="submit" ${ready ? '' : 'disabled'}>${ready ? 'Pagar ' + fmt(t.total) + ' con Wompi' : 'El pago en línea se activa pronto'}</button>
<p class="safe">Pagas en la página segura de Wompi con tarjeta, PSE o Nequi.</p>
</form>`;
    b.querySelectorAll('[data-rm]').forEach(x => x.onclick = () => save(load().filter(i => i !== x.dataset.rm)));
    const f = document.getElementById('payForm'); f.onsubmit = e => { e.preventDefault(); pay(f); };
  }

  async function pay(f) {
    const err = document.getElementById('payErr'), btn = f.querySelector('.pay');
    const d = Object.fromEntries(new FormData(f));
    const bad = !d.nombre.trim() ? 'tu nombre' : !/^\S+@\S+\.\S+$/.test(d.email) ? 'un correo válido' :
      d.celular.replace(/\D/g, '').length < 10 ? 'un celular de 10 dígitos' : !d.direccion.trim() ? 'la dirección' :
      !d.ciudad.trim() ? 'la ciudad' : !d.ok ? 'aceptar los términos' : '';
    if (bad) { err.textContent = 'Falta ' + bad + '.'; err.hidden = false; return; }
    err.hidden = true; btn.disabled = true; btn.textContent = 'Abriendo Wompi…';
    try {
      const r = await fetch(cfg.pagos + '/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: load(), cliente: d }) });
      const j = await r.json();
      if (!r.ok || !j.url) throw new Error(j.error || 'No se pudo iniciar el pago');
      localStorage.setItem('bn_last', JSON.stringify({ ref: j.reference, items: j.lines, total: j.total }));
      location.href = j.url;
    } catch (e) {
      err.textContent = e.message + '. Inténtalo de nuevo o escríbenos por WhatsApp.'; err.hidden = false;
      btn.disabled = false; btn.textContent = 'Pagar con Wompi';
    }
  }

  function open(note) { const d = document.getElementById('cart'); draw(note); if (!d.open) d.showModal(); }

  function init(catalog, options) {
    cat = catalog; cfg = options || {};
    // Quita del carrito lo que ya no se puede pagar en línea (cambio de estado o precio).
    const ids = load().filter(id => status(id) === 'ok'); localStorage.setItem(KEY, JSON.stringify(ids));
    document.addEventListener('click', e => {
      const a = e.target.closest('button[data-add]'); if (a) toggle(a.dataset.add);
      if (e.target.closest('[data-open-cart]')) open();
    });
    const d = document.getElementById('cart');
    d.querySelector('.x').onclick = () => d.close();
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
    paint();
  }
  return { init, status, paint, fmt, clear: () => save([]) };
})();
