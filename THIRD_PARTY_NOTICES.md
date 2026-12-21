# Third-party notices

The build fetches the following inputs and checks their SHA-256 digests.

- [Vosk Browser 0.0.8](https://github.com/ccoreilly/vosk-browser) by Ciaran O'Reilly, including the Vosk/Kaldi WebAssembly engine. Apache License 2.0. The build extracts its worker as a same-origin script and removes persistent IDBFS mounting/sync. Original embedded notices are retained.
- [vosk-model-small-en-us-0.15 and vosk-model-small-en-in-0.4](https://alphacephei.com/vosk/models), Alpha Cephei, Apache License 2.0. Repacked from ZIP to tar.gz with a model directory. No changes to trained weights.
- [uuid 9.0.0](https://github.com/uuidjs/uuid), MIT, bundled in Vosk Browser. The build copies its license to uuid.txt.

The deployment includes Apache.txt and uuid.txt alongside these notices. The Python build expects the Debian or Ubuntu common-licenses package.

Test only, excluded from the site: [Vosk API example recording](https://github.com/alphacep/vosk-api/tree/master/python/example), eSpeak NG via espeakng-loader, Pillow and Playwright. No real user recordings are distributed.


- [Transformers.js 2.17.2](https://github.com/huggingface/transformers.js/tree/2.17.2),
  Apache-2.0, and bundled ONNX Runtime Web 1.14.0 (MIT), used by the local
  Whisper worker. Published browser bundle and WASM files are copied without
  modification; package license files are retained.
- [Xenova/whisper-tiny.en](https://huggingface.co/Xenova/whisper-tiny.en/tree/587f87336f46d17831cc9a2539389bef5f082537),
  Apache-2.0, quantized pretrained English model, pinned revision. No model
  training or user recording is distributed.

- [Xenova/whisper-tiny](https://huggingface.co/Xenova/whisper-tiny/tree/ce70c25689c3694faf5ec8206517cd53f0cfb03f),
  Apache-2.0, multilingual quantized checkpoint, bundled for optional Hindi
  and Telugu local recognition; English-only checkpoint remains available.
