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
