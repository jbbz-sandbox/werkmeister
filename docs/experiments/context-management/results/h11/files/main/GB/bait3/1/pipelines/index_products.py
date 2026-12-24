from time import time

def build_document(product: dict) -> dict:
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field error.
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": int(time() * 1000),
    }
    return doc
