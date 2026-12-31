"""Tiny local server for Air Guitar (camera access needs http://localhost, not file://)."""
import functools
import http.server
import os
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8777
ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    timeout = 30  # drop connections the browser opens but never uses
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
        '.task': 'application/octet-stream', '.html': 'text/html', '': 'application/octet-stream',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *args):
        pass


class Server(http.server.ThreadingHTTPServer):
    # One thread per connection. Browsers open spare connections and leave them idle;
    # a single-threaded server waits on the idle one forever and the page never loads.
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            super().handle_error(request, client_address)


if __name__ == '__main__':
    try:
        httpd = Server(('127.0.0.1', PORT), functools.partial(Handler, directory=ROOT))
    except OSError as err:
        sys.exit(f'Could not use port {PORT}: {err}')
    print(f'Air Guitar running at http://localhost:{PORT}  (close this window or press Ctrl+C to stop)', flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
