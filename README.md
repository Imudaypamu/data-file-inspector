# ◫ Data File Inspector

![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.85-007ACC?logo=visualstudiocode) ![License](https://img.shields.io/badge/license-MIT-green) ![Dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen) ![Parquet](https://img.shields.io/badge/Apache%20Parquet-native%20reader-50ABF1)

**Data File Inspector opens Parquet, CSV, TSV, JSON and JSON Lines files as interactive dashboards inside VS Code.** You get a data grid, automatic column profiling, data-quality checks and a look inside the Parquet file (row groups, codecs, encodings, statistics). One click turns a file's schema into PySpark or Athena code.

> Double-click `part-00000.snappy.parquet` and see the data, the schema, null rates, distributions, and whether your row groups are too small. No Python, no Spark, no pip install.

---

## Features

### 🧬 Native Parquet reader (no dependencies)
- A pure-JavaScript Parquet implementation: Thrift footer, schema, logical and converted types, statistics and key-value metadata.
- Decodes data pages **v1 and v2** with **PLAIN, PLAIN_DICTIONARY, RLE_DICTIONARY and RLE** encodings.
- Codecs: **SNAPPY, GZIP, BROTLI, LZ4_RAW, UNCOMPRESSED**, plus **ZSTD** where the VS Code runtime supports it.
- Types: int32/64, float, double, boolean, string/binary, **decimal**, **date**, **timestamp (millis/micros/nanos)**, legacy **INT96** (Spark/Hive), UUID and JSON.
- Reads **only the byte ranges it needs** (footer plus the first row groups), so multi-GB files open instantly.
- Nested columns (lists, maps, structs) appear in the schema and metadata.
- Tested byte-for-byte against pyarrow-written files.

### 📊 Dashboard
| Tab | What you get |
|---|---|
| **Data** | Sortable, searchable, paginated grid. Nulls are highlighted. |
| **Column profiles** | One card per column: type, completeness bar, distinct count, min/max, mean ± σ, median, **histogram** (numeric) or **top values** (categorical), quality flags |
| **Schema** | Column types, physical types, nullability, missing %, distinct count, **candidate keys**, matching Spark types |
| **Quality** | Missing-value hotspots, constant columns, leading/trailing whitespace, values differing only by case (`India` vs `india `), duplicate rows, unique keys |
| **Parquet internals** | Writer, version, row-group sizes, compression ratio per column, codecs and encodings, chunk-level null counts and min/max statistics, key-value metadata (Spark schema, pandas metadata). Includes **layout advice** for small row groups, small files and uncompressed columns. |

### ⚙️ Code generation
- **PySpark schema**: a ready-to-use `StructType` with an `spark.read.schema(...)` reader for the right format and options.
- **Athena / Glue `CREATE EXTERNAL TABLE`** with the right SerDe (Parquet, JSON or delimited text, with header skipping).
- **Export** the loaded rows as CSV or JSON.

### 📄 CSV / JSON smarts
- RFC 4180 CSV with quoted newlines and escaped quotes, plus delimiter auto-detection (`,` `;` `\t` `|`) and header detection.
- JSON arrays, objects wrapping an array, and **JSON Lines** (bad lines are skipped). Nested objects are flattened to dot paths, the way Spark names struct fields.
- Type inference: int, bigint, double, boolean, date, timestamp or string.

---

## Usage
- **Parquet**: double-click any `.parquet` file. The inspector is its default editor.
- **CSV / TSV / JSON / JSONL**: right-click → **Open in Data Inspector**, use the table icon in the editor title bar, or **Reopen Editor With… → Data File Inspector**.
- Try it: **Data Inspector: Open Sample Parquet File** (5,000 orders), or open [`samples/customers.csv`](samples/customers.csv) / [`samples/clickstream.jsonl`](samples/clickstream.jsonl).

## Settings
| Setting | Default | Description |
|---|---|---|
| `dataInspector.maxRows` | `20000` | Rows loaded and profiled per file |
| `dataInspector.gridRows` | `5000` | Rows sent to the grid |
| `dataInspector.maxFileSizeMB` | `512` | Largest CSV/JSON file to read. Parquet only reads what it needs. |

## Limitations
- Nested Parquet columns are listed but not previewed. DELTA_* and BYTE_STREAM_SPLIT encodings and LZO are reported as "not supported for preview". Metadata is still shown.
- Encrypted Parquet files are not supported.

## Privacy
Files are read locally. Nothing is uploaded.

<!-- common:start -->
## Installation

**From a release (recommended)**

1. Download `data-file-inspector-x.y.z.vsix` from the [Releases](https://github.com/Imudaypamu/data-file-inspector/releases) page.
2. In VS Code, open the Extensions view → `⋯` menu → **Install from VSIX…** and pick the file.
   Or from a terminal: `code --install-extension data-file-inspector-1.0.0.vsix`

**From source**

```bash
git clone https://github.com/Imudaypamu/data-file-inspector.git
cd data-file-inspector
code .        # then press F5 to launch an Extension Development Host
```

The extension is written in plain JavaScript with **zero runtime dependencies**. There's no `npm install` and no build step.

## Development

| Task | Command |
|---|---|
| Run unit tests | `node test/run.js` (or `npm test`) |
| Debug the extension | Open the folder in VS Code and press **F5** |
| Build a `.vsix` | `npx @vscode/vsce package` |
| Publish to the Marketplace | `npx @vscode/vsce publish` (requires a publisher + PAT) |

Project layout:

```
extension.js      # activation, commands, providers
lib/              # analysis engine (unit-tested, no VS Code dependency) + webview helper
media/            # dashboard UI: app.js, ui.css and charts.js (self-contained SVG charts, no CDN)
samples/          # example inputs to try the extension instantly
test/             # zero-dependency unit tests
```

## Branching model

| Branch | Purpose |
|---|---|
| `main` | Stable, released code. Every commit is tagged and shippable. |
| `develop` | Integration branch. Feature branches merge here first. |
| `release` | Release staging: version bumps, changelog and final QA before merging into `main`. |

Workflow: `feature/*` → `develop` → `release` → `main` (tagged `vX.Y.Z`).

## License

[MIT](LICENSE) © Imudaypamu
<!-- common:end -->
