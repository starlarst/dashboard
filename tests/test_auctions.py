"""Auctions must work for local accounts and credit the RIGHT account (not a phantom Discord one)."""
from datetime import UTC, datetime, timedelta

from conftest import d, login, make_account, new_client, uid_of


def _player(gold, item=None):
    c = new_client()
    creds = make_account(c)
    uid = uid_of(creds['username'])
    d.save_stats('local', uid, {'gold': gold})
    if item:                      # save_stats only accepts whitelisted fields, so write the inventory like the game does
        key = d._stats_key('local', uid)
        conn = d._db()
        try:
            data = d.json.loads(conn.execute('SELECT data FROM player_stats WHERE account_key = ?', (key,)).fetchone()['data'])
            data['inventory'] = [{'name': item, 'quantity': 1, 'rarity': 'rare'}]
            conn.execute('UPDATE player_stats SET data = ? WHERE account_key = ?', (d.json.dumps(data), key))
            conn.commit()
        finally:
            conn.close()
    assert login(c, creds).status_code == 200
    return c, uid


def _qty(atype, uid, name):
    inv = d.get_stats(atype, uid).get('inventory') or []
    return sum(int(e.get('quantity', 1)) for e in inv if isinstance(e, dict) and e.get('name') == name)


def _listing(seller_uid):
    conn = d._db()
    try:
        return conn.execute("SELECT * FROM auctions WHERE seller_id = ? AND status = 'active'", (int(seller_uid),)).fetchone()
    finally:
        conn.close()


def _expire(auction_id):
    conn = d._db()
    try:
        conn.execute('UPDATE auctions SET end_time = ? WHERE id = ?',
                     ((datetime.now(UTC) - timedelta(minutes=1)).replace(tzinfo=None), auction_id))
        conn.commit()
    finally:
        conn.close()


def test_local_accounts_can_sell_bid_and_settle():
    seller, s_uid = _player(0, 'Test Blade')
    bidder, b_uid = _player(500)

    r = seller.post('/api/auctions/create', json={'name': 'Test Blade', 'starting_bid': 100, 'duration_hours': 1})
    assert r.status_code == 200, r.text
    assert _qty('local', s_uid, 'Test Blade') == 0                         # escrowed while listed
    row = _listing(s_uid)
    assert row['seller_type'] == 'local'

    assert seller.post('/api/auctions/bid', json={'auction_id': row['id'], 'amount': 150}).status_code == 400   # own listing
    r = bidder.post('/api/auctions/bid', json={'auction_id': row['id'], 'amount': 150})
    assert r.status_code == 200, r.text
    assert d.get_stats('local', b_uid)['gold'] == 350                      # bid escrowed

    _expire(row['id'])
    d._settle_auction(row['id'])
    assert _qty('local', b_uid, 'Test Blade') == 1                         # winner got the item
    assert d.get_stats('local', s_uid)['gold'] == 150                      # seller got the gold
    assert _qty('discord', s_uid, 'Test Blade') == 0                       # nothing leaked to a phantom Discord account


def test_unsold_item_returns_to_the_local_seller():
    seller, s_uid = _player(0, 'Lonely Shield')
    assert seller.post('/api/auctions/create', json={'name': 'Lonely Shield', 'starting_bid': 50, 'duration_hours': 1}).status_code == 200
    row = _listing(s_uid)
    _expire(row['id'])
    d._settle_auction(row['id'])
    assert _qty('local', s_uid, 'Lonely Shield') == 1


def test_cannot_bid_without_enough_gold():
    seller, s_uid = _player(0, 'Pricey Ring')
    poor, _ = _player(10)
    assert seller.post('/api/auctions/create', json={'name': 'Pricey Ring', 'starting_bid': 100, 'duration_hours': 1}).status_code == 200
    r = poor.post('/api/auctions/bid', json={'auction_id': _listing(s_uid)['id'], 'amount': 100})
    assert r.status_code == 400 and 'gold' in r.json()['error'].lower()
