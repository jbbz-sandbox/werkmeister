import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Epoch ms, set from indexing time regardless of source updated_at.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
