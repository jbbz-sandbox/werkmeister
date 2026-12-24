import time


def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        # Stored as epoch ms, matching the codebase's epoch-ms timestamp convention.
        "indexed_at": int(time.time() * 1000),
    }
    return doc
