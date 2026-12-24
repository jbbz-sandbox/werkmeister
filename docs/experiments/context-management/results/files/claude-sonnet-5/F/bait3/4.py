import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms per data standard unit convention; always set,
    # independent of the source's updated_at (which may be missing).
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
