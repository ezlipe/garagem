"""Gera, na publicação: recent.json (primeira visita) e uma página por endereço, para o link abrir com prévia."""
import html, json, pathlib, re, sys

URL = "https://ezlipe.github.io/garagem/"
ROUTES = ["catalogo", "garagem", "escanear", "mercado", "vendidos", "editar-perfil", "carrinho", "pedidos", "admin"]
doc_id = lambda u: re.sub(r"[^\w.~:@+-]", "_", u, flags=re.A)  # igual ao docId do index.html


def stub(key, row):
    """Página mínima: robôs de prévia leem as etiquetas; o navegador segue para o app."""
    name, year, color, toy, series, img = row[1], row[2], row[5], row[6], row[7], row[10]
    title = html.escape(f"{name} ({year})" if year else name)
    desc = html.escape(" · ".join(str(v) for v in (series, color, toy) if v) or "Miniatura Hot Wheels")
    pic = html.escape(f"https://static.wikia.nocookie.net/hotwheels/images/{img}/revision/latest/scale-to-width-down/640" if img else URL + "og.png")
    return ('<!doctype html><html lang="pt-BR"><meta charset="utf-8">'
            f'<title>{title} · G164</title><meta name="description" content="{desc}">'
            f'<meta property="og:site_name" content="G164"><meta property="og:title" content="{title}">'
            f'<meta property="og:description" content="{desc}"><meta property="og:image" content="{pic}">'
            '<meta name="twitter:card" content="summary_large_image">'
            f'<script>location.replace("./?r={key}"+location.hash)</script>'
            '<noscript><a href="./">G164</a></noscript></html>')


def main(site):
    cat = json.loads((site / "catalog.json").read_text(encoding="utf-8"))
    recent = [r for r in cat["r"] if (r[2] or 0) >= 2024]
    (site / "recent.json").write_text(json.dumps({**cat, "r": recent}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    index = (site / "index.html").read_text(encoding="utf-8")
    for route in ROUTES:
        (site / f"{route}.html").write_text(index, encoding="utf-8")
    rows = {doc_id(r[0]): r for r in cat["r"]}
    for old, new in cat.get("alias", {}).items():  # links antigos continuam abrindo
        if doc_id(new) in rows:
            rows.setdefault(doc_id(old), rows[doc_id(new)])
    taken = set(ROUTES) | {"index", "404"}
    n = 0
    for key, row in rows.items():
        if key in taken or key.startswith(".") or len(key) > 150:
            continue
        (site / f"{key}.html").write_text(stub(key, row), encoding="utf-8")
        n += 1
    print(f"{len(recent)} recentes, {len(ROUTES)} seções, {n} miniaturas")


# autoteste: nome com aspas e sinais não escapa das etiquetas
_t = stub("A-1", ["A-1", '"><script>x</script>', 2025, "", "", "Red", "A1", "S", 0, 0, ""])
assert "<script>x" not in _t and 'location.replace("./?r=A-1"' in _t

if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]))
