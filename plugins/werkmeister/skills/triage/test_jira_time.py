"""jira_time parses every timestamp the triage scripts read, on Python 3.9 too (SW-1354).

Python before 3.11 rejects Jira's colon-less offset (-0800) in datetime.fromisoformat.
"""
import datetime as dt, importlib.util, pathlib, unittest

_s = importlib.util.spec_from_file_location('jira_creds', pathlib.Path(__file__).with_name('jira_creds.py'))
jc = importlib.util.module_from_spec(_s)
_s.loader.exec_module(jc)
tz = lambda h: dt.timezone(dt.timedelta(hours=h))


class JiraTime(unittest.TestCase):
    def test_each_form(self):
        for s, want in (
            ('2026-11-04T12:49:40.511-0800', dt.datetime(2026, 11, 4, 12, 49, 40, 511000, tz(-8))),  # Jira
            ('2026-11-04T12:49:40.511+0530', dt.datetime(2026, 11, 4, 12, 49, 40, 511000, tz(5.5))),
            ('2026-11-04T12:49:40Z', dt.datetime(2026, 11, 4, 12, 49, 40, tzinfo=tz(0))),  # GitHub
            ('2026-11-04T12:49:40.123456+00:00', dt.datetime(2026, 11, 4, 12, 49, 40, 123456, tz(0))),  # the mark
        ):
            with self.subTest(s):
                got = jc.jira_time(s)
                self.assertEqual(got, want)
                self.assertEqual(got.utcoffset(), want.utcoffset())


if __name__ == '__main__':
    unittest.main()
