# StackChan Input Specification

The StackChan CoreS3 firmware streams microphone audio to a transcription server over HTTP. One request carries one recording, and a successful response returns its transcript. This is the device-facing contract for a compatible gateway.

## Audio format

| Field | Value |
| --- | --- |
| Encoding | Raw signed 16-bit little-endian PCM |
| Sample rate | 16,000 Hz |
| Channels | 1 (mono) |
| Frame duration | 20 ms |
| Frame size | 320 samples, 640 bytes |

The payload contains PCM samples only. Send the audio data from a WAV file without its WAV headers when replaying a recording. [Firmware audio definitions](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/include/RobotAudio.h), [replay example](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/backend/README.md#offline-recognition-smoke-test)

## HTTP upload

The firmware connects to the configured plain HTTP backend using a numeric IPv4 address. It sends one `POST /v1/transcriptions` request with these headers. [Firmware upload code](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/src/TranscriptionUpload.cpp), [backend setup](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/backend/README.md#cores3-and-replacement-contract)

```http
POST /v1/transcriptions HTTP/1.1
Host: 192.168.1.20:3000
Content-Type: application/octet-stream
Transfer-Encoding: chunked
Connection: close
```

- Each HTTP chunk carries one audio frame. On the wire, the chunk starts with `280\r\n` (640 in hexadecimal), followed by 640 PCM bytes and `\r\n`.
- The firmware sends `0\r\n\r\n` after the final frame to complete the request. If capture is cancelled, it closes the connection before sending that terminator. Discard incomplete uploads.
- Node's HTTP parser removes HTTP chunk framing. Stream reads may split or combine audio frames, so reconstruct 640-byte frames from the decoded body if processing depends on frame boundaries.
- The reference backend accepts 3,840 to 1,920,000 decoded bytes for a streaming request (120 ms to 60 seconds) and requires an even byte count. It also accepts legacy `Content-Length` uploads up to 320,000 bytes (10 seconds). These are backend limits. [Firmware upload code](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/src/TranscriptionUpload.cpp), [backend replacement contract](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/backend/README.md#cores3-and-replacement-contract)

## Transcript response

After the upload completes, return `200 OK` with `Content-Type: text/plain; charset=utf-8` and an explicit `Content-Length` equal to the number of UTF-8 bytes. The firmware accepts up to 2,048 bytes, including an empty transcript with `Content-Length: 0`. A successful response uses a fixed-length, uncompressed body. The firmware waits up to 25 seconds for the first response bytes after finishing the upload and allows up to 5 seconds between reads. [Firmware response parser](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/src/TranscriptionProtocol.cpp), [firmware upload code](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/src/TranscriptionUpload.cpp)

## Gateway status and testing

The Express gateway currently exposes [`GET /health`](../src/app.ts). Implementing `POST /v1/transcriptions` is required before directing the firmware or the replay script to this gateway. The browser voice prototype reused the 640-byte PCM frames over WebSocket. The firmware uses the HTTP upload above and expects a text transcript.

To test HTTP compatibility without the robot, use the firmware repository’s paced replay example. It reads a 16 kHz mono PCM WAV, sends 640 bytes every 20 ms, ends the chunked request, and checks for a successful transcript. [Firmware replay example](https://github.com/Jefray-alt/france-stackchan-cfw/blob/main/backend/README.md#offline-recognition-smoke-test)
