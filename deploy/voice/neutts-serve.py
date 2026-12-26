"""Serves NeuTTS Mini 1 with the HTTP contract of `pocket-tts serve`: GET /health, POST /tts (form field text) -> streamed WAV."""
import argparse, json, os, re, struct, sys, threading
from contextlib import closing
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

LANG = {"spanish": "es", "english": "en"}
SPEAKER = {"es": os.environ.get("NEUTTS_VOICE_ES", "lucia"), "en": os.environ.get("NEUTTS_VOICE_EN", "amelia")}

p = argparse.ArgumentParser()
p.add_argument("command")
p.add_argument("--host", default="127.0.0.1")
p.add_argument("--port", type=int, required=True)
p.add_argument("--language", choices=LANG, default="spanish")
a = p.parse_args()
lang = LANG[a.language]

import numpy as np
from neutts import NeuTTSMini

models = os.environ.get("NEUTTS_MODELS")
opts = {"n_threads": int(os.environ.get("NEUTTS_THREADS", "2")), "language": lang, "telemetry": False}
tts = NeuTTSMini(models, **opts) if models else NeuTTSMini(**opts)


class Turns:
    """A lock given in order of arrival, so a short line gets in between the sentences of a long answer."""

    def __init__(self):
        self.changed = threading.Condition()
        self.last = self.serving = 0

    def __enter__(self):
        with self.changed:
            mine = self.last
            self.last += 1
            self.changed.wait_for(lambda: self.serving == mine)

    def __exit__(self, *_):
        with self.changed:
            self.serving += 1
            self.changed.notify_all()


turns = Turns()

# {"written": "as it should be read"}: names the model stresses wrongly.
names = {}
if os.environ.get("NEUTTS_NAMES"):
    with open(os.environ["NEUTTS_NAMES"], encoding="utf-8") as file:
        names = {word.lower(): said for word, said in json.load(file).items()}
name_pattern = re.compile(r"\b(" + "|".join(map(re.escape, names)) + r")\b", re.IGNORECASE) if names else None


def spoken(text):
    return name_pattern.sub(lambda found: names[found[0].lower()], text) if name_pattern and lang == "es" else text


def text_of(headers, body):
    kind = headers.get("content-type", "")
    if kind.startswith("multipart/"):
        message = BytesParser(policy=HTTP).parsebytes(b"content-type: " + kind.encode() + b"\r\n\r\n" + body)
        for part in message.iter_parts():
            if part.get_param("name", header="content-disposition") == "text":
                return part.get_payload(decode=True).decode("utf-8")
        return ""
    return parse_qs(body.decode("utf-8")).get("text", [""])[0]


def sentences(text):
    return [part for part in re.split(r"(?<=[.!?…])(?<!\b[SD]r\.)(?<!\b[SD]ra\.)\s+(?=[¿¡\"«A-ZÁÉÍÓÚÑ])", text) if re.search(r"\w", part)]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, kind, body=b""):
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200 if self.path == "/health" else 404, "application/json", b"{}")

    def do_POST(self):
        size = int(self.headers.get("content-length") or 0)
        if self.path != "/tts" or not 0 < size <= 65536:
            return self.reply(404 if self.path != "/tts" else 400, "application/json", b"{}")
        text = text_of(self.headers, self.rfile.read(size)).strip()
        if not text:
            return self.reply(400, "application/json", b"{}")
        rate = tts.sample_rate
        started = False
        try:
            for sentence in sentences(spoken(text)):
                with turns, closing(tts.infer_stream(sentence, speaker=SPEAKER[lang], language=lang)) as chunks:
                    for chunk in chunks:
                        if not started:
                            self.start_wav(rate)
                            started = True
                        self.wfile.write((np.clip(chunk, -1, 1) * 32767).astype("<i2").tobytes())
                        self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as error:
            print(f"tts failed: {error}", file=sys.stderr, flush=True)
        if not started:
            self.reply(500, "application/json", b"{}")

    def start_wav(self, rate):
        self.send_response(200)
        self.send_header("content-type", "audio/wav")
        self.send_header("connection", "close")
        self.end_headers()
        # The length is unknown while streaming: the largest size, as streamed WAVs use.
        self.wfile.write(struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 0xFFFFFFFF, b"WAVE", b"fmt ", 16, 1, 1, rate, rate * 2, 2, 16, b"data", 0xFFFFFFFF - 36))


ThreadingHTTPServer((a.host, a.port), Handler).serve_forever()
