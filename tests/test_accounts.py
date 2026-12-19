"""Sign-up, sign-in, password reset, deletion."""
from conftest import d, login, make_account, new_client


def test_register_returns_unique_credentials_shown_once(client):
    a, b = make_account(client), make_account(client)
    assert a['username'].startswith('Adventurer-') and a['username'] != b['username']
    assert len(a['password']) == 16 and a['password'] != b['password']
    assert len(a['reset_code'].replace('-', '')) == 16
    conn = d._db()
    try:
        row = conn.execute('SELECT * FROM local_accounts WHERE username = ?', (a['username'],)).fetchone()
    finally:
        conn.close()
    # Only hashes are stored: the plaintext secrets must not be in the database
    assert a['password'] not in row['password_hash'] and row['password_hash'].startswith('scrypt$')
    assert a['reset_code'] not in row['reset_hash'] and row['reset_hash'].startswith('scrypt$')


def test_register_does_not_log_the_player_in(client):
    make_account(client)
    assert client.get('/api/me').json().get('logged_in') is False


def test_login_success_creates_session(client):
    creds = make_account(client)
    assert login(client, creds).status_code == 200
    assert client.get('/api/me').json()['logged_in'] is True


def test_wrong_password_and_unknown_user_look_identical(client):
    creds = make_account(client)
    bad_pw = client.post('/api/local/login', json={'username': creds['username'], 'password': 'nope'})
    no_user = client.post('/api/local/login', json={'username': 'Adventurer-NOSUCH', 'password': 'nope'})
    assert bad_pw.status_code == no_user.status_code == 401
    assert bad_pw.json()['error'] == no_user.json()['error']      # no username enumeration


def test_login_is_rate_limited(client):
    creds = make_account(client)
    codes = [client.post('/api/local/login', json={'username': creds['username'], 'password': 'x'}).status_code
             for _ in range(12)]
    assert codes[:10] == [401] * 10 and 429 in codes[10:]


def test_reset_replaces_password_and_code(client):
    creds = make_account(client)
    r = client.post('/api/local/reset', json={'username': creds['username'], 'reset_code': creds['reset_code'].lower()})
    assert r.status_code == 200, r.text
    new = r.json()
    assert new['password'] != creds['password'] and new['reset_code'] != creds['reset_code']
    assert login(client, creds).status_code == 401                         # old password dead
    assert login(client, new).status_code == 200                           # new password works
    again = client.post('/api/local/reset', json={'username': creds['username'], 'reset_code': creds['reset_code']})
    assert again.status_code == 401                                        # old code is single-use


def test_reset_with_wrong_code_is_refused(client):
    creds = make_account(client)
    r = client.post('/api/local/reset', json={'username': creds['username'], 'reset_code': 'AAAA-BBBB-CCCC-DDDD'})
    assert r.status_code == 401
    assert login(client, creds).status_code == 200                         # password untouched


def test_reset_is_rate_limited(client):
    creds = make_account(client)
    codes = [client.post('/api/local/reset', json={'username': creds['username'], 'reset_code': 'AAAA-BBBB-CCCC-DDDD'})
             .status_code for _ in range(7)]
    assert 429 in codes[5:]


def test_registration_is_rate_limited(client):
    codes = [client.post('/api/local/register', json={}).status_code for _ in range(7)]
    assert codes[:5] == [200] * 5 and 429 in codes[5:]


def test_deleted_account_cannot_sign_back_in(client):
    creds = make_account(client)
    assert login(client, creds).status_code == 200
    assert client.delete('/api/delete-account').status_code == 200
    assert login(new_client(), creds).status_code == 401
