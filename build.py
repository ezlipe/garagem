"""Baixa o catálogo semanal e gera catalog.json e details.json. Roda no GitHub Actions."""
import datetime, gzip, hashlib, html.parser, json, pathlib, re, sqlite3, tempfile, time, urllib.error, urllib.request, urllib.robotparser, zipfile

BASE = "https://github.com/SuatGulen/hw-catalog/releases/latest/download/"
MODEL = "https://argos-net.com/v1/translate-en_pb-1_9.argosmodel"  # inglês -> português do Brasil
CACHE = pathlib.Path("traducoes.json")
LOTS_URL = "https://164custom.com/hot-wheels/case-{}/{}.html"  # lista do que vem em cada caixa da mainline
LOTS_CACHE = pathlib.Path("lotes.json")
LETTERS = "ABCDEFGHJKLMNPQ"  # a Mattel não usa I nem O
SQL = """select r.uid,r.name,r.year,
 case when s.name like 'Mattel Brick Shop%' or r.name like '%Mattel Brick Shop%' then 'brick' else r.line end,
 r.release_type,r.color,r.toy_no,s.name,r.series_no,r.col_no,i.path,r.casting_id,k.designer,r.is_new_model
 from releases r left join series s on s.id=r.series_id left join castings k on k.id=r.casting_id
 left join images i on i.id=(select x.image_id from release_images x join images m on m.id=x.image_id
   where x.release_id=r.id and m.path is not null and x.role<>'gallery' order by (x.kind='card_back'),(x.role<>'primary'),x.ordinal limit 1)
 order by r.year desc,r.name,r.uid"""
WHEELS = {"3SP": "3 raios", "5SP": "5 raios", "7SP": "7 raios", "10SP": "10 raios", "RL": "Redline", "RR": "Real Riders (borracha)"}
COUNTRIES = {"malaysia": "Malásia", "thailand": "Tailândia", "china": "China", "hong kong": "Hong Kong", "hk": "Hong Kong",
             "indonesia": "Indonésia", "usa": "EUA", "us": "EUA", "u.s.a.": "EUA", "united states": "EUA", "vietnam": "Vietnã",
             "india": "Índia", "mexico": "México", "france": "França", "italy": "Itália"}


def base_type(v):
    v = v.strip().lower()
    if "zamac" in v: return ["ZAMAC"]
    out = []
    if re.search(r"pla[sc]?i?t|lastic|plasic", v): out.append("Plástico")
    if "metal?" not in v and re.search(r"\bmetal\b|diecast", v): out.append("Metal")
    if "resin" in v: out.append("Resina")
    return out


def country(v):
    # a coluna da wiki às vezes vem deslocada (números, texto solto): só passam países conhecidos
    return [COUNTRIES[p] for p in re.split(r"\s*(?:/|,|&|\bor\b|\band\b)\s*", v.strip().lower()) if p in COUNTRIES]


def wheel(v):
    v = v.strip()
    return [f"{WHEELS[v]} ({v})" if v in WHEELS else v] if v else []


def tire(line, kind, year, wheels):
    """A fonte não tem campo de pneu. Regra conferida nos dados: em mainline só o STH usa borracha;
    antes de 2013 houve exceções, marcadas no código da roda (RR). Nas outras linhas vale o código."""
    if line == "mainline" and kind == "sth": rubber = True
    elif line == "mainline" and (year or 0) >= 2013: rubber = False
    else: rubber = bool(re.search(r"RR|real ?rider|rubber", wheels, re.I))
    if rubber: return "Borracha (Real Riders)"
    return "Plástico" if wheels or line == "mainline" else ""


def mark_shared(rows):
    """Acrescenta 1 quando a mesma foto serve a lançamentos de cores diferentes (a wiki repete imagens)."""
    colors = {}
    for r in rows:
        if r[10]: colors.setdefault(r[10], set()).add((r[5] or "").strip().lower())
    return [(*r, int(len(colors.get(r[10], ())) > 1)) for r in rows]


assert tire("mainline", "sth", 2025, "5SP") == tire("premium", "normal", 2025, "Gray RR10SPM") == tire("mainline", "th", 2007, "RR5SP") == "Borracha (Real Riders)"
assert tire("mainline", "normal", 2026, "RR") == tire("mainline", "normal", 2020, "") == tire("premium", "normal", 2020, "5SP") == "Plástico"
assert tire("premium", "normal", 2020, "") == ""
_p = [("", "", 0, "", "", c, "", "", 0, 0, i) for c, i in (("White", "a"), ("ZAMAC", "a"), ("Red", "b"), ("red", "b"), ("Red", None))]
assert [r[-1] for r in mark_shared(_p)] == [1, 1, 0, 0, 0]
assert base_type("Plasitc") == ["Plástico"] and base_type("Unpainted Metal") == ["Metal"] and base_type("Black") == []
assert country("Malaysia or China") == ["Malásia", "China"] and country("50") == []
assert wheel("5SP") == ["5 raios (5SP)"] and wheel("PR5") == ["PR5"] and wheel("") == []


def get(url, timeout=300):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "garagem-build"}), timeout=timeout) as r:
        return r.read()


def translate(texts):
    """Devolve {original: tradução}. Traduz só o que ainda não está no cache."""
    done = json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() else {}
    todo = sorted({t for t in texts if t not in done})
    if todo:
        import ctranslate2, sentencepiece
        folder = pathlib.Path(tempfile.mkdtemp())
        (folder / "m.zip").write_bytes(get(MODEL))
        zipfile.ZipFile(folder / "m.zip").extractall(folder)
        root = next(folder.rglob("sentencepiece.model")).parent
        sp = sentencepiece.SentencePieceProcessor(model_file=str(root / "sentencepiece.model"))
        model = ctranslate2.Translator(str(root / "model"), compute_type="int8")
        parts = [re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"'])", t.strip()) for t in todo]
        sentences = [s for p in parts for s in p]
        out = iter(model.translate_batch([sp.encode(s, out_type=str) for s in sentences], beam_size=2,
                                         max_batch_size=2048, batch_type="tokens", max_decoding_length=400))
        for text, p in zip(todo, parts):
            done[text] = " ".join(sp.decode(next(out).hypotheses[0]).replace("▁", " ").strip() for _ in p)
        CACHE.write_text(json.dumps(done, ensure_ascii=False), encoding="utf-8")
        print(f"::notice title=Tradução::{len(todo)} textos novos. Exemplo: {todo[0][:300]} => {done[todo[0]][:300]}")
    return done


class Cells(html.parser.HTMLParser):
    """Junta os códigos de produto que aparecem em células de tabela."""
    def __init__(self):
        super().__init__(); self.codes, self.cell = set(), None

    def handle_starttag(self, tag, attrs):
        if tag == "td": self.cell = ""

    def handle_endtag(self, tag):
        if tag == "td" and self.cell is not None:
            if re.fullmatch(r"[A-Z]{3}\d{2}", self.cell.strip()): self.codes.add(self.cell.strip())
            self.cell = None

    def handle_data(self, data):
        if self.cell is not None: self.cell += data


def codes(page):
    p = Cells(); p.feed(page); return sorted(p.codes)


assert codes("<table><tr><td><a href=x>JJZ05</a></td><td> 89 </td><td>ZAMAC</td></tr></table><p>JJK95</p>") == ["JJZ05"]


def lots(today):
    """{ano: {letra: [códigos]}}. Anos antigos não mudam e ficam no cache."""
    done = json.loads(LOTS_CACHE.read_text()) if LOTS_CACHE.exists() else {}
    robots = urllib.robotparser.RobotFileParser()
    robots.parse(get("https://164custom.com/robots.txt", 30).decode("utf-8", "replace").splitlines())
    for year in range(2018, today.year + 2):
        if year < today.year - 1 and str(year) in done: continue
        found = dict(done.get(str(year), {}))
        for letter in LETTERS:
            url = LOTS_URL.format(letter.lower(), year)
            if not robots.can_fetch("garagem-build", url): raise PermissionError("robots.txt não permite " + url)
            time.sleep(.3)
            try:
                page = codes(get(url, 30).decode("utf-8", "replace"))
            except urllib.error.HTTPError as e:
                if e.code != 404: raise
                page = []
            if page: found[letter] = page
            elif letter == "B" and not found: break  # ano sem listas
        done[str(year)] = found
    LOTS_CACHE.write_text(json.dumps(done))
    return done


def add_lots(rows, by_year):
    """Acrescenta as letras dos lotes (ex.: "HJ") aos lançamentos mainline daquele ano."""
    letters = {}
    for year, cases in by_year.items():
        for letter, found in sorted(cases.items()):
            for code in found: letters[int(year), code] = letters.get((int(year), code), "") + letter
    return [(*r, letters.get((r[2], r[6]), "") if r[3] == "mainline" else "") for r in rows]


assert [r[-1] for r in add_lots([("", "", 2026, "mainline", "", "", "JJZ05"), ("", "", 2025, "mainline", "", "", "JJZ05")],
                                {"2026": {"J": ["JJZ05"], "H": ["JJZ05"]}})] == ["HJ", ""]


def details(db):
    debut = {}  # primeira versão do molde: o código de estreia; sem ele, a marcada como "new model"
    for cid, uid in db.execute("""select r.casting_id,r.uid from releases r join castings k on k.id=r.casting_id
            where r.toy_no=k.debut_toy_no or r.is_new_model=1
            order by (r.toy_no is k.debut_toy_no) desc, r.year, r.uid"""):
        debut.setdefault(cid, uid)
    castings = db.execute("select id,description,wiki_title from castings").fetchall()
    try:
        pt = translate([d for _, d, _ in castings if d])
    except Exception as e:  # sem tradutor o site publica assim mesmo, com o texto em inglês
        print(f"::warning title=Tradução falhou::{type(e).__name__}: {e}")
        pt = {}
    c = {cid: [debut.get(cid), pt.get(d, d or ""), title, int(d in pt)] for cid, d, title in castings}
    v = {}
    for uid, *values in db.execute("""select r.uid,v.base_type,v.wheel_type,v.country from variations v
            join releases r on r.id=v.release_id order by r.uid,v.ordinal"""):
        row = v.setdefault(uid, [[], [], []])
        for found, clean, raw in zip(row, (base_type, wheel, country), values):
            found += [x for x in clean(raw or "") if x not in found]
    wheels = {}
    for uid, w in db.execute("select r.uid,v.wheel_type from variations v join releases r on r.id=v.release_id"):
        wheels[uid] = wheels.get(uid, "") + " " + (w or "").strip()
    v = {uid: [" / ".join(x) for x in row] + [""] for uid, row in v.items()}
    for uid, line, kind, year in db.execute("select uid,line,release_type,year from releases"):
        t = tire(line, kind, year, wheels.get(uid, "").strip())
        if t: v.setdefault(uid, ["", "", "", ""])[3] = t
    return {"c": c, "v": {uid: row for uid, row in v.items() if any(row)}}


def save(name, data):
    pathlib.Path(name).write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


manifest = json.loads(get(BASE + "manifest.json"))
packed = get(BASE + "catalog.sqlite.gz")
assert hashlib.sha256(packed).hexdigest() == manifest["sha256"], "arquivo corrompido"
with tempfile.NamedTemporaryFile(delete=False) as f:
    f.write(gzip.decompress(packed))
db = sqlite3.connect(f.name)
rows = mark_shared(db.execute(SQL).fetchall())
assert len(rows) > 40000 and len({r[0] for r in rows}) == len(rows), "catálogo incompleto"
try:
    by_year = lots(datetime.date.today())
except Exception as e:  # sem as listas o site publica assim mesmo, com o que houver no cache
    print(f"::warning title=Lotes falharam::{type(e).__name__}: {e}")
    by_year = json.loads(LOTS_CACHE.read_text()) if LOTS_CACHE.exists() else {}
rows = add_lots(rows, by_year)
for year, cases in sorted(by_year.items()):
    mine = [r for r in rows if r[2] == int(year) and r[-1]]
    listed = {c for found in cases.values() for c in found}
    print(f"::notice title=Lotes {year}::{len(cases)} lotes, {len(listed)} códigos, {len(mine)} no catálogo, "
          f"{sum(r[4] == 'th' for r in mine)} TH, {sum(r[4] == 'sth' for r in mine)} STH")
alias = dict(db.execute("select old_uid,new_uid from release_aliases"))
save("catalog.json", {"v": manifest["version"], "r": rows, "alias": alias})
save("details.json", details(db))
print(len(rows), "lançamentos")
