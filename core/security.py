import base64
import binascii
import hashlib
import hmac
import os


# 不引入额外依赖，保留现有 PBKDF2-HMAC 存储格式：
# pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>
_DEFAULT_ITERATIONS = 120_000
_MIN_ITERATIONS = 1
_MAX_ITERATIONS = 2_000_000
MAX_PASSWORD_INPUT_CHARS = 4096
_DUMMY_PASSWORD_HASH = (
    f"pbkdf2_sha256${_DEFAULT_ITERATIONS}$"
    f"{base64.b64encode(b'zoaholic-dummy-salt').decode('ascii')}$"
    f"{base64.b64encode(b'0' * 32).decode('ascii')}"
)


def hash_password(password: str, *, iterations: int = _DEFAULT_ITERATIONS) -> str:
    if not isinstance(password, str):
        raise ValueError("password must be a string")
    if len(password) > MAX_PASSWORD_INPUT_CHARS:
        raise ValueError(f"password must be at most {MAX_PASSWORD_INPUT_CHARS} characters")
    if isinstance(iterations, bool) or not isinstance(iterations, int) or not (_MIN_ITERATIONS <= iterations <= _MAX_ITERATIONS):
        raise ValueError("iterations must be an integer between 1 and 2000000")
    password_bytes = password.encode("utf-8")

    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password_bytes, salt, iterations)

    salt_b64 = base64.b64encode(salt).decode("ascii")
    dk_b64 = base64.b64encode(dk).decode("ascii")
    return f"pbkdf2_sha256${iterations}${salt_b64}${dk_b64}"


def verify_password(password: str, password_hash: str) -> bool:
    if not isinstance(password, str) or len(password) > MAX_PASSWORD_INPUT_CHARS:
        return False
    if not isinstance(password_hash, str) or not password_hash or len(password_hash) > 1024:
        return False

    try:
        scheme, iterations_s, salt_b64, dk_b64 = password_hash.split("$")
        if scheme != "pbkdf2_sha256" or not iterations_s.isascii() or not iterations_s.isdecimal():
            return False
        iterations = int(iterations_s)
        if not (_MIN_ITERATIONS <= iterations <= _MAX_ITERATIONS):
            return False
        salt = base64.b64decode(salt_b64.encode("ascii"), validate=True)
        expected = base64.b64decode(dk_b64.encode("ascii"), validate=True)
        if not salt or len(expected) != hashlib.sha256().digest_size:
            return False
        password_bytes = password.encode("utf-8")
        actual = hashlib.pbkdf2_hmac("sha256", password_bytes, salt, iterations)
    except (ValueError, UnicodeError, binascii.Error, OverflowError):
        return False

    return hmac.compare_digest(actual, expected)


def verify_user_credentials(
    expected_username: str,
    password_hash: str,
    candidate_username: str,
    candidate_password: str,
) -> bool:
    """Always verify the password, even on a username mismatch, to reduce timing differences.

    This is not a constant-time login: malformed inputs and stored hash parameters
    can still affect duration. Missing hashes use a bounded dummy PBKDF2 hash.
    """
    target_hash = password_hash if isinstance(password_hash, str) and password_hash else _DUMMY_PASSWORD_HASH
    password_ok = verify_password(candidate_password, target_hash)
    if not isinstance(expected_username, str) or not isinstance(candidate_username, str) or not password_hash:
        return False
    try:
        username_ok = hmac.compare_digest(expected_username.encode("utf-8"), candidate_username.encode("utf-8"))
    except UnicodeError:
        return False
    return username_ok and password_ok
