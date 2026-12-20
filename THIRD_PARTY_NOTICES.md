# Third-party notices

The build fetches the following inputs and checks their SHA-256 digests.

- [Vosk Browser 0.0.8](https://github.com/ccoreilly/vosk-browser) by Ciaran O'Reilly, including the Vosk/Kaldi WebAssembly engine. Apache License 2.0. The build extracts its worker as a same-origin script and removes persistent IDBFS mounting/sync. Original embedded notices are retained.
- [vosk-model-small-en-us-0.15 and vosk-model-small-en-in-0.4](https://alphacephei.com/vosk/models), Alpha Cephei, Apache License 2.0. Repacked from ZIP to tar.gz with a model directory. No changes to trained weights.
- [uuid 9.0.0](https://github.com/uuidjs/uuid), MIT, bundled in Vosk Browser. The build copies its license to uuid.txt.

The deployment includes Apache.txt and uuid.txt alongside these notices. The Python build expects the Debian or Ubuntu common-licenses package.

Test only, excluded from the site: [Vosk API example recording](https://github.com/alphacep/vosk-api/tree/master/python/example), eSpeak NG via espeakng-loader, Pillow and Playwright. No real user recordings are distributed.
