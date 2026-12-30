#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

int32_t muse_crypto_sha256(const uint8_t *data, size_t len, uint8_t *out, size_t out_cap) {
    if (!out || out_cap < 32 || (len > 0 && !data)) {
        return -1;
    }
    unsigned int out_len = 0;
    const uint8_t empty = 0;
    const uint8_t *src = data ? data : &empty;
    if (EVP_Digest(src, len, out, &out_len, EVP_sha256(), NULL) != 1 || out_len != 32) {
        return -1;
    }
    return 0;
}

int32_t muse_crypto_memcmp(const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len) {
    if (a_len != b_len) {
        return 0;
    }
    if (a_len == 0) {
        return 1;
    }
    if (!a || !b) {
        return 0;
    }
    return CRYPTO_memcmp(a, b, a_len) == 0 ? 1 : 0;
}

int32_t muse_crypto_random_bytes(uint8_t *out, size_t out_len) {
    if (out_len == 0) {
        return 0;
    }
    if (!out || out_len > (size_t)INT32_MAX) {
        return -1;
    }
    return RAND_bytes(out, (int)out_len) == 1 ? 0 : -1;
}

int32_t muse_crypto_ed25519_public(const uint8_t *seed, size_t seed_len, uint8_t *pub, size_t pub_cap) {
    if (!seed || seed_len != 32 || !pub || pub_cap < 32) {
        return -1;
    }
    EVP_PKEY *pkey = EVP_PKEY_new_raw_private_key(EVP_PKEY_ED25519, NULL, seed, 32);
    if (!pkey) {
        return -1;
    }
    size_t pub_len = 32;
    int ok = EVP_PKEY_get_raw_public_key(pkey, pub, &pub_len) == 1 && pub_len == 32;
    EVP_PKEY_free(pkey);
    return ok ? 0 : -1;
}

int32_t muse_crypto_ed25519_sign(
    const uint8_t *seed, size_t seed_len,
    const uint8_t *msg, size_t msg_len,
    uint8_t *sig, size_t sig_cap
) {
    if (!seed || seed_len != 32 || !sig || sig_cap < 64 || (msg_len > 0 && !msg)) {
        return -1;
    }
    EVP_PKEY *pkey = EVP_PKEY_new_raw_private_key(EVP_PKEY_ED25519, NULL, seed, 32);
    if (!pkey) {
        return -1;
    }
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    if (!ctx) {
        EVP_PKEY_free(pkey);
        return -1;
    }
    size_t sig_len = 64;
    const uint8_t empty = 0;
    const uint8_t *src = msg ? msg : &empty;
    int ok = EVP_DigestSignInit(ctx, NULL, NULL, NULL, pkey) == 1 &&
             EVP_DigestSign(ctx, sig, &sig_len, src, msg_len) == 1 &&
             sig_len == 64;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(pkey);
    return ok ? 0 : -1;
}

int32_t muse_crypto_ed25519_verify(
    const uint8_t *pub, size_t pub_len,
    const uint8_t *msg, size_t msg_len,
    const uint8_t *sig, size_t sig_len
) {
    if (!pub || pub_len != 32 || !sig || sig_len != 64 || (msg_len > 0 && !msg)) {
        return 0;
    }
    EVP_PKEY *pkey = EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, NULL, pub, 32);
    if (!pkey) {
        return 0;
    }
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    if (!ctx) {
        EVP_PKEY_free(pkey);
        return 0;
    }
    const uint8_t empty = 0;
    const uint8_t *src = msg ? msg : &empty;
    int ok = EVP_DigestVerifyInit(ctx, NULL, NULL, NULL, pkey) == 1 &&
             EVP_DigestVerify(ctx, sig, 64, src, msg_len) == 1;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(pkey);
    return ok ? 1 : 0;
}

int32_t muse_crypto_aes_gcm_seal(
    const uint8_t *key, size_t key_len,
    const uint8_t *nonce, size_t nonce_len,
    const uint8_t *aad, size_t aad_len,
    const uint8_t *plain, size_t plain_len,
    uint8_t *out, size_t out_cap
) {
    if (!key || key_len != 32 || !nonce || nonce_len != 12) {
        return -1;
    }
    if ((aad_len > 0 && !aad) || (plain_len > 0 && !plain)) {
        return -1;
    }
    if (!out || plain_len > SIZE_MAX - 16 || out_cap < plain_len + 16) {
        return -1;
    }
    if (plain_len > (size_t)INT32_MAX || aad_len > (size_t)INT32_MAX) {
        return -1;
    }

    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (!ctx) {
        return -1;
    }
    int ok = 0;
    int len = 0;
    int total = 0;

    if (EVP_EncryptInit_ex(ctx, EVP_aes_256_gcm(), NULL, NULL, NULL) != 1) goto done;
    if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, 12, NULL) != 1) goto done;
    if (EVP_EncryptInit_ex(ctx, NULL, NULL, key, nonce) != 1) goto done;
    if (aad_len > 0 && EVP_EncryptUpdate(ctx, NULL, &len, aad, (int)aad_len) != 1) goto done;
    if (plain_len > 0) {
        if (EVP_EncryptUpdate(ctx, out, &len, plain, (int)plain_len) != 1) goto done;
        total = len;
    }
    if (EVP_EncryptFinal_ex(ctx, out + total, &len) != 1) goto done;
    total += len;
    if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, 16, out + total) != 1) goto done;
    ok = 1;
done:
    EVP_CIPHER_CTX_free(ctx);
    return ok ? 0 : -1;
}

int32_t muse_crypto_aes_gcm_open(
    const uint8_t *key, size_t key_len,
    const uint8_t *nonce, size_t nonce_len,
    const uint8_t *aad, size_t aad_len,
    const uint8_t *sealed, size_t sealed_len,
    uint8_t *out, size_t out_cap
) {
    if (!key || key_len != 32 || !nonce || nonce_len != 12) {
        return -1;
    }
    if ((aad_len > 0 && !aad) || !sealed || sealed_len < 16) {
        return -1;
    }
    size_t ct_len = sealed_len - 16;
    if (out_cap < ct_len || (ct_len > 0 && !out)) {
        return -1;
    }
    if (ct_len > (size_t)INT32_MAX || aad_len > (size_t)INT32_MAX) {
        return -1;
    }

    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (!ctx) {
        return -1;
    }
    int ok = 0;
    int len = 0;
    int total = 0;
    uint8_t tag[16];
    memcpy(tag, sealed + ct_len, 16);

    if (EVP_DecryptInit_ex(ctx, EVP_aes_256_gcm(), NULL, NULL, NULL) != 1) goto done;
    if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, 12, NULL) != 1) goto done;
    if (EVP_DecryptInit_ex(ctx, NULL, NULL, key, nonce) != 1) goto done;
    if (aad_len > 0 && EVP_DecryptUpdate(ctx, NULL, &len, aad, (int)aad_len) != 1) goto done;
    if (ct_len > 0) {
        if (EVP_DecryptUpdate(ctx, out, &len, sealed, (int)ct_len) != 1) goto done;
        total = len;
    }
    if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, 16, tag) != 1) goto done;
    if (EVP_DecryptFinal_ex(ctx, out + total, &len) != 1) goto done;
    ok = 1;
done:
    OPENSSL_cleanse(tag, sizeof(tag));
    EVP_CIPHER_CTX_free(ctx);
    return ok ? 0 : -1;
}

int32_t muse_crypto_version(uint8_t *out, size_t out_cap) {
    if (!out || out_cap == 0) {
        return -1;
    }
    const char *v = OpenSSL_version(OPENSSL_VERSION);
    if (!v) {
        return -1;
    }
    size_t n = strlen(v);
    if (n > out_cap) {
        n = out_cap;
    }
    memcpy(out, v, n);
    return (int32_t)n;
}
