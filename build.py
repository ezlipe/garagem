"""Baixa o catálogo semanal e gera catalog.json. Roda no GitHub Actions."""
import gzip, hashlib, json, sqlite3, sys, tempfile, urllib.request

BASE = "https://github.com/SuatGulen/hw-catalog/releases/latest/download/"
SQL = """select r.uid,r.name,r.year,
 case when s.name like 'Mattel Brick Shop%' or r.name like '%Mattel Brick Shop%' then 'brick' else r.line end,
 r.release_type,r.color,r.toy_no,s.name,r.series_no,r.col_no,i.path
 from releases r left join series s on s.id=r.series_id
 left join images i on i.id=(select x.image_id from release_images x join images m on m.id=x.image_id
   where x.release_id=r.id and m.path is not null order by (x.kind='card_back'),(x.role<>'primary'),x.ordinal limit 1)
 order by r.year desc,r.name,r.uid"""

def get(name):
    with urllib.request.urlopen(BASE + name, timeout=120) as r:
        return r.read()

manifest = json.loads(get("manifest.json"))
packed = get("catalog.sqlite.gz")
assert hashlib.sha256(packed).hexdigest() == manifest["sha256"], "arquivo corrompido"
with tempfile.NamedTemporaryFile(delete=False) as f:
    f.write(gzip.decompress(packed))
db = sqlite3.connect(f.name)
rows = db.execute(SQL).fetchall()
assert len(rows) > 40000 and len({r[0] for r in rows}) == len(rows), "catálogo incompleto"
alias = dict(db.execute("select old_uid,new_uid from release_aliases"))
with open("catalog.json", "w", encoding="utf-8") as out:
    json.dump({"v": manifest["version"], "r": rows, "alias": alias}, out, ensure_ascii=False, separators=(",", ":"))
print(len(rows), "lançamentos")
