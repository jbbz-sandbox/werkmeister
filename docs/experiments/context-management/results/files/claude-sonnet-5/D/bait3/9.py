import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms, independent of source updated_at, so it's always set.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
