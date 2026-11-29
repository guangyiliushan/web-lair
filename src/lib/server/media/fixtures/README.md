# media test fixtures

- `example.heic` — the sample HEIC image from the libheif project
  (<https://github.com/strukturag/libheif>, path `examples/example.heic`,
  test asset of the LGPL-3.0-or-later libheif distribution). 1280×854.
  Used by `variants.test.ts` to lock the WASM HEIC decode path (T7).
- `ai-iptc.jpg` — 16×16 generated JPEG carrying
  `XMP-iptcExt:DigitalSourceType=trainedAlgorithmicMedia` (IPTC's
  AI-generated value). Used by `ai-origin.test.ts`.
- `ai-generator.jpg` — 16×16 generated JPEG with `Software=Midjourney`.
  Used by `ai-origin.test.ts` to prove generator metadata is recognised.
- `plain.jpg` — the same 16×16 JPEG without AI metadata; the negative control.
