#!/usr/bin/env python3
"""Lightweight local HLS proxy sidecar for Chica (tontonan-iina).

Rewrites Idlix disguised segment URLs (.webp/.jpg/.js/.css/.png/.html) to clean
.ts URLs, injects #EXT-X-PLAYLIST-TYPE:VOD for fixed seekbar duration, and
strips Authorization headers before hitting CDN hosts.
"""

import http.server
import os
import re
import socketserver
import sys
import urllib.error
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"


def fetch_bytes(url: str, token: str = "") -> tuple[int, str, bytes]:
    headers = {"User-Agent": UA}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            ctype = resp.headers.get("Content-Type", "application/octet-stream")
            return resp.status, ctype, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, "text/plain", e.read()


def rewrite_master(text: str, base_url: str, port: int, token: str) -> str:
    out = []
    for line in text.splitlines():
        s = line.strip()
        if not s:
            out.append(line)
            continue
        if s.startswith("#"):
            # Rewrite URI="..." in EXT-X-MEDIA lines if present
            if 'URI="' in line:
                def repl(m):
                    abs_u = urllib.parse.urljoin(base_url, m.group(1))
                    q = urllib.parse.urlencode({"url": abs_u, "token": token})
                    return f'URI="http://127.0.0.1:{port}/variant.m3u8?{q}"'
                line = re.sub(r'URI="([^"]+)"', repl, line)
            out.append(line)
            continue
        abs_u = urllib.parse.urljoin(base_url, s)
        q = urllib.parse.urlencode({"url": abs_u, "token": token})
        out.append(f"http://127.0.0.1:{port}/variant.m3u8?{q}")
    return "\n".join(out) + "\n"


def rewrite_variant(text: str, base_url: str, port: int) -> str:
    lines = text.splitlines()
    has_endlist = any(l.strip() == "#EXT-X-ENDLIST" for l in lines)
    has_type = any(l.strip().startswith("#EXT-X-PLAYLIST-TYPE") for l in lines)
    out = []
    injected = False
    for line in lines:
        s = line.strip()
        if not s:
            out.append(line)
            continue
        if s.startswith("#"):
            if 'URI="' in line:
                def repl(m):
                    abs_u = urllib.parse.urljoin(base_url, m.group(1))
                    q = urllib.parse.urlencode({"url": abs_u})
                    return f'URI="http://127.0.0.1:{port}/seg.ts?{q}"'
                line = re.sub(r'URI="([^"]+)"', repl, line)
            out.append(line)
            if not injected and has_endlist and not has_type and s.startswith("#EXTM3U"):
                out.append("#EXT-X-PLAYLIST-TYPE:VOD")
                injected = True
            continue
        abs_u = urllib.parse.urljoin(base_url, s)
        q = urllib.parse.urlencode({"url": abs_u})
        out.append(f"http://127.0.0.1:{port}/seg.ts?{q}")
    return "\n".join(out) + "\n"


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code: int, ctype: str, body: bytes):
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        port = self.server.server_address[1]

        if parsed.path == "/health":
            self._send(200, "application/json", b'{"ok":true}')
            return

        target = (qs.get("url") or [""])[0]
        token = (qs.get("token") or [""])[0]
        if not target:
            self._send(400, "text/plain", b"missing url")
            return

        try:
            if parsed.path == "/master.m3u8":
                code, ctype, raw = fetch_bytes(target, token)
                if code != 200:
                    self._send(code, ctype, raw)
                    return
                rewritten = rewrite_master(raw.decode("utf-8", "replace"), target, port, token).encode("utf-8")
                self._send(200, "application/vnd.apple.mpegurl", rewritten)
                return

            if parsed.path == "/variant.m3u8":
                code, ctype, raw = fetch_bytes(target, token)
                if code != 200:
                    self._send(code, ctype, raw)
                    return
                rewritten = rewrite_variant(raw.decode("utf-8", "replace"), target, port).encode("utf-8")
                self._send(200, "application/vnd.apple.mpegurl", rewritten)
                return

            if parsed.path == "/seg.ts":
                # Never send Authorization Bearer to CDN
                req = urllib.request.Request(target, headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=25) as resp:
                    data = resp.read()
                self._send(200, "video/mp2t", data)
                return

            if parsed.path == "/sub.vtt":
                code, _, raw = fetch_bytes(target, token)
                self._send(code, "text/vtt; charset=utf-8", raw)
                return

            self._send(404, "text/plain", b"not found")
        except urllib.error.HTTPError as e:
            self._send(e.code, "text/plain", str(e).encode("utf-8"))
        except Exception as e:
            self._send(502, "text/plain", str(e).encode("utf-8"))


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


def main():
    port_file = sys.argv[1] if len(sys.argv) > 1 else ""
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    if port_file:
        tmp = f"{port_file}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(str(port))
        os.replace(tmp, port_file)
    print(port, flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
