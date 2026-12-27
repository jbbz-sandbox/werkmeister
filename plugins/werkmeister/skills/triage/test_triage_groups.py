"""report.py --details flags a group whose members' work types differ from the lead's (SW-1422).

A group runs under its lead's stages (Bug -> bugfix, Task/Story -> feature), so a Bug in a Task-led
group skips its reproduce step. The 2026-12-02 contracts group held 3 Bugs and 7 Tasks.
"""
import http.server, json, os, pathlib, subprocess, sys, tempfile, threading, unittest

REPORT = pathlib.Path(__file__).with_name('report.py')
T = '2026-11-01T09:00:00.000+0000'


def ticket(key, typ, comments=()):
    return {'key': key, 'fields': {
        'summary': key, 'status': {'name': 'To Do', 'statusCategory': {'key': 'new'}}, 'priority': {'name': 'Medium'},
        'issuetype': {'name': typ}, 'created': T, 'updated': T, 'statuscategorychangedate': T, 'issuelinks': [],
        'description': None, 'parent': None, 'components': [{'name': 'contracts'}],
        'comment': {'comments': [{'body': c} for c in comments]}}}


BOARD = [ticket('SW-1', 'Task', ['Grouped PR (triage 2026-12-02): SW-1 leads one workspace and one PR for SW-2, SW-3. '
                                 'One commit per ticket so each can be reverted alone.']),
         ticket('SW-2', 'Story'), ticket('SW-3', 'Bug'),
         ticket('SW-4', 'Task', ['Grouped PR (triage 2026-12-02): SW-4 leads one workspace and one PR for SW-5.']),
         ticket('SW-5', 'Task')]
BOARD[3]['fields']['labels'] = ['metrics', 'wave-ec2']  # SW-4's machine (SW-1577)


class FakeJira(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if '/properties/' in self.path:
            code, body = 404, {}
        elif self.path.startswith('/rest/agile/'):
            code, body = 200, {'issues': BOARD, 'total': len(BOARD)}
        else:
            code, body = 200, {'issues': []}
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, *a):
        pass


class MixedGroups(unittest.TestCase):
    def test_details_flags_only_the_mixed_group(self):
        srv = http.server.HTTPServer(('127.0.0.1', 0), FakeJira)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as home:
                base = {k: v for k, v in os.environ.items() if not k.startswith(('JIRA_', 'WERKMEISTER_'))}
                env = {**base, 'HOME': home, 'JIRA_BASE_URL': f'http://127.0.0.1:{srv.server_port}',
                       'JIRA_EMAIL': 'e@x', 'JIRA_API_TOKEN': 't'}
                r = subprocess.run([sys.executable, '-I', str(REPORT), '--project', 'SW', '--board', '1', '--details'],
                                   capture_output=True, text=True, env=env, timeout=60)
        finally:
            srv.shutdown()
            srv.server_close()
        self.assertEqual(r.returncode, 0, r.stderr)
        groups = r.stdout.split('## Open groups')[1].split('\n## ')[0]
        lines = {l.split(' ')[1]: l for l in groups.splitlines() if l.startswith('- ')}
        self.assertIn('mixed work types (feature lead): SW-3 (Bug): split it', lines['SW-1'])
        self.assertNotIn('SW-2 (Story)', lines['SW-1'])
        self.assertNotIn('mixed', lines['SW-4'])
        self.assertTrue(lines['SW-4'].endswith('; machine: ec2'), lines['SW-4'])
        self.assertNotIn('machine:', lines['SW-1'])
        order = r.stdout.split('## Board order')[1].split('\n## ')[0]
        self.assertIn('| contracts | ec2 | SW-4 |', order)


if __name__ == '__main__':
    unittest.main()
