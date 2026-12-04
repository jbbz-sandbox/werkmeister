"""Jira REST credentials for the triage scripts: JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN in the environment.

The skill loads them with `eval "$(werkmeister project env <project>)"`, which reads the project's site, email and
that site's token (JIRA_API_TOKEN_<SITE> in secrets.env). Nothing is read from config.yaml or secrets.env here.
"""
import datetime as dt, os, re, sys


def jira_creds():
    """(base_url, email, token), or exit pointing at `werkmeister project env`."""
    env = [os.environ.get(k, '').strip() for k in ('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN')]
    if not all(env):
        sys.exit('no Jira credentials: run eval "$(werkmeister project env <project>)" first '
                 '(JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN must be set)')
    return env[0].rstrip('/'), env[1], env[2]


def jira_time(s):
    """An aware datetime from Jira's -0800, GitHub's Z or isoformat()'s +00:00 (SW-1354).

    datetime.fromisoformat takes an offset without a colon only from Python 3.11; macOS's python3 is 3.9.
    """
    return dt.datetime.fromisoformat(re.sub(r'([+-]\d\d)(\d\d)$', r'\1:\2', s.replace('Z', '+00:00')))

