"""tests/deploy/headers_server.py: a local stand-in for Cloudflare's static file server (ISSUE-030).

Python standard library only. tests/deploy/test_030_deploy.sh starts it; you
don't need to run it yourself.

WHY IT EXISTS
  On Cloudflare, the site's security headers come from public/_headers, which
  scripts/write-config.sh writes at build time (ADR-044). Neither
  `python3 -m http.server` nor tests/server.py reads that file, so locally the
  site never runs under its Content-Security-Policy. This server does, so
  test_030 can check two things before anything is deployed:
    * that the CSP doesn't break the page: headless Chrome loads index.html
      under it, and the browser reports anything the CSP blocks;
    * that test_030's URL mode really fails on a site with missing headers,
      and passes on one that has them.

WHAT IT COPIES FROM CLOUDFLARE (only what this site uses)
  * Serves one directory, the way Cloudflare serves public/
    (assets.directory in wrangler.jsonc).
  * Applies that directory's _headers file:
      - a line starting with "/" opens a rule for that path;
      - indented "Name: value" lines below it are headers for that rule;
      - blank lines and lines starting with "#" are skipped;
      - one "*" in a path matches any run of characters ("/*" is every path);
      - a header named in several matching rules is joined with ", ".
    Cloudflare also has :placeholders, "! Name" to detach a header, and
    absolute-URL rules. The site's _headers doesn't use them, so they aren't
    copied here; a line this parser doesn't understand stops the server, so
    a new feature can't be silently ignored.
  * Never serves _headers, _redirects or .assetsignore: Wrangler reads those
    as settings and doesn't upload them (workers-shared's
    createAssetsIgnoreFunction, checked 2026-12-06).
  * Unknown paths get 404, and so do folders without an index.html: Cloudflare
    never lists a folder's files.

TEST-ONLY ADDITIONS
  * --port-file: writes the port it listens on once ready, so the OS picks a
    free port (as tests/server.py does).
  * --csp-report-file: adds "; report-uri /__csp-report__" to the CSP it
    sends, and appends every violation report the browser POSTs there to this
    file, one JSON object per line. The production CSP has no report-uri,
    because the site has nowhere to send reports.
  * --request-log: appends each requested path to this file, one per line, so
    the test can tell when the page has finished loading.
"""

import argparse
import functools
import http.server
import json
import os
import re
import sys
import threading
import urllib.parse

HEADERS_FILENAME = "_headers"
# Files Wrangler treats as settings and never uploads (see the docstring).
NEVER_SERVED = {HEADERS_FILENAME, "_redirects", ".assetsignore"}
CSP_HEADER = "content-security-policy"
CSP_REPORT_PATH = "/__csp-report__"
# A CSP report is a few KB; anything bigger is a bug.
MAX_REPORT_BYTES = 64 * 1024
HTTP_NO_CONTENT = 204
HTTP_NOT_FOUND = 404
HTTP_LENGTH_REQUIRED = 411
HTTP_PAYLOAD_TOO_LARGE = 413
# Chrome requests the whole module graph at once; see LISTEN_QUEUE_SIZE in tests/server.py.
LISTEN_QUEUE_SIZE = 128
COMMENT_PREFIX = "#"
PATH_PREFIX = "/"
HEADER_SEPARATOR = ":"
SPLAT = "*"


class HeadersFileError(ValueError):
    """A _headers line this parser doesn't understand."""


def parse_headers_file(text):
    """Parses _headers text into [(compiled path pattern, [(name, value), ...]), ...].

    Raises HeadersFileError for anything it doesn't understand, rather than
    guessing: a test server that ignored a rule would make the test pass for
    the wrong reason.
    """
    rules = []
    current = None
    for number, raw_line in enumerate(text.split("\n"), start=1):
        line = raw_line.strip()
        if not line or line.startswith(COMMENT_PREFIX):
            continue
        if line.startswith(PATH_PREFIX):
            if line.count(SPLAT) > 1:
                raise HeadersFileError(f"line {number}: only one * is allowed in a path")
            pattern = "^" + ".*".join(re.escape(part) for part in line.split(SPLAT)) + "$"
            current = (re.compile(pattern), [])
            rules.append(current)
            continue
        name, separator, value = line.partition(HEADER_SEPARATOR)
        name, value = name.strip(), value.strip()
        if current is None or not separator or not name or " " in name or not value:
            raise HeadersFileError(f"line {number}: expected a path, or an indented 'Name: value' under one: {line!r}")
        current[1].append((name, value))
    return rules


def headers_for(rules, path):
    """The headers every matching rule sets for a path, in file order, joined like Cloudflare joins them."""
    merged = {}
    for pattern, headers in rules:
        if pattern.match(path):
            for name, value in headers:
                key = name.lower()
                if key in merged:
                    merged[key] = (merged[key][0], merged[key][1] + ", " + value)
                else:
                    merged[key] = (name, value)
    return list(merged.values())


class HeadersHandler(http.server.SimpleHTTPRequestHandler):
    """Serves the directory with its _headers applied, and collects CSP reports."""

    def __init__(self, *args, rules, csp_report_file, request_log, write_lock, **kwargs):
        self.rules = rules
        self.csp_report_file = csp_report_file
        self.request_log = request_log
        self.write_lock = write_lock
        super().__init__(*args, **kwargs)

    def log_message(self, format, *args):
        # Quiet: the test prints its own results.
        pass

    def append_line(self, file_name, line):
        if file_name:
            with self.write_lock, open(file_name, "a", encoding="utf-8") as out:
                out.write(line + "\n")

    def request_path(self):
        return urllib.parse.urlsplit(self.path).path

    def send_head(self):
        path = self.request_path()
        self.append_line(self.request_log, path)
        if os.path.basename(path.rstrip("/")) in NEVER_SERVED:
            self.send_error(HTTP_NOT_FOUND)
            return None
        return super().send_head()

    def list_directory(self, path):
        # Cloudflare never lists a folder's files.
        self.send_error(HTTP_NOT_FOUND)
        return None

    def end_headers(self):
        for name, value in headers_for(self.rules, self.request_path()):
            if self.csp_report_file and name.lower() == CSP_HEADER:
                value = f"{value}; report-uri {CSP_REPORT_PATH}"
            self.send_header(name, value)
        super().end_headers()

    def do_POST(self):
        path = self.request_path()
        self.append_line(self.request_log, path)
        if path != CSP_REPORT_PATH or not self.csp_report_file:
            self.send_error(HTTP_NOT_FOUND)
            return
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self.send_error(HTTP_LENGTH_REQUIRED)
            return
        if length < 0 or length > MAX_REPORT_BYTES:
            self.send_error(HTTP_PAYLOAD_TOO_LARGE)
            return
        body = self.rfile.read(length).decode("utf-8", errors="replace")
        # One report per line, whatever its JSON looked like, so the test can count them.
        try:
            report = json.dumps(json.loads(body), separators=(",", ":"))
        except ValueError:
            report = json.dumps({"unparsed-report": body})
        self.append_line(self.csp_report_file, report)
        self.send_response(HTTP_NO_CONTENT)
        self.end_headers()


class HeadersServer(http.server.ThreadingHTTPServer):
    """ThreadingHTTPServer with a listen queue long enough for Chrome's burst of module requests."""

    request_queue_size = LISTEN_QUEUE_SIZE


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--directory", required=True, help="directory to serve, like public/")
    parser.add_argument("--port-file", required=True, help="file to write the chosen port to once listening")
    parser.add_argument("--csp-report-file", default="", help="collect CSP violation reports here (one JSON per line)")
    parser.add_argument("--request-log", default="", help="append each requested path here")
    return parser.parse_args(argv)


def main(argv):
    args = parse_args(argv)
    directory = os.path.abspath(args.directory)
    headers_path = os.path.join(directory, HEADERS_FILENAME)
    rules = []
    if os.path.exists(headers_path):
        with open(headers_path, encoding="utf-8") as headers_file:
            try:
                rules = parse_headers_file(headers_file.read())
            except HeadersFileError as error:
                sys.exit(f"headers_server: {headers_path}: {error}")

    handler = functools.partial(
        HeadersHandler,
        directory=directory,
        rules=rules,
        csp_report_file=os.path.abspath(args.csp_report_file) if args.csp_report_file else "",
        request_log=os.path.abspath(args.request_log) if args.request_log else "",
        write_lock=threading.Lock(),
    )
    with HeadersServer(("127.0.0.1", 0), handler) as server:
        partial = args.port_file + ".partial"
        with open(partial, "w", encoding="utf-8") as port_file:
            port_file.write(str(server.server_address[1]))
        os.replace(partial, args.port_file)  # atomic: the test never reads a half-written port
        server.serve_forever()


if __name__ == "__main__":
    main(sys.argv[1:])
