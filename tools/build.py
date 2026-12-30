#!/usr/bin/env python3
"""Genera desde catalog.json el contenido que leen los buscadores y la IA:
- catálogo y combos escritos en index.html (la página los vuelve a pintar con JS),
- datos estructurados (JSON-LD) en index.html,
- sitemap.xml.
Correr después de cada cambio en catalog.json:  python3 tools/build.py
"""
import json, re, html, datetime, pathlib
R = pathlib.Path(__file__).resolve().parent.parent
SITE = 'https://biselnorte.ozdtechnologies.com/'
WA = 'https://wa.me/573108226054'
cat = json.loads((R / 'catalog.json').read_text(encoding='utf-8'))
items = sorted(cat['items'], key=lambda x: -x['precio'])
ST = {'d': ('Disponible', ''), 'p': ('Preventa', 'pre'), 'b': ('Bajo pedido', 'ped')}
AV = {'d': 'https://schema.org/InStock', 'p': 'https://schema.org/PreOrder', 'b': 'https://schema.org/BackOrder'}
NOTE = 'Piezas de alta demanda: comunícate con la tienda para consultar disponibilidad.'
e = lambda s: html.escape(str(s), quote=True)
fmt = lambda n: '$' + f'{n:,}'.replace(',', '.')
wa = lambda t: WA + '?text=' + __import__('urllib.parse').parse.quote(t)
alt = lambda x: f"{x['nombre']}, {x['spec'].split(' · Llega')[0].replace(' · ', ', ')}"

def card(x):
    tag, cls = ST[x['estado']]
    nota = f'<span class="note">{e(x["nota"])}</span>' if x.get('nota') else ''
    ped = f'<span class="note">{NOTE}</span>' if x['estado'] == 'b' else ''
    return (f'<article class="card"><div class="im"><img src="img/{x["id"]}.jpg" alt="{e(alt(x))}" loading="lazy" width="640" height="640">'
            f'<span class="tag {cls}">{tag}</span></div><div class="in"><span class="line">{e(x["linea"])}</span>'
            f'<h3>{e(x["nombre"])}</h3><span class="spec">{e(x["spec"])}</span>{nota}{ped}<span class="pr">{fmt(x["precio"])}</span>'
            f'<a class="wa" href="{e(wa("Hola, me interesa " + x["nombre"]))}">Consultar por WhatsApp →</a></div></article>')

def combo(c):
    return (f'<article class="combo"><img src="img/{c["id"]}.jpg" alt="Combo {e(c["nombre"])}: {e(c["desc"])}" loading="lazy" width="640" height="640">'
            f'<div class="in"><h3>{e(c["nombre"])}</h3><span class="was">{fmt(c["antes"])}</span><span class="now">{fmt(c["precio"])}</span>'
            f'<p>{e(c["desc"])}</p><a class="btn" href="{e(wa("Hola, me interesa el combo " + c["nombre"]))}">Lo quiero</a></div></article>')

store = {
    '@type': 'Store', '@id': SITE + '#tienda', 'name': 'Bisel Norte',
    'description': 'Relojería en Cartagena: relojes Invicta automáticos, ediciones de colaboración bajo pedido y las líneas Nórdica y Persa. Precios visibles, pago en línea y atención por WhatsApp.',
    'url': SITE, 'image': SITE + 'img/og.jpg', 'logo': SITE + 'img/icon-512.png',
    'telephone': '+57 310 822 6054', 'email': 'ventas@biselnorte.ozdtechnologies.com',
    'priceRange': '$49.900 - $4.899.000', 'currenciesAccepted': 'COP',
    'address': {'@type': 'PostalAddress', 'addressLocality': 'Cartagena', 'addressRegion': 'Bolívar', 'addressCountry': 'CO'},
    'areaServed': {'@type': 'City', 'name': 'Cartagena'},
    'sameAs': ['https://www.instagram.com/biselnorte'],
    'parentOrganization': {'@type': 'Organization', 'name': 'OZD Technologies', 'url': 'https://ozdtechnologies.com/'},
}
def offer(price, est):
    return {'@type': 'Offer', 'price': price, 'priceCurrency': 'COP', 'availability': AV[est],
            'url': SITE + '#coleccion', 'seller': {'@id': SITE + '#tienda'}}
prods = []
for x in items:
    p = {'@type': 'Product', 'name': x['nombre'], 'description': x['spec'] + ('. ' + x['nota'] if x.get('nota') else ''),
         'image': SITE + f'img/{x["id"]}.jpg', 'category': 'Relojes', 'offers': offer(x['precio'], x['estado'])}
    if x['linea'].split(' ·')[0] in ('Invicta', 'Bulova'):
        p['brand'] = {'@type': 'Brand', 'name': x['linea']}
    prods.append(p)
for c in cat['combos']:
    prods.append({'@type': 'Product', 'name': 'Combo ' + c['nombre'], 'description': c['desc'],
                  'image': SITE + f'img/{c["id"]}.jpg', 'category': 'Relojes', 'offers': offer(c['precio'], 'd')})
FAQ = [(q, a) for q, a in json.loads((R / 'tools' / 'faq.json').read_text(encoding='utf-8'))]
ld = {'@context': 'https://schema.org', '@graph': [
    store,
    {'@type': 'WebSite', '@id': SITE + '#web', 'url': SITE, 'name': 'Bisel Norte', 'inLanguage': 'es-CO', 'publisher': {'@id': SITE + '#tienda'}},
    {'@type': 'ItemList', 'name': 'Relojes de Bisel Norte', 'numberOfItems': len(prods),
     'itemListElement': [{'@type': 'ListItem', 'position': i + 1, 'item': p} for i, p in enumerate(prods)]},
    {'@type': 'FAQPage', 'mainEntity': [{'@type': 'Question', 'name': q, 'acceptedAnswer': {'@type': 'Answer', 'text': a}} for q, a in FAQ]},
]}
faq_html = ''.join(f'<details><summary>{e(q)}</summary><p>{e(a)}</p></details>' for q, a in FAQ)

idx = (R / 'index.html').read_text(encoding='utf-8')
def put(tag, content):
    global idx
    pat = re.compile(rf'(<!--{tag}-->).*?(<!--/{tag}-->)', re.S)
    assert pat.search(idx), tag
    idx = pat.sub(lambda m: m.group(1) + content + m.group(2), idx)
put('LD', '<script type="application/ld+json">' + json.dumps(ld, ensure_ascii=False).replace('</', '<\\/') + '</script>')
put('GRID', ''.join(card(x) for x in items))
put('COMBOS', ''.join(combo(c) for c in cat['combos']))
put('FAQ', faq_html)
(R / 'index.html').write_text(idx, encoding='utf-8')

hoy = datetime.date.today().isoformat()
(R / 'sitemap.xml').write_text(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    f'<url><loc>{SITE}</loc><lastmod>{hoy}</lastmod></url>\n'
    f'<url><loc>{SITE}politica-de-datos.html</loc><lastmod>{hoy}</lastmod></url>\n</urlset>\n', encoding='utf-8')
print('ok:', len(items), 'relojes,', len(cat['combos']), 'combos,', len(FAQ), 'preguntas')
