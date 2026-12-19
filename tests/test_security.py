"""CSRF guard, security headers, admin access, rate-limiter hygiene."""
from conftest import d, login, make_account, make_admin, new_client, uid_of


def test_cross_site_post_is_blocked(client):
    r = client.post('/api/local/register', json={}, headers={'Origin': 'https://evil.example'})
    assert r.status_code == 403 and 'Cross-site' in r.json()['error']


def test_same_origin_and_headerless_posts_pass(client):
    assert client.post('/api/local/register', json={}).status_code == 200
    assert new_client(origin=False).post('/api/local/register', json={}).status_code == 200   # curl-style


def test_cross_site_fetch_metadata_is_blocked():
    r = new_client(origin=False).post('/api/local/register', json={}, headers={'Sec-Fetch-Site': 'cross-site'})
    assert r.status_code == 403


def test_get_requests_are_never_csrf_blocked(client):
    assert client.get('/api/me', headers={'Origin': 'https://evil.example'}).status_code == 200


def test_security_headers_present(client):
    h = client.get('/api/me').headers
    assert h['x-frame-options'] == 'DENY' and h['x-content-type-options'] == 'nosniff'
    assert 'camera=()' in h['permissions-policy']
    csp = h.get('content-security-policy') or h.get('content-security-policy-report-only')
    assert csp and "frame-ancestors 'none'" in csp and "object-src 'none'" in csp


def test_admin_endpoints_refuse_normal_players_and_anonymous(client):
    assert client.get('/api/admin/users').status_code == 403
    assert login(client, make_account(client)).status_code == 200
    assert client.get('/api/admin/users').status_code == 403


def test_admin_account_can_list_users(client):
    assert login(client, make_admin()).status_code == 200
    r = client.get('/api/admin/users')
    assert r.status_code == 200 and r.json()['ok'] is True


def test_admin_can_issue_reset_code_that_works(client):
    victim = make_account(client)
    victim_uid = uid_of(victim['username'])
    admin = new_client()
    assert login(admin, make_admin()).status_code == 200
    r = admin.post(f'/api/admin/users/local:{victim_uid}/reset-code')
    assert r.status_code == 200, r.text
    code = r.json()['reset_code']
    assert r.json()['username'] == victim['username']
    assert login(client, victim).status_code == 200                        # password NOT changed by the admin action
    assert client.post('/api/local/reset', json={'username': victim['username'], 'reset_code': victim['reset_code']}).status_code == 401
    assert client.post('/api/local/reset', json={'username': victim['username'], 'reset_code': code}).status_code == 200


def test_reset_code_tool_refuses_non_admins_and_non_local_accounts(client):
    victim = make_account(client)
    assert client.post(f"/api/admin/users/local:{uid_of(victim['username'])}/reset-code").status_code == 403
    admin = new_client()
    login(admin, make_admin())
    assert admin.post('/api/admin/users/discord:123/reset-code').status_code == 400


def test_rate_limit_table_does_not_grow_forever():
    d._rate_limits.clear()
    for i in range(6000):
        d._rate_limits[f'old-{i}'] = [0.0]            # ancient timestamps = expired
    d._strict_rate_limit('203.0.113.9', max_calls=3, window=60, scope='prune-test')
    assert len(d._rate_limits) < 100


def test_burst_does_not_ban_shared_ips(client):
    d._ip_connections['testclient'] = d.DDOS_BURST_LIMIT + 5
    assert client.get('/api/me').status_code == 429
    assert not d._is_banned('testclient')              # shed load, but nobody is locked out for an hour
