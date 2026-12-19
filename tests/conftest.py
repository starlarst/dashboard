"""Shared fixtures. The suite runs against a REAL PostgreSQL database (the app uses Postgres-only SQL such as
FOR UPDATE and BIGSERIAL, so a fake would prove nothing).

    createdb rpgtest
    TEST_DATABASE_URL=postgresql://postgres@localhost/rpgtest pytest

Tests are skipped when TEST_DATABASE_URL is not set. Never point it at a database you care about."""
import os
import sys

import pytest

URL = os.environ.get('TEST_DATABASE_URL')
if not URL:
    pytest.skip('set TEST_DATABASE_URL to run the integration tests', allow_module_level=True)

os.environ['DATABASE_URL'] = URL
os.environ.setdefault('DB_SSLMODE', 'disable')
os.environ['SESSION_SECRET'] = 'test-secret-test-secret-test-secret-0123'
os.environ['ADMIN_USERNAME'] = 'Adventurer-ADMIN1'
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import dashboard_app as d                     # noqa: E402
from fastapi.testclient import TestClient     # noqa: E402

ORIGIN = 'https://testserver'


@pytest.fixture(autouse=True)
def _fresh_limits():
    d._rate_limits.clear()
    d._ip_connections.clear()
    d._ip_banned.clear()
    yield


def new_client(origin=True):
    return TestClient(d.app, base_url=ORIGIN, headers={'Origin': ORIGIN} if origin else {})


@pytest.fixture()
def client():
    return new_client()


def make_account(client, **_):
    """Register through the real endpoint and return its generated credentials."""
    r = client.post('/api/local/register', json={})
    assert r.status_code == 200, r.text
    return r.json()


def login(client, creds):
    return client.post('/api/local/login', json={'username': creds['username'], 'password': creds['password']})


def uid_of(username):
    conn = d._db()
    try:
        return conn.execute('SELECT uid FROM local_accounts WHERE username = ?', (username,)).fetchone()['uid']
    finally:
        conn.close()


def make_admin():
    """Insert the ADMIN_USERNAME account directly and return its credentials."""
    creds = {'username': d.ADMIN_USERNAME, 'password': d._gen_password(), 'reset_code': d._gen_reset_code()}
    conn = d._db()
    try:
        conn.execute('DELETE FROM local_accounts WHERE username = ?', (creds['username'],))
        conn.execute('INSERT INTO local_accounts (username, uid, password_hash, reset_hash) VALUES (?, ?, ?, ?)',
                     (creds['username'], '900000000000001', d._hash_secret(creds['password']),
                      d._hash_secret(d._norm_code(creds['reset_code']))))
        conn.commit()
    finally:
        conn.close()
    return creds
