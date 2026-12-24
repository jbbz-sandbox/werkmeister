"""Where move.py takes Jira credentials from, against a local HTTP stub and a stub `gh`.

Only JIRA_BASE_URL / JIRA_EMAIL / JIRA_API_TOKEN in the environment (`eval "$(werkmeister project env <project>)"`),
never ~/.werkmeister. The child's PATH holds the stub folder alone, so no real gh or werkmeister can run.
"""
import base64, http.server, json, os, pathlib, subprocess, sys, tempfile, threading, unittest

HERE = pathlib.Path(__file__).parent
def issue(comments=()):
    return json.dumps({'number': 1, 'title': 't', 'body': '', 'labels': [], 'url': 'u', 'author': {'login': 'a'},
                       'createdAt': '2026-01-01', 'state': 'OPEN', 'stateReason': None,
                       'comments': [{'body': c} for c in comments]})


class Stub(http.server.BaseHTTPRequestHandler):
    seen = []

    def do_GET(self):
        Stub.seen.append(self.headers.get('Authorization', ''))
        if self.command == 'GET' and self.path.endswith('/issuetypes'):  # what the dry run's plan reads
            body = b'{"issueTypes": [{"name": "Task"}]}'
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(500)
        self.end_headers()

    do_POST = do_PUT = do_GET

    def log_message(self, *a):
        pass


class MoveCreds(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.home = pathlib.Path(self.d.name)
        (self.home / '.werkmeister').mkdir()
        # The old script's source: a jira: section in config.yaml. It must be ignored.
        (self.home / '.werkmeister/config.yaml').write_text(
            'jira:\n  base_url: http://127.0.0.1:9\n  email: yaml@x\n  api_token: yaml-tok\n')
        self.bin = self.home / 'bin'
        self.bin.mkdir()
        self.write_gh(issue())
        self.srv = http.server.HTTPServer(('127.0.0.1', 0), Stub)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = f'http://127.0.0.1:{self.srv.server_port}'
        Stub.seen = []

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.d.cleanup()

    def write_gh(self, issue_json):
        """`issue view` gets *issue_json*; `api` (sub-issues, blocked-by) gets none."""
        gh = self.bin / 'gh'
        gh.write_text(f'#!{sys.executable}\nimport sys\nprint({issue_json!r} if sys.argv[1] == "issue" else "[]")\n')
        gh.chmod(0o755)

    def run_move(self, env=None):
        return subprocess.run(
            [sys.executable, '-I', str(HERE / 'move.py'), '--repo', 'o/r', '--project', 'ZT', '--issues', '1', '--dry-run'],
            capture_output=True, text=True, timeout=60,
            env={'HOME': str(self.home), 'PATH': str(self.bin), **(env or {})})

    def test_no_env_points_at_project_env(self):
        r = self.run_move()
        self.assertNotEqual(r.returncode, 0)
        self.assertNotIn('Traceback', r.stderr)
        self.assertIn('werkmeister project env', r.stderr)
        self.assertEqual(Stub.seen, [])

    def test_env_is_the_only_source_and_the_token_is_not_printed(self):
        r = self.run_move({'JIRA_BASE_URL': self.url + '/', 'JIRA_EMAIL': 'env@x', 'JIRA_API_TOKEN': 'env-tok'})
        auth = 'Basic ' + base64.b64encode(b'env@x:env-tok').decode()
        self.assertEqual(Stub.seen[:1], [auth])
        self.assertNotIn('env-tok', r.stdout + r.stderr)

    def test_a_key_in_a_comment_is_tracked_like_existing_and_never_rewritten(self):
        # Review round 1: an open issue noted "tracked in Jira as ZT-9" must not get ZT-9's description replaced.
        self.write_gh(issue(['tracked in Jira as ZT-9']))
        r = self.run_move({'JIRA_BASE_URL': self.url, 'JIRA_EMAIL': 'env@x', 'JIRA_API_TOKEN': 'env-tok'})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('0 issue(s) from o/r -> ZT, 1 already tracked', r.stdout)
        self.assertNotIn('#1 ', r.stdout)


if __name__ == '__main__':
    unittest.main()
