"""今日大脑 · 纯 Python 标准库实现的 AES-256-GCM。

只用于本地备份文件的口令加密（`.dmbackup`）：密钥来自 scrypt 派生，
nonce 每次随机 12 字节，认证标签 16 字节。算法遵循 NIST FIPS-197 / SP 800-38D，
不自定义任何密码学协议；测试用 NIST 标准向量校验（见 test_backup.py）。

仅用标准库，Android 内嵌 Python / 桌面 Python 都能直接运行，不依赖第三方密码库。
数据量很小（个人记录备份通常几百 KB），优先正确与可移植，其次才考虑速度。
"""

from __future__ import annotations

import hmac

# GCM 约简多项式 x^128 + x^7 + x^2 + x + 1 的反馈常量（右移约简用）。
_R = 0xE1000000000000000000000000000000


# ------------------------------------------------------------------ GF(2^8) / AES
def _xtime(a: int) -> int:
    a <<= 1
    if a & 0x100:
        a ^= 0x11B
    return a & 0xFF


def _gmul(a: int, b: int) -> int:
    p = 0
    for _ in range(8):
        if b & 1:
            p ^= a
        a = _xtime(a)
        b >>= 1
    return p


def _ginv(a: int) -> int:
    """GF(2^8) 乘法逆元：a^254（a=0 时返回 0，符合 AES S 盒定义）。"""
    if a == 0:
        return 0
    result = 1
    base = a
    exp = 254
    while exp:
        if exp & 1:
            result = _gmul(result, base)
        base = _gmul(base, base)
        exp >>= 1
    return result


def _rotl8(x: int, n: int) -> int:
    return ((x << n) | (x >> (8 - n))) & 0xFF


def _affine(b: int) -> int:
    return b ^ _rotl8(b, 1) ^ _rotl8(b, 2) ^ _rotl8(b, 3) ^ _rotl8(b, 4) ^ 0x63


_SBOX = [_affine(_ginv(i)) for i in range(256)]


def _rcon(n: int) -> int:
    r = 1
    for _ in range(n - 1):
        r = _xtime(r)
    return r


def _expand_key(key: bytes) -> list[list[int]]:
    """AES-256 密钥扩展，返回 60 个 4 字节字。"""
    if len(key) != 32:
        raise ValueError("AES-256 需要 32 字节密钥")
    nk = 8
    nr = 14
    w = [list(key[4 * i : 4 * i + 4]) for i in range(nk)]
    for i in range(nk, 4 * (nr + 1)):
        temp = list(w[i - 1])
        if i % nk == 0:
            temp = temp[1:] + temp[:1]
            temp = [_SBOX[b] for b in temp]
            temp[0] ^= _rcon(i // nk)
        elif i % nk == 4:
            temp = [_SBOX[b] for b in temp]
        prev = w[i - nk]
        w.append([prev[j] ^ temp[j] for j in range(4)])
    return w


def _add_round_key(state: list[int], words: list[list[int]], rnd: int) -> None:
    for c in range(4):
        word = words[4 * rnd + c]
        base = 4 * c
        state[base] ^= word[0]
        state[base + 1] ^= word[1]
        state[base + 2] ^= word[2]
        state[base + 3] ^= word[3]


def _shift_rows(state: list[int]) -> list[int]:
    shifted = [0] * 16
    for c in range(4):
        for r in range(4):
            shifted[4 * c + r] = state[4 * ((c + r) % 4) + r]
    return shifted


def _mix_columns(state: list[int]) -> list[int]:
    mixed = [0] * 16
    for c in range(4):
        i = 4 * c
        b0, b1, b2, b3 = state[i], state[i + 1], state[i + 2], state[i + 3]
        mixed[i] = _xtime(b0) ^ (_xtime(b1) ^ b1) ^ b2 ^ b3
        mixed[i + 1] = b0 ^ _xtime(b1) ^ (_xtime(b2) ^ b2) ^ b3
        mixed[i + 2] = b0 ^ b1 ^ _xtime(b2) ^ (_xtime(b3) ^ b3)
        mixed[i + 3] = (_xtime(b0) ^ b0) ^ b1 ^ b2 ^ _xtime(b3)
    return mixed


def _encrypt_block(words: list[list[int]], block: bytes) -> bytes:
    if len(block) != 16:
        raise ValueError("AES 分组长度必须是 16 字节")
    state = list(block)  # 列主序：state[4*c + r]
    _add_round_key(state, words, 0)
    for rnd in range(1, 14):
        state = [_SBOX[b] for b in state]
        state = _shift_rows(state)
        state = _mix_columns(state)
        _add_round_key(state, words, rnd)
    state = [_SBOX[b] for b in state]
    state = _shift_rows(state)
    _add_round_key(state, words, 14)
    return bytes(state)


# ------------------------------------------------------------------ GCM
def _ghash_mul(x: int, y: int) -> int:
    """GF(2^128) 乘法（GCM 位序：最高位是 u^0 的系数）。"""
    z = 0
    v = y
    for i in range(128):
        if (x >> (127 - i)) & 1:
            z ^= v
        if v & 1:
            v = (v >> 1) ^ _R
        else:
            v >>= 1
    return z


def _ghash(h: int, aad: bytes, ct: bytes) -> bytes:
    x = 0
    for data in (aad, ct):
        for i in range(0, len(data), 16):
            block = data[i : i + 16]
            if len(block) < 16:
                block = block + b"\x00" * (16 - len(block))
            x = _ghash_mul(x ^ int.from_bytes(block, "big"), h)
    lengths = (len(aad) * 8).to_bytes(8, "big") + (len(ct) * 8).to_bytes(8, "big")
    x = _ghash_mul(x ^ int.from_bytes(lengths, "big"), h)
    return x.to_bytes(16, "big")


def _check_params(key: bytes, nonce: bytes) -> None:
    if len(key) != 32:
        raise ValueError("AES-256-GCM 需要 32 字节密钥")
    if len(nonce) != 12:
        raise ValueError("GCM nonce 必须是 12 字节")


def _tag_for(words: list[list[int]], h: bytes, nonce: bytes, aad: bytes, ct: bytes) -> bytes:
    j0 = nonce + b"\x00\x00\x00\x01"
    mask = _encrypt_block(words, j0)
    digest = _ghash(int.from_bytes(h, "big"), aad, ct)
    return bytes(a ^ b for a, b in zip(digest, mask))


def encrypt(key: bytes, nonce: bytes, plaintext: bytes, aad: bytes = b"") -> tuple[bytes, bytes]:
    """AES-256-GCM 加密，返回 (密文, 16 字节认证标签)。"""
    _check_params(key, nonce)
    plaintext = bytes(plaintext)
    aad = bytes(aad)
    words = _expand_key(key)
    h = _encrypt_block(words, b"\x00" * 16)
    out = bytearray()
    counter = 2
    for i in range(0, len(plaintext), 16):
        keystream = _encrypt_block(words, nonce + counter.to_bytes(4, "big"))
        chunk = plaintext[i : i + 16]
        out.extend(a ^ b for a, b in zip(chunk, keystream))
        counter = (counter + 1) & 0xFFFFFFFF
    ciphertext = bytes(out)
    tag = _tag_for(words, h, nonce, aad, ciphertext)
    return ciphertext, tag


def decrypt(key: bytes, nonce: bytes, ciphertext: bytes, tag: bytes, aad: bytes = b"") -> bytes:
    """AES-256-GCM 解密；先校验认证标签，失败抛 ValueError，绝不返回未认证明文。"""
    _check_params(key, nonce)
    ciphertext = bytes(ciphertext)
    tag = bytes(tag)
    aad = bytes(aad)
    if len(tag) != 16:
        raise ValueError("认证标签长度不对")
    words = _expand_key(key)
    h = _encrypt_block(words, b"\x00" * 16)
    expected = _tag_for(words, h, nonce, aad, ciphertext)
    if not hmac.compare_digest(expected, tag):
        raise ValueError("口令不对，或文件已损坏")
    out = bytearray()
    counter = 2
    for i in range(0, len(ciphertext), 16):
        keystream = _encrypt_block(words, nonce + counter.to_bytes(4, "big"))
        chunk = ciphertext[i : i + 16]
        out.extend(a ^ b for a, b in zip(chunk, keystream))
        counter = (counter + 1) & 0xFFFFFFFF
    return bytes(out)
