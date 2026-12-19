"""Pure functions: hashing, reset-code normalisation, generators."""
from conftest import d


def test_hash_and_verify_roundtrip():
    h = d._hash_secret('correct horse')
    assert d._verify_secret('correct horse', h) and not d._verify_secret('Correct horse', h)
    assert d._hash_secret('correct horse') != h                       # salted


def test_verify_rejects_garbage_hashes():
    assert not d._verify_secret('x', 'not-a-hash') and not d._verify_secret('x', 'scrypt$zz$zz')


def test_reset_code_normalisation():
    assert d._norm_code(' abcd-ef12  3456-7890 ') == 'ABCDEF1234567890'


def test_generated_secrets_use_unambiguous_alphabets_and_do_not_repeat():
    pws = {d._gen_password() for _ in range(500)}
    assert len(pws) == 500 and not set(''.join(pws)) & set('0O1lI')
    codes = {d._gen_reset_code() for _ in range(500)}
    assert len(codes) == 500 and all(len(c) == 19 and c.count('-') == 3 for c in codes)


def test_admin_requires_exact_login_name():
    assert d._compute_admin(d.ADMIN_USERNAME) is True
    assert d._compute_admin(d.ADMIN_USERNAME.lower()) is False
    assert d._compute_admin('') is False and d._compute_admin(None) is False
