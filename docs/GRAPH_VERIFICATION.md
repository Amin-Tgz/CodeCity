# Include, dependency, and call graph verification

## C++ reproduction

The original scanner recognized includes and created class buildings, but put
include edges between file modules. It did not emit C++ inheritance, type-use,
or function-call relationships. A class could therefore have an empty
neighborhood even when its header was connected. The original resolver also
looked up compilation flags by source file, leaving nested headers without
the translation unit's search paths. It collapsed repeated include text before
distinguishing quoted from angle-bracket lookups.

`tests/feedback.test.cjs` exercises those cases with known endpoints. It also
checks a C callback with an unknown destination, same-arity C++ overloads,
Go package calls and type use, Python inheritance and method calls, and a Rust
method reached through an imported type. `tests/e2e_playwright.mjs` exercises
changing the main city's buildings and streets with the top-bar toggle,
selecting a method, and posting the call site's file and line to the editor
endpoint.

## Public repository matrix

Clone each tag into an ignored directory. The scanner reads source and project
manifests. It does not build the checkouts or install their project dependencies.

| Profile | Language | Repository | Tag | Smoke check |
| --- | --- | --- | --- | --- |
| `cobra` | Go | [spf13/cobra](https://github.com/spf13/cobra) | `v1.9.1` | `doc` imports Cobra and `GenMarkdownTree` calls `GenMarkdownTreeCustom` |
| `ripgrep` | Rust | [BurntSushi/ripgrep](https://github.com/BurntSushi/ripgrep) | `14.1.1` | The `searcher.search_path` call reaches its method |
| `click` | Python | [pallets/click](https://github.com/pallets/click) | `8.1.8` | `core` imports `types`, and `Group` and `MultiCommand` have their declared bases |
| `fmt` | C++ | [fmtlib/fmt](https://github.com/fmtlib/fmt) | `11.1.4` | `format.h` includes `base.h`, and `basic_memory_buffer` inherits from `detail::buffer` |
| `libuv` | C | [libuv/libuv](https://github.com/libuv/libuv) | `v1.50.0` | The Unix `uv_run` calls `uv__run_timers` in `src/timer.c` |

```bash
git clone --depth 1 --branch v1.9.1 https://github.com/spf13/cobra.git output/research/projects/cobra
git clone --depth 1 --branch 14.1.1 https://github.com/BurntSushi/ripgrep.git output/research/projects/ripgrep
git clone --depth 1 --branch 8.1.8 https://github.com/pallets/click.git output/research/projects/click
git clone --depth 1 --branch 11.1.4 https://github.com/fmtlib/fmt.git output/research/projects/fmt
git clone --depth 1 --branch v1.50.0 https://github.com/libuv/libuv.git output/research/projects/libuv
npm run audit:project -- output/research/projects/cobra output/research/graph-cobra.json cobra
npm run audit:project -- output/research/projects/ripgrep output/research/graph-ripgrep.json ripgrep
npm run audit:project -- output/research/projects/click output/research/graph-click.json click
npm run audit:project -- output/research/projects/fmt output/research/graph-fmt.json fmt
npm run audit:project -- output/research/projects/libuv output/research/graph-libuv.json libuv
npm test
```

The audit records the checkout commit, scan timings, relation counts, and each
smoke check. A missing smoke check or invalid model returns a failing exit
status. For the release acceptance check, manually label expected dependency
edges and calls in selected source files before scanning, then sample emitted
edges in the same scope and verify their types, directions, and call sites.
Report recall and precision per project and independently for dependencies and
calls. The proposed targets are at least 90% recall and 95% precision. Record
unsupported language constructs as a separate category in the labeling so the
scope of each percentage is explicit. Smoke checks and the raw percentage of
resolved calls do not measure those targets.

## Local results

Windows x64, Node 22.13.1. Both scans below used existing source checkouts.

| Project | Revision | Source files | Graph edges | Spot checks |
| --- | --- | ---: | ---: | --- |
| OpenCV | `07e29c2ac4281bccdebedd9081a99ac48fcef2d5` | 5,692 | 27,881 | 4/4, including `cv::Mat_` → `cv::Mat` and three direct includes |
| Django | `7f48e266a83110d62ffb4663d72c9e347db75a9b` | 3,508 | 13,932 | 2/2, including `IntegerField` → `Field` and `self._chain` |

OpenCV's analysis stage took 31.3 s at `ccc4366` and 31.1 s in the changed
scanner. The builds produced 10,972 and 27,881 total edges respectively. Disk
reads were warmer on the latter scan, so end-to-end times are not directly
comparable. Graph rendering latency for this checkout remains unmeasured.

The OpenCV worker produced a 148.8 MB uncompressed model with every call site.
Loading calls by function reduced the initial response to 79.5 MB. The viewer
still received all 27,881 building relationships, and the worker and initial
serialization completed in 42.0 s in that run.

The focused five-language fixture checks and the eleven frontend unit checks
passed. The full suite recorded 40 passing tests and the same eight environment
failures observed at the baseline commit.
Seven HTTP integration tests could not connect to `127.0.0.1`, which returned
`EACCES` in an independent loopback check. Edge exited while Playwright was
launching it, so the browser flow remains unverified here. GitHub clones for
the five pinned versions failed at DNS resolution. The precision and recall
acceptance gate remains pending.

## CodeCity self-audit

The before/after scan used the same `97d69bf` source snapshot. The audit counted
unique directed direct dependencies from relative literal `import`, `require`,
and re-export declarations in 55 authored files under `src` and `server`. It
excluded bundled and generated parsers, external packages, and test files.

| Check | Before | With direct file edges and JS/TS function calls |
| --- | ---: | ---: |
| Include Graph recall | 70/98 (71.4%) | 98/98 (100%) |
| Include Graph precision | 70/71 (98.6%) | 98/98 (100%) |
| Known city-level cross-file calls | 20/20 | 20/20 |
| Same cross-file sites available in the function panel | 0/20 | 18/20 |

The two sites missing from the panel are in a nested named function and a
module initialization callback. Both appear in the city call graph. The file
audit counted direct source references independently of symbol resolution, so
an import through a re-export does not add a direct connection to the symbol's
defining file.

## Doxygen comparison for C/C++

The optional comparison fixture has ten labelled checks for one build
configuration, `AUDIT_FAST=1`. CodeCity passed seven. It recognized the direct
includes, inheritance, and two ordinary call sites. It retained an include
from an inactive branch and left an overload with the same argument count and
a macro-generated call unresolved. The fixture also exercises taking a
function address, which must not be counted as a call.
MSVC accepted the fixture with `AUDIT_FAST=1`. Its preprocessed output discarded
the inactive include and expanded `RUN_FAST()` to `audit::fast()`.

There are two Doxygen configurations. `Doxyfile` uses its built-in preprocessor
with the fixture's macro settings. `Doxyfile.clang` adds compiler-assisted
parsing from `build/compile_commands.json` and requires a Doxygen build with
libclang support. Both emit XML so the comparison uses structured evidence.
See [preprocessing](https://www.doxygen.nl/manual/preprocessing.html),
[configuration](https://www.doxygen.nl/manual/config.html#cfg_clang_assisted_parsing),
and [XML output](https://www.doxygen.nl/manual/customize.html#xmlgenerator).

Run the CodeCity audit from the repository root. Its failing status is expected
while any labelled cases are missing or incorrect. It still writes the report.

```powershell
$fixture = 'tests/fixtures/doxygen-comparison'
$report = 'output/research/doxygen-codecity.json'
npm run audit:project -- $fixture $report doxygen-comparison
Push-Location $fixture
try {
    New-Item -ItemType Directory -Force -Path 'output/builtin' | Out-Null
    doxygen Doxyfile
} finally {
    Pop-Location
}
python scripts/audit-doxygen.py "$fixture/output/builtin/xml" $report
```

For the compiler-assisted comparison, use a shell with a C++ compiler and
Ninja available and run these commands inside the fixture directory.

```powershell
cmake -S . -B build -G Ninja -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
New-Item -ItemType Directory -Force -Path 'output/clang' | Out-Null
doxygen Doxyfile.clang
```

Then run the comparison script from the repository root with
`tests/fixtures/doxygen-comparison/output/clang/xml`. The script reads
the XML index and compound files and compares includes, base types, and
function-to-function reference candidates. Review a reference against the
source before counting it as a call. Doxygen's `<references>` can represent
use of an entity and carries no proof of an exact invocation site. See
[reference options](https://www.doxygen.nl/manual/config.html#cfg_references_relation).

### Results with Doxygen 1.18.0 on Windows x64

The official portable build was verified against its published SHA-256. Both
configurations ran with `AUDIT_FAST=1`. The compiler-assisted run used a
compilation database with `clang++ -std=c++17` and the fixture include directory.

| Labelled check | CodeCity | Built-in and Clang-assisted Doxygen |
|---|---|---|
| Direct includes for `control.hpp` and `fast.hpp` | Both found | Both found |
| Inactive include for `slow.hpp` | Incorrectly included | Correctly absent |
| `Worker` inherits from `Base` | Found | Found |
| `entry` calls `Worker::run` and `Worker::run` calls `helper` | Both found | Both targets found as references |
| `choose(7)` resolves to `choose(int)` | Unresolved | Correct reference target, confirmed on the source line |
| `choose(7)` does not call `choose(double)` | No edge | No reference from `entry` |
| `RUN_FAST()` invokes `audit::fast()` | Unresolved | No reference to `fast` from `entry` |
| `&helper` in `entry` only takes the address | No call edge | A reference to `helper` appears on the address expression |

With `XML_PROGRAMLISTING=YES`, both modes linked the `RUN_FAST` token to its
macro definition and `helper` to its definition on the address-taking line.
The source listings show token locations and still require source context
to determine whether a reference is a call.

A separate six-file OpenCV sample passed all four labelled checks in CodeCity
and in the built-in Doxygen mode. The sample covered three includes and
`cv::Mat_` inheriting from `cv::Mat`. These targeted checks do not estimate
precision or recall for a full project.

Doxygen remains an optional verification tool. This run supports prioritizing
translation-unit preprocessing and typed call resolution for C/C++.

## Relationship selection and scan performance

The comparison uses review commit `706b904` as the baseline on Windows x64 with
Node 22.13.1. It uses the complete local checkouts of Vue (`4ab865a`, TypeScript),
Django (`7f48e26`, Python), and OpenCV (`07e29c2`, C++), using the default
CodeCity scan exclusions.

The scan time includes launch of the bundled analysis worker, file discovery,
analysis, history, and transfer of the finished model. Each build runs three
times per project. The scripts alternate the first build for each pair and
leave filesystem caching to the OS. The selection benchmark uses each
repository's Dependency Graph, times seven batches of 128 building selections,
and reports the median time per selection. It measures the CPU work in
`City.select`, including Three.js material and instance updates. The percentage
is the reduction in median elapsed time.

| Project | Source files | Worker scan before / after | Scan reduction | Selection CPU before / after | Selection reduction |
|---|---:|---:|---:|---:|---:|
| Vue | 565 | 1.82 s / 1.49 s | 18.1% | 0.230 ms / 0.009 ms | 95.9% |
| Django | 3,508 | 15.00 s / 11.32 s | 24.6% | 6.522 ms / 0.006 ms | 99.91% |
| OpenCV | 5,692 | 47.36 s / 39.61 s | 16.4% | 10.577 ms / 0.006 ms | 99.95% |

The scan comparison hashes the complete JSON models with the scan timing block
removed. This comparison checks the graph, source evidence, call sites, metadata,
and deterministic ordering for regressions. Each project's six models had
identical hashes. The selection benchmark also checks
12 snapshots of neighbor roles, material colors and opacity, and clearing the
selection in the three relationship modes. All 12 snapshots matched for each
repository, including the instanced opacity and glow values. Vue exceeds the existing JS/TS
whole-program analysis limit, so its scan comparison covers its available
module graph and metrics. The small JS/TS call-resolution fixtures exercise the
compiler-based call path separately.

To reproduce from the repository root, extract the baseline's runtime files
into a separate directory and pass the project roots to the scan benchmark. The
following PowerShell commands use the review Git metadata and local benchmark
checkout paths.

```powershell
$baseline = 'output/perf-706b904'
$reports = 'output/performance-review'
New-Item -ItemType Directory -Force -Path $baseline | Out-Null
git --git-dir=output/graph-review.git --work-tree=. archive --format=tar --output=output/perf-706b904.tar 706b904 server src vendor
tar -xf output/perf-706b904.tar -C $baseline
node scripts/benchmark-scan-compare.cjs $baseline $reports output/research/projects/vue output/research/projects/django output/research/projects/opencv
node scripts/benchmark-selection.mjs $baseline "$reports/vue.json" "$reports/django.json" "$reports/opencv.json"
```
