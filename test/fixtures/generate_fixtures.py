"""
Generates Parquet test fixtures with pyarrow (dev-only dependency) plus expected values.
    pip install pyarrow
    python test/fixtures/generate_fixtures.py
"""
import datetime as dt, decimal, json, random
from pathlib import Path
import pyarrow as pa
import pyarrow.parquet as pq

random.seed(7)
HERE = Path(__file__).parent
N = 1000
names = ["alice", "bob", "carol", "dave", None, "erin", "frank"]
ids = list(range(1, N + 1))
rows = {
    "id": ids,
    "name": [names[i % len(names)] for i in range(N)],
    "amount": [None if i % 13 == 0 else round(random.uniform(-50, 900), 3) for i in range(N)],
    "qty": [i % 17 for i in range(N)],
    "active": [i % 3 != 0 for i in range(N)],
    "created": [dt.datetime(2024, 1, 1, tzinfo=dt.timezone.utc) + dt.timedelta(minutes=37 * i, milliseconds=i) for i in range(N)],
    "day": [dt.date(2024, 1, 1) + dt.timedelta(days=i % 90) for i in range(N)],
    "price": [decimal.Decimal(f"{(i * 7) % 10000}.{i % 100:02d}") for i in range(N)],
}
schema = pa.schema([
    pa.field("id", pa.int64(), nullable=False), pa.field("name", pa.string()), pa.field("amount", pa.float64()),
    pa.field("qty", pa.int32()), pa.field("active", pa.bool_()), pa.field("created", pa.timestamp("us", tz="UTC")),
    pa.field("day", pa.date32()), pa.field("price", pa.decimal128(10, 2)),
])
table = pa.Table.from_pydict(rows, schema=schema)

variants = {
    "snappy_v1.parquet": dict(compression="snappy", data_page_version="1.0", row_group_size=400),
    "gzip_v2.parquet": dict(compression="gzip", data_page_version="2.0", row_group_size=300),
    "zstd_v1.parquet": dict(compression="zstd", row_group_size=1000),
    "lz4raw_v2.parquet": dict(compression="lz4", data_page_version="2.0"),
    "brotli_plain.parquet": dict(compression="brotli", use_dictionary=False),
    "uncompressed_plain_v2.parquet": dict(compression="none", use_dictionary=False, data_page_version="2.0"),
}
for name, kw in variants.items():
    pq.write_table(table, HERE / name, **kw)

pq.write_table(pa.table({"ts": pa.array(rows["created"][:50], pa.timestamp("ns", tz="UTC")), "k": pa.array(range(50), pa.int32())}),
               HERE / "int96.parquet", use_deprecated_int96_timestamps=True)
nested = pa.table({"id": pa.array([1, 2, 3], pa.int32()), "tags": pa.array([[1, 2], [], None], pa.list_(pa.int32())),
                   "addr": pa.array([{"city": "Pune", "zip": "411001"}, None, {"city": "Austin", "zip": "73301"}], pa.struct([("city", pa.string()), ("zip", pa.string())]))})
pq.write_table(nested, HERE / "nested.parquet")

def ser(col, v):
    if v is None: return None
    if col == "created": return int(v.timestamp() * 1000)
    if col == "day": return v.isoformat()
    if col == "price": return float(v)
    return v

expected = {"rows": N, "first": [{c: ser(c, rows[c][i]) for c in rows} for i in range(0, N, 97)], "sampleIdx": list(range(0, N, 97)),
            "int96_first_ms": int(rows["created"][0].timestamp() * 1000)}
(HERE / "expected.json").write_text(json.dumps(expected, indent=1))

# user-facing sample
samples = HERE.parent.parent / "samples"
samples.mkdir(exist_ok=True)
regions = ["us-east-1", "eu-west-1", "ap-south-1", "us-west-2"]
status = ["DELIVERED", "SHIPPED", "PENDING", "CANCELLED", "RETURNED"]
M = 5000
orders = pa.table({
    "order_id": pa.array(range(100000, 100000 + M), pa.int64()),
    "customer_id": pa.array([random.randint(1, 800) for _ in range(M)], pa.int32()),
    "region": pa.array([random.choice(regions) for _ in range(M)]),
    "status": pa.array([random.choices(status, weights=[60, 20, 10, 6, 4])[0] for _ in range(M)]),
    "amount": pa.array([None if random.random() < 0.02 else round(random.lognormvariate(4, 0.8), 2) for _ in range(M)]),
    "discount_pct": pa.array([random.choice([0, 0, 0, 5, 10, 15]) for _ in range(M)], pa.int16()),
    "order_ts": pa.array([dt.datetime(2024, 6, 1, tzinfo=dt.timezone.utc) + dt.timedelta(seconds=random.randint(0, 86400 * 60)) for _ in range(M)], pa.timestamp("ms", tz="UTC")),
    "order_date": pa.array([dt.date(2024, 6, 1) + dt.timedelta(days=random.randint(0, 59)) for _ in range(M)], pa.date32()),
    "is_prime": pa.array([random.random() < 0.35 for _ in range(M)]),
})
pq.write_table(orders, samples / "orders.parquet", compression="snappy", row_group_size=2000)
print("fixtures written")
