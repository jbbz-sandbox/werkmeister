"""Where report.py keeps the last-triage mark: on Jira, the project property werkmeister.triage (SW-1409).

Every machine reads the one property, so two HOMEs agree on "New since last triage". A local mark
(~/.werkmeister/triage, or the older ~/.cache/backlog-triage, SW-1353) is carried over to it once.
A refused property write keeps the mark in the local file, and GitHub projects keep the local file.
"""
import datetime as dt, http.server, json, os, pathlib, subprocess, sys, tempfile, threading, unittest

REPORT = pathlib.Path(__file__).with_name('report.py')
OLD = '2026-11-20T09:00:00+00:00'
PROP = '/rest/api/3/project/SW/properties/werkmeister.triage'
CREATED = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=3)).strftime('%Y-%m-%dT%H:%M:%S.000+0000')
TICKET = {'key': 'SW-5', 'fields': {
    'summary': 'a new ticket', 'status': {'name': 'To Do', 'statusCategory': {'key': 'new'}},
    'priority': {'name': 'Medium'}, 'issuetype': {'name': 'Task'}, 'created': CREATED, 'updated': CREATED,
    'statuscategorychangedate': CREATED, 'issuelinks': [], 'description': None, 'parent': None,
    'components': [{'name': 'triage'}]}}


class FakeJira(http.server.BaseHTTPRequestHandler):
    """One board ticket; the project property shared by every HOME; any other GET answers no issues."""

    def reply(self, code, body=None):
        raw = json.dumps(body).encode() if body is not None else b''
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        s = self.server
        if self.path.startswith('/rest/agile/'):
            return self.reply(200, {'issues': s.board, 'total': len(s.board)})
        if self.path == PROP:
            return self.reply(200, {'key': 'werkmeister.triage', 'value': s.prop}) if s.prop else self.reply(404, {})
        self.reply(200, {'issues': []})

    def do_PUT(self):
        s = self.server
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path != PROP or s.refuse:
            return self.reply(403, {'errorMessages': ['no']})
        s.prop = body
        self.reply(200, {})

    def log_message(self, *a):
        pass


class TriageState(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(os.path.realpath(self.d.name))
        self.home = self.root / 'a'
        self.srv = http.server.HTTPServer(('127.0.0.1', 0), FakeJira)
        self.srv.board, self.srv.prop, self.srv.refuse = [], None, False
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.old = self.home / '.cache/backlog-triage/SW-last-triage'
        self.new = self.home / '.werkmeister/triage/SW-last-triage'

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.d.cleanup()

    def report(self, *args, env=None, home=None):
        base = {k: v for k, v in os.environ.items() if not k.startswith(('JIRA_', 'WERKMEISTER_'))}
        creds = {'JIRA_BASE_URL': f'http://127.0.0.1:{self.srv.server_port}', 'JIRA_EMAIL': 'e@x', 'JIRA_API_TOKEN': 't'}
        return subprocess.run([sys.executable, '-I', str(REPORT), '--project', 'SW', *args], capture_output=True, text=True,
                              env={**base, 'HOME': str(home or self.home), **creds, **(env or {})}, timeout=60)

    def write(self, p, v):
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(v)

    def test_mark_goes_to_the_project_property(self):
        r = self.report('--mark')
        self.assertIn('triage marked done', r.stderr)
        self.assertIn('last_triage', self.srv.prop or {}, r.stderr)
        self.assertFalse(self.new.exists())

    def test_two_homes_see_the_same_new_list(self):
        self.srv.board = [TICKET]
        other = self.root / 'b'
        self.assertIn('SW-5', self.report('--board', '1', home=other).stdout.split('## Code named')[0])  # nothing marked: 7 days back
        r = self.report('--board', '1', '--verify')
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn('clean; triage marked done', r.stdout)
        new = lambda out: out.split('## New since last triage')[1].split('\n## ')[0]
        a, b = self.report('--board', '1'), self.report('--board', '1', home=other)
        self.assertEqual(new(a.stdout), new(b.stdout))
        self.assertNotIn('SW-5', new(b.stdout))
        self.assertIn(f'Last triage: {dt.datetime.now(dt.timezone.utc):%Y-%m-%d}.', b.stdout)
        for h in (self.home, other):
            self.assertFalse((h / '.werkmeister/triage/SW-last-triage').exists())

    def test_unplaced_lists_only_the_new_tickets_filing_left_and_keeps_the_mark(self):
        def card(key, pri='Medium', comp='gate', created=CREATED, status='To Do', category='new', comments=()):
            return {'key': key, 'fields': {
                **TICKET['fields'], 'summary': f'about {key}', 'priority': {'name': pri}, 'created': created,
                'status': {'name': status, 'statusCategory': {'key': category}}, 'components': [{'name': comp}] if comp else [],
                'comment': {'comments': [{'body': c} for c in comments]}}}
        self.srv.prop = mark = {'last_triage': '2026-11-20T09:00:00+00:00'}
        old = '2026-11-01T09:00:00.000+0000'
        self.srv.board = [
            card('SW-1', created=old, status='In Progress', category='indeterminate', comments=[
                'Grouped PR (triage 2026-12-02): SW-1 leads one workspace and one PR for SW-4. One commit per ticket so each can be reverted alone.']),
            card('SW-2'), card('SW-3', comp=''), card('SW-4'), card('SW-5', pri='Low', created=old), card('SW-6'), card('SW-7', comp='', created=old)]
        r = self.report('--board', '1', '--unplaced')
        self.assertEqual(r.returncode, 0, r.stderr)
        lines = r.stdout.splitlines()
        self.assertTrue(lines[0].startswith('3 new tickets to place in SW'), lines[0])
        self.assertEqual([l.split(']')[0][3:] for l in lines[1:-1]], ['SW-3', 'SW-4', 'SW-6'])
        self.assertIn('no component', lines[1])
        self.assertIn('its group lead SW-1 has started without it', lines[2])
        self.assertIn('ranked below SW-5 (Low)', lines[3])
        self.assertTrue(lines[-1].endswith('SW-1 SW-2 SW-3 SW-4 SW-5 SW-6 SW-7'), lines[-1])
        self.assertEqual(self.srv.prop, mark)
        self.srv.board = [card('SW-2')]
        self.assertEqual(self.report('--board', '1', '--unplaced').stdout.splitlines()[1:], [])

    def test_local_mark_carries_over_once(self):
        self.write(self.new, OLD)
        r = self.report('--board', '1')
        self.assertIn('Last triage: 2026-11-20.', r.stdout, r.stderr)
        self.assertEqual(self.srv.prop, {'last_triage': OLD})
        self.assertFalse(self.new.exists())

    def test_old_cache_mark_reaches_the_property_and_the_report_lands_under_home(self):
        self.write(self.old, OLD)
        out = self.home / '.werkmeister/triage/reports/2026-12-01.md'
        r = self.report('--board', '1', '--out', str(out))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('Last triage: 2026-11-20.', r.stdout)
        self.assertEqual(self.srv.prop, {'last_triage': OLD})
        self.assertFalse(self.old.exists() or self.new.exists())
        self.assertTrue(out.is_file())

    def test_the_property_wins_over_a_local_mark(self):
        self.srv.prop = {'last_triage': '2026-11-28T09:00:00+00:00'}
        self.write(self.new, OLD)
        r = self.report('--board', '1')
        self.assertIn('Last triage: 2026-11-28.', r.stdout, r.stderr)
        self.assertEqual(self.new.read_text(), OLD)

    def test_a_refused_write_keeps_the_mark_local(self):
        self.srv.refuse = True
        r = self.report('--mark')
        self.assertIn('warning: Jira did not take the last-triage mark', r.stderr)
        self.assertTrue(self.new.is_file())
        self.assertIsNone(self.srv.prop)
        self.assertIn('Last triage: ', self.report('--board', '1').stdout)

    def test_github_mark_sits_beside_a_relocated_config(self):
        cfg = self.home / 'alt/config.yaml'
        self.write(self.old, OLD)
        self.report('--tracker', 'github', '--mark', env={'WERKMEISTER_CONFIG_FILE': str(cfg)})
        self.assertTrue((self.home / 'alt/triage/SW-last-triage').is_file())
        self.assertFalse(self.new.exists())
        self.assertIsNone(self.srv.prop)
        self.assertEqual(self.old.read_text(), OLD)  # a scratch run never takes the real home's old mark


if __name__ == '__main__':
    unittest.main()
