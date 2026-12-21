#!/usr/bin/env python3
"""Ed25519 signed-update envelope verifier for be-server.

Mirrors `verifyEnvelope` + `validateInstallers` + `validateBuilds` in
`src/lib/updates/core.ts` and `scripts/lib/update-verify.js`.

Usage: update_verify.py <public_key_pem_path> <expected_channel_or_empty>
Reads the manifest envelope JSON from stdin.
Prints the verified payload JSON on stdout, or `{"__error": "..."}` on failure.
"""
import base64
import json
import re
import sys

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

ENVELOPE_SCHEMA = 1
VERSION_RE = re.compile(
    r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$"
)
KEY_RE = re.compile(r"^[a-z0-9]+-[a-z0-9_]+$", re.IGNORECASE)
HEX64_RE = re.compile(r"^[0-9a-f]{64}$", re.IGNORECASE)
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")


class CheckError(Exception):
    pass


def b64url_decode(value):
    if not isinstance(value, str):
        raise CheckError("Update manifest is missing payload or signature.")
    padded = value + "=" * (-len(value) % 4)
    try:
        return base64.urlsafe_b64decode(padded.encode("ascii"))
    except Exception:
        raise CheckError("Update manifest is missing payload or signature.")


def is_int(value):
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and float(value).is_integer()
    )


def validate_installers(value):
    if value is None:
        return
    if not isinstance(value, dict):
        raise CheckError("Signed update payload has an invalid installers map.")
    for key, raw in value.items():
        if not isinstance(key, str) or not KEY_RE.match(key):
            raise CheckError(f'Unknown installer platform "{key}".')
        if not isinstance(raw, dict):
            raise CheckError(f'Installer entry "{key}" is not an object.')
        if not isinstance(raw.get("url"), str):
            raise CheckError(f'Installer "{key}" has no url.')
        sha = raw.get("sha256")
        if not isinstance(sha, str) or not HEX64_RE.match(sha):
            raise CheckError(f'Installer "{key}" has an invalid sha256.')
        if "size" in raw and raw.get("size") is not None:
            size = raw.get("size")
            if not is_int(size) or size <= 0:
                raise CheckError(f'Installer "{key}" has an invalid size.')


def validate_builds(value):
    if value is None:
        return
    if not isinstance(value, dict):
        raise CheckError("Signed update payload has an invalid builds map.")
    for key, raw in value.items():
        if not isinstance(key, str):
            raise CheckError(f'Unknown build platform "{key}".')
        if key != "any" and not KEY_RE.match(key):
            raise CheckError(f'Unknown build platform "{key}".')
        if not isinstance(raw, dict):
            raise CheckError(f'Build entry "{key}" is not an object.')
        if not isinstance(raw.get("url"), str):
            raise CheckError(f'Build "{key}" has no url.')
        sha = raw.get("sha256")
        if not isinstance(sha, str) or not HEX64_RE.match(sha):
            raise CheckError(f'Build "{key}" has an invalid sha256.')
        if "size" in raw and raw.get("size") is not None:
            size = raw.get("size")
            if not is_int(size) or size <= 0:
                raise CheckError(f'Build "{key}" has an invalid size.')
        for field in ("buildId", "version"):
            if field in raw and raw.get(field) is not None:
                v = raw.get(field)
                if not isinstance(v, str) or not v:
                    raise CheckError(f'Build "{key}" has an invalid {field}.')
        if "lockHash" in raw and raw.get("lockHash") is not None:
            if not HEX64_RE.match(str(raw.get("lockHash"))):
                raise CheckError(f'Build "{key}" has an invalid lockHash.')


def verify(envelope_text, pubkey_path, expected_channel):
    try:
        envelope = json.loads(envelope_text)
    except Exception:
        raise CheckError("Update manifest is not valid JSON.")
    if not isinstance(envelope, dict):
        raise CheckError("Update manifest is not an object.")
    schema = envelope.get("schema")
    if not is_int(schema) or int(schema) != ENVELOPE_SCHEMA:
        raise CheckError("Unsupported update manifest schema.")
    payload_b64 = envelope.get("payload")
    signature_b64 = envelope.get("signature")
    if not isinstance(payload_b64, str) or not isinstance(signature_b64, str):
        raise CheckError("Update manifest is missing payload or signature.")
    payload_bytes = b64url_decode(payload_b64)
    signature = b64url_decode(signature_b64)

    try:
        with open(pubkey_path, "rb") as fh:
            key_bytes = fh.read()
    except Exception:
        raise CheckError("No update signing public key found.")
    if b"BEGIN PUBLIC KEY" not in key_bytes:
        raise CheckError("Update signing public key is malformed.")
    try:
        key = serialization.load_pem_public_key(key_bytes)
    except Exception:
        raise CheckError("Update signing public key is malformed.")
    if not isinstance(key, Ed25519PublicKey):
        raise CheckError("Update signing key must be Ed25519.")

    try:
        key.verify(signature, payload_bytes)
    except Exception:
        raise CheckError(
            "Update manifest signature is invalid \u2014 refusing to offer this update."
        )

    try:
        payload = json.loads(payload_bytes.decode("utf-8"))
    except Exception:
        raise CheckError("Signed update payload is not valid JSON.")
    if not isinstance(payload, dict):
        raise CheckError("Signed update payload is not an object.")
    if expected_channel and payload.get("channel") != expected_channel:
        raise CheckError("Update manifest channel does not match the request.")
    version = payload.get("version")
    if not isinstance(version, str) or not VERSION_RE.match(version.strip()):
        raise CheckError("Signed update payload has an invalid version.")
    commit = payload.get("commit")
    if not isinstance(commit, str) or not COMMIT_RE.match(commit):
        raise CheckError("Signed update payload has no valid commit SHA.")
    for field in (
        "version",
        "commit",
        "notesUrl",
        "downloadUrl",
        "minSupported",
        "publishedAt",
    ):
        if field in payload and not isinstance(payload.get(field), str):
            raise CheckError(f'Signed update payload field "{field}" is invalid.')
    if "installers" in payload:
        validate_installers(payload.get("installers"))
    if "builds" in payload:
        validate_builds(payload.get("builds"))
    return payload


def main():
    try:
        if len(sys.argv) < 2:
            raise CheckError("Update signature verification is unavailable.")
        pubkey_path = sys.argv[1]
        expected_channel = sys.argv[2] if len(sys.argv) > 2 else ""
        envelope_text = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        payload = verify(envelope_text, pubkey_path, expected_channel)
        sys.stdout.write(json.dumps(payload))
    except CheckError as exc:
        sys.stdout.write(json.dumps({"__error": str(exc)}))
    except Exception:
        sys.stdout.write(json.dumps({"__error": "Could not check for updates."}))


if __name__ == "__main__":
    main()
