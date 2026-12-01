"""Where report.py keeps the last-triage mark (SW-1353): under ~/.werkmeister/triage, never ~/.cache.

A mark left at the old ~/.cache/backlog-triage path moves over on the first run, so the next report
does not count every ticket as new. A relocated WERKMEISTER_CONFIG_FILE moves the folder with it.
"""
import http.server, json, os, pathlib, subprocess, sys, tempfile, threading, unittest

REPORT = pathlib.Path(__file__).with_name('report.py')
OLD = '2026-11-20T09:00:00+00:00'


class EmptyBoard(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({'issues': [], 'total': 0}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class TriageState(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.home = pathlib.Path(os.path.realpath(self.d.name))
        self.srv = http.server.HTTPServer(('127.0.0.1', 0), EmptyBoard)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.old = self.home / '.cache/backlog-triage/SW-last-triage'
        self.new = self.home / '.werkmeister/triage/SW-last-triage'

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.d.cleanup()

    def report(self, *args, env=None):
        base = {k: v for k, v in os.environ.items() if not k.startswith(('JIRA_', 'WERKMEISTER_'))}
        creds = {'JIRA_BASE_URL': f'http://127.0.0.1:{self.srv.server_port}', 'JIRA_EMAIL': 'e@x', 'JIRA_API_TOKEN': 't'}
        r = subprocess.run([sys.executable, '-I', str(REPORT), '--project', 'SW', *args], capture_output=True, text=True,
                           env={**base, 'HOME': str(self.home), **creds, **(env or {})}, timeout=60)
        return r

    def test_mark_is_written_under_home_werkmeister(self):
        self.report('--mark')
        self.assertTrue(self.new.is_file())
        self.assertTrue(str(self.new).startswith(str(self.home) + os.sep))
        self.assertFalse((self.home / '.cache/backlog-triage').exists())

    def test_old_mark_carries_over_and_the_report_lands_under_home(self):
        self.old.parent.mkdir(parents=True)
        self.old.write_text(OLD)
        out = self.home / '.werkmeister/triage/reports/2026-12-01.md'
        r = self.report('--board', '1', '--out', str(out))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('Last triage: 2026-11-20.', r.stdout)  # the old mark, not now - 7 days
        self.assertEqual(self.new.read_text(), OLD)
        self.assertFalse(self.old.exists())
        self.assertTrue(out.is_file())

    def test_an_existing_new_mark_wins_and_the_old_one_is_left_alone(self):
        for p, v in ((self.old, OLD), (self.new, '2026-11-28T09:00:00+00:00')):
            p.parent.mkdir(parents=True)
            p.write_text(v)
        r = self.report('--board', '1')
        self.assertIn('Last triage: 2026-11-28.', r.stdout, r.stderr)
        self.assertEqual(self.old.read_text(), OLD)

    def test_mark_sits_beside_a_relocated_config(self):
        cfg = self.home / 'alt/config.yaml'
        self.old.parent.mkdir(parents=True)
        self.old.write_text(OLD)
        self.report('--mark', env={'WERKMEISTER_CONFIG_FILE': str(cfg)})
        self.assertTrue((self.home / 'alt/triage/SW-last-triage').is_file())
        self.assertFalse(self.new.exists())
        self.assertEqual(self.old.read_text(), OLD)  # a scratch run never takes the real home's old mark


if __name__ == '__main__':
    unittest.main()
