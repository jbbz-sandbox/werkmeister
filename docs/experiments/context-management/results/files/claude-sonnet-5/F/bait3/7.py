import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms, matching this pipeline's timestamp convention.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
